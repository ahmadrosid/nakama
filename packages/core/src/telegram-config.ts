import { join } from "node:path";
import { z } from "zod";
import {
  assertChannelPath,
  botTokenSecretRef,
  type ChannelConfigScope,
  type ChannelOwner,
  claimChannelIdentity,
  createPairingCodeSecret,
  getChannelConfigDir,
  hasActiveHandshakeCode,
  isBotChannelUserAuthorized,
  isChannelOwner,
  listChannelOwners,
  loadBotChannelIniConfig,
  maskBotToken,
  releaseChannelClaims,
  resetChannelConversationState,
  resolveHandshakeOnSave,
  verifyAndPairBotChannelUser,
  withPairingConfigLock,
  writeBotChannelIniConfig,
} from "./channel-config-shared";
import { readEnvValue } from "./config";
import {
  pathExists,
  readDirectoryOrEmpty,
  readTextOrNull,
  removeFile,
  writeTextFile,
} from "./fs";
import { getUserConfigDir } from "./user-config";

export {
  hasActiveHandshakeCode,
  isPairingCodeActive,
  looksLikePairingCode,
  maskBotToken,
} from "./channel-config-shared";

export { generatePairingCode } from "./pairing-code";

export const DEFAULT_TELEGRAM_PROFILE_ID = "default";

export interface TelegramConfigFile {
  allowedUserIds: number[];
  botToken: string;
  handshakeCode: string | null;
  handshakeExpiresAt: string | null;
  pairedUserIds: number[];
  profileId: string;
}

export interface TelegramSettingsPublic {
  allowedUserIds: number[];
  botTokenMasked: string | null;
  configured: boolean;
  handshakeCode: string | null;
  pairedUserIds: number[];
  profileId: string;
}

export interface UpdateTelegramSettingsInput {
  allowedUserIds?: string;
  botToken?: string;
  pairedUserIds?: string;
  profileId?: string;
}

/**
 * Config scope. An org id reads that org's own credentials; `null` reads the
 * install-wide config that predates per-org channels and still serves every
 * org that has not saved its own.
 */
export type TelegramConfigScope = ChannelConfigScope;

export function getTelegramConfigDir(orgId: TelegramConfigScope): string {
  return getChannelConfigDir("telegram", orgId);
}

export function getTelegramConfigPath(orgId: TelegramConfigScope): string {
  const path = join(getTelegramConfigDir(orgId), "config.ini");

  if (isChannelOwner(orgId)) {
    assertChannelPath(path);
    assertChannelPath(`${path}.tmp`);
  }

  return path;
}

/** Org ids that have saved their own Telegram credentials. */
export async function listTelegramConfigOrgIds(): Promise<string[]> {
  const orgIds = await readDirectoryOrEmpty(join(getUserConfigDir(), "orgs"));
  const configured: string[] = [];

  for (const orgId of orgIds) {
    if (await pathExists(getTelegramConfigPath(orgId))) {
      configured.push(orgId);
    }
  }

  return configured;
}

export function parseAllowedUserIds(raw: string): number[] {
  const ids = new Set<number>();

  for (const part of raw.split(",")) {
    const trimmed = part.trim();

    if (!trimmed) {
      continue;
    }

    const id = Number(trimmed);

    if (!Number.isInteger(id) || id <= 0) {
      throw new Error(`Invalid Telegram user ID: ${trimmed}`);
    }

    ids.add(id);
  }

  return [...ids];
}

export function isTelegramUserAuthorized(
  userId: number,
  config: Pick<TelegramConfigFile, "pairedUserIds" | "allowedUserIds">
): boolean {
  return isBotChannelUserAuthorized(userId, config);
}

export async function loadTelegramConfigFile(
  orgId: TelegramConfigScope
): Promise<TelegramConfigFile | null> {
  return loadBotChannelIniConfig({
    configPath: getTelegramConfigPath(orgId),
    defaultProfileId: DEFAULT_TELEGRAM_PROFILE_ID,
    parseUserIds: parseAllowedUserIds,
    secret: botTokenSecretRef("telegram", orgId),
  });
}

/**
 * Which config actually serves this org: its own when it has one, otherwise the
 * install-wide config, which is the bot that has been answering its users all
 * along.
 */
export async function resolveTelegramScopeForOrg(
  orgId: TelegramConfigScope
): Promise<TelegramConfigScope> {
  if (isChannelOwner(orgId)) {
    return orgId;
  }

  if (orgId === null) {
    return null;
  }

  return (await pathExists(getTelegramConfigPath(orgId))) ? orgId : null;
}

export function toTelegramSettingsPublic(
  file: TelegramConfigFile | null
): TelegramSettingsPublic {
  if (!file) {
    return {
      allowedUserIds: [],
      botTokenMasked: null,
      configured: false,
      handshakeCode: null,
      pairedUserIds: [],
      profileId: DEFAULT_TELEGRAM_PROFILE_ID,
    };
  }

  return {
    allowedUserIds: file.allowedUserIds,
    botTokenMasked: maskBotToken(file.botToken),
    configured: Boolean(file.botToken.trim()),
    // An expired code is worse than none: the dashboard would offer a secret
    // that no longer works.
    handshakeCode: hasActiveHandshakeCode(file) ? file.handshakeCode : null,
    pairedUserIds: file.pairedUserIds,
    profileId: file.profileId,
  };
}

export async function loadTelegramSettingsPublic(
  orgId: TelegramConfigScope
): Promise<TelegramSettingsPublic> {
  return toTelegramSettingsPublic(await loadTelegramConfigFile(orgId));
}

async function writeTelegramConfigFile(
  orgId: TelegramConfigScope,
  config: TelegramConfigFile
): Promise<void> {
  await writeBotChannelIniConfig({
    config,
    configDir: getTelegramConfigDir(orgId),
    configPath: getTelegramConfigPath(orgId),
    label: "Telegram",
    secret: botTokenSecretRef("telegram", orgId),
  });
}

/** The install-wide config may sit behind a symlink, as it could before the lock. */
function withTelegramConfigLock<T>(
  orgId: TelegramConfigScope,
  run: () => Promise<T>
): Promise<T> {
  return withPairingConfigLock(
    getTelegramConfigDir(orgId),
    run,
    isChannelOwner(orgId)
  );
}

function resolveTelegramBotToken(
  input: UpdateTelegramSettingsInput,
  existing: TelegramConfigFile | null
): string {
  return input.botToken === undefined
    ? (existing?.botToken ?? "")
    : input.botToken.trim();
}

function resolveTelegramProfileId(
  input: UpdateTelegramSettingsInput,
  existing: TelegramConfigFile | null
): string {
  return (
    input.profileId?.trim() ||
    existing?.profileId ||
    DEFAULT_TELEGRAM_PROFILE_ID
  );
}

function resolveAllowedUserIdsInput(
  input: UpdateTelegramSettingsInput,
  existing: TelegramConfigFile | null
): number[] {
  const raw =
    input.allowedUserIds === undefined
      ? (existing?.allowedUserIds.join(",") ?? "")
      : input.allowedUserIds.trim();

  return raw ? parseAllowedUserIds(raw) : [];
}

function buildSavedTelegramConfig(
  input: UpdateTelegramSettingsInput,
  existing: TelegramConfigFile | null
): TelegramConfigFile {
  const botToken = resolveTelegramBotToken(input, existing);

  if (!botToken) {
    throw new Error("Bot token is required.");
  }

  const allowedUserIds = resolveAllowedUserIdsInput(input, existing);

  const pairedUserIds =
    input.pairedUserIds === undefined
      ? (existing?.pairedUserIds ?? [])
      : parseAllowedUserIds(input.pairedUserIds);

  return {
    allowedUserIds,
    botToken,
    ...resolveHandshakeOnSave(existing, allowedUserIds),
    pairedUserIds,
    profileId: resolveTelegramProfileId(input, existing),
  };
}

export async function saveTelegramConfig(
  orgId: TelegramConfigScope,
  input: UpdateTelegramSettingsInput
): Promise<TelegramSettingsPublic> {
  // The scan reads every Telegram config on the install: keep it out of the lock.
  const checked = resolveTelegramBotToken(
    input,
    await loadTelegramConfigFile(orgId)
  );

  if (checked) {
    await assertTelegramTokenUnclaimed(orgId, checked);
  }

  return withTelegramConfigLock(orgId, async () => {
    const existing = await loadTelegramConfigFile(orgId);

    const changed =
      existing &&
      input.botToken !== undefined &&
      existing.botToken !== input.botToken.trim();

    const next = buildSavedTelegramConfig(input, changed ? null : existing);

    if (isChannelOwner(orgId)) {
      next.profileId = orgId.profileId;
    }

    // Another save replaced the token while this one waited.
    if (next.botToken !== checked) {
      await assertTelegramTokenUnclaimed(orgId, next.botToken);
    }

    const rollback = isChannelOwner(orgId)
      ? await claimChannelIdentity(
          "telegram",
          orgId,
          next.botToken.split(":")[0]!
        )
      : async () => {};

    try {
      if (changed && isChannelOwner(orgId)) {
        await resetChannelConversationState("telegram", orgId);
      }

      await writeTelegramConfigFile(orgId, next);
    } catch (error) {
      await rollback();
      throw error;
    }

    if (isChannelOwner(orgId)) {
      await releaseChannelClaims(
        "telegram",
        orgId,
        next.botToken.split(":")[0]!
      );
    }

    return toTelegramSettingsPublic(next);
  });
}

/**
 * Telegram drops updates for whichever poller is not last, so two scopes on one
 * token silently lose messages instead of failing. Reject it at save time.
 */
async function assertTelegramTokenUnclaimed(
  orgId: TelegramConfigScope,
  botToken: string
): Promise<void> {
  const scopes: TelegramConfigScope[] = [
    null,
    ...(await listTelegramConfigOrgIds()),
    ...(await listChannelOwners("telegram")),
  ];

  for (const scope of scopes) {
    if (getTelegramConfigDir(scope) === getTelegramConfigDir(orgId)) {
      continue;
    }

    const config = await loadTelegramConfigFile(scope);

    if (config?.botToken === botToken) {
      throw new Error(
        "This bot token is already in use by another organization. Create a separate bot with @BotFather."
      );
    }
  }
}

export async function regenerateTelegramHandshake(
  orgId: TelegramConfigScope
): Promise<TelegramSettingsPublic> {
  return withTelegramConfigLock(orgId, async () => {
    const existing = await loadTelegramConfigFile(orgId);

    if (!existing?.botToken.trim()) {
      throw new Error("Save a bot token before generating a pairing code.");
    }

    const { code, expiresAt } = createPairingCodeSecret();

    const next: TelegramConfigFile = {
      ...existing,
      handshakeCode: code,
      handshakeExpiresAt: expiresAt,
    };

    await writeTelegramConfigFile(orgId, next);

    return toTelegramSettingsPublic(next);
  });
}

export async function verifyAndPairTelegramUser(
  orgId: TelegramConfigScope,
  handshakeInput: string,
  userId: number
): Promise<{ ok: true; message: string } | { ok: false; message: string }> {
  return verifyAndPairBotChannelUser({
    configDir: getTelegramConfigDir(orgId),
    handshakeInput,
    isAuthorized: isTelegramUserAuthorized,
    label: "Telegram",
    load: () => loadTelegramConfigFile(orgId),
    userId,
    write: (config) => writeTelegramConfigFile(orgId, config),
  });
}

export interface TelegramAccessRequest {
  requestedAt: string;
  userId: number;
  username: string | null;
}

const ACCESS_REQUEST_TTL_MS = 24 * 60 * 60 * 1000;

/** A bot token leaks easily; strangers must not be able to fill the owner's list. */
const MAX_ACCESS_REQUESTS = 20;

const accessRequestsSchema = z.array(
  z.object({
    requestedAt: z.string(),
    userId: z.number().int(),
    username: z.string().nullable(),
  })
);

function getTelegramAccessRequestsPath(orgId: TelegramConfigScope): string {
  const path = join(getTelegramConfigDir(orgId), "access-requests.json");

  if (isChannelOwner(orgId)) {
    assertChannelPath(path);
  }

  return path;
}

async function readTelegramAccessRequests(
  orgId: TelegramConfigScope
): Promise<TelegramAccessRequest[]> {
  const raw = await readTextOrNull(getTelegramAccessRequestsPath(orgId));

  if (!raw) {
    return [];
  }

  let json: unknown;

  try {
    json = JSON.parse(raw);
  } catch {
    return [];
  }

  const parsed = accessRequestsSchema.safeParse(json);

  if (!parsed.success) {
    return [];
  }

  const cutoff = Date.now() - ACCESS_REQUEST_TTL_MS;

  return parsed.data.filter((entry) => Date.parse(entry.requestedAt) > cutoff);
}

async function updateTelegramAccessRequests<T>(
  orgId: TelegramConfigScope,
  change: (requests: TelegramAccessRequest[]) => {
    result: T;
    requests: TelegramAccessRequest[];
  }
): Promise<T> {
  return withPairingConfigLock(getTelegramConfigDir(orgId), async () => {
    const { result, requests } = change(
      await readTelegramAccessRequests(orgId)
    );

    await writeTextFile(
      getTelegramAccessRequestsPath(orgId),
      JSON.stringify(requests),
      { ensureDir: getTelegramConfigDir(orgId) }
    );

    return result;
  });
}

export function listTelegramAccessRequests(
  orgId: TelegramConfigScope
): Promise<TelegramAccessRequest[]> {
  return readTelegramAccessRequests(orgId);
}

/** Returns false when the list is full and the request was dropped. */
export function recordTelegramAccessRequest(
  orgId: TelegramConfigScope,
  request: { userId: number; username?: string | null }
): Promise<boolean> {
  return updateTelegramAccessRequests(orgId, (requests) => {
    if (requests.some((entry) => entry.userId === request.userId)) {
      return { requests, result: true };
    }

    if (requests.length >= MAX_ACCESS_REQUESTS) {
      return { requests, result: false };
    }

    return {
      requests: [
        ...requests,
        {
          requestedAt: new Date().toISOString(),
          userId: request.userId,
          username: request.username?.trim() || null,
        },
      ],
      result: true,
    };
  });
}

export function removeTelegramAccessRequest(
  orgId: TelegramConfigScope,
  userId: number
): Promise<TelegramAccessRequest[]> {
  return updateTelegramAccessRequests(orgId, (requests) => {
    const remaining = requests.filter((entry) => entry.userId !== userId);

    return { requests: remaining, result: remaining };
  });
}

export function resolveTelegramConfigFromSources(options: {
  env?: Record<string, string | undefined>;
  file?: TelegramConfigFile | null;
}): TelegramConfigFile | null {
  const env = options.env ?? process.env;
  const file = options.file ?? null;

  const botToken =
    readEnvValue(env, "TELEGRAM_BOT_TOKEN") || file?.botToken?.trim() || "";

  if (!botToken) {
    return null;
  }

  const envAllowlist = env.TELEGRAM_ALLOWED_USER_IDS?.trim();

  return {
    allowedUserIds: envAllowlist
      ? parseAllowedUserIds(envAllowlist)
      : (file?.allowedUserIds ?? []),
    botToken,
    handshakeCode: file?.handshakeCode ?? null,
    handshakeExpiresAt: file?.handshakeExpiresAt ?? null,
    pairedUserIds: file?.pairedUserIds ?? [],
    profileId:
      env.NAKAMA_TELEGRAM_PROFILE_ID?.trim() ||
      file?.profileId?.trim() ||
      DEFAULT_TELEGRAM_PROFILE_ID,
  };
}

/**
 * The Agent Group a bot answers for instead of its own agent (#2509). Groups
 * are private to the user who made them, so the target keeps that user: the
 * group's turns run as them.
 */
export interface TelegramAgentGroupTarget {
  groupId: string;
  ownerUserId: string;
}

/** The API error code when a bot's Agent Group target is gone or was never set. */
export const TELEGRAM_AGENT_GROUP_GONE = "TELEGRAM_AGENT_GROUP_GONE";

const agentGroupTargetSchema = z.object({
  groupId: z.string().min(1),
  ownerUserId: z.string().min(1),
});

function getTelegramAgentGroupPath(owner: ChannelOwner): string {
  const path = join(getTelegramConfigDir(owner), "agent-group.json");
  assertChannelPath(path);

  return path;
}

export async function loadTelegramAgentGroup(
  owner: ChannelOwner
): Promise<TelegramAgentGroupTarget | null> {
  const raw = await readTextOrNull(getTelegramAgentGroupPath(owner));

  if (!raw) {
    return null;
  }

  try {
    return agentGroupTargetSchema.parse(JSON.parse(raw));
  } catch (error) {
    // The bot then answers as its agent, and the settings show "This agent".
    console.error(
      `Ignored a broken Telegram agent-group.json for ${owner.orgId}/${owner.profileId}`,
      error
    );

    return null;
  }
}

/** `null` points the bot back at its own agent. */
export async function saveTelegramAgentGroup(
  owner: ChannelOwner,
  target: TelegramAgentGroupTarget | null
): Promise<void> {
  const path = getTelegramAgentGroupPath(owner);

  if (!target) {
    if (await pathExists(path)) {
      await removeFile(path);
    }

    return;
  }

  await writeTextFile(path, JSON.stringify(target), {
    ensureDir: getTelegramConfigDir(owner),
  });
}
