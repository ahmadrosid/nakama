import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { mkdir, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { NakamaApiError } from "./api-error";
import { getManagedSecretWriter, resolveManagedSecret } from "./config";
import {
  parseIni,
  readDirectoryOrEmpty,
  readTextOrNull,
  withLockFile,
  writeTextFile,
} from "./fs";
import {
  createPairingCodeSecret,
  getPairingAttemptBudget,
  isPairingAttemptBlocked,
  isPairingCodeActive,
  type PairingCodeSecret,
  pairingCodesMatch,
  pairingFailureMessage,
  recordPairingFailure,
} from "./pairing-code";
import { maskTrailingSecret } from "./secret-mask";
import { getOrgConfigDir, getUserConfigDir } from "./user-config";

export {
  containsPairingCode,
  createPairingCodeSecret,
  generatePairingCode,
  isPairingCodeActive,
  looksLikePairingCode,
  PAIRING_CODE_TTL_MS,
} from "./pairing-code";

export type ChannelPlatform =
  | "telegram"
  | "discord"
  | "whatsapp"
  | "slack"
  | "teams";

export interface ChannelOwner {
  orgId: string;
  profileId: string;
}

/** String/null scopes are retained solely for reading and migrating old installations. */
export type ChannelConfigScope = ChannelOwner | string | null;

const ChannelOwnerSchema = z.object({
  orgId: z.string(),
  profileId: z.string(),
});

export function isChannelOwner(
  scope: ChannelConfigScope
): scope is ChannelOwner {
  return ChannelOwnerSchema.safeParse(scope).success;
}

const PROFILE_ID_PATTERN = /^[A-Za-z0-9][\w.-]{0,127}$/;

export function getChannelConfigDir(
  platform: ChannelPlatform,
  scope: ChannelConfigScope
): string {
  if (!isChannelOwner(scope)) {
    return join(
      scope === null ? getUserConfigDir() : getOrgConfigDir(scope),
      platform
    );
  }

  if (!PROFILE_ID_PATTERN.test(scope.profileId)) {
    throw new Error("Invalid profile id");
  }

  const directory = join(
    getOrgConfigDir(scope.orgId),
    "channels",
    scope.profileId,
    platform
  );

  assertChannelPath(directory);

  return directory;
}

/** Refuse symlinks anywhere below the configured root, including the credential file. */
export function assertChannelPath(path: string): void {
  const root = resolve(getUserConfigDir());
  const parts = relative(root, resolve(path)).split(sep);

  if (parts.includes("..")) {
    throw new Error("Invalid channel path");
  }

  let current = root;

  for (const part of parts) {
    current = join(current, part);

    try {
      if (lstatSync(current).isSymbolicLink()) {
        throw new Error("Channel paths cannot contain symbolic links");
      }
    } catch (error) {
      if (
        !(error instanceof Error && "code" in error && error.code === "ENOENT")
      ) {
        throw error;
      }
    }
  }
}

export async function listChannelOwners(
  platform: ChannelPlatform
): Promise<ChannelOwner[]> {
  const owners: ChannelOwner[] = [];

  for (const orgId of await readDirectoryOrEmpty(
    join(getUserConfigDir(), "orgs")
  )) {
    for (const profileId of await readDirectoryOrEmpty(
      join(getOrgConfigDir(orgId), "channels")
    )) {
      // A stray file such as .DS_Store is not an agent.
      if (!PROFILE_ID_PATTERN.test(profileId)) {
        continue;
      }

      const owner = { orgId, profileId };
      const path = join(getChannelConfigDir(platform, owner), "config.ini");
      assertChannelPath(path);

      if (await readTextOrNull(path)) {
        owners.push(owner);
      }
    }
  }

  return owners;
}

/** Thrown when another agent already holds the channel account. */
export class ChannelIdentityInUseError extends Error {
  readonly owner: ChannelOwner | null;

  constructor(owner: ChannelOwner | null, claimant?: ChannelOwner) {
    // Tells the user where to look; naming the agent would need the database.
    super(
      `This channel account is already in use by another agent${
        owner && claimant
          ? owner.orgId === claimant.orgId
            ? " in this organization"
            : " in another organization"
          : ""
      }.`
    );
    this.name = "ChannelIdentityInUseError";
    this.owner = owner;
  }
}

const claimOwnerSchema = z.tuple([z.string(), z.string()]);

function parseClaimOwner(value: string): ChannelOwner | null {
  try {
    const parsed = claimOwnerSchema.safeParse(JSON.parse(value));

    return parsed.success
      ? { orgId: parsed.data[0], profileId: parsed.data[1] }
      : null;
  } catch {
    // An unreadable claim still blocks the account; the owner is unknown.
    return null;
  }
}

const STALE_CLAIM_MS = 60_000;

/** Exclusive creation makes duplicate account claims atomic across server processes. */
export async function claimChannelIdentity(
  platform: ChannelPlatform,
  owner: ChannelOwner,
  identity: string
): Promise<() => Promise<void>> {
  getChannelConfigDir(platform, owner);

  if (!identity.trim()) {
    throw new Error("Missing channel account identity");
  }

  const directory = join(getUserConfigDir(), "channel-claims", platform);

  const path = join(
    directory,
    createHash("sha256").update(identity).digest("hex")
  );

  assertChannelPath(path);
  await mkdir(directory, { mode: 0o700, recursive: true });
  const value = JSON.stringify([owner.orgId, owner.profileId]);

  try {
    await writeFile(path, value, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (
      !(error instanceof Error && "code" in error && error.code === "EEXIST")
    ) {
      throw error;
    }

    const existing = await readFile(path, "utf8");

    if (existing === value) {
      return async () => {};
    }

    const holder = parseClaimOwner(existing);

    // A claim with no connection behind it was left over, so it must not block.
    // A young one may be a save in flight that has not written its config yet.
    if (
      !holder ||
      Date.now() - (await stat(path)).mtimeMs < STALE_CLAIM_MS ||
      (await readTextOrNull(
        join(getChannelConfigDir(platform, holder), "config.ini")
      ))
    ) {
      throw new ChannelIdentityInUseError(holder, owner);
    }

    await writeFile(path, value, { mode: 0o600 });
  }

  return async () => {
    await unlink(path);
  };
}

export async function removeChannelConnection(
  platform: ChannelPlatform,
  owner: ChannelOwner
): Promise<void> {
  await rm(getChannelConfigDir(platform, owner), {
    force: true,
    recursive: true,
  });

  if (platform === "telegram" || platform === "discord") {
    const secret = botTokenSecretRef(platform, owner);
    await getManagedSecretWriter()?.delete(secret.scope, secret.name);
  }

  await releaseChannelClaims(platform, owner);
}

export async function resetChannelConversationState(
  platform: ChannelPlatform,
  owner: ChannelOwner
): Promise<void> {
  for (const name of [
    "chat-sessions.json",
    "chat-threads.json",
    "org-selection.json",
  ]) {
    const path = join(getChannelConfigDir(platform, owner), name);
    assertChannelPath(path);
    await rm(path, { force: true });
  }
}

export async function releaseChannelClaims(
  platform: ChannelPlatform,
  owner: ChannelOwner,
  keepIdentity?: string
): Promise<void> {
  const keep = keepIdentity
    ? createHash("sha256").update(keepIdentity).digest("hex")
    : null;

  const directory = join(getUserConfigDir(), "channel-claims", platform);
  const value = JSON.stringify([owner.orgId, owner.profileId]);

  for (const entry of await readDirectoryOrEmpty(directory)) {
    const path = join(directory, entry);
    assertChannelPath(path);

    if (entry !== keep && (await readTextOrNull(path)) === value) {
      await unlink(path);
    }
  }
}

export function maskBotToken(secret: string): string | null {
  return maskTrailingSecret(secret);
}

/** A crashed bridge must not wedge pairing forever, so a lock goes stale. */
const PAIRING_LOCK_STALE_MS = 15_000;

const PAIRING_LOCK_WAIT_MS = 5000;

const PAIRING_LOCK_FILE = "pairing.lock";

export class ChannelConfigBusyError extends Error {}

/**
 * Serializes pairing transactions through an exclusive lock file, so two
 * bridges sharing a config directory cannot both consume the same code.
 */
export async function withPairingConfigLock<T>(
  configDir: string,
  run: () => Promise<T>,
  checkPath = true
): Promise<T> {
  const path = join(configDir, PAIRING_LOCK_FILE);

  if (checkPath) {
    assertChannelPath(path);
  }

  return withLockFile(
    path,
    {
      busy: () => new ChannelConfigBusyError("Pairing is already in progress."),
      staleMs: PAIRING_LOCK_STALE_MS,
      waitMs: PAIRING_LOCK_WAIT_MS,
    },
    run
  );
}

/**
 * Removes a pairing lock whose holder process is gone. A stopped worker cannot
 * release its lock, and a save must not wait until that lock goes stale.
 */
export async function removeOrphanedPairingLock(
  configDir: string
): Promise<void> {
  const path = join(configDir, PAIRING_LOCK_FILE);
  assertChannelPath(path);

  const pid = Number((await readTextOrNull(path))?.split(":")[0]);

  if (!(Number.isInteger(pid) && pid > 0)) {
    return;
  }

  try {
    process.kill(pid, 0);

    return;
  } catch (error) {
    // Only "no such process" proves the holder is gone.
    if (
      !(error instanceof Error && "code" in error && error.code === "ESRCH")
    ) {
      return;
    }
  }

  await rm(path, { force: true });
}

export type HandshakeSecret = {
  handshakeCode: string | null;
  handshakeExpiresAt: string | null;
};

export type BotChannelConfigFile<TId extends string | number> = {
  allowedUserIds: TId[];
  botToken: string;
  /** config.ini holds `bot_token_ref=managed`: the server keeps the token encrypted. */
  botTokenManaged?: boolean;
  handshakeCode: string | null;
  handshakeExpiresAt: string | null;
  pairedUserIds: TId[];
  profileId: string;
};

/** A stored code is only usable while its own expiry is still in the future. */
export function hasActiveHandshakeCode(
  config: Pick<
    BotChannelConfigFile<string | number>,
    "handshakeCode" | "handshakeExpiresAt"
  > | null,
  now = Date.now()
): boolean {
  return isPairingCodeActive(
    config?.handshakeCode ?? null,
    config?.handshakeExpiresAt ?? null,
    now
  );
}

export type ChannelPairResult =
  | { ok: true; message: string }
  | { ok: false; message: string };

export function isBotChannelUserAuthorized<TId extends string | number>(
  userId: TId,
  config: Pick<BotChannelConfigFile<TId>, "pairedUserIds" | "allowedUserIds">
): boolean {
  return (
    config.pairedUserIds.includes(userId) ||
    config.allowedUserIds.includes(userId)
  );
}

export function resolveHandshakeOnSave<TId extends string | number>(
  existing: Pick<
    BotChannelConfigFile<TId>,
    "handshakeCode" | "handshakeExpiresAt" | "pairedUserIds"
  > | null,
  allowedUserIds: TId[]
): HandshakeSecret {
  const pairedUserIds = existing?.pairedUserIds ?? [];

  const stored: HandshakeSecret = {
    handshakeCode: existing?.handshakeCode ?? null,
    handshakeExpiresAt: existing?.handshakeExpiresAt ?? null,
  };

  if (
    pairedUserIds.length > 0 ||
    allowedUserIds.length > 0 ||
    hasActiveHandshakeCode(existing)
  ) {
    return stored;
  }

  return toHandshakeSecret(createPairingCodeSecret());
}

export type BotTokenSecretRef = { name: string; scope: string };

/** Where a bot token lives in managed secrets once NAKAMA_SECRETS_KEY is set. */
export function botTokenSecretRef(
  platform: "telegram" | "discord",
  scope: ChannelConfigScope
): BotTokenSecretRef {
  if (isChannelOwner(scope)) {
    return { name: `${platform}-bot:${scope.profileId}`, scope: scope.orgId };
  }

  return { name: `${platform}-bot`, scope: scope ?? "global" };
}

const MANAGED_BOT_TOKEN_LINE = "bot_token_ref=managed";

/**
 * Moves one agent's plaintext bot_token into managed secrets and leaves the
 * managed marker in its place. The file stays: it marks the connection.
 */
export async function moveBotTokenToSecrets(
  platform: "telegram" | "discord",
  owner: ChannelOwner
): Promise<void> {
  const secrets = getManagedSecretWriter();

  if (!secrets) {
    return;
  }

  const configDir = getChannelConfigDir(platform, owner);
  const path = join(configDir, "config.ini");

  // A worker pairing a user rewrites this file; hold its lock so that pairing survives.
  await withPairingConfigLock(configDir, async () => {
    const raw = await readTextOrNull(path);
    const token = raw ? parseIni(raw).bot_token?.trim() : "";

    if (!(raw && token)) {
      return;
    }

    const secret = botTokenSecretRef(platform, owner);
    await secrets.migrate(secret.scope, secret.name, token);

    // migrate keeps a row that already exists, so drop the file copy only when they agree.
    if ((await resolveManagedSecret(secret.scope, secret.name)) !== token) {
      throw new Error("A different bot token is already saved for this agent.");
    }

    await writeTextFile(
      path,
      raw.replace(/^\s*bot_token\s*=.*$/m, MANAGED_BOT_TOKEN_LINE)
    );
  });
}

/**
 * Runs at start-up and after a restore. Legacy org-level files are left alone:
 * claiming one moves its token then. One bad entry only skips that entry.
 */
export async function migrateChannelBotTokens(): Promise<void> {
  if (!getManagedSecretWriter()) {
    return;
  }

  for (const platform of ["telegram", "discord"] as const) {
    let owners: ChannelOwner[];

    try {
      owners = await listChannelOwners(platform);
    } catch (error) {
      console.warn(`Could not list ${platform} connections to encrypt`, error);
      continue;
    }

    for (const owner of owners) {
      try {
        await moveBotTokenToSecrets(platform, owner);
      } catch (error) {
        console.warn(
          `The ${platform} bot token of ${owner.orgId}/${owner.profileId} stays in config.ini`,
          error
        );
      }
    }
  }
}

const readBotTokenInProcess = (secret: BotTokenSecretRef) =>
  resolveManagedSecret(secret.scope, secret.name);

let readBotToken = readBotTokenInProcess;

/**
 * Worker side of the bot token: ask the server, which holds the key. Each
 * token is read once, since a token change restarts the worker. Waits with
 * backoff while the server starts or rate limits. Pass null to read in
 * process again.
 */
export function readBotTokensFromServer(
  fetchToken: ((secret: BotTokenSecretRef) => Promise<string | null>) | null,
  wait: (ms: number) => Promise<void> = sleep
): void {
  if (!fetchToken) {
    readBotToken = readBotTokenInProcess;

    return;
  }

  const tokens = new Map<string, string>();

  readBotToken = async (secret) => {
    const key = `${secret.scope}/${secret.name}`;
    const cached = tokens.get(key);

    if (cached) {
      return cached;
    }

    // 0.5s doubling to 10s, ten pauses: about 65s before giving up.
    for (let attempt = 0; ; attempt += 1) {
      try {
        const token = await fetchToken(secret);

        if (token) {
          tokens.set(key, token);
        }

        return token;
      } catch (error) {
        // No answer or 429/503 can heal; any other status will not.
        const status = error instanceof NakamaApiError ? error.status : null;

        if (
          attempt === 10 ||
          (status !== null && status !== 429 && status !== 503)
        ) {
          throw new Error("Could not read the bot token from the server.", {
            cause: error,
          });
        }
      }

      await wait(Math.min(500 * 2 ** attempt, 10_000));
    }
  };
}

export async function loadBotChannelIniConfig<
  TId extends string | number,
>(options: {
  configPath: string;
  defaultProfileId: string;
  parseUserIds: (raw: string) => TId[];
  secret?: BotTokenSecretRef;
}): Promise<BotChannelConfigFile<TId> | null> {
  const raw = await readTextOrNull(options.configPath);

  if (raw === null) {
    return null;
  }

  const values = parseIni(raw);
  const botTokenManaged = values.bot_token_ref?.trim() === "managed";

  const botToken =
    values.bot_token?.trim() ||
    (botTokenManaged && options.secret
      ? ((await readBotToken(options.secret)) ?? "")
      : "");

  const profileId = values.profile_id?.trim() || options.defaultProfileId;
  const handshakeCode = values.handshake_code?.trim() || null;
  const handshakeExpiresAt = values.handshake_expires_at?.trim() || null;
  const pairedRaw = values.paired_user_ids?.trim() ?? "";
  const allowlistRaw = values.allowed_user_ids?.trim() ?? "";

  if (!botToken) {
    return null;
  }

  return {
    allowedUserIds: allowlistRaw ? options.parseUserIds(allowlistRaw) : [],
    botToken,
    botTokenManaged,
    handshakeCode,
    handshakeExpiresAt,
    pairedUserIds: pairedRaw ? options.parseUserIds(pairedRaw) : [],
    profileId,
  };
}

/** The handshake and user-list lines of a channel config file. */
export function pairingConfigLines(config: {
  allowedUserIds: readonly (string | number)[];
  handshakeCode?: string | null;
  handshakeExpiresAt?: string | null;
  pairedUserIds: readonly (string | number)[];
}): string[] {
  return [
    ...(config.handshakeCode
      ? [
          `handshake_code=${config.handshakeCode}`,
          ...(config.handshakeExpiresAt
            ? [`handshake_expires_at=${config.handshakeExpiresAt}`]
            : []),
        ]
      : []),
    ...(config.pairedUserIds.length > 0
      ? [`paired_user_ids=${config.pairedUserIds.join(",")}`]
      : []),
    ...(config.allowedUserIds.length > 0
      ? [`allowed_user_ids=${config.allowedUserIds.join(",")}`]
      : []),
  ];
}

export async function writeBotChannelIniConfig<
  TId extends string | number,
>(options: {
  config: BotChannelConfigFile<TId>;
  configDir: string;
  configPath: string;
  label: string;
  secret?: BotTokenSecretRef;
}): Promise<void> {
  const { config, secret } = options;
  const secrets = secret ? getManagedSecretWriter() : null;
  // A worker has no key: it keeps the marker of a file the server made token-less.
  const managed = Boolean(secrets || (secret && config.botTokenManaged));

  const lines = [
    `# Nakama ${options.label} bridge`,
    managed ? MANAGED_BOT_TOKEN_LINE : `bot_token=${config.botToken}`,
    `profile_id=${config.profileId}`,
    ...pairingConfigLines(config),
    "",
  ];

  await writeTextFile(options.configPath, lines.join("\n"), {
    ensureDir: options.configDir,
  });

  // After the file: a failed write must not pair a new bot with the old file.
  // An unchanged token is not re-encrypted, which would bump the fingerprint.
  if (
    secrets &&
    secret &&
    (await resolveManagedSecret(secret.scope, secret.name)) !== config.botToken
  ) {
    await secrets.save(secret.scope, secret.name, config.botToken);
  }
}

/**
 * One pairing transaction: check the budget, compare in constant time, then
 * consume the code under an exclusive lock. Every rejection returns the same
 * message, so an attacker cannot tell an expired code from a wrong one.
 */
export async function verifyAndPairBotChannelUser<
  TId extends string | number,
  TConfig extends Pick<
    BotChannelConfigFile<TId>,
    "allowedUserIds" | "pairedUserIds" | "handshakeCode" | "handshakeExpiresAt"
  > = BotChannelConfigFile<TId>,
>(options: {
  /** Channel config directory: the pairing lock and attempt budget both key off it. */
  configDir: string;
  handshakeInput: string;
  isAuthorized: (
    userId: TId,
    config: Pick<BotChannelConfigFile<TId>, "pairedUserIds" | "allowedUserIds">
  ) => boolean;
  label: string;
  /** Each sender gets their own guesses; one sender's misses never retire the code. */
  budgetPerSender?: boolean;
  load: () => Promise<TConfig | null>;
  userId: TId;
  write: (config: TConfig) => Promise<void>;
}): Promise<ChannelPairResult> {
  const failure: ChannelPairResult = {
    message: pairingFailureMessage(options.label),
    ok: false,
  };

  try {
    return await withPairingConfigLock(options.configDir, async () => {
      const config = await options.load();

      if (!config) {
        return failure;
      }

      if (options.isAuthorized(options.userId, config)) {
        return { message: "This chat is already linked.", ok: true };
      }

      if (!hasActiveHandshakeCode(config)) {
        return failure;
      }

      const expected = config.handshakeCode;

      if (!expected) {
        return failure;
      }

      const budget = getPairingAttemptBudget(
        options.budgetPerSender
          ? `${options.configDir}:${options.userId}`
          : options.configDir,
        expected
      );

      if (isPairingAttemptBlocked(budget)) {
        return failure;
      }

      if (!pairingCodesMatch(options.handshakeInput, expected)) {
        // Exhausting a shared budget retires the code, so a guessing run
        // cannot keep at the same secret. A per-sender budget only blocks
        // that sender.
        if (recordPairingFailure(budget) && !options.budgetPerSender) {
          await options.write({ ...config, ...SPENT_HANDSHAKE });
        }

        return failure;
      }

      const pairedUserIds = [
        ...new Set([...config.pairedUserIds, options.userId]),
      ];

      await options.write({ ...config, ...SPENT_HANDSHAKE, pairedUserIds });

      return {
        message: "Linked successfully. You can chat with Nakama now.",
        ok: true,
      };
    });
  } catch (error) {
    if (error instanceof ChannelConfigBusyError) {
      return failure;
    }

    throw error;
  }
}

const SPENT_HANDSHAKE: HandshakeSecret = {
  handshakeCode: null,
  handshakeExpiresAt: null,
};

function toHandshakeSecret(secret: PairingCodeSecret): HandshakeSecret {
  return { handshakeCode: secret.code, handshakeExpiresAt: secret.expiresAt };
}

export function channelOwnerFromEnv(
  env: Record<string, string | undefined> = process.env
): ChannelOwner {
  const orgId = env.NAKAMA_CHANNEL_ORG_ID?.trim();
  const profileId = env.NAKAMA_CHANNEL_PROFILE_ID?.trim();

  if (!(orgId && profileId)) {
    throw new Error("Channel workers require an organization and agent scope.");
  }

  const owner = { orgId, profileId };
  getChannelConfigDir("telegram", owner);

  return owner;
}
