import {
  isEmailConfigComplete,
  loadEmailConfig,
  toMailboxConfig,
} from "../email-config";
import { createSmtpSender, SmtpErrorCodeSchema } from "../mail/smtp-sender";
import type { ChannelSendResult, EmailOutboundAdapter } from "./types";

// Nodemailer codes for a connection that failed or dropped.
const TRANSIENT_SMTP_CODES = new Set([
  "ECONNECTION",
  "ECONNREFUSED",
  "ECONNRESET",
  "EDNS",
  "ESOCKET",
  "ETIMEDOUT",
]);

/** An SMTP 4xx or a lost connection can succeed later; a 5xx cannot. */
export function isTransientSmtpError<ErrorValue>(error: ErrorValue): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  const parsed = SmtpErrorCodeSchema.safeParse(cause);

  if (!parsed.success) {
    return false;
  }

  const { code, responseCode } = parsed.data;

  if (responseCode !== undefined) {
    return responseCode >= 400 && responseCode < 500;
  }

  return code !== undefined && TRANSIENT_SMTP_CODES.has(code);
}

export function createEmailOutboundAdapter(): EmailOutboundAdapter {
  return {
    async send(input): Promise<ChannelSendResult> {
      try {
        const config = await loadEmailConfig();

        if (!isEmailConfigComplete(config)) {
          return { error: "Email is not configured.", ok: false };
        }

        const sender = createSmtpSender(toMailboxConfig(config));
        await sender.send({
          subject: input.subject,
          text: input.text,
          to: input.to,
        });

        return { ok: true };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);

        return {
          error: message,
          ok: false,
          transient: isTransientSmtpError(error),
        };
      }
    },
  };
}
