import { describe, expect, spyOn, test } from "bun:test";
import { tmpdir } from "node:os";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { asTestFetch } from "../providers/test-helpers";
import { setupTestConfigDir } from "../test-config-dir";
import { AgentService } from "./agent-service";
import { createDefaultProfile } from "./agent-service-test-fixtures";

const ORG_ID = "org_test";

describe("Code session titles", () => {
  setupTestConfigDir("nakama-code-session-titles-");

  async function setup(
    options: {
      aiTitle?: string;
      onReply?: () => Promise<void>;
      onTitle?: () => Promise<void>;
    } = {}
  ) {
    const db = createInMemoryDatabaseAdapter();
    await db.upsertProfile({
      ...createDefaultProfile(),
      model: "oc::opencode-go/kimi-k2.7-code",
    });

    const service = new AgentService(
      {
        defaultProviderId: "oc",
        providers: [
          {
            apiKey: "test-key",
            createdAt: new Date().toISOString(),
            id: "oc",
            label: "OpenCode Go",
            type: "opencode_go",
          },
        ],
      },
      null,
      db
    );

    const reply = async () => {
      await options.onReply?.();

      return {
        assistantMessage: { content: "ok", role: "assistant", toolCalls: [] },
        content: "ok",
        toolCalls: [],
      };
    };

    Object.assign(service, {
      _providerConfigured: true,
      createHarnessForProfile: () => ({
        provider: { generateChat: reply, name: "openai", streamChat: reply },
      }),
    });

    const titleFetch = spyOn(globalThis, "fetch").mockImplementation(
      asTestFetch(async () => {
        await options.onTitle?.();

        return Response.json({
          choices: [
            {
              message: {
                content: options.aiTitle ?? "AI title",
                role: "assistant",
              },
            },
          ],
        });
      })
    );

    const sessionId = await service.createSession(
      ORG_ID,
      "code",
      "profile_default",
      null,
      { codingWorkspaceRoot: tmpdir() }
    );

    return {
      send: async (message: string) => {
        const turn = await service.turns.start(sessionId, ORG_ID, { message });

        if (turn.status !== "started") {
          throw new Error(`Turn did not start: ${turn.status}`);
        }

        expect((await turn.done).kind).toBe("done");
        await Bun.sleep(50);
      },
      service,
      sessionId,
      title: async () => (await db.getSession(sessionId))?.title,
      titleFetch,
    };
  }

  test("uses the first message before the reply, then the AI title", async () => {
    let duringReply: string | null | undefined;

    const chat = await setup({
      onReply: async () => {
        duringReply = await chat.title();
      },
    });

    using _titleFetch = chat.titleFetch;

    await chat.send("Fix the login page\nIt fails on Safari");

    expect(duringReply).toBe("Fix the login page");
    expect(await chat.title()).toBe("AI title");
  });

  test.each(["My name", "Fix the login page"])(
    "keeps a rename to %p made while the AI title is generated",
    async (name) => {
      const chat = await setup({
        onTitle: async () => {
          await chat.service.renameSession(chat.sessionId, ORG_ID, name);
        },
      });

      using titleFetch = chat.titleFetch;

      await chat.send("Fix the login page");

      expect(titleFetch).toHaveBeenCalledTimes(1);
      expect(await chat.title()).toBe(name);
    }
  );

  test("asks for an AI title only once, also when none comes back", async () => {
    const chat = await setup({ aiTitle: "" });

    using titleFetch = chat.titleFetch;

    await chat.send("Fix the login page");
    await chat.send("Now the logout page");

    expect(titleFetch).toHaveBeenCalledTimes(1);
    expect(await chat.title()).toBe("Fix the login page");
  });
});
