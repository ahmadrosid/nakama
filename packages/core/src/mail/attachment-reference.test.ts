import { describe, expect, test } from "bun:test";
import {
  createAttachmentReference,
  verifyAttachmentReference,
} from "./attachment-reference";

process.env.NAKAMA_EMAIL_ATTACHMENT_SECRET ??=
  "test-email-attachment-secret-32-chars";

const context = {
  orgId: "org_test",
  profileId: "profile_test",
  sessionId: "session_test",
};

describe("email attachment references", () => {
  test("round-trips scoped claims", () => {
    const reference =
      createAttachmentReference(context, {
        attachmentId: "0",
        folder: "INBOX",
        mailboxId: "mailbox_test",
        uid: 42,
      }) ?? "";

    expect(
      verifyAttachmentReference(context, reference, "mailbox_test")
    ).toMatchObject({
      attachmentId: "0",
      folder: "INBOX",
      uid: 42,
    });
  });

  test("rejects tampering and a different session", () => {
    const reference =
      createAttachmentReference(context, {
        attachmentId: "0",
        folder: "INBOX",
        mailboxId: "mailbox_test",
        uid: 42,
      }) ?? "";

    expect(() =>
      verifyAttachmentReference(context, `${reference}x`, "mailbox_test")
    ).toThrow("Invalid email attachment reference.");
    expect(() =>
      verifyAttachmentReference(context, `${reference}.extra`, "mailbox_test")
    ).toThrow("Invalid email attachment reference.");
    expect(() =>
      verifyAttachmentReference(
        { ...context, sessionId: "other" },
        reference,
        "mailbox_test"
      )
    ).toThrow("out of scope");
  });

  test("binds automation references to the automation run", () => {
    const automationContext = {
      automationRunId: "run_test",
      orgId: "org_test",
      profileId: "profile_test",
    };

    const reference =
      createAttachmentReference(automationContext, {
        attachmentId: "1",
        folder: "INBOX",
        mailboxId: "mailbox_test",
        uid: 7,
      }) ?? "";

    expect(
      verifyAttachmentReference(automationContext, reference, "mailbox_test")
        .uid
    ).toBe(7);
  });

  test("rejects a reference for a different mailbox", () => {
    const reference =
      createAttachmentReference(context, {
        attachmentId: "0",
        folder: "INBOX",
        mailboxId: "mailbox_test",
        uid: 42,
      }) ?? "";

    expect(() =>
      verifyAttachmentReference(context, reference, "other_mailbox")
    ).toThrow("out of scope");
  });

  test("derives the key from NAKAMA_SECRETS_KEY, and signs nothing without one", () => {
    const saved = {
      attachment: process.env.NAKAMA_EMAIL_ATTACHMENT_SECRET,
      secrets: process.env.NAKAMA_SECRETS_KEY,
    };

    const input = {
      attachmentId: "0",
      folder: "INBOX",
      mailboxId: "mailbox_test",
      uid: 42,
    };

    try {
      delete process.env.NAKAMA_EMAIL_ATTACHMENT_SECRET;
      process.env.NAKAMA_SECRETS_KEY = "a".repeat(44);
      const reference = createAttachmentReference(context, input) ?? "";

      expect(
        verifyAttachmentReference(context, reference, "mailbox_test").uid
      ).toBe(42);

      // A reference from another install's key does not verify.
      process.env.NAKAMA_SECRETS_KEY = "b".repeat(44);
      expect(() =>
        verifyAttachmentReference(context, reference, "mailbox_test")
      ).toThrow();

      // A short secret is skipped for the derived key.
      process.env.NAKAMA_EMAIL_ATTACHMENT_SECRET = "short";
      expect(
        verifyAttachmentReference(
          context,
          createAttachmentReference(context, input) ?? "",
          "mailbox_test"
        ).uid
      ).toBe(42);

      delete process.env.NAKAMA_SECRETS_KEY;
      expect(createAttachmentReference(context, input)).toBeUndefined();
      expect(() =>
        verifyAttachmentReference(context, reference, "mailbox_test")
      ).toThrow();
    } finally {
      for (const [name, value] of [
        ["NAKAMA_EMAIL_ATTACHMENT_SECRET", saved.attachment],
        ["NAKAMA_SECRETS_KEY", saved.secrets],
      ] as const) {
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      }
    }
  });
});
