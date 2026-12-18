import {
  type ChannelConfigScope,
  type ChannelOwner,
  isChannelOwner,
} from "./channel-config-shared";
import type { TeamsWorkerStatus } from "./contract";
import { getTeamsConfigDir, loadTeamsConfigFile } from "./teams-config";
import { createConnectedWorkerHeartbeat } from "./worker-heartbeat";

export function createTeamsWorkerHeartbeat(owner: ChannelOwner) {
  return createConnectedWorkerHeartbeat(() => getTeamsConfigDir(owner));
}

export async function getTeamsWorkerStatus(
  scope: ChannelConfigScope
): Promise<TeamsWorkerStatus> {
  if (!isChannelOwner(scope)) {
    return {
      configured: false,
      connected: false,
      ok: true,
      paired: false,
      running: false,
    };
  }

  const config = await loadTeamsConfigFile(scope);
  const store = createTeamsWorkerHeartbeat(scope);
  const heartbeat = await store.read();
  const running = await store.isRunning(heartbeat);

  return {
    configured: config !== null,
    connected:
      running && heartbeat?.connected === true && Boolean(config?.inboundPort),
    ok: config === null || running,
    paired: Boolean(
      config?.allowedUserIds.length || config?.pairedUserIds.length
    ),
    running,
  };
}
