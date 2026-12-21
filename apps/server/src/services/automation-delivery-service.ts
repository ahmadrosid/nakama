import type {
  AutomationRunRecord,
  ChannelResumePoint,
  ChannelSendResult,
  DiscordOutboundAdapter,
  EmailOutboundAdapter,
  StoredAutomation,
  TelegramOutboundAdapter,
  WhatsAppOutboundAdapter,
} from "@nakama/core";
import {
  createDiscordOutboundAdapter,
  createEmailOutboundAdapter,
  createTelegramOutboundAdapter,
  createWhatsAppOutboundAdapter,
  formatAutomationDeliveryMessage,
  shouldDeliverForRun,
  truncateForChannel,
} from "@nakama/core";
import { escapeTelegramMarkdown } from "@nakama/core/telegram-rich-text";
import type { AutomationService } from "./automation-service";

// Three sends in total, about 1 s then 4 s apart. A server that asks for a
// longer wait than the cap fails now instead of holding a timer.
const MAX_DELIVERY_ATTEMPTS = 3;

const BASE_RETRY_WAIT_MS = 1000;

const MAX_RETRY_WAIT_MS = 60_000;

export interface AutomationDeliveryServiceOptions {
  discord?: DiscordOutboundAdapter;
  email?: EmailOutboundAdapter;
  /** Backoff jitter in [0, 1); tests pin it. */
  random?: () => number;
  telegram?: TelegramOutboundAdapter;
  whatsapp?: WhatsAppOutboundAdapter;
}

interface DeliveryAttempt {
  attempt: number;
  automationId: string;
  /** The first error from a target that a retry cannot fix. */
  permanentError: string | null;
  resume?: ChannelResumePoint[];
  runId: string;
  send: (resume?: ChannelResumePoint[]) => Promise<ChannelSendResult>;
}

export class AutomationDeliveryService {
  private readonly discord: DiscordOutboundAdapter;
  private readonly email: EmailOutboundAdapter;
  private readonly random: () => number;
  private readonly telegram: TelegramOutboundAdapter;
  private readonly whatsapp: WhatsAppOutboundAdapter;

  constructor(
    private readonly automationService: AutomationService,
    options: AutomationDeliveryServiceOptions = {}
  ) {
    this.discord = options.discord ?? createDiscordOutboundAdapter();
    this.email = options.email ?? createEmailOutboundAdapter();
    this.random = options.random ?? Math.random;
    this.telegram = options.telegram ?? createTelegramOutboundAdapter();
    this.whatsapp = options.whatsapp ?? createWhatsAppOutboundAdapter();
  }

  async deliver(
    automation: StoredAutomation,
    run: AutomationRunRecord
  ): Promise<void> {
    const delivery = automation.delivery;

    if (!delivery) {
      return;
    }

    if (!shouldDeliverForRun(delivery, run.status)) {
      await this.automationService.updateRunDelivery(run.id, automation.id, {
        deliveryError: null,
        deliveryStatus: "skipped",
      });

      return;
    }

    const bodySource =
      run.status === "failed" ? (run.error ?? run.output) : run.output;

    const fullBody = bodySource?.trim() || "(no output)";

    // Telegram and Discord adapters split long text into several messages.
    const body =
      delivery.channel === "telegram" || delivery.channel === "discord"
        ? fullBody
        : truncateForChannel(fullBody, delivery.channel);

    const completedAt = run.completedAt ?? new Date().toISOString();

    // A failed run carries an error (a stack trace or a path), not Markdown, so
    // it goes out as plain text. A finished run keeps the escaped name literal.
    const telegramRichText =
      delivery.channel === "telegram" && run.status !== "failed";

    const formatted = formatAutomationDeliveryMessage({
      automationName: telegramRichText
        ? escapeTelegramMarkdown(automation.name)
        : automation.name,
      body,
      completedAt,
      status: run.status,
    });

    let send: DeliveryAttempt["send"];

    if (delivery.channel === "email") {
      const to = delivery.to?.trim();

      if (!to) {
        throw new Error(
          "delivery.to is required when delivery.channel is email."
        );
      }

      send = () =>
        this.email.send({
          orgId: automation.orgId,
          profileId: automation.profileId,
          subject: formatted.subject,
          text: formatted.text,
          to,
        });
    } else if (delivery.channel === "telegram") {
      const input: Parameters<TelegramOutboundAdapter["send"]>[0] = {
        chatIds: delivery.chatId ? [delivery.chatId] : undefined,
        orgId: automation.orgId,
        profileId: automation.profileId,
        text: formatted.text,
      };

      if (telegramRichText) {
        input.parseMode = "HTML";
      }

      send = (resume) => this.telegram.send({ ...input, resume });
    } else if (delivery.channel === "discord") {
      send = (resume) =>
        this.discord.send({
          channelId: delivery.channelId,
          orgId: automation.orgId,
          profileId: automation.profileId,
          resume,
          text: formatted.text,
        });
    } else {
      send = () =>
        this.whatsapp.send({
          orgId: automation.orgId,
          profileId: automation.profileId,
          text: formatted.text,
        });
    }

    await this.attempt({
      attempt: 1,
      automationId: automation.id,
      permanentError: null,
      runId: run.id,
      send,
    });
  }

  /**
   * Sends once and stores the result. A transient failure stores `retrying`
   * and sets one timer for the next try, so the run does not wait for it.
   */
  private async attempt(job: DeliveryAttempt): Promise<void> {
    const result = await job.send(job.resume);
    const failures = result.failures ?? [];

    const store = (
      deliveryStatus: "sent" | "failed" | "retrying",
      deliveryError: string | null
    ) =>
      this.automationService.updateRunDelivery(job.runId, job.automationId, {
        deliveryAttempts: job.attempt,
        deliveryError,
        deliveryStatus,
      });

    // A chat or user that a retry cannot reach (blocked bot, wrong id) is
    // dropped from the retry set, and its error is the one the run keeps.
    const permanentError =
      job.permanentError ??
      failures.find((failure) => !failure.transient)?.error ??
      (result.ok || failures.length > 0 || result.transient
        ? null
        : (result.error ?? "Delivery failed."));

    if (result.ok) {
      await (permanentError === null
        ? store("sent", null)
        : store("failed", permanentError));

      return;
    }

    const retryable = failures.filter((failure) => failure.transient);

    const canRetry =
      failures.length > 0 ? retryable.length > 0 : result.transient === true;

    const lastError = retryable[0]?.error ?? result.error ?? "Delivery failed.";

    const serverWaitMs = Math.max(
      result.retryAfterMs ?? 0,
      ...retryable.map((failure) => failure.retryAfterMs ?? 0)
    );

    if (
      !canRetry ||
      job.attempt >= MAX_DELIVERY_ATTEMPTS ||
      serverWaitMs > MAX_RETRY_WAIT_MS
    ) {
      await store("failed", permanentError ?? lastError);

      return;
    }

    await store("retrying", lastError);

    // Full jitter, unless the server asked for a longer wait.
    const backoffMs =
      this.random() *
      Math.min(MAX_RETRY_WAIT_MS, BASE_RETRY_WAIT_MS * 4 ** (job.attempt - 1));

    const next: DeliveryAttempt = {
      ...job,
      attempt: job.attempt + 1,
      permanentError,
      // Only the targets that failed, each from its first unsent chunk.
      resume:
        failures.length > 0
          ? retryable.map(({ fromChunk, target }) => ({ fromChunk, target }))
          : undefined,
    };

    // A restart drops the timer; the boot pass then fails the run as `retrying`.
    setTimeout(
      () => {
        this.attempt(next).catch((error) => {
          console.error("Automation delivery retry failed:", error);
        });
      },
      Math.max(backoffMs, serverWaitMs)
    ).unref();
  }
}
