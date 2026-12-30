import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { ProviderStalledError } from "@nakama/core";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { z } from "zod";
import { AuthService } from "../../services/auth-service";
import { OrgService } from "../../services/org-service";
import {
  chatBody,
  eventSchema,
  events,
  okResult,
  post,
  setup,
  useStandInProvider,
} from "./llm-test-helpers";

const vendorRequests: unknown[] = [];

/** The vendor answers with text, then one tool call, then usage. */
const vendor = setupServer(
  http.post(
    "https://api.openai.com/v1/chat/completions",
    async ({ request }) => {
      vendorRequests.push(await request.json());

      const chunks = [
        { choices: [{ delta: { content: "Listing." }, index: 0 }] },
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    function: { arguments: '{"command":"ls"}', name: "bash" },
                    id: "call_1",
                    index: 0,
                    type: "function",
                  },
                ],
              },
              index: 0,
            },
          ],
        },
        { choices: [{ delta: {}, finish_reason: "tool_calls", index: 0 }] },
        {
          choices: [],
          usage: { completion_tokens: 7, prompt_tokens: 40, total_tokens: 47 },
        },
      ];

      const body = `${chunks
        .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
        .join("")}data: [DONE]\n\n`;

      return new HttpResponse(body, {
        headers: { "content-type": "text/event-stream" },
      });
    }
  )
);

beforeAll(() => vendor.listen({ onUnhandledRequest: "error" }));

afterEach(() => {
  vendor.resetHandlers();
  // Each test counts its own vendor calls, in any order.
  vendorRequests.length = 0;
});

afterAll(() => vendor.close());

const resultSchema = z.object({
  content: z.string(),
  toolCalls: z.array(z.object({ id: z.string(), name: z.string() })),
});

test("a computer with a pass streams one model turn, and usage is billed to its member", async () => {
  const { app, databaseAdapter, orgId, pass, usageTracker, userId } =
    await setup();

  const response = await post(
    app,
    "/v1/llm/chat",
    pass,
    JSON.stringify(chatBody)
  );

  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/event-stream");

  const events = (await response.text())
    .split("\n\n")
    .filter((frame) => frame.startsWith("data: "))
    .map((frame) => eventSchema.parse(JSON.parse(frame.slice(6))));

  const types = events.map((event) => event.type);

  expect(types).toContain("chunk");
  expect(types.at(-1)).toBe("result");

  const result = resultSchema.parse(events.at(-1)?.data);

  expect(result.content).toBe("Listing.");
  expect(result.toolCalls).toMatchObject([{ id: "call_1", name: "bash" }]);
  expect(vendorRequests).toHaveLength(1);

  await usageTracker.getStats(orgId);

  const actors = await databaseAdapter.listLlmUsageStatsByActor(orgId);

  expect(actors.find((actor) => actor.userId === userId)).toMatchObject({
    requestCount: 1,
  });

  // The call counts against the org's monthly turn and token limits.
  await Bun.sleep(0);

  expect(await databaseAdapter.listLlmTurnUsage(orgId)).toMatchObject([
    { inputTokens: 40, outputTokens: 7, turns: 1 },
  ]);
});

test("model routes refuse a missing pass, a bad pass and a cloud attachment reference", async () => {
  const { app, pass } = await setup();

  expect(
    (await post(app, "/v1/llm/chat", null, JSON.stringify(chatBody))).status
  ).toBe(401);
  expect(
    (await post(app, "/v1/llm/chat", "nope.nope", JSON.stringify(chatBody)))
      .status
  ).toBe(401);
  expect((await app.request("/v1/llm/models")).status).toBe(401);

  const withRef = {
    ...chatBody,
    messages: [
      {
        content: [
          {
            attachmentId: "attachment_of_someone_else",
            mediaType: "image/png",
            size: 10,
            type: "image_ref",
          },
        ],
        role: "user",
      },
    ],
  };

  expect(
    (await post(app, "/v1/llm/chat", pass, JSON.stringify(withRef))).status
  ).toBe(400);
});

test("when an admin turns Nakama Desktop off, model calls are refused, and they work again when it is on", async () => {
  const { app, databaseAdapter, orgId, pass } = await setup();
  const orgService = new OrgService(databaseAdapter, new AuthService());

  const models = () =>
    app.request("/v1/llm/models", {
      headers: { authorization: `Bearer ${pass}` },
    });

  expect((await models()).status).toBe(200);

  await orgService.updateOrganization(orgId, { desktopModelsEnabled: false });
  expect(
    (await databaseAdapter.getOrganizationById(orgId))?.desktopModelsEnabled
  ).toBe(false);
  expect((await models()).status).toBe(403);
  expect(
    (await post(app, "/v1/llm/chat", pass, JSON.stringify(chatBody))).status
  ).toBe(403);

  // Another org setting keeps the switch as it is.
  await orgService.updateOrganization(orgId, { skillsPostTurnReview: true });
  expect((await models()).status).toBe(403);

  await orgService.updateOrganization(orgId, { desktopModelsEnabled: true });
  expect((await models()).status).toBe(200);
});

test("a computer that signs out removes itself, and its pass stops working", async () => {
  const { app, pass } = await setup();
  const headers = { authorization: `Bearer ${pass}` };

  expect(
    (await app.request("/v1/llm/computer", { headers, method: "DELETE" }))
      .status
  ).toBe(204);
  expect((await app.request("/v1/llm/models", { headers })).status).toBe(401);
});

test("a provider request error keeps its status, and never asks the desktop to sign in again", async () => {
  const { app, pass } = await setup();

  // The provider layer turns a vendor key error into a 400 request error.
  vendor.use(
    http.post("https://api.openai.com/v1/chat/completions", () =>
      HttpResponse.json(
        { error: { message: "Incorrect API key.", type: "invalid" } },
        { status: 401 }
      )
    )
  );

  const response = await post(
    app,
    "/v1/llm/text",
    pass,
    JSON.stringify({
      model: "gpt-4o-mini",
      prompt: "Hi",
      system: "You are helpful.",
    })
  );

  expect(response.status).toBe(400);
});

test("a retry reaches only a desktop that can read it", async () => {
  const { agent, app, pass } = await setup();

  useStandInProvider(agent, (_input, handlers) => {
    handlers.onRetry?.();

    return Promise.resolve(okResult);
  });

  const typesFor = async (body: typeof chatBody & { retryEvents?: boolean }) =>
    (
      await events(await post(app, "/v1/llm/chat", pass, JSON.stringify(body)))
    ).map((event) => event.type);

  expect(await typesFor({ ...chatBody, retryEvents: true })).toEqual([
    "retry",
    "result",
  ]);
  expect(await typesFor(chatBody)).toEqual(["result"]);
});

test("an unavailable provider keeps its code for the desktop", async () => {
  const { agent, app, pass } = await setup();
  const error = new ProviderStalledError("The provider sent nothing.");

  useStandInProvider(agent, () => Promise.reject(error));

  const [event] = await events(
    await post(app, "/v1/llm/chat", pass, JSON.stringify(chatBody))
  );

  expect(event).toMatchObject({ data: { code: error.code }, type: "error" });
});

test("a pass whose org is not found is refused", async () => {
  const { app, databaseAdapter, pass } = await setup();
  databaseAdapter.getOrganizationById = () => Promise.resolve(null);

  expect(
    (
      await app.request("/v1/llm/models", {
        headers: { authorization: `Bearer ${pass}` },
      })
    ).status
  ).toBe(401);
});

test("the stream still ends when the quota hold cannot be released", async () => {
  const { app, databaseAdapter, orgId, pass } = await setup();
  const orgService = new OrgService(databaseAdapter, new AuthService());

  await orgService.updateOrganization(orgId, {
    monthlyLlmTokenLimit: 1_000_000,
  });
  databaseAdapter.releaseMonthlyLlmQuota = () =>
    Promise.reject(new Error("database is locked"));

  const response = await post(
    app,
    "/v1/llm/chat",
    pass,
    JSON.stringify(chatBody)
  );

  const types = (await response.text())
    .split("\n\n")
    .filter((frame) => frame.startsWith("data: "))
    .map((frame) => eventSchema.parse(JSON.parse(frame.slice(6))).type);

  expect(types.at(-1)).toBe("result");
});

test("a model this server does not have is refused, not swapped for the default", async () => {
  const { app, pass } = await setup();
  const vendorCallsBefore = vendorRequests.length;

  for (const model of [
    "openai-main::no-such-model",
    "removed-provider::gpt-4o-mini",
    "no-such-model",
  ]) {
    const response = await post(
      app,
      "/v1/llm/chat",
      pass,
      JSON.stringify({ ...chatBody, model })
    );

    expect(response.status).toBe(404);
  }

  expect(vendorRequests).toHaveLength(vendorCallsBefore);
});

test("a desktop chat with large inline images fits, up to the vendor size", async () => {
  const { app, pass } = await setup();

  const withImage = (bytes: number) =>
    JSON.stringify({
      ...chatBody,
      messages: [
        {
          content: [
            { text: "What is in this photo?", type: "text" },
            {
              data: "A".repeat(bytes),
              mediaType: "image/png",
              type: "image",
            },
          ],
          role: "user",
        },
      ],
    });

  const fits = await post(
    app,
    "/v1/llm/chat",
    pass,
    withImage(15 * 1024 * 1024)
  );

  expect(fits.status).toBe(200);
  await fits.text();

  expect(
    (await post(app, "/v1/llm/chat", pass, withImage(33 * 1024 * 1024))).status
  ).toBe(413);
});

test("a desktop text call counts its tokens, not a turn, like a title on the web", async () => {
  const { app, databaseAdapter, orgId, pass } = await setup();

  vendor.use(
    http.post("https://api.openai.com/v1/chat/completions", () =>
      HttpResponse.json({
        choices: [
          {
            finish_reason: "stop",
            index: 0,
            message: { content: "Hi", role: "assistant" },
          },
        ],
        usage: { completion_tokens: 3, prompt_tokens: 20, total_tokens: 23 },
      })
    )
  );

  const response = await post(
    app,
    "/v1/llm/text",
    pass,
    JSON.stringify({
      format: "text",
      model: "gpt-4o-mini",
      prompt: "Name this chat.",
      system: "You are helpful.",
    })
  );

  expect(response.status).toBe(200);
  await Bun.sleep(0);

  expect(await databaseAdapter.listLlmTurnUsage(orgId)).toMatchObject([
    { estimatedTurns: 0, inputTokens: 20, outputTokens: 3, turns: 0 },
  ]);
});

test("the team's model list marks one default: the default provider's model", async () => {
  const { agent, app, pass } = await setup();

  agent.getModels = () =>
    Promise.resolve({
      currentProviderId: "anthropic-main",
      displayName: null,
      models: [
        {
          default: true,
          id: "gpt-4o-mini",
          name: "GPT-4o mini",
          provider: "openai",
          providerId: "openai-main",
        },
        {
          default: true,
          id: "claude-sonnet-4-5",
          name: "Claude Sonnet 4.5",
          provider: "anthropic",
          providerId: "anthropic-main",
        },
      ],
      provider: "anthropic",
      providers: [],
    });

  const response = await app.request("/v1/llm/models", {
    headers: { authorization: `Bearer ${pass}` },
  });

  const { models } = z
    .object({
      models: z.array(
        z.object({ default: z.boolean(), providerId: z.string() })
      ),
    })
    .parse(await response.json());

  expect(models.filter((model) => model.default)).toEqual([
    { default: true, providerId: "anthropic-main" },
  ]);
});
