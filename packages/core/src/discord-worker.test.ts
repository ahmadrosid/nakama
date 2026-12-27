import { describe, expect, test } from "bun:test";
import {
  parseDiscordWorkerHeartbeat,
  resolveDiscordWorkerStatus,
} from "./discord-worker";

describe("resolveDiscordWorkerStatus", () => {
  test("is ok when discord is not configured", () => {
    expect(
      resolveDiscordWorkerStatus(
        {
          allowedUserIds: [],
          botTokenMasked: null,
          configured: false,
          handshakeCode: null,
          inviteUrl: null,
          pairedUserIds: [],
          profileId: "default",
        },
        false
      )
    ).toEqual({
      configured: false,
      connected: false,
      ok: true,
      paired: false,
      running: false,
    });
  });
});

describe("parseDiscordWorkerHeartbeat", () => {
  test("parses valid JSON with connected flag", () => {
    expect(
      parseDiscordWorkerHeartbeat(
        JSON.stringify({
          connected: true,
          pid: 12,
          updatedAt: "2026-01-01T00:00:00.000Z",
        })
      )
    ).toEqual({
      connected: true,
      pid: 12,
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
  });

  test("returns null for invalid payloads", () => {
    expect(parseDiscordWorkerHeartbeat("not json")).toBeNull();
    expect(parseDiscordWorkerHeartbeat("{}")).toBeNull();
  });
});
