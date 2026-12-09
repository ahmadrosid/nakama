import {
  afterEach,
  beforeEach,
  describe,
  expect,
  jest,
  mock,
  spyOn,
  test,
} from "bun:test";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { pathExists } from "@nakama/core/fs";
import { getWhatsAppQrCodePath } from "@nakama/core/whatsapp-worker";
import * as baileys from "@whiskeysockets/baileys";
import processMessage from "@whiskeysockets/baileys/lib/Utils/process-message.js";
import { usePrivateMultiFileAuthState } from "./auth-state";
import { createBaileysLogger } from "./baileys-logger";

const sockets: Array<{
  end: ReturnType<typeof mock>;
  ev: EventEmitter;
}> = [];

const delays: number[] = [];

const endOrder: string[] = [];

let endResolvers: Array<() => void> = [];

const createSocket = mock((_config: baileys.UserFacingSocketConfig) => {
  const ev = new EventEmitter();
  let endResolve: (() => void) | null = null;

  const endPromise = new Promise<void>((resolve) => {
    endResolve = resolve;
  });

  endResolvers.push(() => {
    endResolve?.();
  });

  const socket = {
    end: mock(() => {
      endOrder.push(`end:${sockets.length}`);
      ev.emit("connection.update", {
        connection: "close",
        lastDisconnect: {
          error: { message: "ended", output: { statusCode: 428 } },
        },
      });

      return endPromise;
    }),
    ev: Object.assign(ev, { destroy: () => ev.removeAllListeners() }),
  };

  sockets.push(socket);

  return socket;
});

const fetchVersionOffline = async (): Promise<{
  error?: unknown;
  version: baileys.WAVersion;
}> => {
  throw new Error("GitHub version lookup is unavailable");
};

const fetchLiveVersion = mock(fetchVersionOffline);

const fetchVersion = mock(fetchVersionOffline);

mock.module("@whiskeysockets/baileys", () => ({
  ...baileys,
  fetchLatestBaileysVersion: () => fetchVersion(),
  fetchLatestWaWebVersion: () => fetchLiveVersion(),
  makeWASocket: createSocket,
}));

const {
  createWhatsAppQrQueue,
  createWhatsAppSocket,
  summarizeMissingTextPayload,
} = await import("./socket");

const { resetWhatsAppWebVersionForTests } = await import("./web-version");

test.each([null, undefined, "request-123"])(
  "peer response delivers the recovered message with stanza ID: %s",
  async (stanzaId) => {
    const del = mock((key: string) => {
      key.toString();
    });

    const creds = baileys.initAuthCreds();
    creds.me = { id: "123@s.whatsapp.net", name: "Test" };
    const logger = createBaileysLogger();
    const ev = baileys.makeEventBuffer(logger);
    const onMessage = mock();
    ev.on("messages.upsert", onMessage);

    const keyStore: baileys.SignalKeyStoreWithTransaction = {
      get: () => ({}),
      isInTransaction: () => false,
      set: () => {},
      transaction: (exec) => exec(),
    };

    const signalRepository =
      baileys.DEFAULT_CONNECTION_CONFIG.makeSignalRepository(
        { creds, keys: keyStore },
        logger
      );

    const recoveredMessage = {
      key: { id: "message-123", remoteJid: creds.me.id },
      message: { conversation: "recovered message" },
    };

    await processMessage(
      {
        key: { fromMe: true, remoteJid: creds.me.id },
        message: {
          protocolMessage: {
            peerDataOperationRequestResponseMessage: {
              peerDataOperationResult: [
                {
                  placeholderMessageResendResponse: {
                    webMessageInfoBytes:
                      baileys.proto.WebMessageInfo.encode(
                        recoveredMessage
                      ).finish(),
                  },
                },
              ],
              stanzaId,
            },
            type: baileys.proto.Message.ProtocolMessage.Type
              .PEER_DATA_OPERATION_REQUEST_RESPONSE_MESSAGE,
          },
        },
      },
      {
        creds,
        ev,
        getMessage: async () => undefined,
        keyStore,
        options: {},
        placeholderResendCache: {
          del,
          flushAll: () => {},
          get: () => undefined,
          set: () => {},
        },
        shouldProcessHistoryMsg: false,
        signalRepository,
      }
    );

    signalRepository.close?.();
    ev.destroy();
    expect(del.mock.calls).toEqual([["message-123"]]);
    expect(onMessage).toHaveBeenCalledWith({
      messages: [expect.objectContaining(recoveredMessage)],
      requestId: stanzaId,
      type: "notify",
    });
  }
);

const TIMEOUT_CLOSE = {
  connection: "close" as const,
  lastDisconnect: {
    error: {
      message: "Timed Out",
      output: { statusCode: 408 },
    },
  },
};

const LOGGED_OUT_CLOSE = {
  connection: "close" as const,
  lastDisconnect: {
    error: {
      message: "Logged Out",
      output: { statusCode: 401 },
    },
  },
};

const SAMPLE_UPSERT = {
  messages: [
    {
      key: {
        fromMe: false,
        id: "msg-1",
        remoteJid: "6281379292556@s.whatsapp.net",
      },
      message: {
        conversation: "hello from whatsapp",
      },
    },
  ],
  type: "notify" as const,
};

describe("WhatsApp socket reconnect", () => {
  let logSpy: ReturnType<typeof spyOn>;
  let warnSpy: ReturnType<typeof spyOn>;
  let timeoutSpy: ReturnType<typeof spyOn>;
  let previousConfigDir: string | undefined;
  let tempConfigDir: string;

  beforeEach(async () => {
    previousConfigDir = process.env.NAKAMA_CONFIG_DIR;
    tempConfigDir = await mkdtemp(join(tmpdir(), "nakama-wa-socket-"));
    process.env.NAKAMA_CONFIG_DIR = tempConfigDir;
    // Load the version once on real timers, so its timeout is not a reconnect delay.
    resetWhatsAppWebVersionForTests();
    const warnOnce = spyOn(console, "warn").mockImplementation(() => {});
    await (await createWhatsAppSocket({ onMessage: async () => {} })).start();
    warnOnce.mockRestore();
    sockets.length = 0;
    delays.length = 0;
    endOrder.length = 0;
    endResolvers = [];
    createSocket.mockClear();
    logSpy = spyOn(console, "log").mockImplementation(() => {});
    warnSpy = spyOn(console, "warn").mockImplementation(() => {});
    timeoutSpy = spyOn(globalThis, "setTimeout").mockImplementation(
      (fn, ms) => {
        delays.push(Number(ms));

        // SAFETY: This test schedules only callback functions.
        queueMicrotask(() => (fn as () => void)());

        // SAFETY: This opaque timer handle is never passed to a real timer API.
        return 0 as ReturnType<typeof setTimeout>;
      }
    );
  });

  afterEach(async () => {
    logSpy.mockRestore();
    warnSpy.mockRestore();
    timeoutSpy.mockRestore();

    if (previousConfigDir === undefined) {
      delete process.env.NAKAMA_CONFIG_DIR;
    } else {
      process.env.NAKAMA_CONFIG_DIR = previousConfigDir;
    }

    await rm(tempConfigDir, { force: true, recursive: true });
  });

  test("preserves identity sync through pairing and reconnect without importing history", async () => {
    // Baileys' LID cache schedules TTL timers; do not run those immediately.
    timeoutSpy.mockRestore();
    const onMessage = mock();
    const onQr = mock();
    const onConnected = mock();
    const handle = await createWhatsAppSocket({ onConnected, onMessage, onQr });
    await handle.start();
    emit(0, { qr: "private-qr" });
    expect(onQr).toHaveBeenCalledWith("private-qr", handle.generation);
    const config = createSocket.mock.calls[0]![0];
    config.auth!.creds.me = { id: "123@s.whatsapp.net", lid: "456@lid" };
    await sockets[0]!.ev.listeners("connection.update")[0]!({
      connection: "open",
    });
    expect(onConnected).toHaveBeenCalledWith({
      id: "123@s.whatsapp.net",
      lid: "456@lid",
    });

    const types = baileys.proto.HistorySync.HistorySyncType;
    const logger = createBaileysLogger();
    const auth = config.auth!;
    auth.keys = baileys.addTransactionCapability(
      auth.keys,
      logger,
      baileys.DEFAULT_CONNECTION_CONFIG.transactionOpts
    );
    const repository = config.makeSignalRepository!(auth, logger);

    try {
      for (const syncType of [
        types.INITIAL_BOOTSTRAP,
        types.RECENT,
        types.PUSH_NAME,
        types.NON_BLOCKING_DATA,
        types.INITIAL_STATUS_V3,
      ]) {
        expect(config.shouldSyncHistoryMessage!({ syncType })).toBe(true);
        await processMessage(
          {
            key: {
              fromMe: true,
              id: `sync-${syncType}`,
              remoteJid: auth.creds.me!.id,
            },
            message: {
              protocolMessage: {
                historySyncNotification: {
                  initialHistBootstrapInlinePayload: deflateSync(
                    baileys.proto.HistorySync.encode({
                      conversations: [
                        {
                          id: "789@lid",
                          messages: [{ message: SAMPLE_UPSERT.messages[0] }],
                        },
                      ],
                      phoneNumberToLidMappings: [
                        {
                          lidJid: `${800 + syncType}@lid`,
                          pnJid: `${900 + syncType}@s.whatsapp.net`,
                        },
                      ],
                      syncType,
                    }).finish()
                  ),
                  syncType,
                },
                type: baileys.proto.Message.ProtocolMessage.Type
                  .HISTORY_SYNC_NOTIFICATION,
              },
            },
          },
          {
            creds: auth.creds,
            // SAFETY: This test event emitter implements the Baileys methods used here.
            ev: sockets[0]!.ev as baileys.BaileysEventEmitter,
            getMessage: async () => undefined,
            // SAFETY: The auth state supplies the key store expected by Baileys.
            keyStore: auth.keys as baileys.SignalKeyStoreWithTransaction,
            options: {},
            shouldProcessHistoryMsg: config.shouldSyncHistoryMessage!({
              syncType,
            }),
            signalRepository: repository,
          }
        );
        expect(
          await repository.lidMapping.getLIDForPN(
            `${900 + syncType}@s.whatsapp.net`
          )
        ).toBe(`${800 + syncType}@lid`);
      }
    } finally {
      repository.close?.();
    }

    expect(onMessage).not.toHaveBeenCalled();
    await sockets[0]!.ev.listeners("connection.update")[0]!(TIMEOUT_CLOSE);

    for (const [socketConfig] of createSocket.mock.calls) {
      expect(socketConfig.syncFullHistory).toBe(false);

      for (const syncType of [
        types.FULL,
        types.ON_DEMAND,
        null,
        undefined,
        999,
      ]) {
        expect(socketConfig.shouldSyncHistoryMessage!({ syncType })).toBe(
          false
        );
      }

      expect(
        socketConfig.shouldSyncHistoryMessage!({
          syncType: types.INITIAL_BOOTSTRAP,
        })
      ).toBe(true);
    }

    await sockets[1]!.ev.listeners("connection.update")[0]!({
      connection: "open",
    });
    expect(onConnected).toHaveBeenCalledTimes(2);
    expect(createSocket).toHaveBeenCalledTimes(2);
  });

  test.each([
    ["QR refs attempts ended", 408, true],
    ["Timed Out", 408, true],
    ["Connection was lost", 408, true],
    ["Stream Errored (restart required)", 515, true],
    ["Logged Out", 401, false],
  ])(
    "reports safe disconnect diagnostics for %s",
    async (message, code, reconnect) => {
      const onDisconnected = mock();

      const handle = await createWhatsAppSocket({
        onDisconnected,
        onMessage: async () => {},
      });

      await handle.start();
      emit(0, {
        connection: "close",
        lastDisconnect: { error: { message, output: { statusCode: code } } },
      });
      await flush();
      const line = disconnectLines(warnSpy)[0]!;
      const diagnostic = JSON.parse(line.slice(line.indexOf("{")));
      expect(diagnostic).toEqual({
        cause: null,
        code,
        message,
        reconnect,
        timestamp: expect.any(String),
      });
      expect(Number.isFinite(Date.parse(diagnostic.timestamp))).toBe(true);
      expect(onDisconnected).toHaveBeenCalledTimes(1);
      expect(createSocket).toHaveBeenCalledTimes(reconnect ? 2 : 1);
    }
  );

  test("redacts arbitrary error payloads but preserves safe transport causes", async () => {
    const handle = await createWhatsAppSocket({ onMessage: async () => {} });
    await handle.start();

    const secret =
      "qr-payload auth-token private-message 123@s.whatsapp.net\nforged-log";

    for (const field of ["cause", "data"]) {
      emit(sockets.length - 1, {
        connection: "close",
        lastDisconnect: {
          error: {
            message: `WebSocket Error (${secret})`,
            output: { payload: secret, statusCode: 408 },
            [field]: { code: "ECONNRESET", message: secret, stack: secret },
          },
        },
      });
      await flush();
    }

    emit(sockets.length - 1, {
      connection: "close",
      lastDisconnect: {
        error: { cause: { code: secret, message: secret }, message: secret },
      },
    });
    await flush();
    const lines = disconnectLines(warnSpy);
    expect(lines).toHaveLength(3);

    for (const line of lines) {
      const diagnostic = JSON.parse(line.slice(line.indexOf("{")));
      expect(diagnostic.message).toBe("[redacted]");
      expect(line).not.toContain(secret);
      expect(diagnostic.cause).toBe(
        diagnostic.code === 408 ? "ECONNRESET" : "[redacted]"
      );
    }
  });

  test("a QR write that races a socket close leaves no QR file", async () => {
    let handle: Awaited<ReturnType<typeof createWhatsAppSocket>> | null = null;
    const qrCodes = createWhatsAppQrQueue(null, () => handle?.generation ?? -1);

    handle = await createWhatsAppSocket({
      onDisconnected: () => {
        void qrCodes.clear();
      },
      onMessage: async () => {},
      onQr: (qr, generation) => {
        void qrCodes.write(qr, generation);
      },
    });

    await handle.start();
    emit(0, { qr: "dead-qr" });
    emit(0, TIMEOUT_CLOSE);
    await qrCodes.clear();

    expect(await pathExists(getWhatsAppQrCodePath(null))).toBe(false);
  });

  test("ignores a QR event from an old socket generation", async () => {
    let current = 2;
    const qrCodes = createWhatsAppQrQueue(null, () => current);

    await qrCodes.write("old-qr", 1);
    expect(await pathExists(getWhatsAppQrCodePath(null))).toBe(false);

    await qrCodes.write("new-qr", 2);
    expect(await readFile(getWhatsAppQrCodePath(null), "utf8")).toBe("new-qr");

    current = 3;
    await qrCodes.write("late-qr", 2);
    expect(await readFile(getWhatsAppQrCodePath(null), "utf8")).toBe("new-qr");
  });

  test("starts the socket on Baileys' default version when the lookup fails", async () => {
    const handle = await createWhatsAppSocket({ onMessage: async () => {} });
    await handle.start();

    expect(createSocket.mock.calls[0]![0].version).toEqual(
      baileys.DEFAULT_CONNECTION_CONFIG.version
    );
  });

  test("ends the previous socket and waits before reconnecting on 408", async () => {
    const handle = await createWhatsAppSocket({ onMessage: async () => {} });
    await handle.start();

    expect(createSocket).toHaveBeenCalledTimes(1);

    emit(0, TIMEOUT_CLOSE);
    await flush();

    expect(delays).toEqual([1000]);
    expect(sockets[0]?.end).toHaveBeenCalled();
    expect(createSocket).toHaveBeenCalledTimes(2);
  });

  test("ignores a second close on the same socket so reconnect does not storm", async () => {
    const handle = await createWhatsAppSocket({ onMessage: async () => {} });
    await handle.start();

    emit(0, TIMEOUT_CLOSE);
    emit(0, TIMEOUT_CLOSE);
    await flush();

    expect(createSocket).toHaveBeenCalledTimes(2);
    expect(delays).toEqual([1000]);
  });

  test("does not reconnect after logout", async () => {
    const handle = await createWhatsAppSocket({ onMessage: async () => {} });
    await handle.start();

    emit(0, LOGGED_OUT_CLOSE);
    await flush();

    expect(createSocket).toHaveBeenCalledTimes(1);
    expect(delays).toEqual([]);
  });

  test.each([
    ["123:2@s.whatsapp.net", "456:2@lid"],
    ["456:2@lid", "123:2@s.whatsapp.net"],
  ])(
    "decrypts linked-device messages after %s switches to %s",
    async (originalJid, migratedJid) => {
      const handle = await createWhatsAppSocket({ onMessage: async () => {} });
      await handle.start();
      const config = createSocket.mock.calls[0]![0];
      const receiver = config.auth!;
      receiver.creds.me = { id: "123:9@s.whatsapp.net", lid: "456:9@lid" };

      const { state: sender } = await usePrivateMultiFileAuthState(
        join(tempConfigDir, "sender")
      );

      const logger = createBaileysLogger();

      for (const state of [sender, receiver]) {
        state.keys = baileys.addTransactionCapability(
          state.keys,
          logger,
          baileys.DEFAULT_CONNECTION_CONFIG.transactionOpts
        );
      }

      const makeRepository =
        baileys.DEFAULT_CONNECTION_CONFIG.makeSignalRepository;

      const sending = makeRepository(sender, logger);
      const receiving = config.makeSignalRepository!(receiver, logger);
      const destination = "123:9@s.whatsapp.net";
      const { creds } = receiver;
      const preKey = baileys.Curve.generateKeyPair();
      await receiver.keys.set({ "pre-key": { "1": preKey } });
      await sending.injectE2ESession({
        jid: destination,
        session: {
          identityKey: baileys.generateSignalPubKey(
            creds.signedIdentityKey.public
          ),
          preKey: {
            keyId: 1,
            publicKey: baileys.generateSignalPubKey(preKey.public),
          },
          registrationId: creds.registrationId,
          signedPreKey: {
            keyId: creds.signedPreKey.keyId,
            publicKey: baileys.generateSignalPubKey(
              creds.signedPreKey.keyPair.public
            ),
            signature: creds.signedPreKey.signature,
          },
        },
      });

      const first = await sending.encryptMessage({
        data: Buffer.from("first"),
        jid: destination,
      });

      await receiving.decryptMessage({ jid: originalJid, ...first });

      const ack = await receiving.encryptMessage({
        data: Buffer.from("ack"),
        jid: originalJid,
      });

      await sending.decryptMessage({ jid: destination, ...ack });

      // A stale session at the new address fails MAC verification; the original still works.
      const stale = await sender.keys.get("session", [
        sending.jidToSignalProtocolAddress(destination),
      ]);

      await receiver.keys.set({
        session: {
          [receiving.jidToSignalProtocolAddress(migratedJid)]:
            stale[sending.jidToSignalProtocolAddress(destination)],
        },
      });
      const errorSpy = spyOn(console, "error").mockImplementation(() => {});

      try {
        const message = await sending.encryptMessage({
          data: Buffer.from("after migration"),
          jid: destination,
        });

        expect(message.type).toBe("msg");
        await expect(
          receiving.decryptMessage({ jid: "456:3@lid", ...message })
        ).rejects.toThrow();
        await expect(
          receiving.decryptMessage({ jid: "789:2@lid", ...message })
        ).rejects.toThrow();
        const corrupted = Buffer.from(message.ciphertext);
        corrupted[corrupted.length - 1] += 1;
        await expect(
          receiving.decryptMessage({
            ...message,
            ciphertext: corrupted,
            jid: migratedJid,
          })
        ).rejects.toThrow();

        const plaintext = await receiving.decryptMessage({
          jid: migratedJid,
          ...message,
        });

        expect(Buffer.from(plaintext).toString()).toBe("after migration");
        const errorsAfterRecovery = errorSpy.mock.calls.length;

        const next = await sending.encryptMessage({
          data: Buffer.from("next"),
          jid: destination,
        });

        expect(
          Buffer.from(
            await receiving.decryptMessage({ jid: migratedJid, ...next })
          ).toString()
        ).toBe("next");
        expect(errorSpy.mock.calls.length).toBe(errorsAfterRecovery);
        // The alternate session must retain replay protection and device isolation.
        await expect(
          receiving.decryptMessage({ jid: migratedJid, ...next })
        ).rejects.toThrow();
      } finally {
        errorSpy.mockRestore();
        sending.close?.();
        receiving.close?.();
      }
    }
  );

  test("clears old-socket listeners on reconnect so upserts cannot leak", async () => {
    const received: string[] = [];

    const handle = await createWhatsAppSocket({
      onMessage: async (data) => {
        received.push(data.text);
      },
    });

    await handle.start();

    const oldSocket = sockets[0];
    expect(oldSocket?.ev.listenerCount("messages.upsert")).toBe(1);

    emit(0, TIMEOUT_CLOSE);
    await flush();

    expect(createSocket).toHaveBeenCalledTimes(2);
    expect(oldSocket?.ev.listenerCount("messages.upsert")).toBe(0);
    expect(oldSocket?.ev.listenerCount("connection.update")).toBe(0);
    expect(sockets[1]?.ev.listenerCount("messages.upsert")).toBe(1);

    sockets[0]?.ev.emit("messages.upsert", SAMPLE_UPSERT);
    await flush();
    expect(received).toEqual([]);

    sockets[1]?.ev.emit("messages.upsert", SAMPLE_UPSERT);
    await flush();
    expect(received).toEqual(["hello from whatsapp"]);
  });

  test("awaits socket.end during stop before returning", async () => {
    const handle = await createWhatsAppSocket({ onMessage: async () => {} });
    await handle.start();

    expect(endResolvers).toHaveLength(1);

    let stopDone = false;

    const stopPromise = handle.stop().then(() => {
      stopDone = true;
      endOrder.push("stop-done");
    });

    await flush();
    expect(stopDone).toBe(false);
    expect(sockets[0]?.end).toHaveBeenCalled();
    expect(sockets[0]?.ev.listenerCount("messages.upsert")).toBe(0);

    endResolvers[0]?.();
    await stopPromise;
    await flush();

    expect(stopDone).toBe(true);
    expect(endOrder).toEqual(["end:1", "stop-done"]);
    expect(createSocket).toHaveBeenCalledTimes(1);
    expect(delays).toEqual([]);
  });
});

type TestConnectionUpdate = {
  connection?: "close" | "connecting" | "open";
  lastDisconnect?: {
    error?: {
      cause?: unknown;
      data?: unknown;
      message?: string;
      output?: { payload?: string; statusCode?: number };
    };
  };
  qr?: string;
};

function disconnectLines(warnSpy: ReturnType<typeof spyOn>): string[] {
  return warnSpy.mock.calls
    .map(([line]: unknown[]) => String(line))
    .filter((line: string) => line.includes('"reconnect":'));
}

function emit(index: number, update: TestConnectionUpdate) {
  sockets[index]?.ev.emit("connection.update", update);
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 10; turn += 1) {
    await flush();
  }
}

describe("WhatsApp Web version", () => {
  let warnSpy: ReturnType<typeof spyOn>;
  let previousConfigDir: string | undefined;
  let tempConfigDir: string;

  beforeEach(async () => {
    createSocket.mockClear();
    fetchVersion.mockReset();
    fetchVersion.mockImplementation(fetchVersionOffline);
    fetchLiveVersion.mockReset();
    fetchLiveVersion.mockImplementation(fetchVersionOffline);
    resetWhatsAppWebVersionForTests();
    previousConfigDir = process.env.NAKAMA_CONFIG_DIR;
    tempConfigDir = await mkdtemp(join(tmpdir(), "nakama-wa-version-"));
    process.env.NAKAMA_CONFIG_DIR = tempConfigDir;
    warnSpy = spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(async () => {
    warnSpy.mockRestore();
    fetchVersion.mockImplementation(fetchVersionOffline);
    fetchLiveVersion.mockImplementation(fetchVersionOffline);
    resetWhatsAppWebVersionForTests();

    if (previousConfigDir === undefined) {
      delete process.env.NAKAMA_CONFIG_DIR;
    } else {
      process.env.NAKAMA_CONFIG_DIR = previousConfigDir;
    }

    await rm(tempConfigDir, { force: true, recursive: true });
  });

  async function startedVersion(): Promise<baileys.WAVersion | undefined> {
    const handle = await createWhatsAppSocket({ onMessage: async () => {} });
    await handle.start();

    return createSocket.mock.calls.at(-1)![0].version;
  }

  test("links with the fetched version and reuses it on the next start", async () => {
    fetchVersion.mockImplementation(async () => ({ version: [2, 3000, 1] }));

    expect(await startedVersion()).toEqual([2, 3000, 1]);
    expect(await startedVersion()).toEqual([2, 3000, 1]);
    expect(fetchVersion).toHaveBeenCalledTimes(1);
  });

  test("prefers the version WhatsApp serves over the Baileys repository", async () => {
    fetchLiveVersion.mockImplementation(async () => ({
      version: [2, 3000, 9],
    }));
    fetchVersion.mockImplementation(async () => ({ version: [2, 3000, 1] }));

    expect(await startedVersion()).toEqual([2, 3000, 9]);
    expect(fetchVersion).not.toHaveBeenCalled();
  });

  test("uses the Baileys repository when WhatsApp reports a lookup error", async () => {
    fetchLiveVersion.mockImplementation(async () => ({
      error: { message: "Could not find client revision" },
      version: [2, 1, 1],
    }));
    fetchVersion.mockImplementation(async () => ({ version: [2, 3000, 1] }));

    expect(await startedVersion()).toEqual([2, 3000, 1]);
  });

  test("keeps the last live version when a later lookup fails", async () => {
    const now = Date.now();
    const clock = spyOn(Date, "now").mockReturnValue(now);

    try {
      fetchLiveVersion.mockImplementation(async () => ({
        version: [2, 3000, 9],
      }));
      await startedVersion();
      fetchLiveVersion.mockImplementation(fetchVersionOffline);
      fetchVersion.mockImplementation(async () => ({ version: [2, 3000, 1] }));
      clock.mockReturnValue(now + 7 * 60 * 60 * 1000);

      expect(await startedVersion()).toEqual([2, 3000, 9]);
      expect(fetchLiveVersion).toHaveBeenCalledTimes(2);
    } finally {
      clock.mockRestore();
    }
  });

  describe("after WhatsApp refuses the version", () => {
    const REFUSED_CLOSE = {
      connection: "close" as const,
      lastDisconnect: {
        error: { message: "Connection Failure", output: { statusCode: 405 } },
      },
    };

    let now: number;
    let clock: ReturnType<typeof spyOn>;

    beforeEach(() => {
      sockets.length = 0;
      now = Date.now();
      clock = spyOn(Date, "now").mockImplementation(() => now);
    });

    afterEach(() => {
      jest.useRealTimers();
      clock.mockRestore();
    });

    async function startRefusable(onRefused?: () => void) {
      const handle = await createWhatsAppSocket({
        onMessage: async () => {},
        onRefused,
      });

      await handle.start();
      jest.useFakeTimers();

      return handle;
    }

    async function refuse() {
      await closeAndReconnect(REFUSED_CLOSE);
    }

    async function closeAndReconnect(update: TestConnectionUpdate) {
      emit(sockets.length - 1, update);
      await settle();
      jest.advanceTimersByTime(30_000);
      await settle();
    }

    function lastVersion() {
      return createSocket.mock.calls.at(-1)![0].version;
    }

    test("reconnects with a newly looked up version", async () => {
      fetchLiveVersion.mockImplementation(async () => ({
        version: [2, 3000, 1],
      }));
      await startRefusable();
      fetchLiveVersion.mockImplementation(async () => ({
        version: [2, 3000, 2],
      }));
      now += 61_000;
      await refuse();

      expect(lastVersion()).toEqual([2, 3000, 2]);
    });

    test("tries the Baileys version when WhatsApp still serves the refused one", async () => {
      fetchLiveVersion.mockImplementation(async () => ({
        version: [2, 3000, 2],
      }));
      fetchVersion.mockImplementation(async () => ({ version: [2, 3000, 1] }));
      await startRefusable();
      now += 61_000;
      await refuse();

      expect(lastVersion()).toEqual([2, 3000, 1]);
    });

    test("looks up at most once a minute", async () => {
      fetchLiveVersion.mockImplementation(async () => ({
        version: [2, 3000, 1],
      }));
      await startRefusable();
      await refuse();
      await refuse();
      expect(createSocket).toHaveBeenCalledTimes(3);
      expect(fetchLiveVersion).toHaveBeenCalledTimes(1);

      now += 61_000;
      await refuse();
      expect(fetchLiveVersion).toHaveBeenCalledTimes(2);
    });

    test("other disconnects keep the cached version", async () => {
      fetchLiveVersion.mockImplementation(async () => ({
        version: [2, 3000, 1],
      }));
      await startRefusable();
      now += 61_000;
      await closeAndReconnect(TIMEOUT_CLOSE);

      expect(createSocket).toHaveBeenCalledTimes(2);
      expect(fetchLiveVersion).toHaveBeenCalledTimes(1);
    });

    test("reports repeated refusals, and a QR code starts the count again", async () => {
      const onRefused = mock();
      await startRefusable(onRefused);
      await refuse();
      expect(onRefused).not.toHaveBeenCalled();
      await refuse();
      expect(onRefused).toHaveBeenCalledTimes(1);

      emit(sockets.length - 1, { qr: "fresh-qr" });
      await refuse();
      expect(onRefused).toHaveBeenCalledTimes(1);
    });

    test("falls back to Baileys default after both live and Baileys versions are refused", async () => {
      fetchLiveVersion.mockImplementation(async () => ({
        version: [2, 3000, 9],
      }));
      fetchVersion.mockImplementation(async () => ({ version: [2, 3000, 1] }));

      await startRefusable();
      expect(lastVersion()).toEqual([2, 3000, 9]);

      now += 61_000;
      await refuse();
      expect(lastVersion()).toEqual([2, 3000, 1]);

      now += 61_000;
      await refuse();
      expect(lastVersion()).toEqual(baileys.DEFAULT_CONNECTION_CONFIG.version);
    });
  });

  test("falls back to the Baileys default when the fetch reports an error", async () => {
    fetchVersion.mockImplementation(async () => ({
      error: new Error("Not Found"),
      version: [2, 1, 1],
    }));

    expect(await startedVersion()).toEqual(
      baileys.DEFAULT_CONNECTION_CONFIG.version
    );
  });

  test("falls back to the Baileys default when the fetch times out", async () => {
    fetchVersion.mockImplementation(() => new Promise(() => {}));
    const handle = await createWhatsAppSocket({ onMessage: async () => {} });
    jest.useFakeTimers();

    try {
      const started = handle.start();
      // One deadline for each of the two lookups.
      jest.advanceTimersByTime(10_000);
      await settle();
      jest.advanceTimersByTime(10_000);
      await started;
    } finally {
      jest.useRealTimers();
    }

    expect(createSocket.mock.calls.at(-1)![0].version).toEqual(
      baileys.DEFAULT_CONNECTION_CONFIG.version
    );
  });

  test("retries a failed lookup after the retry window, not on every start", async () => {
    const now = Date.now();
    const clock = spyOn(Date, "now").mockReturnValue(now);

    try {
      await startedVersion();
      await startedVersion();
      expect(fetchVersion).toHaveBeenCalledTimes(1);

      fetchVersion.mockImplementation(async () => ({ version: [2, 3000, 2] }));
      clock.mockReturnValue(now + 6 * 60 * 1000);

      expect(await startedVersion()).toEqual([2, 3000, 2]);
      expect(fetchVersion).toHaveBeenCalledTimes(2);
    } finally {
      clock.mockRestore();
    }
  });
});

describe("summarizeMissingTextPayload", () => {
  test("keeps structural metadata without raw payload content or JIDs", () => {
    const privateMessage = "private contact card";
    const remoteJid = "6281379292556@s.whatsapp.net";
    const participant = "6281111111111@s.whatsapp.net";

    const summary = summarizeMissingTextPayload({
      key: {
        fromMe: false,
        id: "message-123",
        participant,
        remoteJid,
      },
      message: {
        conversation: privateMessage,
      },
      messageStubType: 1,
    });

    expect(summary).toContain('"id":"message-123"');
    expect(summary).toContain('"messageBytes":');
    expect(summary).toContain("***2556@s.whatsapp.net");
    expect(summary).toContain("***1111@s.whatsapp.net");
    expect(summary).not.toContain(privateMessage);
    expect(summary).not.toContain(remoteJid);
    expect(summary).not.toContain(participant);
  });
});
