import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  truncate,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type {
  ProviderInstance,
  WorkerLogsResponse,
  WorkerProcessInfo,
} from "@nakama/core";
import {
  getUserConfigDir,
  isSecretEnvKey,
  type PlatformWorkerName,
  type PluginWorkerContribution,
  readRuntimeServerUrl,
  readWorkerDesiredState,
  resolvePluginReleaseEntry,
  setWorkerDesiredRunning,
} from "@nakama/core";
import {
  assertChannelPath,
  type ChannelConfigScope,
  ChannelIdentityInUseError,
  type ChannelOwner,
  type ChannelPlatform,
  claimChannelIdentity,
  getChannelConfigDir,
  isChannelOwner,
  listChannelOwners,
  moveBotTokenToSecrets,
  removeChannelConnection,
  removeOrphanedPairingLock,
} from "@nakama/core/channel-config-shared";
import { resolveDiscordApplicationId } from "@nakama/core/discord-config";
import { parseIni, readTextOrNull, writeTextFile } from "@nakama/core/fs";
import { listWhatsAppConfigOrgIds } from "@nakama/core/whatsapp-config";
import {
  readWhatsAppHostChannels,
  writeWhatsAppHostChannels,
} from "@nakama/core/whatsapp-worker";
import { createWorkerHeartbeatStore } from "@nakama/core/worker-heartbeat";
import type { DatabaseAdapter } from "@nakama/db";
import { isString } from "./type-guards";

const WORKER_SCRIPTS = new Map(
  Object.entries({
    automation: "apps/platform/automation/src/index.ts",
    discord: "apps/platform/discord/src/index.ts",
    slack: "apps/platform/slack/src/index.ts",
    teams: "apps/platform/teams/src/index.ts",
    telegram: "apps/platform/telegram/src/index.ts",
    whatsapp: "apps/platform/whatsapp/src/index.ts",
  } satisfies Record<PlatformWorkerName, string>)
);

const WORKER_DIST_SCRIPTS = new Map(
  Object.entries({
    automation: "apps/platform/automation/dist/index.js",
    discord: "apps/platform/discord/dist/index.js",
    slack: "apps/platform/slack/dist/index.js",
    teams: "apps/platform/teams/dist/index.js",
    telegram: "apps/platform/telegram/dist/index.js",
    whatsapp: "apps/platform/whatsapp/dist/index.js",
  } satisfies Partial<Record<PlatformWorkerName, string>>)
);

const VALID_WORKERS = [...WORKER_SCRIPTS.keys()];

/**
 * Runtime state PM2 writes into the environment of a process it runs. Its
 * config keys come from PM2's own schema in `isPm2EnvKey`.
 */
const PM2_RUNTIME_ENV_KEYS = [
  "_km_monitored",
  "axm_actions",
  "axm_dynamic",
  "axm_monitor",
  "axm_options",
  "command",
  "created_at",
  "exit_code",
  "km_link",
  "MODULE_DEBUG",
  "NODE_APP_INSTANCE",
  "node_version",
  "pmx_module",
  "prev_restart_delay",
  "restart_time",
  "status",
  "unique_id",
  "unstable_restart",
  "unstable_restarts",
  "updateEnv",
  "version",
  "versioning",
  "vizion_running",
];

let pm2EnvKeys: Set<string> | null = null;

interface Pm2SchemaRule {
  alias?: string | string[];
}

/**
 * Marks a worker started by this server version. Recovery restarts an online
 * worker without it: an older server gave it PM2 options (2), its code reads the
 * bot token only from config.ini (3), or it has no restart limits (4).
 */
const WORKER_ENV_VERSION = "4";

/**
 * Stops a worker that cannot start, and still gives a slow server time to answer.
 * PM2's default counts only crashes that come within 1 s, but a crash waits up to 3 s
 * for its error report, so the worker would restart forever. PM2 counts crashes for
 * min_uptime * max_restarts after the first start; the backoff must fit in that time.
 */
const WORKER_RESTART_LIMITS = {
  exp_backoff_restart_delay: 1000,
  max_restarts: 12,
  min_uptime: 30_000,
};

function hasCurrentWorkerEnv(process: Pm2ProcessDescription | undefined) {
  return process?.pm2_env?.NAKAMA_WORKER_ENV === WORKER_ENV_VERSION;
}

/** Also true while PM2 waits to restart a crashed worker, which has a null status. */
function isWorkerActive(info: WorkerProcessInfo | null): boolean {
  return Boolean(
    info?.managed && info.status !== "stopped" && info.status !== "errored"
  );
}

/** True for a key that PM2 reads as a process option or writes as state. */
function isPm2EnvKey(key: string): boolean {
  if (key.startsWith("pm_") || key.startsWith("env_")) {
    return true;
  }

  if (!pm2EnvKeys) {
    // SAFETY: pm2 ships its option schema as JSON keyed by option name.
    const schema = createRequire(import.meta.url)(
      "pm2/lib/API/schema.json"
    ) as Record<string, Pm2SchemaRule>;

    pm2EnvKeys = new Set([
      ...PM2_RUNTIME_ENV_KEYS,
      ...Object.entries(schema).flatMap(([name, rule]) => [
        name,
        ...[rule.alias ?? []].flat(),
      ]),
    ]);
  }

  return pm2EnvKeys.has(key);
}

/** One pm2 process runs the WhatsApp number of every agent connection. */
const WHATSAPP_HOST_PROCESS = "whatsapp-host";

function isWhatsAppHostChannel(channel: ChannelOwner, owner: ChannelOwner) {
  return channel.orgId === owner.orgId && channel.profileId === owner.profileId;
}

/**
 * pm2 stops Windows processes with `taskkill /F`, so no signal handler runs.
 * A "shutdown" message lets the worker clean up before pm2 escalates.
 *
 * The worker env is built here: the server env without secrets and without
 * PM2 keys. The PM2 daemon copies every env key onto the worker's own options
 * (name, pm_id, kill_timeout, cron_restart, ...), whether or not PM2 runs the
 * server. pm2's `filter_env` drops every key that contains an entry, so it
 * gets every inherited key and keeps none of them; `env` then carries the
 * exact set. pm2 sets `process.env.PWD` to the worker cwd only after this
 * snapshot, so `PWD` is set here.
 */
function pm2StartOptions(
  env: Record<string, string>,
  cwd: string
): Pick<WorkerStartOptions, "env" | "filter_env" | "shutdown_with_message"> {
  const inherited: Record<string, string> = {};

  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !isSecretEnvKey(key) && !isPm2EnvKey(key)) {
      inherited[key] = value;
    }
  }

  const options: Pick<
    WorkerStartOptions,
    "env" | "filter_env" | "shutdown_with_message"
  > = {
    env: {
      ...inherited,
      ...env,
      NAKAMA_WORKER_ENV: WORKER_ENV_VERSION,
      PWD: cwd,
    },
    filter_env: Object.keys(process.env),
  };

  if (process.platform === "win32") {
    options.shutdown_with_message = true;
  }

  return options;
}

export interface PluginWorkerRegistration {
  configDir?: string;
  dataDir: string;
  orgId: string;
  pluginId: string;
  releaseDir: string;
  version: string;
  workers: PluginWorkerContribution[];
}

type WorkerProcessEnv = {
  NAKAMA_CHANNEL_ORG_ID?: string;
  NAKAMA_CHANNEL_PROFILE_ID?: string;
  NAKAMA_CONFIG_DIR?: string;
  NAKAMA_SERVER_URL?: string;
  NAKAMA_WHATSAPP_CONTEXT_TOKEN?: string;
  NAKAMA_WHATSAPP_HOST?: string;
  NAKAMA_WHATSAPP_ORG_ID?: string;
  NODE_ENV: string;
};

interface WorkerStartOptions {
  args: string[];
  cwd: string;
  env: Record<string, string>;
  error?: string;
  exp_backoff_restart_delay?: number;
  filter_env?: string[];
  max_restarts?: number;
  min_uptime?: number;
  name: string;
  output?: string;
  script?: string;
  shutdown_with_message?: boolean;
}

interface Pm2Client {
  connect(callback: (error: Error | null) => void): void;
  delete(name: string, callback: (error: Error | null) => void): void;
  describe(
    name: string,
    callback: (error: Error | null, processes?: Pm2ProcessDescription[]) => void
  ): void;
  disconnect(): void;
  flush(name: string, callback: (error: Error | null) => void): void;
  list(
    callback: (error: Error | null, processes?: Pm2ProcessDescription[]) => void
  ): void;
  start(
    options: import("pm2").StartOptions,
    callback: (error: Error | null) => void
  ): void;
  stop(name: string, callback: (error: Error | null) => void): void;
}

type WorkerLlmConfig = Pick<ProviderInstance, "apiKey" | "baseUrl" | "type"> & {
  model: string;
};

interface RegisteredPluginWorker {
  contribution: PluginWorkerContribution;
  directory: string;
  registration: PluginWorkerRegistration;
  script: string;
}

/** A daemon launch takes ~2.5s on Windows; this leaves room for a slow host. */
const PM2_CONNECT_TIMEOUT_MS = 30_000;

function promisifyPm2<T>(
  fn: (cb: (err: Error | null, result?: T) => void) => void
): Promise<T> {
  return new Promise((resolve, reject) => {
    fn((err, result) => {
      if (err) {
        reject(err);
      } else {
        // SAFETY: PM2 returns a value when it completes without an error.
        resolve(result as T);
      }
    });
  });
}

export class WorkerManagerService {
  private whatsappContextTokenPromise: Promise<string> | null = null;
  async legacyChannels(orgId: string, includeGlobal: boolean) {
    const pending: { platform: ChannelPlatform; global: boolean }[] = [];

    for (const platform of ["telegram", "discord", "whatsapp"] as const) {
      for (const scope of includeGlobal ? [orgId, null] : [orgId]) {
        if (
          await readTextOrNull(
            join(getChannelConfigDir(platform, scope), "config.ini")
          )
        ) {
          pending.push({ global: scope === null, platform });
        }
      }
    }

    return pending;
  }

  claimLegacyChannel(
    platform: ChannelPlatform,
    scope: string | null,
    owner: ChannelOwner,
    db: DatabaseAdapter
  ) {
    return this.queueChannelChange(() =>
      this.migrateLegacyConnection(platform, scope, owner, db)
    );
  }

  private async migrateLegacyConnection(
    platform: ChannelPlatform,
    scope: string | null,
    owner: ChannelOwner,
    db: DatabaseAdapter
  ) {
    if (
      this.channelOwnerAvailable &&
      !(await this.channelOwnerAvailable(owner))
    ) {
      throw new Error("The connection owner is unavailable");
    }

    const source = getChannelConfigDir(platform, scope);
    const target = getChannelConfigDir(platform, owner);
    assertChannelPath(source);

    for (const entry of await readdir(source, {
      recursive: true,
      withFileTypes: true,
    })) {
      if (entry.isSymbolicLink()) {
        throw new Error("Legacy channel files cannot contain symbolic links");
      }
    }

    if (!(await readTextOrNull(join(source, "config.ini")))) {
      throw new Error("Legacy connection not found");
    }

    if (existsSync(join(target, "config.ini"))) {
      throw new Error("This agent already has a connection");
    }

    await this.withPm2((pm2) =>
      this.deletePluginProcess(pm2, this.processName(platform, scope))
    );
    const heartbeat = createWorkerHeartbeatStore({ getDir: () => source });

    if (await heartbeat.isLeaseHeld()) {
      throw new Error(
        "Stop the manually started legacy worker before claiming its connection"
      );
    }

    const desired = (await readWorkerDesiredState(scope))[platform];
    const sessions = await db.listSessions();

    const allowed = new Set(
      sessions
        .filter(
          (session) =>
            session.orgId === owner.orgId &&
            session.profileId === owner.profileId
        )
        .map((session) => session.id)
    );

    const sessionPath = join(source, "chat-sessions.json");
    const rawSessions = await readTextOrNull(sessionPath);

    if (rawSessions) {
      const records = parseLegacyChatSessions(rawSessions);

      await writeTextFile(
        sessionPath,
        JSON.stringify(
          Object.fromEntries(
            records.filter(
              ([, record]) =>
                allowed.has(record.sessionId) &&
                record.profileId === owner.profileId
            )
          )
        )
      );
    }

    const raw = (await readTextOrNull(join(source, "config.ini")))!;
    const values = parseIni(raw);
    let identity: string | undefined;

    if (platform === "telegram") {
      identity = values.bot_token?.split(":")[0];
    }

    if (platform === "discord") {
      identity =
        (await resolveDiscordApplicationId(values.bot_token ?? "")) ??
        undefined;
    }

    if (platform === "whatsapp") {
      const auth = await readTextOrNull(join(source, "auth", "creds.json"));

      const jid = auth ? readWhatsAppJid(auth) : undefined;

      if (jid) {
        identity = jid.replace(/:\d+@/, "@");
      }
    }

    if (identity) {
      try {
        await claimChannelIdentity(platform, owner, identity);
      } catch (error) {
        if (
          platform !== "whatsapp" ||
          !(error instanceof ChannelIdentityInUseError)
        ) {
          throw error;
        }

        const claimPath = join(
          dirname(getChannelConfigDir("whatsapp", null)),
          "channel-claims",
          "whatsapp",
          createHash("sha256").update(identity).digest("hex")
        );

        assertChannelPath(claimPath);
        const claimedOwner = await readTextOrNull(claimPath);
        const owners = await listChannelOwners("whatsapp");
        let duplicate = false;

        for (const existingOwner of owners) {
          if (
            claimedOwner !==
            JSON.stringify([existingOwner.orgId, existingOwner.profileId])
          ) {
            continue;
          }

          const authPath = join(
            getChannelConfigDir("whatsapp", existingOwner),
            "auth",
            "creds.json"
          );

          assertChannelPath(authPath);
          const auth = await readTextOrNull(authPath);

          const jid = auth ? readWhatsAppJid(auth) : undefined;

          if (
            jid?.replace(/:\d+@/, "@") === identity &&
            (existingOwner.orgId !== owner.orgId ||
              existingOwner.profileId !== owner.profileId)
          ) {
            duplicate = true;
            break;
          }
        }

        if (!duplicate) {
          throw error;
        }

        const backup = `${source}.duplicate-${randomUUID()}`;
        await rename(source, backup);
        await setWorkerDesiredRunning(platform, false, scope);
        console.info(
          `Archived duplicate legacy WhatsApp connection at ${backup}`
        );

        return;
      }
    } else if (platform !== "whatsapp") {
      throw new Error("Legacy bot account could not be validated");
    }

    await writeTextFile(
      join(source, "config.ini"),
      (raw.match(/^profile_id=.*$/m)
        ? raw.replace(/^profile_id=.*$/m, () => `profile_id=${owner.profileId}`)
        : `${raw}\nprofile_id=${owner.profileId}\n`
      ).replace(/^outbound_(port|token)=.*\n?/gm, "")
    );

    for (const entry of [
      "worker-heartbeat.json",
      "worker-qr.txt",
      "worker-lock.sqlite",
      "org-selection.json",
    ]) {
      await rm(join(source, entry), { force: true });
    }

    await mkdir(join(target, ".."), { mode: 0o700, recursive: true });

    if (existsSync(target)) {
      await rm(target, { recursive: true });
    }

    await rename(source, target);

    if (platform === "telegram" || platform === "discord") {
      try {
        await moveBotTokenToSecrets(platform, owner);
      } catch (error) {
        console.warn(
          `The claimed ${platform} bot token stays in config.ini`,
          error
        );
      }
    }

    await setWorkerDesiredRunning(platform, false, scope);
    await setWorkerDesiredRunning(platform, desired, owner);
  }

  async migrateAgentChannels(db: DatabaseAdapter) {
    const migratedTelegramOwners: ChannelOwner[] = [];
    const allOrgs = await db.listOrganizations();
    const orgs = allOrgs.filter((org) => !org.archivedAt);

    // Stop every legacy identity first, even when its owner needs manual repair.
    for (const platform of ["telegram", "discord", "whatsapp"] as const) {
      for (const scope of [null, ...allOrgs.map((org) => org.id)]) {
        await this.withPm2((pm2) =>
          this.deletePluginProcess(pm2, this.processName(platform, scope))
        );
      }
    }

    for (const platform of ["telegram", "discord", "whatsapp"] as const) {
      for (const scope of [null, ...orgs.map((org) => org.id)]) {
        const raw = await readTextOrNull(
          join(getChannelConfigDir(platform, scope), "config.ini")
        );

        if (!raw) {
          continue;
        }

        const profileId = parseIni(raw).profile_id || "default";
        const candidates: ChannelOwner[] = [];

        for (const org of orgs.filter(
          (org) => scope === null || org.id === scope
        )) {
          for (const profile of await db.listProfilesForOrg(org.id)) {
            if (
              profileId === "default"
                ? profile.isDefault && (scope !== null || orgs.length === 1)
                : profile.id === profileId
            ) {
              candidates.push({ orgId: org.id, profileId: profile.id });
            }
          }
        }

        if (candidates.length === 1) {
          try {
            await this.claimLegacyChannel(platform, scope, candidates[0]!, db);

            if (platform === "telegram") {
              migratedTelegramOwners.push(candidates[0]!);
            }
          } catch (error) {
            console.warn(
              `Legacy ${platform} connection needs administrator repair`,
              error
            );
          }
        }
      }
    }

    const telegramOwners = migratedTelegramOwners;

    for (const org of orgs) {
      const owners = telegramOwners.filter((owner) => owner.orgId === org.id);

      if (owners.length !== 1) {
        continue;
      }

      for (const destination of await db.listNotificationDestinationsForOrg(
        org.id
      )) {
        if (
          destination.channel === "telegram" &&
          !destination.config.profileId
        ) {
          await db.upsertNotificationDestination({
            ...destination,
            config: { ...destination.config, profileId: owners[0]!.profileId },
          });
        }
      }
    }
  }

  channelOwnerAvailable?: (owner: ChannelOwner) => Promise<boolean>;
  private readonly disabledOwners = new Set<string>();

  private readonly disabledConnections = new Set<string>();
  private configQueue: Promise<unknown> = Promise.resolve();
  private queueChannelChange<T>(change: () => Promise<T>): Promise<T> {
    const operation = this.configQueue.catch(() => {}).then(change);
    this.configQueue = operation;

    return operation;
  }
  async saveChannelConfig<T>(
    platform: ChannelPlatform,
    owner: ChannelOwner,
    save: () => Promise<T>,
    startAfterSave?: boolean
  ): Promise<T> {
    // ponytail: one configuration queue per server; split by owner if saves become frequent.
    return this.queueChannelChange(async () => {
      if (
        this.disabledOwners.has(JSON.stringify(owner)) ||
        (this.channelOwnerAvailable &&
          !(await this.channelOwnerAvailable(owner)))
      ) {
        throw new Error("The connection owner is unavailable");
      }

      const key = getChannelConfigDir(platform, owner);

      const desired =
        startAfterSave ?? (await readWorkerDesiredState(owner))[platform];

      this.disabledConnections.add(key);
      let stopped = false;

      try {
        await this.stopWorker(platform, owner);
        stopped = true;
        await removeOrphanedPairingLock(key);

        return await save();
      } finally {
        this.disabledConnections.delete(key);

        if (stopped && desired) {
          await this.startWorker(platform, owner);
        }
      }
    });
  }

  async disconnectChannel(platform: ChannelPlatform, owner: ChannelOwner) {
    return this.queueChannelChange(async () => {
      const key = getChannelConfigDir(platform, owner);
      this.disabledConnections.add(key);

      try {
        await this.stopWorker(platform, owner);
        await removeChannelConnection(platform, owner);
      } finally {
        this.disabledConnections.delete(key);
      }
    });
  }

  allowProfileChannels(owner: ChannelOwner) {
    this.disabledOwners.delete(JSON.stringify(owner));
  }

  async disableProfileChannels(owner: ChannelOwner, remove = false) {
    this.disabledOwners.add(JSON.stringify(owner));

    return this.queueChannelChange(async () => {
      for (const platform of [
        "telegram",
        "discord",
        "whatsapp",
        "slack",
        "teams",
      ] as const) {
        if (
          !existsSync(join(getChannelConfigDir(platform, owner), "config.ini"))
        ) {
          continue;
        }

        await this.stopWorker(platform, owner);

        if (remove) {
          await removeChannelConnection(platform, owner);
        }
      }
    });
  }

  private readonly pluginWorkers = new Map<string, RegisteredPluginWorker>();
  private pluginWorkersPaused = false;
  private pm2Queue: Promise<unknown> = Promise.resolve();
  private pm2Module: Pm2Client | null = null;

  constructor(
    private readonly projectRoot: string,
    pm2?: Pm2Client,
    private readonly getWorkerLlm?: (
      providerType?: "openai"
    ) => WorkerLlmConfig | null | undefined
  ) {
    this.pm2Module = pm2 ?? null;
  }

  private async ensurePm2(): Promise<Pm2Client> {
    if (this.pm2Module) {
      return this.pm2Module;
    }

    try {
      const mod = await import("pm2");
      const pm2: Pm2Client = mod.default ?? mod;
      this.pm2Module = pm2;

      return pm2;
    } catch (error) {
      const reason = error instanceof Error ? `: ${error.message}` : "";

      throw new Error(
        `PM2 is not available. Install it with: npm install -g pm2${reason}`,
        { cause: error }
      );
    }
  }

  private async withPm2<T>(action: (pm2: Pm2Client) => Promise<T>): Promise<T> {
    const operation = this.pm2Queue
      .catch(() => {})
      .then(async () => {
        const pm2 = await this.ensurePm2();

        // PM2 waits for its daemon with no deadline. A daemon that dies while
        // it boots would hold server startup, which connects before it listens.
        await new Promise<void>((resolve, reject) => {
          const deadline = setTimeout(() => {
            pm2.disconnect();
            reject(
              new Error(
                `PM2 daemon did not answer within ${PM2_CONNECT_TIMEOUT_MS / 1000}s`
              )
            );
          }, PM2_CONNECT_TIMEOUT_MS);

          pm2.connect((error) => {
            clearTimeout(deadline);

            if (error) {
              reject(error);
            } else {
              resolve();
            }
          });
        });

        try {
          return await action(pm2);
        } finally {
          pm2.disconnect();
        }
      });

    this.pm2Queue = operation;

    return operation;
  }

  async registerPluginWorkers(
    registration: PluginWorkerRegistration,
    start: boolean
  ): Promise<void> {
    for (const contribution of registration.workers) {
      const name =
        "plugin-" +
        createHash("sha256")
          .update(
            JSON.stringify([
              registration.dataDir,
              registration.orgId,
              registration.pluginId,
              contribution.key,
            ])
          )
          .digest("hex")
          .slice(0, 32);

      const script = resolvePluginReleaseEntry(
        registration.releaseDir,
        contribution.entry
      );

      if (!existsSync(script)) {
        throw new Error("Plugin worker entry is missing");
      }

      const directory = join(registration.dataDir, "workers", contribution.key);
      await mkdir(directory, { mode: 0o700, recursive: true });
      this.pluginWorkers.set(name, {
        contribution,
        directory,
        registration,
        script,
      });
      let desired = true;

      try {
        desired = parseWorkerDesiredState(
          await readFile(join(directory, "desired.json"), "utf8")
        );
      } catch (cause) {
        if (getNodeErrorCode(cause) !== "ENOENT") {
          throw cause;
        }
      }

      if (start) {
        await this.startWorker(name);
      } else if (desired) {
        const process = (await this.listAllPm2Processes()).find(
          (item) => item.name === name
        );

        if (
          process?.pm2_env?.status !== "online" ||
          process.pm2_env.NAKAMA_PLUGIN_VERSION !== registration.version ||
          !hasCurrentWorkerEnv(process)
        ) {
          await this.startWorker(name);
        }
      }
    }
  }

  private async deletePluginProcess(pm2: Pm2Client, name: string) {
    const existing = await promisifyPm2<Pm2ProcessDescription[]>((cb) =>
      pm2.describe(name, cb)
    );

    if (existing.length) {
      await promisifyPm2<void>((cb) => pm2.delete(name, (error) => cb(error)));
    }
  }

  async clearPluginWorkers() {
    const registrations = [...this.pluginWorkers.values()].map(
      (worker) => worker.registration
    );

    for (const registration of registrations) {
      await this.unregisterPluginWorkers(
        registration.orgId,
        registration.pluginId
      );
    }
  }

  async removeOrphanPluginWorkers(configDir: string) {
    await this.withPm2(async (pm2) => {
      const processes = await promisifyPm2<Pm2ProcessDescription[]>((cb) =>
        pm2.list(cb)
      );

      for (const process of processes) {
        if (
          process.name?.startsWith("plugin-") &&
          process.pm2_env?.NAKAMA_PLUGIN_WORKER_ROOT === configDir &&
          !this.pluginWorkers.has(process.name)
        ) {
          await this.deletePluginProcess(pm2, process.name);
        }
      }
    });
  }

  async pausePluginWorkers(): Promise<string[]> {
    this.pluginWorkersPaused = true;
    const running: string[] = [];

    if (!this.pluginWorkers.size) {
      return running;
    }

    try {
      await this.withPm2(async (pm2) => {
        const processes = await promisifyPm2<Pm2ProcessDescription[]>((cb) =>
          pm2.list(cb)
        );

        for (const [name] of this.pluginWorkers) {
          const process = processes.find((item) => item.name === name);

          if (process && process.pm2_env?.status !== "stopped") {
            const shouldResume = process.pm2_env?.status !== "errored";
            await promisifyPm2<void>((cb) =>
              pm2.stop(name, (error) => cb(error))
            );

            if (shouldResume) {
              running.push(name);
            }
          }
        }
      });

      return running;
    } catch (error) {
      await this.resumePluginWorkers(running);
      throw error;
    }
  }

  async resumePluginWorkers(names: string[]): Promise<void> {
    this.pluginWorkersPaused = false;

    for (const name of names) {
      if (this.pluginWorkers.has(name)) {
        await this.startWorker(name);
      }
    }
  }

  isPluginWorkerForOrg(name: string, orgId: string): boolean {
    return this.pluginWorkers.get(name)?.registration.orgId === orgId;
  }

  async unregisterPluginWorkers(
    orgId: string,
    pluginId: string
  ): Promise<void> {
    const entries = [...this.pluginWorkers].filter(
      ([, worker]) =>
        worker.registration.orgId === orgId &&
        worker.registration.pluginId === pluginId
    );

    for (const [name, worker] of entries) {
      // Remove admission before awaiting PM2 so a concurrent Start cannot resurrect it.
      this.pluginWorkers.delete(name);

      try {
        await this.withPm2((pm2) => this.deletePluginProcess(pm2, name));
      } catch (error) {
        this.pluginWorkers.set(name, worker);
        throw error;
      }
    }
  }

  async listPluginWorkers(orgId: string) {
    const statuses = await this.getAllWorkerStatuses();

    return [...this.pluginWorkers].flatMap(([name, worker]) =>
      worker.registration.orgId === orgId
        ? [
            {
              label: worker.contribution.name,
              name,
              pluginId: worker.registration.pluginId,
              process: statuses[name]!,
            },
          ]
        : []
    );
  }

  private async writePluginWorkerDesired(
    worker: RegisteredPluginWorker,
    desired: boolean
  ) {
    const path = join(worker.directory, "desired.json");
    await writeFile(path + ".tmp", JSON.stringify(desired), { mode: 0o600 });
    await rename(path + ".tmp", path);
  }

  private async startPluginWorker(
    name: string,
    worker: RegisteredPluginWorker
  ) {
    await this.withPm2(async (pm2) => {
      if (this.pluginWorkersPaused || this.pluginWorkers.get(name) !== worker) {
        throw new Error("Plugin worker is disabled");
      }

      const env = {
        ...this.workerProcessEnv(),
        NAKAMA_ORG_ID: worker.registration.orgId,
        NAKAMA_PLUGIN_DATA_DIR: worker.registration.dataDir,
        NAKAMA_PLUGIN_ID: worker.registration.pluginId,
        NAKAMA_PLUGIN_VERSION: worker.registration.version,
        NAKAMA_PLUGIN_WORKER_ROOT: worker.registration.configDir ?? "",
        NAKAMA_WORKER_DATA_DIR: worker.directory,
      };

      if (
        worker.registration.pluginId === "supermemory" &&
        worker.contribution.key === "server"
      ) {
        const path = join(worker.directory, "auto-provider.json");
        await writeFile(
          path + ".tmp",
          JSON.stringify(this.getWorkerLlm?.("openai") ?? null),
          { mode: 0o600 }
        );
        await rename(path + ".tmp", path);
      }

      if (worker.contribution.useHostLlm) {
        const llm = this.getWorkerLlm?.();

        await writeFile(
          join(worker.directory, "llm.json"),
          JSON.stringify(llm ?? null),
          { mode: 0o600 }
        );
      }

      await this.deletePluginProcess(pm2, name);
      await promisifyPm2<void>((cb) =>
        pm2.start(
          {
            args: ["run", worker.script],
            autorestart: true,
            cwd: worker.registration.dataDir,
            error: join(worker.directory, "stderr.log"),
            exp_backoff_restart_delay: 1000,
            interpreter: "none",
            kill_timeout: 10_000,
            max_restarts: 5,
            min_uptime: 10_000,
            name,
            output: join(worker.directory, "stdout.log"),
            script: process.env.NAKAMA_BUN_BIN ?? process.execPath,
            ...pm2StartOptions(env, worker.registration.dataDir),
          },
          (error) => cb(error)
        )
      );
      await this.writePluginWorkerDesired(worker, true);
    });
  }

  isValidWorker(name: string): boolean {
    return VALID_WORKERS.includes(name) || this.pluginWorkers.has(name);
  }

  private resolveWorkerScript(name: string): string {
    const srcScript = WORKER_SCRIPTS.get(name);

    if (srcScript && existsSync(join(this.projectRoot, srcScript))) {
      return srcScript;
    }

    const distScript = WORKER_DIST_SCRIPTS.get(name);

    if (distScript && existsSync(join(this.projectRoot, distScript))) {
      return distScript;
    }

    return srcScript!;
  }

  private async removeWorkerFromPm2(
    pm2: Pm2Client,
    name: string
  ): Promise<void> {
    await promisifyPm2<void>((cb) =>
      pm2.stop(name, (error) => cb(error))
    ).catch(() => {});
    await promisifyPm2<void>((cb) =>
      pm2.delete(name, (error) => cb(error))
    ).catch(() => {});
  }

  async startWorker(
    name: string,
    orgId: ChannelConfigScope = null
  ): Promise<void> {
    const pluginWorker = this.pluginWorkers.get(name);

    if (pluginWorker) {
      return this.startPluginWorker(name, pluginWorker);
    }

    if (!this.isValidWorker(name)) {
      throw new Error(`Unknown worker: ${name}`);
    }

    if (
      name === "whatsapp" &&
      orgId === null &&
      (await listWhatsAppConfigOrgIds()).length > 0
    ) {
      throw new Error(
        "WhatsApp workers must be started with an organization scope."
      );
    }

    const scope = isChannelOwner(orgId) || name === "whatsapp" ? orgId : null;
    const processName = this.processName(name, scope);

    await this.withPm2(async (pm2) => {
      if (isChannelOwner(scope)) {
        if (
          this.disabledConnections.has(
            getChannelConfigDir(readChannelPlatform(name), scope)
          ) ||
          this.disabledOwners.has(JSON.stringify(scope)) ||
          (this.channelOwnerAvailable &&
            !(await this.channelOwnerAvailable(scope)))
        ) {
          throw new Error("The connection owner is unavailable.");
        }

        if (
          !existsSync(
            join(
              getChannelConfigDir(readChannelPlatform(name), scope),
              "config.ini"
            )
          )
        ) {
          throw new Error(
            "Configure this agent connection before starting its worker."
          );
        }
      }

      await setWorkerDesiredRunning(getPlatformWorkerName(name), true, scope);
      const script = this.resolveWorkerScript(name);

      const whatsappContextToken =
        name === "whatsapp" ? await this.getWhatsAppContextToken() : null;

      if (isChannelOwner(scope)) {
        await this.deletePluginProcess(pm2, processName);
      } else {
        await this.removeWorkerFromPm2(pm2, processName);
      }

      if (name === "whatsapp" && isChannelOwner(scope)) {
        // A start restarts the channel, so the host must see it leave first.
        await this.stopWhatsAppHostChannel(pm2, scope);
        await writeWhatsAppHostChannels([
          ...(await readWhatsAppHostChannels()),
          scope,
        ]);
        await this.ensureWhatsAppHost(pm2, script, whatsappContextToken);

        return;
      }

      const env = this.workerProcessEnv();

      if (isChannelOwner(scope)) {
        env.NAKAMA_CHANNEL_ORG_ID = scope.orgId;
        env.NAKAMA_CHANNEL_PROFILE_ID = scope.profileId;
      }

      if (whatsappContextToken) {
        env.NAKAMA_WHATSAPP_CONTEXT_TOKEN = whatsappContextToken;
        env.NAKAMA_WHATSAPP_ORG_ID = isChannelOwner(scope)
          ? scope.orgId
          : (scope ?? "");
      }

      const startOptions: WorkerStartOptions = {
        args: ["run", script],
        cwd: this.projectRoot,
        name: processName,
        script: "bun",
        ...WORKER_RESTART_LIMITS,
        ...pm2StartOptions(env, this.projectRoot),
      };

      if (isChannelOwner(scope)) {
        const directory = getChannelConfigDir(readChannelPlatform(name), scope);
        startOptions.error = join(directory, "stderr.log");
        startOptions.output = join(directory, "stdout.log");
      }

      await promisifyPm2<void>((cb) =>
        pm2.start(startOptions, (error) => cb(error))
      );
    });
  }

  private async ensureWhatsAppHost(
    pm2: Pm2Client,
    script: string,
    whatsappContextToken: string | null
  ): Promise<void> {
    const [host] = await promisifyPm2<Pm2ProcessDescription[]>((cb) =>
      pm2.describe(WHATSAPP_HOST_PROCESS, cb)
    );

    if (host?.pm2_env?.status === "online" && hasCurrentWorkerEnv(host)) {
      return;
    }

    await this.deletePluginProcess(pm2, WHATSAPP_HOST_PROCESS);
    const env = this.workerProcessEnv();
    env.NAKAMA_WHATSAPP_HOST = "1";

    if (whatsappContextToken) {
      env.NAKAMA_WHATSAPP_CONTEXT_TOKEN = whatsappContextToken;
    }

    await promisifyPm2<void>((cb) =>
      pm2.start(
        {
          args: ["run", script],
          cwd: this.projectRoot,
          name: WHATSAPP_HOST_PROCESS,
          script: "bun",
          ...WORKER_RESTART_LIMITS,
          ...pm2StartOptions(env, this.projectRoot),
        },
        (error) => cb(error)
      )
    );
  }

  /** Removes the channel from the host and waits until its socket is closed. */
  private async stopWhatsAppHostChannel(
    pm2: Pm2Client,
    owner: ChannelOwner
  ): Promise<void> {
    const channels = await readWhatsAppHostChannels();

    const remaining = channels.filter(
      (channel) => !isWhatsAppHostChannel(channel, owner)
    );

    if (remaining.length === channels.length) {
      return;
    }

    await writeWhatsAppHostChannels(remaining);

    if (!remaining.length) {
      // Deleting the host stops its last channel before pm2 returns.
      await this.deletePluginProcess(pm2, WHATSAPP_HOST_PROCESS);

      return;
    }

    const [host] = await promisifyPm2<Pm2ProcessDescription[]>((cb) =>
      pm2.describe(WHATSAPP_HOST_PROCESS, cb)
    );

    if (!(host?.pid && host.pm2_env?.status === "online")) {
      return;
    }

    const heartbeat = createWorkerHeartbeatStore({
      getDir: () => getChannelConfigDir("whatsapp", owner),
    });

    const deadline = Date.now() + 20_000;

    while ((await heartbeat.read())?.pid === host.pid) {
      if (Date.now() > deadline) {
        throw new Error("The WhatsApp connection did not stop in time.");
      }

      await Bun.sleep(200);
    }
  }

  private async whatsappHostInfo(
    list: Pm2ProcessDescription[],
    owner: ChannelOwner
  ): Promise<WorkerProcessInfo> {
    const listed = (await readWhatsAppHostChannels()).some((channel) =>
      isWhatsAppHostChannel(channel, owner)
    );

    return this.pm2ProcessToInfo(
      listed ? list.find((p) => p.name === WHATSAPP_HOST_PROCESS) : undefined
    );
  }

  async getWhatsAppContextToken(): Promise<string> {
    this.whatsappContextTokenPromise ??= this.loadWhatsAppContextToken();

    return this.whatsappContextTokenPromise;
  }

  async verifyWhatsAppContextToken(token: string | null): Promise<boolean> {
    if (!token) {
      return false;
    }

    const supplied = Buffer.from(token);
    const expected = Buffer.from(await this.getWhatsAppContextToken());

    return (
      supplied.length === expected.length && timingSafeEqual(supplied, expected)
    );
  }

  private async loadWhatsAppContextToken(): Promise<string> {
    const path = join(getUserConfigDir(), "whatsapp-context-token");
    await mkdir(getUserConfigDir(), { mode: 0o700, recursive: true });

    try {
      const token = (await readFile(path, "utf8")).trim();

      if (!/^[a-f0-9]{64}$/.test(token)) {
        throw new Error("WhatsApp worker context token is invalid.");
      }

      await chmod(path, 0o600);

      return token;
    } catch (cause) {
      if (getNodeErrorCode(cause) !== "ENOENT") {
        throw cause;
      }
    }

    const token = randomBytes(32).toString("hex");

    try {
      await writeFile(path, token, { flag: "wx", mode: 0o600 });

      return token;
    } catch (cause) {
      if (getNodeErrorCode(cause) !== "EEXIST") {
        throw cause;
      }

      const existing = (await readFile(path, "utf8")).trim();

      if (!/^[a-f0-9]{64}$/.test(existing)) {
        throw new Error("WhatsApp worker context token is invalid.", { cause });
      }

      await chmod(path, 0o600);

      return existing;
    }
  }

  async stopWorker(
    name: string,
    orgId: ChannelConfigScope = null,
    preserveDesired = false
  ): Promise<void> {
    if (!this.isValidWorker(name)) {
      throw new Error(`Unknown worker: ${name}`);
    }

    const pluginWorker = this.pluginWorkers.get(name);
    await this.withPm2(async (pm2) => {
      if (
        pluginWorker &&
        (this.pluginWorkersPaused ||
          this.pluginWorkers.get(name) !== pluginWorker)
      ) {
        throw new Error("Plugin worker is disabled");
      }

      const processName = this.processName(name, orgId);

      if (isChannelOwner(orgId)) {
        const existing = await promisifyPm2<Pm2ProcessDescription[]>((cb) =>
          pm2.describe(processName, cb)
        );

        if (existing.length) {
          await promisifyPm2<void>((cb) =>
            pm2.delete(processName, (error) => cb(error))
          );
        }

        if (name === "whatsapp") {
          await this.stopWhatsAppHostChannel(pm2, orgId);
        }
      } else {
        await promisifyPm2<void>((cb) =>
          pm2.stop(processName, (error) => cb(error))
        );
      }

      if (pluginWorker && !preserveDesired) {
        await this.writePluginWorkerDesired(pluginWorker, false);
      }

      if (!pluginWorker) {
        if (isChannelOwner(orgId)) {
          const heartbeat = createWorkerHeartbeatStore({
            getDir: () => getChannelConfigDir(readChannelPlatform(name), orgId),
          });

          if (await heartbeat.isLeaseHeld()) {
            throw new Error("Stop the manually started agent worker first");
          }
        }

        if (!preserveDesired) {
          await setWorkerDesiredRunning(
            getPlatformWorkerName(name),
            false,
            isChannelOwner(orgId) || name === "whatsapp" ? orgId : null
          );
        }
      }
    });
  }

  async pauseDataWorkers(): Promise<void> {
    for (const platform of [
      "telegram",
      "discord",
      "whatsapp",
      "slack",
      "teams",
    ] as const) {
      for (const owner of await listChannelOwners(platform)) {
        if (isWorkerActive(await this.getWorkerStatus(platform, owner))) {
          await this.stopWorker(platform, owner, true);
        }
      }
    }

    if (isWorkerActive(await this.getWorkerStatus("automation"))) {
      await this.stopWorker("automation", null, true);
    }
  }

  async recoverDesiredWorkers(): Promise<void> {
    for (const platform of [
      "telegram",
      "discord",
      "whatsapp",
      "slack",
      "teams",
    ] as const) {
      for (const owner of await listChannelOwners(platform)) {
        if (platform === "whatsapp") {
          // Numbers moved into the shared host; a per-number process would hold the same login.
          await this.withPm2((pm2) =>
            this.deletePluginProcess(pm2, this.processName(platform, owner))
          );
        }

        if (!(await readWorkerDesiredState(owner))[platform]) {
          continue;
        }

        const online =
          (await this.getWorkerStatus(platform, owner))?.status === "online";

        if (
          online &&
          hasCurrentWorkerEnv(
            await this.findPm2Process(
              platform === "whatsapp"
                ? WHATSAPP_HOST_PROCESS
                : this.processName(platform, owner)
            )
          )
        ) {
          continue;
        }

        // A pid in an old heartbeat may now belong to another process.
        if (
          !online &&
          (await createWorkerHeartbeatStore({
            getDir: () => getChannelConfigDir(platform, owner),
          }).isLeaseHeld())
        ) {
          continue;
        }

        try {
          await this.startWorker(platform, owner);
        } catch (error) {
          console.warn("Could not recover agent channel worker", error);
        }
      }
    }

    const desired = await readWorkerDesiredState();
    const statuses = await this.getAllWorkerStatuses();

    for (const name of ["automation"]) {
      if (!desired[getPlatformWorkerName(name)]) {
        continue;
      }

      if (
        statuses[name]?.status === "online" &&
        hasCurrentWorkerEnv(await this.findPm2Process(name))
      ) {
        continue;
      }

      try {
        await this.startWorker(name);
        console.log(`Recovered ${name} worker`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(`Could not recover ${name} worker: ${message}`);
      }
    }
  }

  async restartWorker(
    name: string,
    orgId: ChannelConfigScope = null
  ): Promise<void> {
    if (!this.isValidWorker(name)) {
      throw new Error(`Unknown worker: ${name}`);
    }

    await this.startWorker(name, orgId);
  }

  private processName(name: string, orgId: ChannelConfigScope): string {
    if (
      isChannelOwner(orgId) &&
      name !== "automation" &&
      !name.startsWith("plugin-")
    ) {
      return `${name}-${createHash("sha256")
        .update(getChannelConfigDir(readChannelPlatform(name), orgId))
        .digest("hex")
        .slice(0, 24)}`;
    }

    return name === "whatsapp" && isString(orgId)
      ? "whatsapp-" +
          createHash("sha256").update(orgId).digest("hex").slice(0, 24)
      : name;
  }

  private pm2ProcessToInfo(
    match: Pm2ProcessDescription | undefined
  ): WorkerProcessInfo {
    if (!match) {
      return {
        cpuPercent: null,
        managed: true,
        memoryMb: null,
        status: "stopped",
        uptimeSeconds: null,
      };
    }

    // PM2's backoff writes "waiting restart" over "errored" when it gives up. Only
    // then is created_at null.
    const gaveUp =
      match.pm2_env?.status === "waiting restart" &&
      match.pm2_env.created_at === null;

    const status = gaveUp ? "errored" : (match.pm2_env?.status ?? null);

    const mappedStatus: WorkerProcessInfo["status"] =
      status === "online" || status === "stopped" || status === "errored"
        ? status
        : null;

    return {
      cpuPercent: match.monit?.cpu ?? null,
      managed: true,
      memoryMb:
        match.monit?.memory === undefined
          ? null
          : Math.round((match.monit.memory / 1024 / 1024) * 100) / 100,
      status: mappedStatus,
      uptimeSeconds: match.pm2_env?.pm_uptime
        ? Math.round((Date.now() - match.pm2_env.pm_uptime) / 1000)
        : null,
    };
  }

  private pm2UnavailableInfo(message: string): WorkerProcessInfo {
    console.warn(`PM2 unavailable: ${message}`);

    return {
      cpuPercent: null,
      error: message,
      managed: false,
      memoryMb: null,
      status: null,
      uptimeSeconds: null,
    };
  }

  async getWorkerStatus(
    name: string,
    orgId: ChannelConfigScope = null
  ): Promise<WorkerProcessInfo | null> {
    if (!this.isValidWorker(name)) {
      return null;
    }

    try {
      const list = await this.listAllPm2Processes();

      if (name === "whatsapp" && isChannelOwner(orgId)) {
        return await this.whatsappHostInfo(list, orgId);
      }

      const match = list.find((p) => p.name === this.processName(name, orgId));

      return this.pm2ProcessToInfo(match);
    } catch (error) {
      return this.pm2UnavailableInfo(describeError(error));
    }
  }

  async getAllWorkerStatuses(
    orgId: ChannelConfigScope = null
  ): Promise<Record<string, WorkerProcessInfo>> {
    try {
      const list = await this.listAllPm2Processes();

      const whatsapp = isChannelOwner(orgId)
        ? await this.whatsappHostInfo(list, orgId)
        : null;

      return Object.fromEntries(
        [...VALID_WORKERS, ...this.pluginWorkers.keys()].map((name) => {
          if (name === "whatsapp" && whatsapp) {
            return [name, whatsapp];
          }

          const match = list.find(
            (p) => p.name === this.processName(name, orgId)
          );

          return [name, this.pm2ProcessToInfo(match)];
        })
      );
    } catch (error) {
      return Object.fromEntries(
        [...VALID_WORKERS, ...this.pluginWorkers.keys()].map((name) => [
          name,
          this.pm2UnavailableInfo(describeError(error)),
        ])
      );
    }
  }

  async getWorkerLogs(
    name: string,
    lines: number,
    orgId: ChannelConfigScope = null
  ): Promise<WorkerLogsResponse> {
    if (!this.isValidWorker(name)) {
      throw new Error(`Unknown worker: ${name}`);
    }

    if (isChannelOwner(orgId)) {
      const dir = getChannelConfigDir(readChannelPlatform(name), orgId);
      const outPath = join(dir, "stdout.log");
      const errPath = join(dir, "stderr.log");
      assertChannelPath(outPath);
      assertChannelPath(errPath);

      const [stdout, stderr] = await Promise.all([
        readLastLines(outPath, lines),
        readLastLines(errPath, lines),
      ]);

      return { stderr, stdout };
    }

    return this.withPm2(async (pm2) => {
      const descriptions = await promisifyPm2<Pm2ProcessDescription[]>((cb) =>
        pm2.describe(this.processName(name, orgId), cb)
      );

      const desc = descriptions[0];
      const outPathValue = desc?.pm2_env?.pm_out_log_path;
      const errPathValue = desc?.pm2_env?.pm_err_log_path;
      const outPath = isString(outPathValue) ? outPathValue : undefined;
      const errPath = isString(errPathValue) ? errPathValue : undefined;

      const [stdout, stderr] = await Promise.all([
        outPath ? readLastLines(outPath, lines) : "",
        errPath ? readLastLines(errPath, lines) : "",
      ]);

      return { stderr, stdout };
    });
  }

  async clearWorkerLogs(
    name: string,
    orgId: ChannelConfigScope = null
  ): Promise<void> {
    if (!this.isValidWorker(name)) {
      throw new Error(`Unknown worker: ${name}`);
    }

    if (isChannelOwner(orgId)) {
      for (const file of ["stdout.log", "stderr.log"]) {
        const path = join(
          getChannelConfigDir(readChannelPlatform(name), orgId),
          file
        );

        assertChannelPath(path);

        try {
          await truncate(path, 0);
        } catch (cause) {
          if (getNodeErrorCode(cause) !== "ENOENT") {
            throw cause;
          }
        }
      }

      return;
    }

    await this.withPm2(async (pm2) => {
      await promisifyPm2<void>((cb) =>
        pm2.flush(this.processName(name, orgId), (error) => cb(error))
      );
    });
  }

  private async findPm2Process(
    name: string
  ): Promise<Pm2ProcessDescription | undefined> {
    return (await this.listAllPm2Processes()).find(
      (item) => item.name === name
    );
  }

  private async listAllPm2Processes(): Promise<Pm2ProcessDescription[]> {
    return this.withPm2(async (pm2) =>
      promisifyPm2<Pm2ProcessDescription[]>((cb) => pm2.list(cb))
    );
  }

  private workerProcessEnv() {
    const env: WorkerProcessEnv = {
      NODE_ENV: process.env.NODE_ENV ?? "development",
    };

    const serverUrl =
      process.env.NAKAMA_SERVER_URL?.trim() || readRuntimeServerUrl() || "";

    if (serverUrl) {
      env.NAKAMA_SERVER_URL = serverUrl;
    }

    const configDir = process.env.NAKAMA_CONFIG_DIR?.trim();

    if (configDir) {
      env.NAKAMA_CONFIG_DIR = configDir;
    }

    return env;
  }
}

async function readLastLines(path: string, lineCount: number): Promise<string> {
  try {
    const content = await readFile(path, "utf8");
    const trimmed = content.endsWith("\n") ? content.slice(0, -1) : content;
    const allLines = trimmed.split("\n");
    const lastLines = allLines.slice(-lineCount);

    return lastLines.join("\n");
  } catch {
    return "";
  }
}

interface Pm2ProcessDescription {
  monit?: { cpu?: number; memory?: number };
  name?: string;
  pid?: number;
  pm_id?: number;
  pm2_env?: {
    created_at?: number | null;
    status?: string;
    pm_uptime?: number;
    pm_out_log_path?: string;
    pm_err_log_path?: string;
    NAKAMA_PLUGIN_VERSION?: string;
    NAKAMA_PLUGIN_WORKER_ROOT?: string;
    NAKAMA_WORKER_ENV?: string;
  };
}

function parseLegacyChatSessions(
  input: string
): Array<[string, { profileId: string; sessionId: string }]> {
  const parsed: unknown = JSON.parse(input);

  if (!(parsed instanceof Object) || Array.isArray(parsed)) {
    throw new Error("Legacy channel sessions are invalid.");
  }

  return Object.entries(parsed).map(([id, value]) => {
    if (!(value instanceof Object) || Array.isArray(value)) {
      throw new Error("Legacy channel session is invalid.");
    }

    const record = new Map(Object.entries(value));
    const sessionId = record.get("sessionId");
    const profileId = record.get("profileId");

    if (!(isString(sessionId) && isString(profileId))) {
      throw new Error("Legacy channel session is invalid.");
    }

    return [id, { profileId, sessionId }];
  });
}

function readWhatsAppJid(input: string): string | undefined {
  const parsed: unknown = JSON.parse(input);

  if (!(parsed instanceof Object) || Array.isArray(parsed)) {
    return;
  }

  const me = new Map(Object.entries(parsed)).get("me");

  if (!(me instanceof Object) || Array.isArray(me)) {
    return;
  }

  const id = new Map(Object.entries(me)).get("id");

  return isString(id) ? id : undefined;
}

function parseWorkerDesiredState(input: string): boolean {
  const parsed: unknown = JSON.parse(input);

  if (parsed !== true && parsed !== false) {
    throw new Error("Invalid worker desired state");
  }

  return parsed;
}

function getPlatformWorkerName(name: string): PlatformWorkerName {
  if (
    name === "automation" ||
    name === "discord" ||
    name === "slack" ||
    name === "teams" ||
    name === "telegram" ||
    name === "whatsapp"
  ) {
    return name;
  }

  throw new Error(`Unknown worker: ${name}`);
}

function describeError(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function readChannelPlatform(name: string): ChannelPlatform {
  if (
    name === "discord" ||
    name === "slack" ||
    name === "teams" ||
    name === "telegram" ||
    name === "whatsapp"
  ) {
    return name;
  }

  throw new Error(`Unknown channel worker: ${name}`);
}

function getNodeErrorCode(cause: unknown): string | undefined {
  if (!(cause instanceof Object && "code" in cause)) {
    return;
  }

  return isString(cause.code) ? cause.code : undefined;
}
