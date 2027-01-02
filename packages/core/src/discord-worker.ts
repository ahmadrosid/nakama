import type { ChannelConfigScope } from "./channel-config-shared";
import type { DiscordWorkerStatus } from "./contract";
import {
  type DiscordSettingsPublic,
  getDiscordConfigDir,
  loadDiscordSettingsPublic,
} from "./discord-config";
import {
  createWorkerHeartbeatStore,
  type WorkerHeartbeatBase,
} from "./worker-heartbeat";

export interface DiscordWorkerHeartbeat extends WorkerHeartbeatBase {
  connected?: boolean;
}

export function createDiscordWorkerHeartbeat(scope: ChannelConfigScope = null) {
  return createWorkerHeartbeatStore<DiscordWorkerHeartbeat>({
    getDir: () => getDiscordConfigDir(scope),
    parse: (value, base) => ({
      connected: value.connected === true,
      ...base,
    }),
  });
}

export function resolveDiscordWorkerStatus(
  settings: DiscordSettingsPublic,
  running: boolean,
  connected = false
): DiscordWorkerStatus {
  const configured = settings.configured;
  const paired = settings.pairedUserIds.length > 0;
  const ok = !configured || running;

  return { configured, connected, ok, paired, running };
}

export async function getDiscordWorkerStatus(
  scope: ChannelConfigScope = null
): Promise<DiscordWorkerStatus> {
  const settings = await loadDiscordSettingsPublic(scope);
  const store = createDiscordWorkerHeartbeat(scope);
  const heartbeat = await store.read();
  const running = await store.isRunning(heartbeat);

  return resolveDiscordWorkerStatus(
    settings,
    running,
    heartbeat?.connected === true
  );
}
