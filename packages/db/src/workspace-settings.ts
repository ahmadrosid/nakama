import { WORKSPACE_SETTINGS_ID } from "./constants";
import { AUDIT_EVENT_RETENTION_DAYS } from "./migrate";
import type { StoredWorkspaceSettingsRecord } from "./types";

function pickDefined<T>(patch: T | undefined, fallback: T): T {
  return patch === undefined ? fallback : patch;
}

export function mergeWorkspaceSettings(
  existing: StoredWorkspaceSettingsRecord | null | undefined,
  patch: Partial<StoredWorkspaceSettingsRecord> = {}
): StoredWorkspaceSettingsRecord {
  return {
    auditRetentionDays: pickDefined(
      patch.auditRetentionDays,
      existing?.auditRetentionDays ?? AUDIT_EVENT_RETENTION_DAYS
    ),
    automationWorkerPollIntervalMs: pickDefined(
      patch.automationWorkerPollIntervalMs,
      existing?.automationWorkerPollIntervalMs ?? 5 * 60 * 1000
    ),
    id: pickDefined(patch.id, existing?.id ?? WORKSPACE_SETTINGS_ID),
    imageModel: pickDefined(patch.imageModel, existing?.imageModel ?? null),
    transcriptionModel: pickDefined(
      patch.transcriptionModel,
      existing?.transcriptionModel ?? null
    ),
    updatedAt: pickDefined(
      patch.updatedAt,
      existing?.updatedAt ?? new Date().toISOString()
    ),
    videoModel: pickDefined(patch.videoModel, existing?.videoModel ?? null),
    visionModel: pickDefined(patch.visionModel, existing?.visionModel ?? null),
  };
}
