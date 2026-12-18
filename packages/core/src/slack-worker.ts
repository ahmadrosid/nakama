import {
  type ChannelConfigScope,
  type ChannelOwner,
  isChannelOwner,
} from "./channel-config-shared";
import type { SlackWorkerStatus } from "./contract";
import { getSlackConfigDir, loadSlackSettingsPublic } from "./slack-config";
import { createConnectedWorkerHeartbeat } from "./worker-heartbeat";

/** One heartbeat per connection: the file lives beside the config it belongs to. */
export function createSlackWorkerHeartbeat(owner: ChannelOwner) {
  return createConnectedWorkerHeartbeat(() => getSlackConfigDir(owner));
}

export async function getSlackWorkerStatus(
  scope: ChannelConfigScope
): Promise<SlackWorkerStatus> {
  if (!isChannelOwner(scope)) {
    return {
      configured: false,
      connected: false,
      ok: true,
      paired: false,
      running: false,
    };
  }

  const settings = await loadSlackSettingsPublic(scope);
  const store = createSlackWorkerHeartbeat(scope);
  const heartbeat = await store.read();
  const running = await store.isRunning(heartbeat);

  return {
    configured: settings.configured,
    connected: running && heartbeat?.connected === true,
    ok: !settings.configured || running,
    // Anyone who can chat counts, so the connection stops asking for pairing.
    paired:
      settings.allowWorkspace ||
      settings.pairedUserIds.length > 0 ||
      settings.allowedUserIds.length > 0,
    running,
  };
}
