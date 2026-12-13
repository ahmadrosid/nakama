import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AutomationDelivery,
  getTelegramConfigDir,
  getTelegramConfigPath,
} from "@nakama/core";
import {
  createAutomationTestDb,
  ORG_ID,
  PROFILE_ID,
} from "../src/services/automation-test-fixtures";
import { findPinnedDeliveriesToReview } from "./audit-automation-delivery";

test("lists pinned destinations the agent's bot did not approve", async () => {
  const db = await createAutomationTestDb();
  const configDir = await mkdtemp(join(tmpdir(), "nakama-delivery-audit-"));
  const previousConfigDir = process.env.NAKAMA_CONFIG_DIR;
  process.env.NAKAMA_CONFIG_DIR = configDir;

  const save = async (id: string, delivery?: AutomationDelivery) => {
    const now = new Date().toISOString();

    await db.upsertAutomation({
      createdAt: now,
      definition: {
        delivery,
        description: id,
        prompt: "Summarize",
        steps: [],
        trigger: { type: "manual" },
        version: 1,
      },
      enabled: true,
      id,
      name: id,
      orgId: ORG_ID,
      profileId: PROFILE_ID,
      updatedAt: now,
      version: 1,
    });
  };

  try {
    const owner = { orgId: ORG_ID, profileId: PROFILE_ID };
    await mkdir(getTelegramConfigDir(owner), { recursive: true });
    await writeFile(
      getTelegramConfigPath(owner),
      "bot_token=test-token\npaired_user_ids=111\n",
      "utf8"
    );

    await save("no_delivery");
    await save("telegram_default", { channel: "telegram" });
    await save("telegram_paired", { channel: "telegram", chatId: 111 });
    await save("telegram_foreign", { channel: "telegram", chatId: 222 });
    await save("discord_default", { channel: "discord" });
    await save("discord_pinned", {
      channel: "discord",
      channelId: "123456789012345679",
    });

    const findings = await findPinnedDeliveriesToReview(db);

    expect(
      findings.map((finding) => [finding.automationId, finding.destination])
    ).toEqual([
      ["telegram_foreign", "222"],
      ["discord_pinned", "123456789012345679"],
    ]);
  } finally {
    if (previousConfigDir === undefined) {
      delete process.env.NAKAMA_CONFIG_DIR;
    } else {
      process.env.NAKAMA_CONFIG_DIR = previousConfigDir;
    }

    await rm(configDir, { force: true, recursive: true });
  }
});
