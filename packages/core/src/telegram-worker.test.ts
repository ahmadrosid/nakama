import { describe, expect, test } from "bun:test";
import {
  createTelegramWorkerHeartbeat,
  resolveTelegramWorkerStatus,
} from "./telegram-worker";
import { withTempHomedir } from "./testing/channel-config-fixtures";

describe("resolveTelegramWorkerStatus", () => {
  test("is ok when telegram is not configured", () => {
    expect(
      resolveTelegramWorkerStatus(
        {
          allowedUserIds: [],
          botTokenMasked: null,
          configured: false,
          handshakeCode: null,
          pairedUserIds: [],
          profileId: "default",
        },
        false
      )
    ).toEqual({
      configured: false,
      ok: true,
      paired: false,
      running: false,
    });
  });
});

describe("createTelegramWorkerHeartbeat", () => {
  test("claims each identity separately", async () => {
    await withTempHomedir("nakama-telegram-hb-", async () => {
      const legacy = createTelegramWorkerHeartbeat(null);
      const orgA = createTelegramWorkerHeartbeat("org_a");

      await legacy.acquire();
      await legacy.write({
        pid: process.pid,
        updatedAt: new Date().toISOString(),
      });

      expect(await legacy.isRunning()).toBe(true);
      expect(await orgA.isRunning()).toBe(false);
      await legacy.clear();
    });
  });
});
