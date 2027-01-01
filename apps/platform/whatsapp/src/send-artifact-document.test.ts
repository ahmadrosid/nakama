import { describe, expect, test } from "bun:test";
import type { WASocket } from "@whiskeysockets/baileys";
import {
  sendWhatsAppArtifactDocument,
  WHATSAPP_ARTIFACT_DOCUMENT_MAX_BYTES,
} from "./send-artifact-document";

function mockSendMessage() {
  type MessageContent = Parameters<WASocket["sendMessage"]>[1];

  const calls: unknown[] = [];

  const socketFixture = {
    sendMessage: async (_jid: string, content: MessageContent) => {
      calls.push(content);

      return {};
    },
  };

  // SAFETY: The sender uses only sendMessage from this test socket.
  const socket = socketFixture as WASocket;

  return { calls, socket };
}

describe("sendWhatsAppArtifactDocument", () => {
  test("allows files exactly at the size cap", async () => {
    const { calls, socket } = mockSendMessage();

    const result = await sendWhatsAppArtifactDocument(
      socket,
      "1@s.whatsapp.net",
      {
        bytes: new Uint8Array(WHATSAPP_ARTIFACT_DOCUMENT_MAX_BYTES),
        filename: "exact.zip",
        mimeType: "application/zip",
      }
    );

    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      fileName: "exact.zip",
      mimetype: "application/zip",
    });
  });

  test("rejects files over the size cap", async () => {
    const { calls, socket } = mockSendMessage();

    const result = await sendWhatsAppArtifactDocument(
      socket,
      "1@s.whatsapp.net",
      {
        bytes: new Uint8Array(WHATSAPP_ARTIFACT_DOCUMENT_MAX_BYTES + 1),
        filename: "big.md",
        mimeType: "text/markdown",
      }
    );

    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
    expect(calls).toHaveLength(0);
  });
});

test("upload deadline reports unknown, settles late rejection, and never retries", async () => {
  let attempts = 0;
  let rejectUpload: (error: Error) => void = () => {};

  const socketFixture = {
    sendMessage: () => {
      attempts += 1;

      return new Promise((_resolve, reject) => {
        rejectUpload = reject;
      });
    },
  };

  // SAFETY: The sender uses only sendMessage from this test socket.
  const socket = socketFixture as WASocket;

  const result = await sendWhatsAppArtifactDocument(
    socket,
    "1@s.whatsapp.net",
    {
      bytes: new Uint8Array([1]),
      filename: "a.csv",
      mimeType: "text/csv",
    },
    { timeoutMs: 5 }
  );

  expect(result.status).toBe("unknown");
  expect(result.ok).toBe(false);
  rejectUpload(new Error("late rejection"));
  await new Promise((resolve) => setTimeout(resolve, 1));
  expect(attempts).toBe(1);
});

test("cancellation before upload sends nothing; cancellation in flight has unknown outcome", async () => {
  const controller = new AbortController();
  let attempts = 0;

  const socketFixture = {
    sendMessage: () => {
      attempts += 1;
      controller.abort();

      return new Promise(() => {});
    },
  };

  // SAFETY: The sender uses only sendMessage from this test socket.
  const socket = socketFixture as WASocket;

  const input = {
    bytes: new Uint8Array([1]),
    filename: "a.csv",
    mimeType: "text/csv",
  };

  expect(
    (
      await sendWhatsAppArtifactDocument(socket, "1@s.whatsapp.net", input, {
        signal: controller.signal,
      })
    ).status
  ).toBe("unknown");
  expect(attempts).toBe(1);
  expect(
    (
      await sendWhatsAppArtifactDocument(socket, "1@s.whatsapp.net", input, {
        signal: controller.signal,
      })
    ).status
  ).toBe("failed");
  expect(attempts).toBe(1);
});
