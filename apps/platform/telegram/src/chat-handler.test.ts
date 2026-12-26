import {
  afterEach,
  describe,
  expect,
  setDefaultTimeout,
  spyOn,
  test,
} from "bun:test";
import path from "node:path";
import type { NakamaClient } from "@nakama/client";
import { NakamaApiError } from "@nakama/core/api-error";
import {
  hasActiveStreams,
  resetActiveStreamsForTests,
} from "@nakama/core/channel-active-stream";
import { ChannelSessionStore as SessionStore } from "@nakama/core/channel-session-store";
import type { AgentQuestionnaire, ChatMessage } from "@nakama/core/contract";
import {
  listTelegramAccessRequests,
  TELEGRAM_AGENT_GROUP_GONE,
} from "@nakama/core/telegram-config";
import type { Context } from "grammy";
import {
  UNSUPPORTED_DOCUMENT_TYPES_REPLY,
  UNSUPPORTED_MEDIA_REPLY,
} from "./attachments";
import { TelegramAuthStore } from "./auth-store";
import {
  createChatHandler,
  formatReplyDraft,
  resetChatLocksForTests,
} from "./chat-handler";
import {
  createMessageContext,
  createMockClient,
  createMultiTestOrgs,
  createTestOrgStore,
  TEST_BOT_INFO,
  withTempHome,
  writeTelegramConfigIni,
} from "./test-helpers";

const TEST_CONFIG = {
  botToken: "1234567890:TEST",
  orgId: null,
  profileId: "default",
};

const PAIRING_CODE = "A1B2C3D4E5F60718293A4B5C6D7E8F90";

const LIVE_CODE_EXPIRY = new Date(Date.now() + 10 * 60 * 1000).toISOString();

const WRONG_PAIRING_CODE = "0".repeat(32);

// These handler tests run in ~0.2s locally but occasionally exceed the 5000ms
// default under CI's concurrent all-workspace load. Give them more headroom.
setDefaultTimeout(10_000);

afterEach(() => {
  resetActiveStreamsForTests();
  resetChatLocksForTests();
});

async function createTestHandler(
  homeDir: string,
  options: Omit<
    Parameters<typeof createChatHandler>[0],
    "authStore" | "client" | "sessionStore" | "orgStore"
  > = { config: TEST_CONFIG, getBotInfo: () => TEST_BOT_INFO },
  clientOptions: Parameters<typeof createMockClient>[0] = {}
) {
  const authStore = new TelegramAuthStore(null);
  await authStore.reload();
  const mock = createMockClient(clientOptions);

  const sessionStore = new SessionStore(
    path.join(homeDir, ".nakama", "telegram", "chat-sessions.json")
  );

  const orgStore = createTestOrgStore(homeDir);
  await orgStore.load();

  const handler = createChatHandler({
    ...options,
    authStore,
    client: mock.client,
    orgStore,
    sessionStore,
  });

  return { ...mock, authStore, handler, orgStore, sessionStore };
}

/** Runs `run` with a handler in a temp home where user 4242 is allowlisted. */
function withAllowlistedUser<T>(
  clientOptions: Parameters<typeof createMockClient>[0],
  run: (
    test: Awaited<ReturnType<typeof createTestHandler>>,
    homeDir: string
  ) => Promise<T>
): Promise<T> {
  return withTempHome(async (homeDir) => {
    await writeTelegramConfigIni(homeDir, {
      allowedUserIds: [4242],
      botToken: "1234567890:TEST",
    });

    return run(
      await createTestHandler(homeDir, { config: TEST_CONFIG }, clientOptions),
      homeDir
    );
  });
}

async function waitForCondition(
  condition: () => boolean,
  message: string,
  options: { timeoutMs?: number; intervalMs?: number } = {}
): Promise<void> {
  // Prefer real intervals over setTimeout(0) spins — under CI's concurrent
  // workspace load, session I/O can easily take tens of ms before sendStream runs.
  const timeoutMs = options.timeoutMs ?? 2000;
  const intervalMs = options.intervalMs ?? 10;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (condition()) {
      return;
    }

    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  throw new Error(message);
}

describe("createChatHandler group chats", () => {
  test("ignores plain group messages without mention", async () => {
    await withTempHome(async (homeDir) => {
      const privateMessage = "private 🔒 message";
      const previousDebug = process.env.NAKAMA_CH_DEBUG;
      process.env.NAKAMA_CH_DEBUG = "1";
      const log = spyOn(console, "log").mockImplementation(() => {});

      try {
        await writeTelegramConfigIni(homeDir, {
          botToken: "1234567890:TEST",
          pairedUserIds: [42],
        });

        const { calls, handler: handleMessage } =
          await createTestHandler(homeDir);

        const { ctx, replies } = createMessageContext({
          chatId: -100_123,
          chatType: "supergroup",
          text: privateMessage,
          userId: 42,
        });

        await handleMessage(ctx);

        const output = log.mock.calls
          .map((args) => args.map(String).join(" "))
          .join("\n");

        expect(replies).toEqual([]);
        expect(calls.createSession).toBe(0);
        expect(calls.sendStream).toBe(0);
        expect(output).toContain(
          `textBytes=${Buffer.byteLength(privateMessage, "utf8")}`
        );
        expect(output).not.toContain(privateMessage);
        expect(output).toContain("userId=42");
        expect(output).toContain("chatId=-100123");
      } finally {
        log.mockRestore();

        if (previousDebug === undefined) {
          delete process.env.NAKAMA_CH_DEBUG;
        } else {
          process.env.NAKAMA_CH_DEBUG = previousDebug;
        }
      }
    });
  });

  test("a group command for another bot is left to that bot", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        pairedUserIds: [42],
      });

      const { calls, handler: handleMessage } =
        await createTestHandler(homeDir);

      for (const text of [
        "/compact@otherbot",
        "/help@otherbot",
        "/ban@otherbot spammer",
      ]) {
        const { ctx, replies } = createMessageContext({
          chatId: -100_123,
          chatType: "supergroup",
          text,
          userId: 42,
        });

        await handleMessage(ctx);

        expect(replies).toEqual([]);
      }

      expect(calls.compact).toBe(0);

      const { ctx, replies } = createMessageContext({
        chatId: -100_123,
        chatType: "supergroup",
        text: "/compact@MyBot",
        userId: 42,
      });

      await handleMessage(ctx);

      expect(calls.compact).toBe(1);
      expect(replies).toHaveLength(1);
    });
  });

  test("group @mention triggers agent when user is paired", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        pairedUserIds: [42],
      });

      const { calls, handler: handleMessage } =
        await createTestHandler(homeDir);

      const { ctx, replies, replyOptions } = createMessageContext({
        chatId: -100_123,
        chatType: "supergroup",
        entities: [{ length: 6, offset: 0, type: "mention" }],
        text: "@mybot hello",
        userId: 42,
      });

      await handleMessage(ctx);

      expect(calls.createSession).toBe(1);
      expect(calls.sendStream).toBe(1);
      expect(replies.at(-1)).toBe("Agent reply");
      expect(replyOptions.at(-1)).toEqual({ parse_mode: "HTML" });
    });
  });

  async function createGroupBot(homeDir: string) {
    await writeTelegramConfigIni(homeDir, {
      botToken: "1234567890:TEST",
      pairedUserIds: [42],
    });

    const created = await createTestHandler(
      homeDir,
      {
        config: {
          ...TEST_CONFIG,
          agentGroupId: "group_1",
          owner: { orgId: "org_1", profileId: "alpha" },
        },
        getBotInfo: () => TEST_BOT_INFO,
      },
      { profiles: [{ id: "alpha", isDefault: true, name: "Alpha" }] }
    );

    const opened: (string | null)[] = [];

    created.client.openTelegramAgentGroupSession = async (input) => {
      opened.push(input.sessionId);

      return {
        sessionId:
          input.sessionId ??
          `group_session_${opened.filter((id) => id === null).length}`,
      };
    };

    const posted: { content: string; sessionId: string }[] = [];

    created.client.postTelegramAgentGroupMessage = async (input) => {
      posted.push(input);

      return {
        failed: false,
        replies: [
          { author: "@writer", content: "draft ready" },
          { author: "@editor", content: "looks good" },
        ],
      };
    };

    const timestamp = "2026-01-01T00:00:00.000Z";
    created.client.listSessions = async () => ({
      sessions: [
        {
          active: false,
          branchMessageIndex: null,
          channel: "telegram",
          createdAt: timestamp,
          id: "session_test",
          messageCount: 0,
          parentSessionId: null,
          pinned: false,
          preview: null,
          profileId: "alpha",
          sortPosition: null,
          title: null,
          updatedAt: timestamp,
        },
      ],
    });

    const send = async (
      text: string | undefined,
      extra: Partial<Parameters<typeof createMessageContext>[0]> = {}
    ) => {
      const { ctx, replies } = createMessageContext({
        chatId: -100_123,
        chatType: "supergroup",
        entities: [{ length: 6, offset: 0, type: "mention" }],
        text,
        userId: 42,
        ...extra,
      });

      await created.handler(ctx);

      return replies;
    };

    return { ...created, opened, posted, send };
  }

  test("a group bot keeps longer usernames in the agent message", async () => {
    await withTempHome(async (homeDir) => {
      const { posted, send } = await createGroupBot(homeDir);

      await send("@MyBot compare @mybot_backup and @mybot2");

      expect(posted.map((message) => message.content)).toEqual([
        "compare @mybot_backup and @mybot2",
      ]);
    });
  });

  test("a bot that answers for an Agent Group posts there and names each reply", async () => {
    await withTempHome(async (homeDir) => {
      const { calls, opened, posted, send } = await createGroupBot(homeDir);

      const replies = await send("@mybot @all write the launch post");

      expect(replies.slice(-2)).toEqual([
        "@writer\ndraft ready",
        "@editor\nlooks good",
      ]);
      expect(calls.sendStream).toBe(0);

      await send("@mybot @writer shorter");

      const multiline =
        "@writer review:\n\nif ready:\n    print(1)\n\tprint(2)";

      await send("@mybot " + multiline);

      // The same group chat, and only the user's words reach it.
      expect(opened).toEqual([null, "group_session_1", "group_session_1"]);
      expect(posted).toEqual([
        expect.objectContaining({
          content: "@all write the launch post",
          sessionId: "group_session_1",
        }),
        expect.objectContaining({
          content: "@writer shorter",
          sessionId: "group_session_1",
        }),
        expect.objectContaining({
          content: multiline,
          sessionId: "group_session_1",
        }),
      ]);
    });
  });

  test("the group session is saved before the run, and /new starts another", async () => {
    await withTempHome(async (homeDir) => {
      const { client, opened, send } = await createGroupBot(homeDir);

      client.postTelegramAgentGroupMessage = async () => {
        throw new Error("the turn failed");
      };

      await send("@mybot first");
      await send("@mybot second");

      expect(opened).toEqual([null, "group_session_1"]);

      await send("/new@mybot");
      await send("@mybot third");

      expect(opened.at(-1)).toBeNull();
    });
  });

  test("/stop ends a group run", async () => {
    await withTempHome(async (homeDir) => {
      const { client, send } = await createGroupBot(homeDir);

      const started = Promise.withResolvers<void>();

      client.postTelegramAgentGroupMessage = (_input, signal) =>
        new Promise((_resolve, reject) => {
          started.resolve();
          signal.addEventListener("abort", () => reject(signal.reason));
        });

      const running = send("@mybot @all write the launch post");

      await started.promise;

      expect(await send("/stop@mybot")).not.toContain("Nothing to stop.");
      expect((await running).at(-1)).toBe("Stopped.");
    });
  });

  test("a group that is gone hands the message to the bot's agent", async () => {
    await withTempHome(async (homeDir) => {
      const { calls, client, send } = await createGroupBot(homeDir);

      client.openTelegramAgentGroupSession = async () => {
        throw new NakamaApiError("no group", 409, undefined, undefined, {
          code: TELEGRAM_AGENT_GROUP_GONE,
        });
      };

      await send("@mybot hello");

      expect(calls.sendStream).toBe(1);
    });
  });

  test("/new starts a new agent session once the group is gone", async () => {
    await withTempHome(async (homeDir) => {
      const { calls, client, send } = await createGroupBot(homeDir);

      const openGroup = spyOn(
        client,
        "openTelegramAgentGroupSession"
      ).mockImplementation(async () => {
        throw new NakamaApiError("no group", 409, undefined, undefined, {
          code: TELEGRAM_AGENT_GROUP_GONE,
        });
      });

      expect(await send("@mybot hello")).toHaveLength(2);
      expect(calls.createSession).toBe(1);

      await send("/new@mybot");
      expect(calls.createSession).toBe(2);

      expect(await send("@mybot hello again")).toHaveLength(1);
      expect(calls.sendStream).toBe(2);
      expect(openGroup).toHaveBeenCalledTimes(1);

      await send("/compact@mybot");
      expect(calls.compact).toBe(1);
      expect(calls.createSession).toBe(2);
    });
  });

  test("/clear sends the notice before it can clear another chat's agent session", async () => {
    await withTempHome(async (homeDir) => {
      const { client, send, sessionStore } = await createGroupBot(homeDir);
      const otherChat = { chatId: -100_124 };
      const sessionId = "session_test";

      sessionStore.set(String(otherChat.chatId), {
        profileId: "alpha",
        sessionId,
        updatedAt: new Date().toISOString(),
      });
      await sessionStore.save();

      const clear = spyOn(
        client.createChatSession(sessionId, "telegram"),
        "clear"
      );

      client.openTelegramAgentGroupSession = async () => {
        throw new NakamaApiError("no group", 409, undefined, undefined, {
          code: TELEGRAM_AGENT_GROUP_GONE,
        });
      };

      const [notice] = await send("@mybot hello");
      const replies = await send("/clear@mybot", otherChat);

      expect(clear).not.toHaveBeenCalled();
      expect(replies).toEqual([notice]);

      await send("/clear@mybot", otherChat);

      expect(clear).toHaveBeenCalledTimes(1);
    });
  });

  test("/clear queued before the group is gone notice keeps the agent session", async () => {
    await withTempHome(async (homeDir) => {
      const { calls, client, send, sessionStore } =
        await createGroupBot(homeDir);

      const sessionId = "session_test";

      sessionStore.set("-100123", {
        profileId: "alpha",
        sessionId,
        updatedAt: new Date().toISOString(),
      });
      await sessionStore.save();

      const clear = spyOn(
        client.createChatSession(sessionId, "telegram"),
        "clear"
      );

      client.openTelegramAgentGroupSession = async () => {
        throw new NakamaApiError("no group", 409, undefined, undefined, {
          code: TELEGRAM_AGENT_GROUP_GONE,
        });
      };

      await Promise.all([send("@mybot hello"), send("/clear@mybot")]);

      expect(calls.sendStream).toBe(1);
      expect(calls.createSession).toBe(0);
      expect(clear).not.toHaveBeenCalled();
    });
  });

  test("each chat gets one notice when the group is gone", async () => {
    await withTempHome(async (homeDir) => {
      const { calls, client, getLastStreamInput, handler, posted, send } =
        await createGroupBot(homeDir);

      const openGroup = spyOn(
        client,
        "openTelegramAgentGroupSession"
      ).mockImplementation(async () => {
        throw new NakamaApiError("no group", 409, undefined, undefined, {
          code: TELEGRAM_AGENT_GROUP_GONE,
        });
      });

      const discoveryReplies = await send("@mybot hello");

      expect(calls.createSession).toBe(1);

      const otherChat = { chatId: -100_124 };

      expect(await send("/new@mybot", otherChat)).toEqual(
        discoveryReplies.slice(0, 1)
      );
      expect(calls.createSession).toBe(1);

      await send("/new@mybot", otherChat);

      expect(calls.createSession).toBe(2);

      const photoChat = { chatId: -100_125 };

      const { ctx, replies } = createMessageContext({
        ...photoChat,
        chatType: "supergroup",
        replyToBot: true,
        userId: 42,
      });

      Object.assign(ctx.message!, { photo: [{ file_id: "photo-1" }] });
      Object.assign(ctx.api, {
        getFile: async () => ({ file_path: "photos/photo.png" }),
        token: "test-token",
      });

      const image = {
        data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        mediaType: "image/png",
      };

      const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(
        new Response(Buffer.from(image.data, "base64"), {
          headers: { "content-type": image.mediaType },
        })
      );

      try {
        await handler(ctx);
      } finally {
        fetchSpy.mockRestore();
      }

      expect(calls.sendStream).toBe(2);
      expect(getLastStreamInput()).toMatchObject({ images: [image] });
      expect(replies).toHaveLength(2);
      expect(replies).toEqual(discoveryReplies);
      expect(await send("@mybot hello again", photoChat)).toHaveLength(1);
      expect(openGroup).toHaveBeenCalledTimes(1);
      expect(posted).toHaveLength(0);

      const freshBot = await createGroupBot(homeDir);
      await freshBot.send("@mybot hello");
      expect(freshBot.opened).toEqual([null]);
    });
  });

  test("group topics create isolated sessions and fall back to the configured profile", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        pairedUserIds: [42],
        profileId: "research",
      });

      const {
        calls,
        getLastCreateSessionProfileId,
        sessionStore,
        handler: handleMessage,
      } = await createTestHandler(
        homeDir,
        {
          config: { ...TEST_CONFIG, profileId: "research" },
          getBotInfo: () => TEST_BOT_INFO,
        },
        {
          profiles: [
            { id: "default", isDefault: true, name: "Default Bot" },
            { id: "research", name: "Research Bot" },
          ],
        }
      );

      const topic10 = createMessageContext({
        chatId: -100_123,
        chatType: "supergroup",
        entities: [{ length: 6, offset: 0, type: "mention" }],
        messageThreadId: 10,
        text: "@mybot hello",
        userId: 42,
      });

      await handleMessage(topic10.ctx);

      const topic20 = createMessageContext({
        chatId: -100_123,
        chatType: "supergroup",
        entities: [{ length: 6, offset: 0, type: "mention" }],
        messageThreadId: 20,
        text: "@mybot hello",
        userId: 42,
      });

      await handleMessage(topic20.ctx);

      expect(calls.createSession).toBe(2);
      expect(getLastCreateSessionProfileId()).toBe("research");
      expect(sessionStore.get("g:-100123:t:10")?.profileId).toBe("research");
      expect(sessionStore.get("g:-100123:t:20")?.profileId).toBe("research");
      expect(sessionStore.get("-100123")).toBeUndefined();
    });
  });

  test("/profile in a group topic only switches that topic", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        pairedUserIds: [42],
      });

      const {
        getLastCreateSessionProfileId,
        sessionStore,
        orgStore,
        handler: handleMessage,
      } = await createTestHandler(homeDir, undefined, {
        profiles: [
          { id: "default", isDefault: true, name: "Default Bot" },
          { id: "research", name: "Research Bot" },
        ],
      });

      const switchTopic10 = createMessageContext({
        chatId: -100_123,
        chatType: "supergroup",
        messageThreadId: 10,
        text: "/profile research",
        userId: 42,
      });

      await handleMessage(switchTopic10.ctx);

      const topic20 = createMessageContext({
        chatId: -100_123,
        chatType: "supergroup",
        entities: [{ length: 6, offset: 0, type: "mention" }],
        messageThreadId: 20,
        text: "@mybot hello",
        userId: 42,
      });

      await handleMessage(topic20.ctx);

      expect(switchTopic10.replies).toEqual([
        "Now using Research Bot. Chat history reset.",
      ]);
      expect(sessionStore.get("g:-100123:t:10")?.profileId).toBe("research");
      expect(sessionStore.get("g:-100123:t:20")?.profileId).toBe("default");
      expect(getLastCreateSessionProfileId()).toBe("default");
      expect(orgStore.get("g:-100123")?.orgId).toBe("org_test");
    });
  });

  test("/profile list in a group topic shows that topic current profile", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        pairedUserIds: [42],
      });

      const { handler: handleMessage } = await createTestHandler(
        homeDir,
        undefined,
        {
          profiles: [
            { id: "default", isDefault: true, name: "Default Bot" },
            { id: "research", name: "Research Bot" },
          ],
        }
      );

      const switchTopic10 = createMessageContext({
        chatId: -100_123,
        chatType: "supergroup",
        messageThreadId: 10,
        text: "/profile research",
        userId: 42,
      });

      await handleMessage(switchTopic10.ctx);

      const listTopic10 = createMessageContext({
        chatId: -100_123,
        chatType: "supergroup",
        messageThreadId: 10,
        text: "/profile",
        userId: 42,
      });

      await handleMessage(listTopic10.ctx);

      expect(listTopic10.replies.join("\n")).toContain("Current: Research Bot");
    });
  });

  test("/status in a group topic names that topic's session", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        pairedUserIds: [42],
      });

      const { handler: handleMessage } = await createTestHandler(
        homeDir,
        undefined,
        {
          profiles: [
            {
              id: "default",
              isDefault: true,
              model: "local::base",
              name: "Default Bot",
            },
          ],
          providerConfigured: true,
        }
      );

      const topic = {
        chatId: -100_123,
        chatType: "supergroup" as const,
        messageThreadId: 10,
        userId: 42,
      };

      await handleMessage(createMessageContext({ ...topic, text: "/new" }).ctx);

      const status = createMessageContext({ ...topic, text: "/status" });
      await handleMessage(status.ctx);

      expect(status.replies.join("\n")).toBe(
        [
          "Server: ok",
          "Provider configured: yes",
          "Profile: Default Bot",
          "Provider: unknown",
          "Model: base",
          "Session: session_",
        ].join("\n")
      );
    });
  });

  // The owner's agent is listed only in the owner's org, not the active one.
  test("/status names the owner's agent from the owner's org", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        pairedUserIds: [42],
      });

      const { calls, handler: handleMessage } = await createTestHandler(
        homeDir,
        {
          config: {
            ...TEST_CONFIG,
            orgId: "org_test",
            owner: { orgId: "org_owner", profileId: "agent_owner" },
          },
        },
        {
          profiles: [{ id: "default", isDefault: true, name: "Default Bot" }],
          profilesByOrgId: {
            org_owner: [
              { id: "agent_owner", model: "local::owned", name: "Owner Bot" },
            ],
          },
          providerConfigured: true,
        }
      );

      const status = createMessageContext({ text: "/status", userId: 42 });
      const listedBefore = calls.listProfiles;
      await handleMessage(status.ctx);

      const statusText = status.replies.join("\n");
      expect(statusText).toContain("Profile: Owner Bot");
      expect(statusText).toContain("Model: owned");
      // One lookup finds the agent; status does not list profiles again.
      expect(calls.listProfiles - listedBefore).toBe(1);
    });
  });

  test("/status in a group topic reports that topic profile", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        pairedUserIds: [42],
      });

      const { handler: handleMessage } = await createTestHandler(
        homeDir,
        undefined,
        {
          profiles: [
            {
              id: "default",
              isDefault: true,
              model: "local::base",
              name: "Default Bot",
            },
            { id: "research", model: "local::research", name: "Research Bot" },
          ],
          providerConfigured: true,
        }
      );

      const switchTopic10 = createMessageContext({
        chatId: -100_123,
        chatType: "supergroup",
        messageThreadId: 10,
        text: "/profile research",
        userId: 42,
      });

      await handleMessage(switchTopic10.ctx);

      const statusTopic10 = createMessageContext({
        chatId: -100_123,
        chatType: "supergroup",
        messageThreadId: 10,
        text: "/status",
        userId: 42,
      });

      await handleMessage(statusTopic10.ctx);

      const statusText = statusTopic10.replies.join("\n");
      expect(statusText).toContain("Profile: Research Bot");
      expect(statusText).toContain("Model: research");
    });
  });

  test("/profile outside a topic keeps switching the group-level profile", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        pairedUserIds: [42],
      });

      const {
        getLastCreateSessionProfileId,
        sessionStore,
        handler: handleMessage,
      } = await createTestHandler(homeDir, undefined, {
        profiles: [
          { id: "default", isDefault: true, name: "Default Bot" },
          { id: "support", name: "Support Bot" },
        ],
      });

      const switchGroup = createMessageContext({
        chatId: -100_123,
        chatType: "supergroup",
        text: "/profile support",
        userId: 42,
      });

      await handleMessage(switchGroup.ctx);

      expect(getLastCreateSessionProfileId()).toBe("support");
      expect(sessionStore.get("-100123")?.profileId).toBe("support");
      expect(sessionStore.get("g:-100123:t:10")).toBeUndefined();
    });
  });

  test("/profile in a topic asks for /org before switching to another org", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        pairedUserIds: [42],
      });

      const authStore = new TelegramAuthStore(null);
      await authStore.reload();

      const { client, calls } = createMockClient({
        orgs: createMultiTestOrgs(),
        profilesByOrgId: {
          org_a: [{ id: "default", isDefault: true, name: "Default Bot" }],
          org_b: [{ id: "gary", isDefault: true, name: "Gary Vee" }],
        },
      });

      const sessionStore = new SessionStore(
        path.join(homeDir, ".nakama", "telegram", "chat-sessions.json")
      );

      const orgStore = createTestOrgStore(homeDir);
      await orgStore.load();
      orgStore.set("g:-100123", "org_a");
      await orgStore.save();

      const handleMessage = createChatHandler({
        authStore,
        client,
        config: TEST_CONFIG,
        getBotInfo: () => TEST_BOT_INFO,
        orgStore,
        sessionStore,
      });

      const switchTopic = createMessageContext({
        chatId: -100_123,
        chatType: "supergroup",
        messageThreadId: 10,
        text: "/profile garry-vee",
        userId: 42,
      });

      await handleMessage(switchTopic.ctx);

      expect(switchTopic.replies).toEqual([
        "That profile is in another org. Send /org first, then /profile.",
      ]);
      expect(orgStore.get("g:-100123")?.orgId).toBe("org_a");
      expect(sessionStore.get("g:-100123:t:10")).toBeUndefined();
      expect(calls.createSession).toBe(0);
    });
  });

  test("/stop in a group topic aborts only that topic stream", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        pairedUserIds: [42],
      });

      const authStore = new TelegramAuthStore(null);
      await authStore.reload();

      const { client, getStreamControls } = createMockClient({
        autoComplete: false,
        streaming: true,
      });

      const sessionStore = new SessionStore(
        path.join(homeDir, ".nakama", "telegram", "chat-sessions.json")
      );

      const orgStore = createTestOrgStore(homeDir);
      await orgStore.load();

      const handleMessage = createChatHandler({
        authStore,
        client,
        config: TEST_CONFIG,
        getBotInfo: () => TEST_BOT_INFO,
        orgStore,
        sessionStore,
      });

      const topic20 = createMessageContext({
        chatId: -100_123,
        chatType: "supergroup",
        entities: [{ length: 6, offset: 0, type: "mention" }],
        messageThreadId: 20,
        text: "@mybot hello",
        userId: 42,
      });

      const topic10 = createMessageContext({
        chatId: -100_123,
        chatType: "supergroup",
        entities: [{ length: 6, offset: 0, type: "mention" }],
        messageThreadId: 10,
        text: "@mybot hello",
        userId: 42,
      });

      const topic20Promise = handleMessage(topic20.ctx);
      await waitForCondition(
        () => getStreamControls().length === 1,
        "Expected topic 20 stream to start"
      );
      const topic10Promise = handleMessage(topic10.ctx);

      try {
        await waitForCondition(
          () => getStreamControls().length === 2,
          "Expected two active topic streams"
        );

        const stopTopic10 = createMessageContext({
          chatId: -100_123,
          chatType: "supergroup",
          messageThreadId: 10,
          text: "/stop",
          userId: 42,
        });

        await handleMessage(stopTopic10.ctx);

        expect(getStreamControls()[0]?.signal?.aborted).toBe(false);
        expect(getStreamControls()[1]?.signal?.aborted).toBe(true);
        expect(stopTopic10.replies).toEqual([]);
      } finally {
        getStreamControls()[0]?.complete();
        getStreamControls()[1]?.complete();
        await topic10Promise;
        await topic20Promise;
      }
    });
  });

  test("unauthorized /stop in a group does not abort the active stream", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        pairedUserIds: [42],
      });

      const {
        getStreamControl,
        authStore,
        handler: handleMessage,
      } = await createTestHandler(homeDir, undefined, {
        autoComplete: false,
        streaming: true,
      });

      const chatAttempt = createMessageContext({
        chatId: -100_123,
        chatType: "supergroup",
        entities: [{ length: 6, offset: 0, type: "mention" }],
        text: "@mybot hello",
        userId: 42,
      });

      const chatPromise = handleMessage(chatAttempt.ctx);

      try {
        await waitForCondition(
          () => getStreamControl()?.signal != null,
          "Expected in-flight stream before unauthorized /stop"
        );

        const stopAttempt = createMessageContext({
          chatId: -100_123,
          chatType: "supergroup",
          text: "/stop",
          userId: 9999,
        });

        await handleMessage(stopAttempt.ctx);

        expect(getStreamControl()?.signal?.aborted).toBe(false);
        expect(stopAttempt.replies).toEqual([]);
        expect(authStore.isAuthorized(9999)).toBe(false);
      } finally {
        getStreamControl()?.complete();
        await chatPromise.catch(() => undefined);
      }
    });
  });

  test("unpaired @mention redirects to private chat without pairing", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        handshakeCode: PAIRING_CODE,
        handshakeExpiresAt: LIVE_CODE_EXPIRY,
      });

      const {
        calls,
        authStore,
        handler: handleMessage,
      } = await createTestHandler(homeDir);

      const { ctx, replies } = createMessageContext({
        chatId: -100_123,
        chatType: "supergroup",
        entities: [{ length: 6, offset: 0, type: "mention" }],
        text: "@mybot hello",
        userId: 1001,
      });

      await handleMessage(ctx);

      expect(replies).toEqual([
        "Link your account in a private chat with this bot first.",
      ]);
      expect(calls.sendStream).toBe(0);
      expect(authStore.isAuthorized(1001)).toBe(false);
    });
  });

  test("/org in group stores selection under group org key", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        pairedUserIds: [42],
      });

      const { orgStore, handler: handleMessage } = await createTestHandler(
        homeDir,
        undefined,
        { orgs: createMultiTestOrgs() }
      );

      const { ctx } = createMessageContext({
        chatId: -100_123,
        chatType: "supergroup",
        text: "/org 1",
        userId: 42,
      });

      await handleMessage(ctx);

      expect(orgStore.get("g:-100123")?.orgId).toBe("org_a");
    });
  });
});

describe("createChatHandler security", () => {
  test("ignores messages without a sender id", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        handshakeCode: PAIRING_CODE,
        handshakeExpiresAt: LIVE_CODE_EXPIRY,
      });

      const { calls, handler: handleMessage } = await createTestHandler(
        homeDir,
        {
          config: TEST_CONFIG,
        },
        {}
      );

      const { ctx, replies } = createMessageContext({ text: "hello" });
      Object.assign(ctx, { from: undefined });

      await handleMessage(ctx);

      expect(replies).toEqual([]);
      expect(calls.sendStream).toBe(0);
    });
  });

  test("blocks agent access until pairing succeeds", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        handshakeCode: PAIRING_CODE,
        handshakeExpiresAt: LIVE_CODE_EXPIRY,
      });

      const { calls, handler: handleMessage } = await createTestHandler(
        homeDir,
        {
          config: TEST_CONFIG,
        },
        {}
      );

      const { ctx, replies } = createMessageContext({
        text: "Tell me a joke",
        userId: 1001,
      });

      await handleMessage(ctx);

      expect(replies).toHaveLength(1);
      expect(replies[0]).toContain("Paste your pairing code");
      expect(calls.createSession).toBe(0);
      expect(calls.sendStream).toBe(0);
    });
  });

  test("rejects invalid pairing codes without contacting the agent", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        handshakeCode: PAIRING_CODE,
        handshakeExpiresAt: LIVE_CODE_EXPIRY,
      });

      const {
        calls,
        authStore,
        handler: handleMessage,
      } = await createTestHandler(
        homeDir,
        {
          config: TEST_CONFIG,
        },
        {}
      );

      const { ctx, replies } = createMessageContext({
        text: WRONG_PAIRING_CODE,
        userId: 1001,
      });

      await handleMessage(ctx);

      expect(replies).toEqual([
        "That pairing code did not work. Generate a new code in this agent’s Connections → Telegram and try again.",
      ]);
      expect(authStore.isAuthorized(1001)).toBe(false);
      expect(calls.sendStream).toBe(0);
    });
  });

  test("pairs a user with a valid code and clears the active handshake", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        handshakeCode: PAIRING_CODE,
        handshakeExpiresAt: LIVE_CODE_EXPIRY,
      });

      const {
        calls,
        authStore,
        handler: handleMessage,
      } = await createTestHandler(
        homeDir,
        {
          config: TEST_CONFIG,
        },
        {}
      );

      const pairAttempt = createMessageContext({
        text: PAIRING_CODE,
        userId: 1001,
      });

      await handleMessage(pairAttempt.ctx);

      expect(pairAttempt.replies).toEqual([
        "Linked successfully. You can chat with Nakama now.",
      ]);
      expect(authStore.isAuthorized(1001)).toBe(true);
      expect(authStore.getConfig()?.handshakeCode).toBeNull();
      expect(authStore.getConfig()?.pairedUserIds).toEqual([1001]);
      expect(calls.sendStream).toBe(0);

      const chatAttempt = createMessageContext({
        text: "hello agent",
        userId: 1001,
      });

      await handleMessage(chatAttempt.ctx);

      expect(calls.createSession).toBe(1);
      expect(calls.sendStream).toBe(1);
      expect(chatAttempt.replies.at(-1)).toBe("Agent reply");
    });
  });

  test("falls back to the default profile when the configured profile is missing", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        handshakeCode: PAIRING_CODE,
        handshakeExpiresAt: LIVE_CODE_EXPIRY,
        profileId: "missing_profile",
      });

      const {
        calls,
        getLastCreateSessionProfileId,
        handler: handleMessage,
      } = await createTestHandler(
        homeDir,
        {
          config: { ...TEST_CONFIG, profileId: "missing_profile" },
        },
        {
          profiles: [{ id: "default", model: null }],
        }
      );

      const pairAttempt = createMessageContext({
        text: PAIRING_CODE,
        userId: 1001,
      });

      await handleMessage(pairAttempt.ctx);

      const chatAttempt = createMessageContext({
        text: "hello agent",
        userId: 1001,
      });

      await handleMessage(chatAttempt.ctx);

      expect(calls.createSession).toBe(1);
      expect(getLastCreateSessionProfileId()).toBe("default");
      expect(chatAttempt.replies.at(-1)).toBe("Agent reply");
    });
  });

  test("does not allow a second user to reuse a consumed pairing code", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        handshakeCode: PAIRING_CODE,
        handshakeExpiresAt: LIVE_CODE_EXPIRY,
      });

      const { authStore, handler: handleMessage } = await createTestHandler(
        homeDir,
        {
          config: TEST_CONFIG,
        },
        {}
      );

      const firstUser = createMessageContext({
        text: PAIRING_CODE,
        userId: 1001,
      });

      await handleMessage(firstUser.ctx);

      const secondUser = createMessageContext({
        text: PAIRING_CODE,
        userId: 2002,
      });

      await handleMessage(secondUser.ctx);

      expect(secondUser.replies[0]).toContain("not linked yet");
      expect(authStore.isAuthorized(2002)).toBe(false);
      expect(authStore.isAuthorized(1001)).toBe(true);
    });
  });

  test("compacts session history on /compact", async () => {
    await withAllowlistedUser({}, async ({ calls, handler: handleMessage }) => {
      const { ctx, replies } = createMessageContext({
        text: "/compact",
        userId: 4242,
      });

      await handleMessage(ctx);

      expect(calls.compact).toBe(1);
      expect(calls.sendStream).toBe(0);
      expect(replies).toEqual(["Compacted (summarized). Messages: 4."]);
    });
  });

  test("allows pre-approved users to skip pairing", async () => {
    await withAllowlistedUser({}, async ({ calls, handler: handleMessage }) => {
      const { ctx, replies } = createMessageContext({
        text: "hello agent",
        userId: 4242,
      });

      await handleMessage(ctx);

      expect(calls.createSession).toBe(1);
      expect(calls.sendStream).toBe(1);
      expect(replies.at(-1)).toBe("Agent reply");
    });
  });

  test("/stop aborts an in-flight stream without waiting for the chat lock", async () => {
    await withAllowlistedUser(
      {
        autoComplete: false,
        streaming: true,
      },
      async ({ calls, getStreamControl, handler: handleMessage }) => {
        const chatAttempt = createMessageContext({
          text: "hello agent",
          userId: 4242,
        });

        const stopAttempt = createMessageContext({
          text: "/stop",
          userId: 4242,
        });

        const chatPromise = handleMessage(chatAttempt.ctx);

        try {
          await waitForCondition(
            () => getStreamControl()?.signal != null,
            "Expected in-flight stream control before /stop"
          );

          await handleMessage(stopAttempt.ctx);
          await chatPromise;

          expect(calls.sendStream).toBe(1);
          expect(stopAttempt.replies).toEqual([]);
          expect(chatAttempt.replies).toEqual(["Stopped."]);
        } finally {
          getStreamControl()?.complete();
          await chatPromise.catch(() => undefined);
        }
      }
    );
  });

  test("/stop with no active stream replies with nothing to stop", async () => {
    await withAllowlistedUser({}, async ({ handler: handleMessage }) => {
      const { ctx, replies } = createMessageContext({
        text: "/stop",
        userId: 4242,
      });

      await handleMessage(ctx);

      expect(replies).toEqual(["Nothing to stop."]);
    });
  });

  test("shows todo progress in one status message and keeps the final completed state", async () => {
    await withAllowlistedUser(
      {
        steps: [
          {
            todos: [
              { content: "Plan changes", id: "plan", status: "in_progress" },
              { content: "Ship update", id: "ship", status: "pending" },
            ],
            type: "todos",
          },
          {
            todos: [
              { content: "Plan changes", id: "plan", status: "completed" },
              { content: "Ship update", id: "ship", status: "completed" },
            ],
            type: "todos",
          },
          { todos: [], type: "todos" },
          { reply: "Done", type: "resolve" },
        ],
        streaming: true,
      },
      async ({ handler: handleMessage }) => {
        const { ctx, replies, edits } = createMessageContext({
          text: "hello agent",
          userId: 4242,
        });

        await handleMessage(ctx);

        expect(replies).toHaveLength(2);
        expect(replies[0]).toContain("🛠️ Working");
        expect(replies[0]).toContain("🔄 [~] Plan changes");
        expect(replies[0]).toContain("⏳ [ ] Ship update");
        expect(replies[1]).toBe("Done");
        expect(edits).toHaveLength(2);
        expect(edits[0]).toEqual({
          chatId: 4242,
          messageId: 1,
          text: "🛠️ Working\n✅ [x] Plan changes\n✅ [x] Ship update",
        });
        expect(edits[1]).toEqual({
          chatId: 4242,
          messageId: 1,
          text: "✅ Completed\n✅ [x] Plan changes\n✅ [x] Ship update",
        });
      }
    );
  });

  test("shows agent questions as buttons and sends the tapped answers to the agent", async () => {
    await withAllowlistedUser(
      {
        steps: [
          { questionnaire: BUDGET_QUESTIONNAIRE, type: "questionnaire" },
          { reply: "", type: "resolve" },
        ],
        streaming: true,
      },
      async ({ calls, getLastStreamInput, handler }) => {
        const asked = createMessageContext({ text: "budget", userId: 4242 });
        await handler(asked.ctx);

        expect(asked.replies).toHaveLength(2);
        expect(asked.replies.join("\n")).not.toContain("(empty reply)");
        expect(buttonLabels(asked.replyOptions[0])).toEqual([
          "20% (recommended)",
          "10%",
        ]);

        const firstTap = createMessageContext({
          callbackData: buttonData(asked.replyOptions[0], 1),
          userId: 4242,
        });

        await handler(firstTap.ctx);

        expect(calls.sendStream).toBe(1);
        expect(firstTap.edits.at(0)?.text).toContain("✅ 10%");

        const secondTap = createMessageContext({
          callbackData: buttonData(asked.replyOptions[1], 0),
          userId: 4242,
        });

        await handler(secondTap.ctx);

        expect(calls.sendStream).toBe(2);
        expect(getLastStreamInput()).toMatchObject({
          message:
            "Answers\n\nQ: Target tabungan?\nA: 10%\n\nQ: Fokus kurangi apa?\nA: Makan di luar",
        });

        const repeatTap = createMessageContext({
          callbackData: buttonData(asked.replyOptions[0], 0),
          userId: 4242,
        });

        await handler(repeatTap.ctx);

        expect(calls.sendStream).toBe(2);
        expect(repeatTap.callbackAnswers).toHaveLength(1);
        expect(repeatTap.edits).toEqual([]);
      }
    );
  });

  test("question buttons still work after the worker restarts", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        allowedUserIds: [4242],
        botToken: "1234567890:TEST",
      });

      const clientOptions = {
        steps: [
          {
            questionnaire: BUDGET_QUESTIONNAIRE,
            type: "questionnaire" as const,
          },
          { reply: "", type: "resolve" as const },
        ],
        streaming: true,
      };

      const before = await createTestHandler(
        homeDir,
        { config: TEST_CONFIG },
        clientOptions
      );

      const asked = createMessageContext({ text: "budget", userId: 4242 });

      await before.handler(asked.ctx);

      const firstTap = createMessageContext({
        callbackData: buttonData(asked.replyOptions[0], 1),
        userId: 4242,
      });

      await before.handler(firstTap.ctx);

      resetChatLocksForTests();

      const after = await createTestHandler(
        homeDir,
        { config: TEST_CONFIG },
        clientOptions
      );

      await after.sessionStore.load();

      const secondTap = createMessageContext({
        callbackData: buttonData(asked.replyOptions[1], 0),
        userId: 4242,
      });

      await after.handler(secondTap.ctx);

      expect(secondTap.edits.at(0)?.text).toContain("✅ Makan di luar");
      expect(after.calls.sendStream).toBe(1);
      expect(after.getLastStreamInput()).toMatchObject({
        message:
          "Answers\n\nQ: Target tabungan?\nA: 10%\n\nQ: Fokus kurangi apa?\nA: Makan di luar",
      });
    });
  });

  test("a second tap on an answered question does not close the questions", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        allowedUserIds: [4242],
        botToken: "1234567890:TEST",
      });

      const { calls, getLastStreamInput, handler } = await createTestHandler(
        homeDir,
        { config: TEST_CONFIG },
        QUESTION_TURN
      );

      const asked = createMessageContext({ text: "budget", userId: 4242 });

      await handler(asked.ctx);

      const tap = (questionIndex: number, choiceIndex: number) =>
        createMessageContext({
          callbackData: buttonData(
            asked.replyOptions[questionIndex],
            choiceIndex
          ),
          userId: 4242,
        });

      await handler(tap(0, 1).ctx);

      const doubleTap = tap(0, 0);

      await handler(doubleTap.ctx);

      expect(doubleTap.edits).toEqual([]);
      expect(doubleTap.buttonRemovals).toEqual([]);

      await handler(tap(1, 0).ctx);

      expect(calls.sendStream).toBe(2);
      expect(getLastStreamInput()).toMatchObject({
        message:
          "Answers\n\nQ: Target tabungan?\nA: 10%\n\nQ: Fokus kurangi apa?\nA: Makan di luar",
      });
    });
  });

  test("a typed answer joins the tapped answers", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        allowedUserIds: [4242],
        botToken: "1234567890:TEST",
      });

      const { calls, getLastStreamInput, handler } = await createTestHandler(
        homeDir,
        { config: TEST_CONFIG },
        QUESTION_TURN
      );

      const asked = createMessageContext({ text: "budget", userId: 4242 });

      await handler(asked.ctx);
      await handler(
        createMessageContext({
          callbackData: buttonData(asked.replyOptions[0], 1),
          userId: 4242,
        }).ctx
      );
      await handler(createMessageContext({ text: "Kopi", userId: 4242 }).ctx);

      expect(calls.sendStream).toBe(2);
      expect(getLastStreamInput()).toMatchObject({
        message:
          "Answers\n\nQ: Target tabungan?\nA: 10%\n\nQ: Fokus kurangi apa?\nA: Kopi",
      });
    });
  });

  test("a busy bot keeps the answers so the last tap can be repeated", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        allowedUserIds: [4242],
        botToken: "1234567890:TEST",
      });

      let busy = false;
      let running: Promise<void> = Promise.resolve();

      const { calls, handler } = await createTestHandler(
        homeDir,
        {
          config: TEST_CONFIG,
          dispatchTurn: (_key, work) => {
            if (busy) {
              return false;
            }

            running = work();

            return true;
          },
        },
        QUESTION_TURN
      );

      const asked = createMessageContext({ text: "budget", userId: 4242 });

      await handler(asked.ctx);
      await running;

      const tap = (questionIndex: number, choiceIndex: number) =>
        createMessageContext({
          callbackData: buttonData(
            asked.replyOptions[questionIndex],
            choiceIndex
          ),
          userId: 4242,
        });

      await handler(tap(0, 1).ctx);

      busy = true;

      const refused = tap(1, 0);

      await handler(refused.ctx);

      expect(calls.sendStream).toBe(1);

      busy = false;

      const retry = tap(1, 0);

      await handler(retry.ctx);
      await running;

      expect(retry.edits.at(0)?.text).toContain("✅ Makan di luar");
      expect(calls.sendStream).toBe(2);
    });
  });

  test("the last tap still reaches the agent when Telegram refuses the tap answer", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        allowedUserIds: [4242],
        botToken: "1234567890:TEST",
      });

      const { calls, handler } = await createTestHandler(
        homeDir,
        { config: TEST_CONFIG },
        QUESTION_TURN
      );

      const asked = createMessageContext({ text: "budget", userId: 4242 });

      await handler(asked.ctx);

      for (const [questionIndex, choiceIndex] of [
        [0, 1],
        [1, 0],
      ] as const) {
        await handler(
          createMessageContext({
            callbackData: buttonData(
              asked.replyOptions[questionIndex],
              choiceIndex
            ),
            failAnswerTap: true,
            userId: 4242,
          }).ctx
        );
      }

      expect(calls.sendStream).toBe(2);
    });
  });

  test("questions in a group reply thread stay in that thread", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        allowedUserIds: [4242],
        botToken: "1234567890:TEST",
      });

      const { calls, handler } = await createTestHandler(
        homeDir,
        undefined,
        QUESTION_TURN
      );

      const inThread = {
        chatId: -100_123,
        chatType: "supergroup" as const,
        messageThreadId: 77,
        userId: 4242,
      };

      const asked = createMessageContext({
        ...inThread,
        entities: [{ length: 6, offset: 0, type: "mention" }],
        text: "@mybot budget",
      });

      await handler(asked.ctx);

      expect(asked.replyOptions[0]).toMatchObject({
        reply_parameters: { message_id: 100 },
      });

      for (const [questionIndex, choiceIndex] of [
        [0, 1],
        [1, 0],
      ] as const) {
        await handler(
          createMessageContext({
            ...inThread,
            callbackData: buttonData(
              asked.replyOptions[questionIndex],
              choiceIndex
            ),
          }).ctx
        );
      }

      expect(calls.sendStream).toBe(2);
    });
  });

  test("ignores question button taps from users who are not paired", async () => {
    await withAllowlistedUser(
      {
        steps: [
          { questionnaire: BUDGET_QUESTIONNAIRE, type: "questionnaire" },
          { reply: "", type: "resolve" },
        ],
        streaming: true,
      },
      async ({ calls, handler }) => {
        const asked = createMessageContext({ text: "budget", userId: 4242 });
        await handler(asked.ctx);

        for (const replyOptions of asked.replyOptions) {
          const stranger = createMessageContext({
            callbackData: buttonData(replyOptions, 0),
            chatId: 4242,
            userId: 777,
          });

          await handler(stranger.ctx);
          expect(stranger.edits).toEqual([]);
        }

        expect(calls.sendStream).toBe(1);
      }
    );
  });

  test("streams the reply as a draft in a private chat with no empty draft, then sends the final message", async () => {
    await withAllowlistedUser(
      {
        autoComplete: false,
        steps: [{ delta: "Halo **dunia**\nlagi", type: "chunk" }],
        streaming: true,
      },
      async ({ getStreamControl, handler }) => {
        const { ctx, drafts, replies } = createMessageContext({
          text: "hello agent",
          userId: 4242,
        });

        const handled = handler(ctx);

        await waitForCondition(
          () => drafts.some((draft) => draft.text === "Halo <b>dunia</b>"),
          "Expected the streamed text in a draft"
        );

        getStreamControl()?.complete("Halo **dunia**\nlagi");
        await handled;

        expect(drafts[0]?.text).toBe("Halo <b>dunia</b>");
        expect(drafts.every((draft) => draft.text.length > 0)).toBe(true);
        expect(new Set(drafts.map((draft) => draft.draftId)).size).toBe(1);
        expect(drafts[0]?.draftId).toBeGreaterThan(0);
        expect(replies).toEqual(["Halo <b>dunia</b>\nlagi"]);
      }
    );
  });

  test("draft text only grows, so Telegram never replays it from the top", () => {
    const reply =
      "## Langkah 1\n\nGaji **Rp10.000.000** per bulan.\n\n- Makan: *Rp3 juta*\n- Transport: `Rp1 juta`\n\n| Pos | Jumlah |\n|---|---|\n| Makan | 3 |\n\n```\ntotal = 5\n```\n\nSelesai.\n";

    let shown = "";

    for (let end = 1; end <= reply.length; end++) {
      const { visible } = formatReplyDraft(reply.slice(0, end));

      expect(visible.startsWith(shown)).toBe(true);
      shown = visible;
    }

    expect(shown).toContain("Selesai.");
  });

  test("a one-paragraph reply streams its finished words", () => {
    expect(formatReplyDraft("Halo dunia ini sed").visible).toBe(
      "Halo dunia ini"
    );
    expect(formatReplyDraft("Total gaji **Rp10").visible).toBe("Total gaji");
    expect(formatReplyDraft("- Makan di lu").visible).toBe("");
  });

  test("after a tool call the draft shows only the new text, under a new id", async () => {
    await withAllowlistedUser(
      {
        autoComplete: false,
        steps: [
          { delta: "Cek dulu ya\n", type: "chunk" },
          { ms: 1300, type: "pause" },
          { type: "tool_start" },
          { delta: "Hasil budget\nlagi", type: "chunk" },
        ],
        streaming: true,
      },
      async ({ getStreamControl, handler }) => {
        const { ctx, drafts } = createMessageContext({
          text: "budget",
          userId: 4242,
        });

        const handled = handler(ctx);

        await waitForCondition(
          () => drafts.some((draft) => draft.text === "Hasil budget"),
          "Expected the text after the tool call in a draft",
          { timeoutMs: 4000 }
        );

        getStreamControl()?.complete("Hasil budget\nlagi");
        await handled;

        const narration = drafts.find((draft) => draft.text === "Cek dulu ya");
        const result = drafts.find((draft) => draft.text === "Hasil budget");

        expect(narration?.draftId).not.toBe(result?.draftId);
        expect(
          drafts.some((draft) => draft.text.includes("Cek dulu ya\nHasil"))
        ).toBe(false);
      }
    );
  });

  test("a draft request that hangs does not hold back the final reply", async () => {
    await withAllowlistedUser(
      {
        steps: [
          { delta: "Halo dunia\n", type: "chunk" },
          { ms: 1200, type: "pause" },
          { reply: "Halo dunia", type: "resolve" },
        ],
        streaming: true,
      },
      async ({ handler }) => {
        const { ctx, replies } = createMessageContext({
          hangDraft: true,
          text: "hello agent",
          userId: 4242,
        });

        await handler(ctx);

        expect(replies).toEqual(["Halo dunia"]);
      }
    );
  });

  test("does not send drafts in group chats", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        allowedUserIds: [4242],
        botToken: "1234567890:TEST",
      });

      const { calls, handler } = await createTestHandler(homeDir, undefined, {
        steps: [{ reply: "Group reply", type: "resolve" }],
        streaming: true,
      });

      const { ctx, drafts } = createMessageContext({
        chatId: -100_123,
        chatType: "supergroup",
        entities: [{ length: 6, offset: 0, type: "mention" }],
        text: "@mybot hello",
        userId: 4242,
      });

      await handler(ctx);

      expect(calls.sendStream).toBe(1);
      expect(drafts).toEqual([]);
    });
  });

  test("still sends the final reply when drafts fail", async () => {
    await withAllowlistedUser(
      {
        steps: [{ reply: "Agent reply", type: "resolve" }],
        streaming: true,
      },
      async ({ handler }) => {
        const { ctx, replies } = createMessageContext({
          failDraft: true,
          text: "hello agent",
          userId: 4242,
        });

        await handler(ctx);

        expect(replies).toEqual(["Agent reply"]);
      }
    );
  });

  test("does not create a status message when no todo updates arrive", async () => {
    await withAllowlistedUser(
      {
        steps: [
          { delta: "Agent ", type: "chunk" },
          { delta: "reply", type: "chunk" },
          { reply: "Agent reply", type: "resolve" },
        ],
        streaming: true,
      },
      async ({ handler: handleMessage }) => {
        const { ctx, replies, edits } = createMessageContext({
          text: "hello agent",
          userId: 4242,
        });

        await handleMessage(ctx);

        expect(replies).toEqual(["Agent reply"]);
        expect(edits).toEqual([]);
      }
    );
  });

  test("reuses the same status message when stopping an in-flight run", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        allowedUserIds: [4242],
        botToken: "1234567890:TEST",
      });

      const { getStreamControl, handler: handleMessage } =
        await createTestHandler(
          homeDir,
          {
            config: TEST_CONFIG,
          },
          {
            autoComplete: false,
            steps: [
              {
                todos: [
                  {
                    content: "Plan changes",
                    id: "plan",
                    status: "in_progress",
                  },
                  { content: "Ship update", id: "ship", status: "pending" },
                ],
                type: "todos",
              },
            ],
            streaming: true,
          }
        );

      const chatAttempt = createMessageContext({
        text: "hello agent",
        userId: 4242,
      });

      const stopAttempt = createMessageContext({
        text: "/stop",
        userId: 4242,
      });

      const chatPromise = handleMessage(chatAttempt.ctx);

      try {
        await waitForCondition(
          () => getStreamControl()?.signal != null,
          "Expected in-flight stream control before /stop"
        );
        await handleMessage(stopAttempt.ctx);
        await chatPromise;

        expect(chatAttempt.replies).toEqual([
          "🛠️ Working\n🔄 [~] Plan changes\n⏳ [ ] Ship update",
          "Stopped.",
        ]);
        expect(chatAttempt.edits).toEqual([
          {
            chatId: 4242,
            messageId: 1,
            text: "⏹️ Stopped\n🔄 [~] Plan changes\n⏳ [ ] Ship update",
          },
        ]);
        expect(stopAttempt.replies).toEqual([]);
      } finally {
        getStreamControl()?.complete();
        await chatPromise.catch(() => undefined);
      }
    });
  });

  test("marks the status message as failed when the stream errors", async () => {
    await withAllowlistedUser(
      {
        steps: [
          {
            todos: [
              { content: "Plan changes", id: "plan", status: "in_progress" },
              { content: "Ship update", id: "ship", status: "pending" },
            ],
            type: "todos",
          },
          { message: "Boom", type: "error" },
        ],
        streaming: true,
      },
      async ({ handler: handleMessage }) => {
        const { ctx, replies, edits } = createMessageContext({
          text: "hello agent",
          userId: 4242,
        });

        await handleMessage(ctx);

        expect(replies).toEqual([
          "🛠️ Working\n🔄 [~] Plan changes\n⏳ [ ] Ship update",
          "Boom",
        ]);
        expect(edits).toEqual([
          {
            chatId: 4242,
            messageId: 1,
            text: "❌ Failed\n🔄 [~] Plan changes\n⏳ [ ] Ship update",
          },
        ]);
      }
    );
  });

  test("/start shows pairing prompt before authorization", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        handshakeCode: PAIRING_CODE,
        handshakeExpiresAt: LIVE_CODE_EXPIRY,
      });

      const { calls, handler: handleMessage } = await createTestHandler(
        homeDir,
        {
          config: TEST_CONFIG,
        },
        {}
      );

      const { ctx, replies } = createMessageContext({
        text: "/start",
        userId: 1001,
      });

      await handleMessage(ctx);

      expect(replies).toHaveLength(1);
      expect(replies[0]).toContain("Paste your pairing code");
      expect(calls.sendStream).toBe(0);
    });
  });

  test("/start from an unlinked user queues an access request", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, { botToken: "1234567890:TEST" });

      const { handler: handleMessage } = await createTestHandler(
        homeDir,
        { config: TEST_CONFIG },
        {}
      );

      const { ctx } = createMessageContext({ text: "/start", userId: 1001 });

      await handleMessage(ctx);

      expect(
        (await listTelegramAccessRequests(null)).map(
          (request) => request.userId
        )
      ).toEqual([1001]);
    });
  });

  test("/start@botname shows help for authorized users", async () => {
    await withAllowlistedUser({}, async ({ calls, handler: handleMessage }) => {
      const { ctx, replies } = createMessageContext({
        text: "/start@NakamaBot",
        userId: 4242,
      });

      await handleMessage(ctx);

      expect(calls.sendStream).toBe(0);
      expect(replies.join("\n")).toContain("/help");
      expect(replies.join("\n")).toContain("/start");
    });
  });

  test("prompts for dashboard setup when no pairing code is active", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
      });

      const { calls, handler: handleMessage } = await createTestHandler(
        homeDir,
        {
          config: TEST_CONFIG,
        },
        {}
      );

      const { ctx, replies } = createMessageContext({
        text: "ABCD1234",
        userId: 1001,
      });

      await handleMessage(ctx);

      expect(replies[0]).toContain("not linked yet");
      expect(calls.sendStream).toBe(0);
    });
  });
});

describe("bridge API integration", () => {
  test("auto-selects a single org without prompting", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        pairedUserIds: [1001],
      });

      const { orgStore, handler: handleMessage } = await createTestHandler(
        homeDir,
        {
          config: TEST_CONFIG,
        },
        {}
      );

      const { ctx, replies } = createMessageContext({
        text: "hello",
        userId: 1001,
      });

      await handleMessage(ctx);

      expect(
        replies.some((reply) => reply.includes("Choose an organization"))
      ).toBe(false);
      expect(orgStore.get("u:1001")?.orgId).toBe("org_test");
    });
  });

  test("prompts for org selection when multiple orgs exist", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        pairedUserIds: [1001],
      });

      const { calls, handler: handleMessage } = await createTestHandler(
        homeDir,
        {
          config: TEST_CONFIG,
        },
        {
          orgs: createMultiTestOrgs(),
        }
      );

      const { ctx, replies } = createMessageContext({
        text: "hello",
        userId: 1001,
      });

      await handleMessage(ctx);

      expect(replies.join("\n")).toContain("Choose an organization");
      expect(calls.createSession).toBe(0);
      expect(calls.sendStream).toBe(0);
    });
  });

  test("continues chatting after the user selects an org", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        pairedUserIds: [1001],
      });

      const {
        calls,
        orgIds,
        handler: handleMessage,
      } = await createTestHandler(
        homeDir,
        {
          config: TEST_CONFIG,
        },
        {
          orgs: createMultiTestOrgs(),
        }
      );

      const pick = createMessageContext({ text: "2", userId: 1001 });
      await handleMessage(pick.ctx);

      expect(orgIds).toContain("org_b");
      expect(pick.replies.join("\n")).toContain("Now using Beta");

      const chat = createMessageContext({ text: "hello", userId: 1001 });
      await handleMessage(chat.ctx);

      expect(calls.createSession).toBe(1);
      expect(calls.sendStream).toBe(1);
    });
  });

  test("/profile lists profiles for the active org", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        pairedUserIds: [1001],
      });

      const { handler: handleMessage } = await createTestHandler(
        homeDir,
        {
          config: TEST_CONFIG,
        },
        {
          profiles: [
            { id: "default", isDefault: true, name: "Default Bot" },
            { id: "research", name: "Research Bot" },
          ],
        }
      );

      const { ctx, replies } = createMessageContext({
        text: "/profile",
        userId: 1001,
      });

      await handleMessage(ctx);

      expect(replies.join("\n")).toContain("Choose a profile");
      expect(replies.join("\n")).toContain("Default Bot");
      expect(replies.join("\n")).toContain("Research Bot");
    });
  });

  test("/profile hides super nakama from channel profile switches", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        pairedUserIds: [1001],
      });

      const { handler: handleMessage } = await createTestHandler(
        homeDir,
        {
          config: TEST_CONFIG,
        },
        {
          profiles: [
            { id: "default", isDefault: true, name: "Default Bot" },
            { id: "super_nakama", isSuper: true, name: "Super Nakama" },
          ],
        }
      );

      const { ctx, replies } = createMessageContext({
        text: "/profile",
        userId: 1001,
      });

      await handleMessage(ctx);

      const text = replies.join("\n");
      expect(text).toContain("Default Bot");
      expect(text).not.toContain("Super Nakama");
    });
  });

  test("/profile switches bot and starts a fresh session", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        pairedUserIds: [1001],
      });

      const {
        calls,
        getLastCreateSessionProfileId,
        sessionStore,
        handler: handleMessage,
      } = await createTestHandler(
        homeDir,
        {
          config: TEST_CONFIG,
        },
        {
          profiles: [
            { id: "default", isDefault: true, name: "Default Bot" },
            { id: "research", name: "Research Bot" },
          ],
        }
      );

      const chat = createMessageContext({ text: "hello", userId: 1001 });
      await handleMessage(chat.ctx);
      expect(getLastCreateSessionProfileId()).toBe("default");

      const switchProfile = createMessageContext({
        text: "/profile research",
        userId: 1001,
      });

      await handleMessage(switchProfile.ctx);

      expect(calls.createSession).toBe(2);
      expect(getLastCreateSessionProfileId()).toBe("research");
      expect(switchProfile.replies).toEqual([
        "Now using Research Bot. Chat history reset.",
      ]);
      expect(sessionStore.get("1001")?.profileId).toBe("research");
    });
  });

  test("/profile switches org when the profile lives in another org", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        pairedUserIds: [1001],
      });

      const {
        getLastCreateSessionProfileId,
        handler: handleMessage,
        orgStore,
      } = await createTestHandler(
        homeDir,
        { config: TEST_CONFIG },
        {
          orgs: createMultiTestOrgs(),
          profilesByOrgId: {
            org_a: [{ id: "default", isDefault: true, name: "Default Bot" }],
            org_b: [{ id: "gary", isDefault: true, name: "Gary Vee" }],
          },
        }
      );

      orgStore.set("u:1001", "org_a");
      await orgStore.save();

      const switchProfile = createMessageContext({
        text: "/profile garry-vee",
        userId: 1001,
      });

      await handleMessage(switchProfile.ctx);

      expect(orgStore.get("u:1001")?.orgId).toBe("org_b");
      expect(getLastCreateSessionProfileId()).toBe("gary");
      expect(switchProfile.replies).toEqual([
        "Now using Gary Vee. Chat history reset. (Beta)",
      ]);
    });
  });

  test("/profile scopes each org's listing to that org, not the client's", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        pairedUserIds: [1001],
      });

      const {
        handler: handleMessage,
        listProfilesOrgIds,
        orgStore,
      } = await createTestHandler(
        homeDir,
        { config: TEST_CONFIG },
        {
          orgs: createMultiTestOrgs(),
          profilesByOrgId: {
            org_a: [{ id: "default", isDefault: true, name: "Default Bot" }],
            org_b: [{ id: "gary", isDefault: true, name: "Gary Vee" }],
          },
        }
      );

      orgStore.set("u:1001", "org_a");
      await orgStore.save();

      const switchProfile = createMessageContext({
        text: "/profile gary-vee",
        userId: 1001,
      });

      await handleMessage(switchProfile.ctx);

      // The cross-org scan names each org on its own request instead of
      // repointing the shared client, which a concurrent chat would read.
      expect(listProfilesOrgIds.filter((id) => id !== null)).toEqual([
        "org_a",
        "org_b",
      ]);
    });
  });

  test("/profile accepts the visible list number in the current org", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        pairedUserIds: [1001],
      });

      const {
        getLastCreateSessionProfileId,
        handler: handleMessage,
        orgStore,
      } = await createTestHandler(
        homeDir,
        { config: TEST_CONFIG },
        {
          orgs: createMultiTestOrgs(),
          profilesByOrgId: {
            org_a: [
              { id: "default", isDefault: true, name: "Default Bot" },
              { id: "research", name: "Research Bot" },
            ],
            org_b: [
              { id: "writer", isDefault: true, name: "Writer Bot" },
              { id: "gary", name: "Gary Vee" },
            ],
          },
        }
      );

      orgStore.set("u:1001", "org_a");
      await orgStore.save();

      const switchProfile = createMessageContext({
        text: "/profile 2",
        userId: 1001,
      });

      await handleMessage(switchProfile.ctx);

      expect(orgStore.get("u:1001")?.orgId).toBe("org_a");
      expect(getLastCreateSessionProfileId()).toBe("research");
      expect(switchProfile.replies).toEqual([
        "Now using Research Bot. Chat history reset.",
      ]);
    });
  });
});

describe("createChatHandler document attachments", () => {
  let fetchSpy: ReturnType<typeof spyOn> | undefined;

  afterEach(() => {
    fetchSpy?.mockRestore();
  });

  function createDocumentContext(options: {
    userId: number;
    fileName: string;
    mimeType: string;
    caption?: string;
  }) {
    const base = createMessageContext({ userId: options.userId });
    Object.assign(base.ctx, {
      message: {
        caption: options.caption,
        document: {
          file_id: "doc-1",
          file_name: options.fileName,
          mime_type: options.mimeType,
        },
      },
    });
    Object.assign(base.ctx.api, {
      getFile: async () => ({ file_path: `documents/${options.fileName}` }),
      token: "test-token",
    });

    return base;
  }

  test("forwards supported pdf documents to sendStream", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        allowedUserIds: [4242],
        botToken: "1234567890:TEST",
      });

      fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(
        new Response("pdf-content", {
          headers: { "content-type": "application/pdf" },
        })
      );

      const {
        calls,
        getLastStreamInput,
        handler: handleMessage,
      } = await createTestHandler(homeDir, { config: TEST_CONFIG });

      const { ctx, replies } = createDocumentContext({
        caption: "Summarize",
        fileName: "report.pdf",
        mimeType: "application/pdf",
        userId: 4242,
      });

      await handleMessage(ctx);

      expect(calls.sendStream).toBe(1);
      expect(getLastStreamInput()).toEqual({
        documents: [
          expect.objectContaining({
            filename: "report.pdf",
            mediaType: "application/pdf",
          }),
        ],
        message: "Summarize",
      });
      expect(replies.at(-1)).toBe("Agent reply");
    });
  });

  test("rejects unsupported documents without calling sendStream", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        allowedUserIds: [4242],
        botToken: "1234567890:TEST",
      });

      fetchSpy = spyOn(globalThis, "fetch");

      const { calls, handler: handleMessage } = await createTestHandler(
        homeDir,
        {
          config: TEST_CONFIG,
        },
        {}
      );

      const { ctx, replies } = createDocumentContext({
        fileName: "sheet.xlsx",
        mimeType:
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        userId: 4242,
      });

      await handleMessage(ctx);

      expect(calls.sendStream).toBe(0);
      expect(replies).toEqual([UNSUPPORTED_DOCUMENT_TYPES_REPLY]);
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  test("transcribes voice messages and forwards text to the agent", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        allowedUserIds: [4242],
        botToken: "1234567890:TEST",
      });

      const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(
        new Response(Buffer.from("voice-bytes"), {
          headers: { "content-type": "audio/ogg" },
          status: 200,
        })
      );

      const {
        calls,
        getLastStreamInput,
        handler: handleMessage,
      } = await createTestHandler(homeDir, { config: TEST_CONFIG });

      const { ctx, replies } = createMessageContext({ userId: 4242 });
      Object.assign(ctx, { message: { voice: { file_id: "voice-1" } } });
      Object.assign(ctx.api, {
        getFile: async () => ({ file_path: "voice/file.ogg" }),
        token: "test-token",
      });

      await handleMessage(ctx);

      expect(calls.transcribeAudio).toBe(1);
      expect(calls.sendStream).toBe(1);
      expect(getLastStreamInput()).toEqual({
        message: "Transcribed voice message",
      });
      expect(replies.at(-1)).toBe("Agent reply");
      fetchSpy.mockRestore();
    });
  });

  test("replies with supported media guidance for other non-text messages", async () => {
    await withAllowlistedUser({}, async ({ calls, handler: handleMessage }) => {
      const { ctx, replies } = createMessageContext({ userId: 4242 });
      Object.assign(ctx, { message: { sticker: { file_id: "sticker-1" } } });

      await handleMessage(ctx);

      expect(calls.sendStream).toBe(0);
      expect(replies).toEqual([UNSUPPORTED_MEDIA_REPLY]);
    });
  });
});

describe("createChatHandler artifact delivery", () => {
  const metaJson = JSON.stringify({
    mimeType: "text/markdown",
    savedAt: "2026-07-13T10:00:00.000Z",
    sizeBytes: 42,
  });

  const artifactMessages: ChatMessage[] = [
    { content: "save report", role: "user" },
    {
      content: "",
      role: "assistant",
      toolCalls: [
        {
          arguments: { content: "# Report", path: "artifacts/report.md" },
          id: "tool_1",
          name: "write_file",
        },
        {
          arguments: {
            content: metaJson,
            path: "artifacts/report.md.nakama-meta.json",
          },
          id: "tool_2",
          name: "write_file",
        },
      ],
    },
    {
      content: JSON.stringify({
        bytesWritten: 8,
        path: "/home/.nakama/orgs/org/profiles/default/artifacts/report.md",
      }),
      name: "write_file",
      role: "tool",
      toolCallId: "tool_1",
    },
    {
      content: JSON.stringify({
        bytesWritten: metaJson.length,
        path: "/home/.nakama/orgs/org/profiles/default/artifacts/report.md.nakama-meta.json",
      }),
      name: "write_file",
      role: "tool",
      toolCallId: "tool_2",
    },
    { content: "Saved the report.", role: "assistant" },
  ];

  test("posts a publish share link after a paired save_artifact turn", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        pairedUserIds: [4242],
      });

      const {
        calls,
        handler: handleMessage,
        sessionStore,
      } = await createTestHandler(
        homeDir,
        { config: TEST_CONFIG },
        {
          messages: artifactMessages,
        }
      );

      await sessionStore.load();
      sessionStore.set("4242", {
        profileId: "default",
        sessionId: "session_test",
        updatedAt: new Date().toISOString(),
      });
      await sessionStore.save();

      const { ctx, replies } = createMessageContext({
        text: "thanks",
        userId: 4242,
      });

      await handleMessage(ctx);

      expect(calls.publishProfileArtifactShare).toBe(1);
      expect(replies.join("\n")).toContain("https://app.example/s/tok_test");
    });
  });

  test("publishes successful artifact writes without a sidecar", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        pairedUserIds: [4242],
      });

      const {
        calls,
        handler: handleMessage,
        sessionStore,
      } = await createTestHandler(
        homeDir,
        { config: TEST_CONFIG },
        {
          messages: [
            { content: "save", role: "user" },
            {
              content: "",
              role: "assistant",
              toolCalls: [
                {
                  arguments: { content: "draft", path: "artifacts/draft.md" },
                  id: "tool_1",
                  name: "write_file",
                },
              ],
            },
            {
              content: JSON.stringify({
                bytesWritten: 5,
                path: "/home/.nakama/orgs/org/profiles/default/artifacts/draft.md",
              }),
              name: "write_file",
              role: "tool",
              toolCallId: "tool_1",
            },
          ],
        }
      );

      await sessionStore.load();
      sessionStore.set("4242", {
        profileId: "default",
        sessionId: "session_test",
        updatedAt: new Date().toISOString(),
      });
      await sessionStore.save();

      const { ctx, replies } = createMessageContext({
        text: "thanks",
        userId: 4242,
      });

      await handleMessage(ctx);

      expect(calls.publishProfileArtifactShare).toBe(1);
      expect(replies.some((reply) => reply.includes("/s/"))).toBe(true);
    });
  });

  test("sends a document when the user asks to attach a saved artifact", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        pairedUserIds: [4242],
      });

      const {
        calls,
        handler: handleMessage,
        sessionStore,
      } = await createTestHandler(homeDir, { config: TEST_CONFIG });

      await sessionStore.load();
      sessionStore.set("4242", {
        deliverableArtifacts: [
          {
            filename: "report.md",
            mimeType: "text/markdown",
            path: "report.md",
            savedAt: "2026-07-13T10:00:00.000Z",
            sharePath: "/s/tok_test",
            shareUrl: "https://app.example/s/tok_test",
            sizeBytes: 42,
          },
        ],
        profileId: "default",
        sessionId: "session_test",
        updatedAt: new Date().toISOString(),
      });
      await sessionStore.save();

      let sendDocumentCalls = 0;

      const { ctx } = createMessageContext({
        text: "send me the file",
        userId: 4242,
      });

      Object.assign(ctx.api, {
        sendDocument: async () => {
          sendDocumentCalls += 1;

          return { message_id: 99 };
        },
      });

      await handleMessage(ctx);

      expect(calls.readProfileArtifactContent).toBe(1);
      expect(sendDocumentCalls).toBe(1);
    });
  });
});

describe("stream cleanup", () => {
  test("clears active stream after sendStream fails", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        allowedUserIds: [4242],
        botToken: "1234567890:TEST",
      });

      const { getStreamControl, handler: handleMessage } =
        await createTestHandler(
          homeDir,
          { config: TEST_CONFIG },
          {
            autoComplete: false,
            streaming: true,
          }
        );

      const { ctx, replies } = createMessageContext({
        text: "hello agent",
        userId: 4242,
      });

      const chatPromise = handleMessage(ctx);

      await waitForCondition(
        () => getStreamControl()?.signal != null,
        "Expected in-flight stream before fail"
      );
      expect(hasActiveStreams()).toBe(true);

      getStreamControl()?.fail(new Error("provider down"));
      await chatPromise;

      expect(hasActiveStreams()).toBe(false);
      expect(replies.some((reply) => /provider down/i.test(reply))).toBe(true);
    });
  });
});

describe("createChatHandler session hot cache", () => {
  test("reuses RemoteChatSession across messages without recreate", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        pairedUserIds: [4242],
      });

      const {
        calls,
        handler: handleMessage,
        sessionStore,
      } = await createTestHandler(homeDir, { config: TEST_CONFIG });

      await sessionStore.load();
      sessionStore.set("4242", {
        profileId: "default",
        sessionId: "session_test",
        updatedAt: new Date().toISOString(),
      });
      await sessionStore.save();

      await handleMessage(
        createMessageContext({ text: "one", userId: 4242 }).ctx
      );
      await handleMessage(
        createMessageContext({ text: "two", userId: 4242 }).ctx
      );

      expect(calls.createSession).toBe(0);
      expect(calls.createChatSession).toBe(1);
      // 1 resolve validation + 1 artifact read per turn (hot path skips resolve getMessages)
      expect(calls.getMessages).toBe(3);
      expect(calls.sendStream).toBe(2);
    });
  });
});

test("owned connection discards foreign hot sessions and never switches or falls back", async () => {
  await withTempHome(async (homeDir) => {
    await writeTelegramConfigIni(homeDir, {
      botToken: TEST_CONFIG.botToken,
      pairedUserIds: [42],
    });
    const authStore = new TelegramAuthStore(null);
    await authStore.reload();

    const profiles = [
      { id: "agent_a", name: "A" },
      { id: "agent_b", isDefault: true, name: "B" },
    ];

    const { client, calls, getLastCreateSessionProfileId } = createMockClient({
      profiles,
    });

    client.listSessions = async () => ({ sessions: [] });

    const sessionStore = new SessionStore(
      path.join(homeDir, "owned-sessions.json")
    );

    sessionStore.set("42", {
      profileId: "agent_b",
      sessionId: "foreign",
      updatedAt: new Date().toISOString(),
    });
    sessionStore.setHotSession("42", {
      sendStream: () => {
        throw new Error("Foreign session used");
      },
    });
    const orgStore = createTestOrgStore(homeDir);
    await orgStore.load();

    const handle = createChatHandler({
      authStore,
      client,
      config: {
        ...TEST_CONFIG,
        orgId: "org_test",
        owner: { orgId: "org_test", profileId: "agent_a" },
      },
      getBotInfo: () => TEST_BOT_INFO,
      orgStore,
      sessionStore,
    });

    await handle(
      createMessageContext({ chatId: 42, text: "hello", userId: 42 }).ctx
    );
    expect(getLastCreateSessionProfileId()).toBe("agent_a");
    expect(sessionStore.get("42")?.profileId).toBe("agent_a");
    await handle(
      createMessageContext({ chatId: 42, text: "/profile agent_b", userId: 42 })
        .ctx
    );
    expect(sessionStore.get("42")?.profileId).toBe("agent_a");
    const sent = calls.sendStream;
    profiles.splice(0, 1);
    await expect(
      handle(
        createMessageContext({ chatId: 42, text: "hello again", userId: 42 })
          .ctx
      )
    ).rejects.toThrow();
    expect(calls.sendStream).toBe(sent);
    expect(calls.createSession).toBe(1);
  });
});

describe("concurrent chats in different orgs", () => {
  test("a chat's session is created in its own org while another chat switches org", async () => {
    await withTempHome(async (homeDir) => {
      await writeTelegramConfigIni(homeDir, {
        botToken: "1234567890:TEST",
        pairedUserIds: [1001, 1002],
      });

      const { client, handler } = await createTestHandler(
        homeDir,
        { config: TEST_CONFIG },
        { orgs: createMultiTestOrgs() }
      );

      await handler(
        createMessageContext({ chatId: 1001, text: "1", userId: 1001 }).ctx
      );
      await handler(
        createMessageContext({ chatId: 1002, text: "2", userId: 1002 }).ctx
      );

      // Each client scope tracks its own org, and the shared base does too,
      // so the test sees which org a createSession would have sent.
      const sessionOrgs: Array<string | null> = [];
      let baseOrg: string | null = null;
      const baseSetOrgId = client.setOrgId.bind(client);
      const baseCreateSession = client.createSession.bind(client);
      const baseListProfiles = client.listProfiles.bind(client);

      let releaseFirst: () => void = () => {};

      const firstWaits = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });

      let listCalls = 0;
      let orgSets = 0;

      const track = (
        target: NakamaClient,
        getOrg: () => string | null,
        setOrg: (orgId: string | null) => void
      ) => {
        target.setOrgId = (orgId) => {
          setOrg(orgId);
          baseSetOrgId(orgId);
          orgSets += 1;

          if (orgSets === 2) {
            releaseFirst();
          }
        };

        target.createSession = (...args) => {
          sessionOrgs.push(getOrg());

          return baseCreateSession(...args);
        };
      };

      track(
        client,
        () => baseOrg,
        (orgId) => {
          baseOrg = orgId;
        }
      );

      client.listProfiles = async (...args) => {
        listCalls += 1;

        // The first chat waits here until the second chat has set its org.
        if (listCalls === 1) {
          await firstWaits;
        }

        return baseListProfiles(...args);
      };

      client.forOrg = () => {
        // The scope inherits every mock method from the base client.
        const scoped: NakamaClient = Object.create(client);
        let scopedOrg: string | null = baseOrg;

        track(
          scoped,
          () => scopedOrg,
          (orgId) => {
            scopedOrg = orgId;
          }
        );

        return scoped;
      };

      await Promise.all([
        handler(
          createMessageContext({ chatId: 1001, text: "hello", userId: 1001 })
            .ctx
        ),
        handler(
          createMessageContext({ chatId: 1002, text: "hello", userId: 1002 })
            .ctx
        ),
      ]);

      expect(sessionOrgs.toSorted()).toEqual(["org_a", "org_b"]);
    });
  });
});

const BUDGET_QUESTIONNAIRE = {
  id: "budget",
  questions: [
    {
      allowCustomAnswer: false,
      choices: [
        { id: "twenty", label: "20%", recommended: true },
        { id: "ten", label: "10%" },
      ],
      id: "target",
      prompt: "Target tabungan?",
    },
    {
      allowCustomAnswer: true,
      choices: [
        { id: "food", label: "Makan di luar" },
        { id: "shop", label: "Belanja online" },
      ],
      id: "focus",
      prompt: "Fokus kurangi apa?",
    },
  ],
  title: "Budget",
} satisfies AgentQuestionnaire;

const QUESTION_TURN = {
  steps: [
    { questionnaire: BUDGET_QUESTIONNAIRE, type: "questionnaire" as const },
    { reply: "", type: "resolve" as const },
  ],
  streaming: true,
};

function inlineButtons(
  replyOptions: Parameters<Context["reply"]>[1]
): Array<{ callback_data?: string; text: string }> {
  const markup = replyOptions?.reply_markup;

  if (!(markup && "inline_keyboard" in markup)) {
    return [];
  }

  return markup.inline_keyboard.flat();
}

function buttonLabels(replyOptions: Parameters<Context["reply"]>[1]) {
  return inlineButtons(replyOptions).map((button) => button.text);
}

function buttonData(
  replyOptions: Parameters<Context["reply"]>[1],
  index: number
): string {
  return inlineButtons(replyOptions)[index]?.callback_data ?? "";
}
