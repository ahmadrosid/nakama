import { afterEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createAgentChatSession } from "@nakama/agent";
import {
  CHATGPT_SIGN_IN_EXPIRED_CODE,
  persistInlineAttachmentsInContent,
  rehydrateMessagesForProvider,
  type SaveInlineAttachmentInput,
} from "@nakama/core";
import { type ProviderJsonRecord, parseJsonRecord } from "../shared";
import { asTestFetch, streamFromChunks } from "../test-helpers";
import { createChatgptProvider } from "./index";
import {
  CHATGPT_CODEX_BASE_URL,
  CHATGPT_JWT_CLAIM_PATH,
  clearChatgptRefreshes,
} from "./oauth";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  clearChatgptRefreshes();
});

function validOauth() {
  return {
    accessToken: "access-token",
    accountId: "acct_1",
    expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    refreshToken: "refresh-token",
  };
}

function textStreamResponse(text: string) {
  return new Response(
    streamFromChunks([
      `data:${JSON.stringify({ delta: text, type: "response.output_text.delta" })}\r\n\r\n`,
      `data:${JSON.stringify({
        item: {
          content: [{ text, type: "output_text" }],
          id: "msg_1",
          type: "message",
        },
        type: "response.output_item.done",
      })}\r\n\r\n`,
      `data:${JSON.stringify({
        response: {
          usage: { input_tokens: 8, output_tokens: 3, total_tokens: 11 },
        },
        type: "response.completed",
      })}\r\n\r\n`,
    ]),
    { headers: { "Content-Type": "text/event-stream" }, status: 200 }
  );
}

describe("createChatgptProvider", () => {
  test("sends GPT-6.1 Sol tools through OAuth Responses", async () => {
    for (const { enabled, streaming } of [
      { enabled: false, streaming: false },
      { enabled: true, streaming: false },
      { enabled: false, streaming: true },
      { enabled: true, streaming: true },
    ]) {
      const bodies: ProviderJsonRecord[] = [];
      globalThis.fetch = asTestFetch(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          expect(String(input)).toBe(`${CHATGPT_CODEX_BASE_URL}/responses`);
          bodies.push(parseJsonRecord(String(init?.body)));

          return textStreamResponse("Done");
        }
      );

      const provider = createChatgptProvider({
        getOAuth: validOauth,
        model: "gpt-6.1-sol",
      });

      const request = {
        messages: [{ content: "Search", role: "user" as const }],
        providerOptions: { thinking: { effort: "high" as const, enabled } },
        system: "Be helpful.",
        tools: [
          {
            description: "Search files",
            name: "search_files",
            parameters: { properties: {}, type: "object" },
          },
        ],
      };

      const result = streaming
        ? await provider.streamChat(request, { onChunk: () => {} })
        : await provider.generateChat(request);

      expect(result.content).toBe("Done");

      expect(bodies[0]).toMatchObject({
        model: "gpt-6.1-sol",
        stream: true,
        tools: [
          {
            description: "Search files",
            name: "search_files",
            type: "function",
          },
        ],
      });

      if (enabled) {
        expect(bodies[0]?.reasoning).toEqual({
          effort: "high",
          summary: "auto",
        });
      } else {
        expect(bodies[0]?.reasoning).toBeUndefined();
      }

      expect(bodies[0]?.reasoning_effort).toBeUndefined();
    }
  });

  test("sends stored PDF and PNG bytes to ChatGPT", async () => {
    for (const { kind, streaming } of [
      { kind: "pdf", streaming: false },
      { kind: "pdf", streaming: true },
      { kind: "png", streaming: false },
      { kind: "png", streaming: true },
    ]) {
      const pdf = readFileSync(
        new URL(
          "../../../../../packages/core/src/__fixtures__/sample.pdf",
          import.meta.url
        )
      ).toString("base64");

      const png =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

      const saved = new Map<string, SaveInlineAttachmentInput>();

      const fetchMock = mock(
        async (url: RequestInfo | URL, init?: RequestInit) => {
          expect(String(url)).toBe(`${CHATGPT_CODEX_BASE_URL}/responses`);
          const body = JSON.parse(String(init?.body));
          expect(body.stream).toBe(true);
          expect(body.input).toEqual([
            {
              content: [
                kind === "pdf"
                  ? {
                      file_data: `data:application/pdf;base64,${pdf}`,
                      filename: "receipt.pdf",
                      type: "input_file",
                    }
                  : {
                      image_url: `data:image/png;base64,${png}`,
                      type: "input_image",
                    },
              ],
              role: "user",
              type: "message",
            },
          ]);

          return textStreamResponse("Received");
        }
      );

      globalThis.fetch = asTestFetch(fetchMock);

      const session = createAgentChatSession(
        {
          provider: createChatgptProvider({
            getOAuth: validOauth,
            model: "gpt-5.4",
          }),
        },
        {
          channel: "whatsapp",
          preprocessUserContent: (content) =>
            persistInlineAttachmentsInContent(content, async (attachment) => {
              const attachmentId = `att-${saved.size}`;
              saved.set(attachmentId, attachment);

              return { attachmentId, size: attachment.bytes.length };
            }),
          rehydrateMessagesForProvider: (messages) =>
            rehydrateMessagesForProvider(
              messages,
              async (id) => saved.get(id) ?? null
            ),
        }
      );

      const input = {
        ...(kind === "pdf"
          ? {
              documents: [
                {
                  data: pdf,
                  filename: "receipt.pdf",
                  mediaType: "application/pdf",
                },
              ],
            }
          : { images: [{ data: png, mediaType: "image/png" }] }),
        message: "",
      };

      const chunks: string[] = [];

      const reply = streaming
        ? await session.sendStream(input, {
            onChunk: (chunk) => chunks.push(chunk),
          })
        : await session.send(input);

      expect(reply).toBe("Received");

      if (streaming) {
        expect(chunks.join("")).toBe("Received");
      }

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(session.getHistory()[0]?.content).toEqual([
        kind === "pdf"
          ? {
              attachmentId: "att-0",
              filename: "receipt.pdf",
              mediaType: "application/pdf",
              size: Buffer.from(pdf, "base64").length,
              type: "document_ref",
            }
          : {
              attachmentId: "att-0",
              mediaType: "image/png",
              size: Buffer.from(png, "base64").length,
              type: "image_ref",
            },
      ]);
    }
  });

  test("generateText streams a Responses chat turn for ChatGPT models", async () => {
    for (const model of ["gpt-5.4", "gpt-6.1-sol"]) {
      const fetchMock = mock(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          expect(String(input)).toBe(`${CHATGPT_CODEX_BASE_URL}/responses`);
          const body = JSON.parse(String(init?.body));
          expect(body.model).toBe(model);
          expect(body.reasoning).toBeUndefined();
          expect(body.reasoning_effort).toBeUndefined();
          expect(body.tools).toBeUndefined();
          expect(body.stream).toBe(true);
          expect(body.instructions).toContain("You write titles.");
          expect(body.instructions).toContain(
            "Return only the requested text."
          );
          expect(body.input).toEqual([
            { content: "User: Plan a migration", role: "user" },
          ]);
          expect(body.text).toBeUndefined();

          return textStreamResponse("Migration Plan");
        }
      );

      globalThis.fetch = asTestFetch(fetchMock);

      const provider = createChatgptProvider({
        getOAuth: validOauth,
        model,
      });

      const result = await provider.generateText({
        format: "text",
        prompt: "User: Plan a migration",
        system: "You write titles.",
      });

      expect(result.content).toBe("Migration Plan");
      expect(result.usage).toEqual({
        inputTokens: 8,
        outputTokens: 3,
        totalTokens: 11,
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  test("generateText asks for JSON in the system prompt by default", async () => {
    const fetchMock = mock(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));
        expect(body.stream).toBe(true);
        expect(body.instructions).toContain("Respond with valid JSON only.");
        expect(body.text).toBeUndefined();

        return textStreamResponse('{"title":"ok"}');
      }
    );

    globalThis.fetch = asTestFetch(fetchMock);

    const provider = createChatgptProvider({
      getOAuth: validOauth,
      model: "gpt-5.4",
    });

    const result = await provider.generateText({
      prompt: "Draft JSON",
      system: "You write JSON.",
    });

    expect(result.content).toBe('{"title":"ok"}');
  });

  function refreshedTokenResponse() {
    const payload = Buffer.from(
      JSON.stringify({
        [CHATGPT_JWT_CLAIM_PATH]: { chatgpt_account_id: "acct_1" },
      })
    ).toString("base64url");

    return Response.json({
      access_token: `header.${payload}.signature`,
      expires_in: 3600,
      refresh_token: "replacement",
    });
  }

  const ask = {
    messages: [{ content: "Hi", role: "user" as const }],
    system: "",
  };

  test("refreshes a token ChatGPT rejects before its expiry, saves it and sends again", async () => {
    const tokens: Array<string | null> = [];
    const saved: string[] = [];

    globalThis.fetch = asTestFetch(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes("/oauth/token")) {
          return refreshedTokenResponse();
        }

        tokens.push(new Headers(init?.headers).get("Authorization"));

        return tokens.length === 1
          ? new Response(null, { status: 401 })
          : textStreamResponse("Done");
      }
    );

    const provider = createChatgptProvider({
      getOAuth: validOauth,
      model: "gpt-6.1-sol",
      onTokenRefresh: async (oauth) => {
        saved.push(oauth.refreshToken);
      },
    });

    const result = await provider.generateChat(ask);

    expect(result.content).toBe("Done");
    expect(tokens[0]).toBe("Bearer access-token");
    expect(tokens[1]).not.toBe(tokens[0]);
    expect(saved).toEqual(["replacement"]);
  });

  test("a turn that starts while another saves new tokens uses them", async () => {
    const spent = new Set<string>();
    let refreshRequests = 0;

    let stored = {
      ...validOauth(),
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    };

    globalThis.fetch = asTestFetch(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (!String(input).includes("/oauth/token")) {
          return textStreamResponse("Done");
        }

        refreshRequests++;

        const token = new URLSearchParams(String(init?.body)).get(
          "refresh_token"
        );

        // A refresh token works once.
        if (!token || spent.has(token)) {
          return new Response(null, { status: 400 });
        }

        spent.add(token);

        return refreshedTokenResponse();
      }
    );

    const saveStarted = Promise.withResolvers<void>();
    const finishSave = Promise.withResolvers<void>();

    const provider = createChatgptProvider({
      getOAuth: () => stored,
      model: "gpt-6.1-sol",
      onTokenRefresh: async (oauth) => {
        saveStarted.resolve();
        await finishSave.promise;
        stored = oauth;
      },
    });

    const first = provider.generateChat(ask);
    await saveStarted.promise;
    // The saved config still holds the spent refresh token.
    const second = provider.generateChat(ask);
    finishSave.resolve();

    const results = await Promise.allSettled([first, second]);

    expect(results.map((result) => result.status)).toEqual([
      "fulfilled",
      "fulfilled",
    ]);
    expect(refreshRequests).toBe(1);
  });

  test("uses a token another turn already replaced, without a second refresh", async () => {
    let current = validOauth();
    let refreshRequests = 0;
    const tokens: Array<string | null> = [];

    globalThis.fetch = asTestFetch(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes("/oauth/token")) {
          refreshRequests++;

          return new Response(null, { status: 400 });
        }

        tokens.push(new Headers(init?.headers).get("Authorization"));

        if (tokens.length === 1) {
          current = {
            ...current,
            accessToken: "newer-token",
            refreshToken: "newer-refresh",
          };

          return new Response(null, { status: 401 });
        }

        return textStreamResponse("Done");
      }
    );

    const provider = createChatgptProvider({
      getOAuth: () => current,
      model: "gpt-6.1-sol",
    });

    expect((await provider.generateChat(ask)).content).toBe("Done");
    expect(tokens).toEqual(["Bearer access-token", "Bearer newer-token"]);
    expect(refreshRequests).toBe(0);
  });

  test.each([
    ["the refresh is rejected", false],
    ["the new token is rejected too", true],
  ])("asks for reconnection when %s", async (_name, refreshes) => {
    let chatRequests = 0;

    globalThis.fetch = asTestFetch(async (input: RequestInfo | URL) => {
      if (String(input).includes("/oauth/token")) {
        return refreshes
          ? refreshedTokenResponse()
          : new Response(null, { status: 400 });
      }

      chatRequests++;

      return new Response(null, { status: 401 });
    });

    const provider = createChatgptProvider({
      getOAuth: validOauth,
      model: "gpt-6.1-sol",
    });

    await expect(provider.generateChat(ask)).rejects.toMatchObject({
      code: CHATGPT_SIGN_IN_EXPIRED_CODE,
      status: 400,
    });
    expect(chatRequests).toBe(refreshes ? 2 : 1);
  });

  test("a provider with no saved sign-in asks for reconnection", async () => {
    const provider = createChatgptProvider({
      getOAuth: () => null,
      model: "gpt-6.1-sol",
    });

    await expect(provider.generateChat(ask)).rejects.toMatchObject({
      code: CHATGPT_SIGN_IN_EXPIRED_CODE,
      status: 400,
    });
  });

  test("another refusal keeps its own error", async () => {
    globalThis.fetch = asTestFetch(
      async () => new Response("No access", { status: 403 })
    );

    const provider = createChatgptProvider({
      getOAuth: validOauth,
      model: "gpt-6.1-sol",
    });

    const failure = await provider.generateChat(ask).catch((error) => error);

    expect(failure.code).toBeUndefined();
    expect(failure.status).toBe(400);
  });
});
