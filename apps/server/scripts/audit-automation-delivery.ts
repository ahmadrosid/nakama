/**
 * Lists automations whose pinned Telegram chat or Discord channel an admin
 * should review. Read-only: it changes no automation.
 *
 * Before v0.4.81 a member could move an automation to another agent and keep
 * a pinned destination that the new agent's bot never approved. The database
 * has no record of the approval, so this lists the candidates:
 * - Telegram: a pinned chat that is not paired or allowlisted on the agent.
 * - Discord: each pinned channel (Discord has no allowlist).
 *
 * Run: bun apps/server/scripts/audit-automation-delivery.ts
 */
import {
  getUserConfigDir,
  isTelegramDeliveryChatAuthorized,
  loadConfig,
  loadTelegramConfigFile,
} from "@nakama/core";
import {
  createDatabase,
  type DatabaseAdapter,
  DatabaseAutomationStore,
} from "@nakama/db";

export interface PinnedDeliveryFinding {
  automationId: string;
  channel: "discord" | "telegram";
  destination: string;
  name: string;
  orgId: string | null;
  profileId: string;
  reason: string;
}

export async function findPinnedDeliveriesToReview(
  db: DatabaseAdapter
): Promise<PinnedDeliveryFinding[]> {
  const findings: PinnedDeliveryFinding[] = [];

  for (const automation of await new DatabaseAutomationStore(db).list()) {
    const { delivery, profileId } = automation;
    const orgId = automation.orgId ?? null;

    const base = {
      automationId: automation.id,
      name: automation.name,
      orgId,
      profileId,
    };

    if (delivery?.channel === "discord" && delivery.channelId !== undefined) {
      findings.push({
        ...base,
        channel: "discord",
        destination: delivery.channelId,
        reason: "pinned channel",
      });
    }

    if (delivery?.channel !== "telegram" || delivery.chatId === undefined) {
      continue;
    }

    // Without an org there is no agent config to check, so an admin must look.
    const config = orgId
      ? await loadTelegramConfigFile({ orgId, profileId })
      : null;

    if (config && isTelegramDeliveryChatAuthorized(delivery.chatId, config)) {
      continue;
    }

    findings.push({
      ...base,
      channel: "telegram",
      destination: String(delivery.chatId),
      reason: config
        ? "chat is not paired or allowlisted on this agent"
        : "agent has no Telegram config",
    });
  }

  return findings;
}

if (import.meta.main) {
  const database = await createDatabase(loadConfig().databaseUrl, {
    baseDir: getUserConfigDir(),
  });

  try {
    const findings = await findPinnedDeliveriesToReview(database.adapter);

    for (const finding of findings) {
      console.log(
        [
          `org=${finding.orgId ?? "-"}`,
          `agent=${finding.profileId}`,
          `automation=${finding.automationId}`,
          `name=${JSON.stringify(finding.name)}`,
          `${finding.channel}=${finding.destination}`,
          `reason=${JSON.stringify(finding.reason)}`,
        ].join(" ")
      );
    }

    console.log(`${findings.length} automation(s) to review.`);
  } finally {
    database.release();
  }
}
