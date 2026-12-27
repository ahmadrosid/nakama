import { randomBytes } from "node:crypto";
import type {
  AutomationDeliveryStatus,
  AutomationRunRecord,
  AutomationUnreadSummary,
  CreateAutomationRequest,
  StoredAutomation,
  UpdateAutomationRequest,
} from "@nakama/core";
import {
  createId,
  NakamaApiError,
  normalizeAutomationDelivery,
  resolveOrgPermissions,
  resolveScheduleTimezone,
  summarizeAutomationUnreadCounts,
  validateAutomationDelivery,
  validateAutomationInput,
} from "@nakama/core";
import { createChatLock } from "@nakama/core/channel-chat-lock";
import { type DatabaseAdapter, DatabaseAutomationStore } from "@nakama/db";
import type { AutomationServiceOptions } from "./automation-options";
import {
  assertCanAutomateMailbox,
  assertCanManageAutomations,
  automationRefusal,
  type ProfileAccess,
  resolveProfileId,
} from "./automation-profile-access";
import {
  assertAutomationVersion,
  automationBelongsToOrg,
  encryptWebhookSecret,
  enrichAutomation,
  isRunAtDue,
  nextRunAsUserId,
  scopeToolLimit,
  toRunRecord,
  updatedToolLimit,
  webhookSignatureHex,
  webhookSignatureMatches,
} from "./automation-records";

export class AutomationService {
  /** One writer per id; a waiter goes ahead after the budget. */
  private readonly writeLock = createChatLock({ waitMs: 30_000 });
  private readonly runProgress = new Map<
    string,
    Pick<AutomationRunRecord, "output" | "progress">
  >();
  private readonly store: DatabaseAutomationStore;
  private readonly db: DatabaseAdapter;
  private readonly getUserTimezone: () => Promise<string>;
  private readonly canSendEmail?: (
    profileId: string,
    orgId: string
  ) => Promise<boolean>;
  private onChange?: () => void | Promise<void>;
  private readonly secrets?: AutomationServiceOptions["secrets"];

  constructor(db: DatabaseAdapter, options: AutomationServiceOptions) {
    this.db = db;
    this.store = new DatabaseAutomationStore(db);
    this.getUserTimezone = options.getUserTimezone;
    this.canSendEmail = options.canSendEmail;
    this.onChange = options.onChange;
    this.secrets = options.secrets;
  }

  setOnChange(onChange: () => void | Promise<void>): void {
    this.onChange = onChange;
  }

  /** All automations — used by the scheduler across orgs. */
  async listAll(): Promise<StoredAutomation[]> {
    const automations = await this.store.list();

    const enabled = await Promise.all(
      automations.map(async (automation) =>
        (await this.isProfileAutomationEnabled(automation.profileId))
          ? automation
          : null
      )
    );

    return Promise.all(
      enabled
        .filter(
          (automation): automation is StoredAutomation => automation !== null
        )
        .map((automation) => this.enrichAutomation(automation))
    );
  }

  /** Leaves out automations on agents that the caller may not automate. */
  async listForOrg(
    orgId: string,
    access?: ProfileAccess
  ): Promise<{
    automations: StoredAutomation[];
    unread?: AutomationUnreadSummary;
  }> {
    const stored = await this.store.listForOrg(orgId);
    const refusals = new Map<string, string | null>();

    for (const { profileId } of stored) {
      if (!refusals.has(profileId)) {
        refusals.set(
          profileId,
          await automationRefusal(this.db, profileId, access)
        );
      }
    }

    const automations = stored.filter(
      ({ profileId }) => refusals.get(profileId) === null
    );

    const enriched = await Promise.all(
      automations.map(async (automation) =>
        this.hideDepartedRunAs(await this.enrichAutomation(automation), orgId)
      )
    );

    const unread = access?.userId
      ? await this.getUnreadSummary(
          orgId,
          access.userId,
          new Set(automations.map(({ id }) => id))
        )
      : undefined;

    return { automations: enriched, unread };
  }

  // A person who left the org lends nothing, so the page sees nobody.
  async hideDepartedRunAs(
    automation: StoredAutomation,
    orgId: string
  ): Promise<StoredAutomation> {
    if (
      !automation.runAsUserId ||
      (await this.db.getOrgMember(orgId, automation.runAsUserId))
    ) {
      return automation;
    }

    return { ...automation, runAsUserId: null };
  }

  async get(id: string, orgId?: string): Promise<StoredAutomation | null> {
    const automation = await this.store.get(id);

    if (!automation || (orgId && !automationBelongsToOrg(automation, orgId))) {
      return null;
    }

    return this.enrichAutomation(automation);
  }

  async create(
    orgId: string,
    input: CreateAutomationRequest,
    profileIdOverride?: string,
    access?: ProfileAccess
  ): Promise<StoredAutomation> {
    await this.assertCanManage(orgId, access);

    const userTimezone = await this.getUserTimezone();
    const trigger = resolveScheduleTimezone(input.trigger, userTimezone);

    validateAutomationInput({
      name: input.name,
      prompt: input.prompt,
      trigger,
    });

    const profileId = await resolveProfileId(
      this.db,
      orgId,
      profileIdOverride ?? input.profileId,
      access
    );

    await this.assertCanAutomateMailbox(profileId, access);

    const delivery = normalizeAutomationDelivery(input.delivery);
    await validateAutomationDelivery(delivery, {
      access,
      isEmailConfigured: this.canSendEmail
        ? () => this.canSendEmail!(profileId, orgId)
        : undefined,
      orgId,
      profileId,
    });

    const now = new Date().toISOString();

    const automation: StoredAutomation = {
      createdAt: now,
      description: input.description?.trim() || input.prompt.trim(),
      enabled: input.enabled ?? true,
      id: createId("automation"),
      name: input.name.trim(),
      orgId,
      profileId,
      prompt: input.prompt.trim(),
      runAsUserId: access?.userId ?? null,
      steps: [],
      trigger,
      updatedAt: now,
      version: 1,
    };

    if (delivery) {
      automation.delivery = delivery;
    }

    if (input.toolLimit) {
      automation.toolLimit = await scopeToolLimit(
        this.db,
        orgId,
        profileId,
        input.toolLimit
      );
    }

    const profile = await this.db.getProfile(profileId);

    const isFirstAutomation = !(
      await this.db.listAutomationsForOrg(orgId)
    ).some((existing) => existing.profileId === profileId);

    await this.store.save(automation);

    // The first automation is the user's consent to run automations.
    if (profile && profile.automationsEnabled === false && isFirstAutomation) {
      await this.db.upsertProfile({
        ...profile,
        automationsEnabled: true,
        updatedAt: now,
      });
    }

    await this.notifyChange();

    return this.enrichAutomation(automation);
  }

  async update(
    id: string,
    orgId: string,
    input: UpdateAutomationRequest,
    access?: ProfileAccess
  ): Promise<StoredAutomation> {
    await this.assertCanManage(orgId, access);

    return this.writeLock.withLock(id, async () => {
      const existing = await this.get(id, orgId);

      if (!existing) {
        throw new Error("Automation not found.");
      }

      assertAutomationVersion(existing, input.version);

      const userTimezone = await this.getUserTimezone();

      const trigger = input.trigger
        ? resolveScheduleTimezone(input.trigger, userTimezone)
        : existing.trigger;

      validateAutomationInput({
        name: input.name?.trim() || existing.name,
        prompt: input.prompt?.trim() || existing.prompt,
        trigger: input.trigger && trigger,
      });

      let profileId = existing.profileId;

      if (input.profileId !== undefined) {
        if (!input.profileId.trim()) {
          throw new Error("Profile id is required.");
        }

        profileId = await resolveProfileId(
          this.db,
          orgId,
          input.profileId,
          access
        );
      }

      // Only the runner updates without `access`, to switch a runAt job off.
      // Any other change (delivery included) can redirect mailbox output.
      if (access) {
        await this.assertCanAutomateMailbox(existing.profileId, access);
        await this.assertCanAutomateMailbox(profileId, access);
      }

      let delivery = existing.delivery;

      if (input.delivery === null) {
        delivery = undefined;
      } else if (input.delivery !== undefined) {
        delivery = normalizeAutomationDelivery(input.delivery);
      }

      await validateAutomationDelivery(delivery, {
        access,
        isEmailConfigured: this.canSendEmail
          ? () => this.canSendEmail!(profileId, orgId)
          : undefined,
        orgId,
        previousDelivery: existing.delivery,
        previousProfileId: existing.profileId,
        profileId,
      });

      const { changed: limitChanged, toolLimit } = await updatedToolLimit(
        this.db,
        orgId,
        profileId,
        existing,
        input.toolLimit
      );

      const prompt = input.prompt?.trim() || existing.prompt;

      const runAsUserId = await nextRunAsUserId(
        this.db,
        orgId,
        existing,
        { delivery, limitChanged, profileId, prompt, trigger },
        input.runAsMe,
        access
      );

      const updated: StoredAutomation = {
        ...existing,
        delivery,
        description: input.description?.trim() ?? existing.description,
        enabled: input.enabled ?? existing.enabled,
        name: input.name?.trim() || existing.name,
        profileId,
        prompt,
        runAsUserId,
        toolLimit,
        trigger,
        updatedAt: new Date().toISOString(),
        version: existing.version + 1,
      };

      // Before the save: a failed delete keeps the row, so no old secret revives.
      if (existing.trigger.type !== "webhook" && trigger.type === "webhook") {
        await this.db.deleteAutomationWebhookSecret(id);
      }

      // Update only, so a deleted row stays deleted.
      if (!(await this.store.update(updated))) {
        throw new Error("Automation not found.");
      }

      // After the save: a failed save keeps the secret.
      // Runs after the row change, so it only logs. The next switch to webhook deletes a leftover.
      if (existing.trigger.type === "webhook" && trigger.type !== "webhook") {
        try {
          await this.db.deleteAutomationWebhookSecret(id);
        } catch (error) {
          console.error(
            "Automation webhook secret could not be deleted:",
            error
          );
        }
      }

      await this.notifyChange();

      return this.enrichAutomation(updated);
    });
  }

  /** No `schedule` is a manual run. */
  async consumeRunAt(
    id: string,
    orgId: string,
    schedule?: { runAt?: string }
  ): Promise<StoredAutomation | null> {
    const due = await this.writeLock.withLock(id, async () => {
      const current = await this.store.get(id);

      if (
        !(current?.enabled && automationBelongsToOrg(current, orgId)) ||
        current.trigger.type !== "runAt" ||
        !(schedule ? isRunAtDue(current.trigger.at, schedule.runAt) : true) ||
        !(await this.isProfileAutomationEnabled(current.profileId))
      ) {
        return null;
      }

      const disabled = await this.store.update({
        ...current,
        enabled: false,
        updatedAt: new Date().toISOString(),
        version: current.version + 1,
      });

      return disabled ? current : null;
    });

    if (due) {
      await this.notifyChange();
    }

    return due;
  }

  /** New secret; the old one stops at once. Runs now use the caller's sign-ins. */
  async createWebhookSecret(
    id: string,
    orgId: string,
    userId: string
  ): Promise<string> {
    return this.writeLock.withLock(id, async () => {
      const automation = await this.get(id, orgId);

      if (!automation) {
        throw new NakamaApiError("Automation not found.", 404);
      }

      if (automation.trigger.type !== "webhook") {
        throw new NakamaApiError("Set the trigger to webhook first.", 400);
      }

      if (!this.secrets) {
        throw new NakamaApiError(
          "Set NAKAMA_SECRETS_KEY before saving secrets.",
          400
        );
      }

      const secret = randomBytes(32).toString("base64url");
      const encryptedValue = encryptWebhookSecret(this.secrets, id, secret);

      // The maker holds the secret, so revoking their access deletes it.
      await this.db.putAutomationWebhookSecret({
        automationId: id,
        createdAt: new Date().toISOString(),
        createdByUserId: userId,
        encryptedValue,
      });

      // Last, so a failed encrypt or put leaves the old maker bound to the old secret.
      if (
        automation.runAsUserId !== userId &&
        !(await this.store.update({
          ...automation,
          runAsUserId: userId,
          updatedAt: new Date().toISOString(),
          version: automation.version + 1,
        }))
      ) {
        throw new NakamaApiError("Automation not found.", 404);
      }

      return secret;
    });
  }

  /** Checks a GitHub-style `X-Hub-Signature-256` header against the raw body. */
  async verifyWebhookSignature(
    automation: StoredAutomation,
    body: Uint8Array,
    header: string | undefined
  ): Promise<boolean> {
    const hex = webhookSignatureHex(header);

    if (!(hex && this.secrets)) {
      return false;
    }

    const row = await this.db.getAutomationWebhookSecret(automation.id);

    // Runs use runAsUserId's sign-ins, so only that person's secret may start one.
    if (!row || row.createdByUserId !== automation.runAsUserId) {
      return false;
    }

    const maker = automation.orgId
      ? await this.db.getOrgMember(automation.orgId, row.createdByUserId)
      : null;

    // A role edit can take automations away after the secret was made.
    if (maker && !resolveOrgPermissions(maker).includes("automations.manage")) {
      const user = await this.db.getUserById(row.createdByUserId);

      if (!user?.isPlatformAdmin) {
        return false;
      }
    }

    let secret: string;

    try {
      secret = this.secrets.decryptWebhookSecret(row);
    } catch (error) {
      console.error("Automation webhook secret could not be read:", error);

      return false;
    }

    return webhookSignatureMatches(secret, body, hex);
  }

  claimWebhookDelivery(
    automationId: string,
    deliveryId: string
  ): Promise<boolean> {
    return this.db.claimAutomationWebhookDelivery(
      automationId,
      deliveryId,
      new Date().toISOString()
    );
  }

  releaseWebhookDelivery(
    automationId: string,
    deliveryId: string
  ): Promise<void> {
    return this.db.releaseAutomationWebhookDelivery(automationId, deliveryId);
  }

  async delete(id: string, orgId: string, access?: ProfileAccess) {
    await this.assertCanManage(orgId, access);

    const deleted = await this.writeLock.withLock(id, async () => {
      const existing = await this.get(id, orgId);

      if (!existing) {
        return false;
      }

      await this.assertCanAutomateMailbox(existing.profileId, access);

      // The secret row goes with the automation (FK cascade).
      return this.store.delete(id);
    });

    // Outside the lock, so a slow hook does not hold the id.
    if (deleted) {
      await this.notifyChange();
    }

    return deleted;
  }

  async listRuns(
    automationId: string,
    orgId?: string,
    limit = 20,
    userId?: string
  ): Promise<AutomationRunRecord[]> {
    const automation = orgId
      ? await this.get(automationId, orgId)
      : await this.store.get(automationId);

    if (!automation) {
      throw new Error("Automation not found.");
    }

    const runs = await this.db.listAutomationRuns(automationId, limit);

    const readThroughAt =
      userId && orgId
        ? await this.db.getAutomationRunReadThrough(userId, orgId, automationId)
        : null;

    // The list shows one line per run, so a finished run leaves out its
    // transcript. getRun returns it.
    return runs.map((run) =>
      run.status === "running"
        ? this.withLiveProgress(toRunRecord(run, readThroughAt))
        : toRunRecord({ ...run, progress: undefined }, readThroughAt)
    );
  }

  async getRun(
    automationId: string,
    orgId: string,
    runId: string
  ): Promise<AutomationRunRecord | null> {
    const automation = await this.get(automationId, orgId);

    if (!automation) {
      throw new Error("Automation not found.");
    }

    const run = await this.db.getAutomationRun(automationId, runId);

    if (!run) {
      return null;
    }

    return run.status === "running"
      ? this.withLiveProgress(toRunRecord(run))
      : toRunRecord(run);
  }

  private withLiveProgress(record: AutomationRunRecord): AutomationRunRecord {
    const progress = this.runProgress.get(record.id);

    return progress ? Object.assign(record, progress) : record;
  }

  setRunProgress(
    runId: string,
    progress?: Pick<AutomationRunRecord, "output" | "progress">
  ): void {
    if (progress === undefined) {
      this.runProgress.delete(runId);
    } else {
      this.runProgress.set(runId, progress);
    }
  }

  async markRunsRead(
    automationId: string,
    orgId: string,
    userId: string
  ): Promise<{ readThroughAt: string }> {
    const automation = await this.get(automationId, orgId);

    if (!automation) {
      throw new Error("Automation not found.");
    }

    const readThroughAt = new Date().toISOString();
    await this.db.upsertAutomationRunReadThrough(
      userId,
      orgId,
      automationId,
      readThroughAt
    );

    return { readThroughAt };
  }

  async getUnreadSummary(
    orgId: string,
    userId: string,
    visibleIds?: Set<string>
  ): Promise<AutomationUnreadSummary> {
    const counts = await this.db.countUnreadAutomationRunsByOrg(userId, orgId);

    return summarizeAutomationUnreadCounts(
      visibleIds
        ? counts.filter(({ automationId }) => visibleIds.has(automationId))
        : counts
    );
  }

  async getActiveRun(
    automationId: string
  ): Promise<AutomationRunRecord | null> {
    const run = await this.db.getActiveAutomationRun(automationId);

    return run ? toRunRecord(run) : null;
  }

  async createRun(
    automationId: string,
    webhook?: { input: string }
  ): Promise<AutomationRunRecord> {
    const run = {
      automationId,
      completedAt: null,
      error: null,
      id: createId("run"),
      output: null,
      source: webhook ? ("webhook" as const) : null,
      startedAt: new Date().toISOString(),
      status: "running" as const,
    };

    await this.db.insertAutomationRun({ ...run, input: webhook?.input });

    return toRunRecord(run);
  }

  async completeRun(
    runId: string,
    automationId: string,
    result: { output?: string; error?: string }
  ): Promise<AutomationRunRecord> {
    const run = await this.db.getAutomationRun(automationId, runId);

    if (!run || run.status !== "running") {
      throw new Error("Automation run not found.");
    }

    const completedAt = new Date().toISOString();

    const progress = this.runProgress.get(runId)?.progress?.map((message) =>
      message.role === "tool" && !message.toolCompletedAt
        ? {
            ...message,
            content: JSON.stringify({
              error: "Run ended before this tool completed.",
            }),
            toolCompletedAt: Date.parse(completedAt),
          }
        : { ...message }
    );

    if (progress && result.output && !result.error) {
      const last = progress.at(-1);

      if (last?.role === "assistant" && !last.toolCalls) {
        last.content = result.output;
      } else {
        progress.push({ content: result.output, role: "assistant" });
      }
    }

    const updated = {
      ...run,
      completedAt,
      error: result.error ?? null,
      output: result.output ?? null,
      progress,
      status: result.error ? ("failed" as const) : ("completed" as const),
    };

    await this.db.updateAutomationRun(updated);

    return toRunRecord(updated);
  }

  async updateRunDelivery(
    runId: string,
    automationId: string,
    result: {
      deliveryAttempts?: number;
      deliveryStatus: AutomationDeliveryStatus;
      deliveryError: string | null;
    }
  ): Promise<AutomationRunRecord> {
    const runs = await this.db.listAutomationRuns(automationId, 100);
    const run = runs.find((entry) => entry.id === runId);

    if (!run) {
      throw new Error("Automation run not found.");
    }

    // A result without attempts keeps the stored count.
    const updated = { ...run, ...result };

    await this.db.updateAutomationRun(updated);

    return toRunRecord(updated);
  }

  assertCanManage(orgId: string, access?: ProfileAccess): Promise<void> {
    return assertCanManageAutomations(this.db, orgId, access);
  }

  assertCanAutomateMailbox(
    profileId: string,
    access?: ProfileAccess
  ): Promise<void> {
    return assertCanAutomateMailbox(this.db, profileId, access);
  }

  private async enrichAutomation(
    automation: StoredAutomation
  ): Promise<StoredAutomation> {
    return enrichAutomation(this.db, automation, await this.getUserTimezone());
  }

  async isProfileAutomationEnabled(profileId: string): Promise<boolean> {
    const profile = await this.db.getProfile(profileId);

    return profile?.automationsEnabled !== false;
  }

  private async notifyChange(): Promise<void> {
    await this.onChange?.();
  }
}
