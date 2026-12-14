import type {
  AgentChannel,
  LoadAttachmentBytes,
  SaveInlineAttachment,
} from "@nakama/core";
import { createId } from "@nakama/core";
import {
  readAttachmentBytes,
  saveAttachmentBytes,
} from "@nakama/core/attachments/store";
import type { DatabaseAdapter, StoredAttachmentRecord } from "@nakama/db";

export interface AttachmentServiceContext {
  channel: AgentChannel;
  /** True in a cognito session, which pairs with a null sessionId. */
  ephemeral?: boolean;
  orgId: string;
  profileId: string;
  /** Null in a cognito session: there is no `sessions` row to point at. */
  sessionId: string | null;
}

export function createAttachmentSaver(
  db: DatabaseAdapter,
  context: AttachmentServiceContext
): SaveInlineAttachment {
  return async (input) => {
    const attachmentId = createId("att");

    const storagePath = await saveAttachmentBytes(
      context.orgId,
      context.profileId,
      attachmentId,
      input.bytes
    );

    const now = new Date().toISOString();

    const record: StoredAttachmentRecord = {
      channel: context.channel,
      createdAt: now,
      ephemeral: context.ephemeral ?? false,
      filename: input.filename ?? null,
      id: attachmentId,
      kind: input.kind,
      mediaType: input.mediaType,
      orgId: context.orgId,
      profileId: context.profileId,
      sessionId: context.sessionId,
      sizeBytes: input.bytes.byteLength,
      storagePath,
    };

    await db.insertAttachment(record);

    return {
      attachmentId,
      size: input.bytes.byteLength,
    };
  };
}

export function createAttachmentLoader(
  db: DatabaseAdapter,
  context: Pick<AttachmentServiceContext, "orgId" | "profileId"> & {
    sessionId: string;
    isCognitoAttachmentOwned?: (attachmentId: string) => boolean;
  }
): LoadAttachmentBytes {
  return async (attachmentId) => {
    const record = await db.getAttachment(attachmentId);

    if (
      !record ||
      record.orgId !== context.orgId ||
      record.profileId !== context.profileId ||
      (record.sessionId === null
        ? !(
            record.ephemeral && context.isCognitoAttachmentOwned?.(attachmentId)
          )
        : record.sessionId !== context.sessionId)
    ) {
      return null;
    }

    const bytes = await readAttachmentBytes(
      context.orgId,
      context.profileId,
      attachmentId
    );

    if (!bytes) {
      return null;
    }

    return {
      bytes,
      filename: record.filename,
      mediaType: record.mediaType,
    };
  };
}
