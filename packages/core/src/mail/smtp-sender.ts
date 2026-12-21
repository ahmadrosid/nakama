import nodemailer from "nodemailer";
import { z } from "zod";
import { sanitizeMailError } from "./sanitize";
import type {
  MailboxConfig,
  MailSender,
  MailSendInput,
  MailSendResult,
} from "./types";

export const SmtpErrorCodeSchema = z.object({
  code: z.string().optional(),
  responseCode: z.number().optional(),
});

interface SmtpMessageOptions {
  from: string;
  html?: string;
  subject: string;
  text: string;
  to: string;
}

export function createSmtpSender(config: MailboxConfig): MailSender {
  const transporter = nodemailer.createTransport({
    auth: {
      pass: config.auth.pass,
      user: config.auth.user,
    },
    host: config.smtp.host,
    port: config.smtp.port,
    requireTLS: !config.smtp.secure,
    secure: config.smtp.secure,
    tls: {
      minVersion: "TLSv1.2",
      rejectUnauthorized: true,
    },
  });

  return {
    async send(input: MailSendInput): Promise<MailSendResult> {
      try {
        const message: SmtpMessageOptions = {
          from: config.from,
          subject: input.subject,
          text: input.text,
          to: input.to,
        };

        if (input.html) {
          message.html = input.html;
        }

        const info = await transporter.sendMail(message);

        return { messageId: info.messageId || "sent" };
      } catch (err) {
        // The cause keeps only the SMTP codes (never the raw error, which can
        // hold credentials), so a caller can tell a 4xx from a 5xx.
        throw new Error(sanitizeMailError(err), {
          cause: SmtpErrorCodeSchema.safeParse(err).data,
        });
      }
    },
  };
}
