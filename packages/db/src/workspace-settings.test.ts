import { describe, expect, test } from "bun:test";
import { createSqliteDatabase } from "./adapters/sqlite";
import { mergeWorkspaceSettings } from "./workspace-settings";

describe("workspace settings merge", () => {
  test("merge can clear nullable fields to null", () => {
    const merged = mergeWorkspaceSettings(
      {
        auditRetentionDays: 365,
        automationWorkerPollIntervalMs: 5 * 60 * 1000,
        id: "default",
        imageModel: "openai::gpt-image-2",
        transcriptionModel: "whisper",
        updatedAt: "2026-01-01T00:00:00.000Z",
        videoModel: null,
        visionModel: "vision",
      },
      {
        imageModel: null,
        transcriptionModel: null,
        visionModel: null,
      }
    );

    expect(merged.imageModel).toBeNull();
    expect(merged.transcriptionModel).toBeNull();
    expect(merged.visionModel).toBeNull();
  });

  test("persists the audit retention days in SQLite", async () => {
    const database = await createSqliteDatabase(":memory:");

    try {
      const initial = await database.adapter.getWorkspaceSettings();
      await database.adapter.upsertWorkspaceSettings(
        mergeWorkspaceSettings(initial, {
          auditRetentionDays: 30,
        })
      );
      expect(
        (await database.adapter.getWorkspaceSettings())?.auditRetentionDays
      ).toBe(30);
    } finally {
      database.close();
    }
  });

  test("persists the automation polling interval in SQLite", async () => {
    const database = await createSqliteDatabase(":memory:");

    try {
      const initial = await database.adapter.getWorkspaceSettings();
      await database.adapter.upsertWorkspaceSettings(
        mergeWorkspaceSettings(initial, {
          automationWorkerPollIntervalMs: 10 * 60 * 1000,
        })
      );
      expect(
        (await database.adapter.getWorkspaceSettings())
          ?.automationWorkerPollIntervalMs
      ).toBe(10 * 60 * 1000);
    } finally {
      database.close();
    }
  });

  test("defaults the automation polling interval for legacy direct writes", async () => {
    const database = await createSqliteDatabase(":memory:");

    try {
      // SAFETY: This legacy direct write omits the field under test.
      await database.adapter.upsertWorkspaceSettings({
        id: "workspace-settings",
        imageModel: null,
        transcriptionModel: null,
        updatedAt: "2026-08-31T00:00:00.000Z",
        visionModel: null,
      } as never);

      expect(
        (await database.adapter.getWorkspaceSettings())
          ?.automationWorkerPollIntervalMs
      ).toBe(5 * 60 * 1000);
    } finally {
      database.close();
    }
  });
});
