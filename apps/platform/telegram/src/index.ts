import { join } from "node:path";
import { NakamaClient } from "@nakama/client";
import {
  installErrorHandlers,
  installErrorTrackingSink,
  log,
} from "@nakama/core";
import { hasActiveStreams } from "@nakama/core/channel-active-stream";
import { readBotTokensFromServer } from "@nakama/core/channel-config-shared";
import { ChannelOrgStore } from "@nakama/core/channel-org";
import { ChannelSessionStore } from "@nakama/core/channel-session-store";
import {
  ensureServerRunning,
  stopSpawnedServer,
} from "@nakama/core/ensure-server";
import { loadLocalAuthToken } from "@nakama/core/local-auth";
import { resolveWebPublicUrl } from "@nakama/core/runtime";
import { getTelegramConfigDir } from "@nakama/core/telegram-config";
import { createTelegramWorkerHeartbeat } from "@nakama/core/telegram-worker";
import { TelegramAuthStore } from "./auth-store";
import { createBot } from "./bot";
import { loadTelegramIdentities, type TelegramBridgeConfig } from "./config";

installErrorHandlers("worker:telegram");

void installErrorTrackingSink();

type StartedIdentity = {
  clearHeartbeat: () => Promise<void>;
  stop: () => Promise<void>;
  writeHeartbeat: () => Promise<void>;
};

let spawnedChild: Bun.Subprocess | null = null;

let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

const started: StartedIdentity[] = [];

registerCleanupHandlers(async () => {
  await stopAll();

  if (hasActiveStreams()) {
    console.warn(
      "Leaving the spawned Nakama server running so in-flight agent turns can finish; the next worker start will reuse it."
    );
  } else {
    stopSpawnedServer(spawnedChild);
  }
});

try {
  const authToken =
    (await loadLocalAuthToken("telegram@nakama.internal")) ?? undefined;

  // The token is encrypted on disk; the server reads it for us.
  const tokenClient = new NakamaClient({ authToken });
  readBotTokensFromServer((secret) =>
    tokenClient.getChannelBotToken(secret.scope, secret.name)
  );

  const identities = await loadTelegramIdentities();

  const { serverUrl, spawnedChild: child } = await ensureServerRunning({
    spawn: false,
  });

  spawnedChild = child;

  const probe = new NakamaClient({
    authToken,
    baseUrl: serverUrl,
    clientOrigin: resolveWebPublicUrl(),
  });

  const health = await probe.health();

  try {
    await probe.listUserOrgs();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      `Nakama API authentication failed: ${message}\n` +
        "Restart the server so it can provision the local client user:\n" +
        "  bun run dev:server"
    );
    process.exit(1);
  }

  if (!health.providerConfigured) {
    console.warn(
      "Server has no provider configured. Chat runs in offline mode until an API key is set."
    );
  }

  const running: Promise<void>[] = [];

  for (const config of identities) {
    const bot = await startIdentity(config, serverUrl, authToken);

    if (bot) {
      running.push(bot.running);
    }
  }

  if (running.length === 0) {
    console.error(
      "Every configured Telegram bot is already claimed by a running bridge."
    );
    process.exit(1);
  }

  log("info", "worker.started", {
    count: running.length,
    worker: "telegram",
  });
  console.log(`Server: ${serverUrl}`);

  heartbeatTimer = setInterval(() => {
    for (const identity of started) {
      void identity.writeHeartbeat();
    }
  }, 15_000);

  await Promise.all(running);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  // Await before exit: void + process.exit can leave a stale heartbeat file.
  await stopAll();
  stopSpawnedServer(spawnedChild);
  process.exit(1);
} finally {
  stopSpawnedServer(spawnedChild);
}

/**
 * Starts one bot for one config scope, or returns null when another process
 * already holds that identity. Telegram drops updates for whichever poller is
 * not last, so a second claim has to be refused rather than raced.
 */
async function startIdentity(
  config: TelegramBridgeConfig,
  serverUrl: string,
  authToken: string | undefined
): Promise<{ running: Promise<void> } | null> {
  const label = config.orgId ? `org ${config.orgId}` : "install-wide config";

  const heartbeat = createTelegramWorkerHeartbeat(
    config.owner ?? config.orgId ?? null
  );

  // Only the lock decides. After a restart the heartbeat pid can belong to
  // another process.
  try {
    await heartbeat.acquire();
  } catch (error) {
    if (!(await heartbeat.isLeaseHeld())) {
      throw error;
    }

    console.error(
      `Another Nakama Telegram bridge already runs the ${label} bot. Skipping it.`
    );

    return null;
  }

  const configDir = getTelegramConfigDir(config.owner ?? config.orgId ?? null);

  const client = new NakamaClient({
    authToken,
    baseUrl: serverUrl,
    clientOrigin: resolveWebPublicUrl(),
    orgId: config.orgId,
    reloadAuthToken: loadLocalAuthToken,
  });

  const sessionStore = new ChannelSessionStore(
    join(configDir, "chat-sessions.json")
  );

  await sessionStore.load();

  const orgStore = new ChannelOrgStore(join(configDir, "org-selection.json"));
  await orgStore.load();

  const authStore = new TelegramAuthStore(config.owner ?? config.orgId ?? null);
  await authStore.reload();

  const { bot, start } = await createBot(config, {
    authStore,
    client,
    orgStore,
    sessionStore,
  });

  const writeHeartbeat = () =>
    heartbeat.write({ pid: process.pid, updatedAt: new Date().toISOString() });

  try {
    await writeHeartbeat();
  } catch (error) {
    await heartbeat.clear();
    throw error;
  }

  const polling = start();

  started.push({
    clearHeartbeat: heartbeat.clear,
    stop: polling.stop,
    writeHeartbeat,
  });

  const authConfig = authStore.getConfig();
  console.log(
    `${label}: profile ${config.profileId} · paired ${authConfig?.pairedUserIds.length ?? 0} · pending handshake ${authConfig?.handshakeCode ? "yes" : "no"}`
  );

  console.log(`Bot @${bot.botInfo.username} is listening for ${label}.`);

  return { running: polling.running };
}

async function stopAll(): Promise<void> {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }

  await Promise.all(
    started.map(async (identity) => {
      try {
        await identity.stop();
      } finally {
        await identity.clearHeartbeat();
      }
    })
  );
}

function registerCleanupHandlers(cleanup: () => void | Promise<void>): void {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, async () => {
      await cleanup();
      process.exit(0);
    });
  }

  // pm2 stops Windows workers with a "shutdown" message instead of a signal.
  if (process.platform === "win32") {
    process.on("message", async (message) => {
      if (message === "shutdown") {
        await cleanup();
        process.exit(0);
      }
    });
  }
}
