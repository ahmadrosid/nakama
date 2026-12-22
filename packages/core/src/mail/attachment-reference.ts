import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { ToolContext } from "../contract";
import type { MailboxConfig } from "./types";

const REFERENCE_TTL_MS = 10 * 60 * 1000;

interface AttachmentReferenceClaims {
  attachmentId: string;
  expiresAt: number;
  folder: string;
  mailboxId: string;
  orgId: string;
  profileId: string;
  sessionId: string;
  uid: number;
}

const AttachmentReferenceClaimsSchema = z.object({
  attachmentId: z.string(),
  expiresAt: z.number(),
  folder: z.string(),
  mailboxId: z.string(),
  orgId: z.string(),
  profileId: z.string(),
  sessionId: z.string(),
  uid: z.number(),
});

function contextScope(
  context: ToolContext
): Pick<AttachmentReferenceClaims, "orgId" | "profileId" | "sessionId"> {
  const sessionId = context.sessionId ?? context.automationRunId;

  if (!(context.orgId && context.profileId && sessionId)) {
    throw new Error(
      "Email attachment references require an organization, profile, and session."
    );
  }

  return {
    orgId: context.orgId,
    profileId: context.profileId,
    sessionId,
  };
}

let warnedShortSecret = false;

// An explicit secret of 32+ characters wins. Else derive one from
// NAKAMA_SECRETS_KEY, which every documented install sets; the label keeps
// the two keys apart. A short secret is skipped, so email read still works.
function signingKey(): Buffer | string | null {
  const secret = process.env.NAKAMA_EMAIL_ATTACHMENT_SECRET?.trim();

  if (secret && secret.length >= 32) {
    return secret;
  }

  if (secret && !warnedShortSecret) {
    warnedShortSecret = true;
    console.warn(
      "NAKAMA_EMAIL_ATTACHMENT_SECRET is shorter than 32 characters and is not used."
    );
  }

  const secretsKey = process.env.NAKAMA_SECRETS_KEY?.trim();

  return secretsKey
    ? createHmac("sha256", secretsKey)
        .update("nakama:email-attachment-reference")
        .digest()
    : null;
}

/** False when no key is set: list attachments without a reference. */
export function canSignAttachmentReferences(): boolean {
  return signingKey() !== null;
}

function sign(payload: string, key: Buffer | string): string {
  return createHmac("sha256", key).update(payload).digest("base64url");
}

export function getMailboxIdentity(config: MailboxConfig): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        host: config.imap.host,
        port: config.imap.port,
        user: config.auth.user,
      })
    )
    .digest("base64url");
}

export function createAttachmentReference(
  context: ToolContext,
  input: {
    folder: string;
    uid: number;
    attachmentId: string;
    mailboxId: string;
  }
): string {
  const key = signingKey();

  if (!key) {
    throw new Error("Email attachment references need a signing key.");
  }

  const claims: AttachmentReferenceClaims = {
    ...contextScope(context),
    ...input,
    expiresAt: Date.now() + REFERENCE_TTL_MS,
  };

  const payload = Buffer.from(JSON.stringify(claims), "utf8").toString(
    "base64url"
  );

  return `${payload}.${sign(payload, key)}`;
}

export function verifyAttachmentReference(
  context: ToolContext,
  reference: string,
  mailboxId: string
): Omit<AttachmentReferenceClaims, "orgId" | "profileId" | "sessionId"> {
  const parts = reference.split(".");

  if (parts.length !== 2) {
    throw new Error("Invalid email attachment reference.");
  }

  const [payload, signature] = parts;
  const key = signingKey();

  if (!key) {
    throw new Error("Invalid email attachment reference.");
  }

  const expected = sign(payload, key);
  const actualBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);

  if (
    actualBuffer.length !== expectedBuffer.length ||
    !timingSafeEqual(actualBuffer, expectedBuffer)
  ) {
    throw new Error("Invalid email attachment reference.");
  }

  let claims: AttachmentReferenceClaims;

  try {
    claims = AttachmentReferenceClaimsSchema.parse(
      JSON.parse(Buffer.from(payload, "base64url").toString("utf8"))
    );
  } catch {
    throw new Error("Invalid email attachment reference.");
  }

  const scope = contextScope(context);

  if (
    claims.orgId !== scope.orgId ||
    claims.profileId !== scope.profileId ||
    claims.sessionId !== scope.sessionId ||
    claims.mailboxId !== mailboxId ||
    !Number.isInteger(claims.uid) ||
    claims.expiresAt <= Date.now()
  ) {
    throw new Error("Email attachment reference expired or out of scope.");
  }

  return {
    attachmentId: claims.attachmentId,
    expiresAt: claims.expiresAt,
    folder: claims.folder,
    mailboxId: claims.mailboxId,
    uid: claims.uid,
  };
}
