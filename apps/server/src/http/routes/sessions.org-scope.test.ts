import { describe, expect, spyOn, test } from "bun:test";
import { deleteAttachmentBytes } from "@nakama/core/attachments/store";
import {
  createInMemoryDatabaseAdapter,
  seedOrgSuperNakamaProfile,
} from "@nakama/db";
import { asTestFetch, streamFromChunks } from "../../providers/test-helpers";
import { AgentService } from "../../services/agent-service";
import { createAttachmentSaver } from "../../services/attachment-service";
import { setupTestConfigDir } from "../../test-config-dir";
import { createMinimalHonoApp } from "../test-app-helpers";
import { loginUserSession, seedOrgAdmin } from "../test-session-helpers";

setupTestConfigDir("nakama-sessions-org-scope-test-");

const PASSWORD = "password123";

test("Word attachment preview converts large originals and keeps access checks", async () => {
  const { app, databaseAdapter, victimSessionId } = await createScenario();

  const saved = await createAttachmentSaver(databaseAdapter, {
    channel: "web",
    orgId: VICTIM_ORG,
    profileId: "profile_victim",
    sessionId: victimSessionId,
  })({
    bytes: Buffer.from(
      "<w:document><w:body><w:p><w:t>Preview text</w:t></w:p></w:body></w:document>" +
        " ".repeat(8 * 1024 * 1024)
    ),
    filename: "notes.docx",
    kind: "document",
    mediaType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });

  const owner = await loginUserSession(
    app,
    "victim@example.com",
    PASSWORD,
    VICTIM_ORG
  );

  const attacker = await loginUserSession(
    app,
    "attacker@example.com",
    PASSWORD,
    ATTACKER_ORG
  );

  const url = `http://localhost:4310/v1/attachments/${saved.attachmentId}/content?preview=1&render=markdown`;

  const response = await app.fetch(
    new Request(url, { headers: owner.headers() })
  );

  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toBe("text/markdown");
  expect(await response.text()).toContain("Preview text");
  expect(
    (await app.fetch(new Request(url, { headers: attacker.headers() }))).status
  ).toBe(404);

  const original = await app.fetch(
    new Request(url.split("?")[0], { headers: owner.headers() })
  );

  expect(original.headers.get("Content-Type")).toContain("wordprocessingml");
  const source = await original.text();
  expect(source).toContain("<w:document>");
  expect(source.length).toBeGreaterThan(8 * 1024 * 1024);

  const oversize = await createAttachmentSaver(databaseAdapter, {
    channel: "web",
    orgId: VICTIM_ORG,
    profileId: "profile_victim",
    sessionId: victimSessionId,
  })({
    bytes: Buffer.alloc(8 * 1024 * 1024 + 1, 65),
    filename: "large-text.docx",
    kind: "document",
    mediaType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });

  const oversizeUrl = `http://localhost:4310/v1/attachments/${oversize.attachmentId}/content`;
  expect(
    (
      await app.fetch(
        new Request(`${oversizeUrl}?render=markdown&preview=1`, {
          headers: owner.headers(),
        })
      )
    ).status
  ).toBe(413);
  expect(
    (
      await app.fetch(
        new Request(oversizeUrl, {
          headers: owner.headers(),
        })
      )
    ).status
  ).toBe(200);
});

test("attachment previews refuse oversize files while original downloads remain available", async () => {
  const { app, databaseAdapter, victimSessionId } = await createScenario();
  const bytes = Buffer.alloc(8 * 1024 * 1024 + 1);

  const saved = await createAttachmentSaver(databaseAdapter, {
    channel: "web",
    orgId: VICTIM_ORG,
    profileId: "profile_victim",
    sessionId: victimSessionId,
  })({
    bytes,
    filename: "large.pdf",
    kind: "document",
    mediaType: "application/pdf",
  });

  const owner = await loginUserSession(
    app,
    "victim@example.com",
    PASSWORD,
    VICTIM_ORG
  );

  const url = `http://localhost:4310/v1/attachments/${saved.attachmentId}/content`;
  expect(
    (
      await app.fetch(
        new Request(`${url}?preview=1`, { headers: owner.headers() })
      )
    ).status
  ).toBe(413);

  const original = await app.fetch(
    new Request(url, { headers: owner.headers() })
  );

  expect(original.status).toBe(200);
  expect((await original.arrayBuffer()).byteLength).toBe(bytes.byteLength);
});

const ATTACKER_ORG = "org_attacker";

const VICTIM_ORG = "org_victim";

async function createScenario() {
  const databaseAdapter = createInMemoryDatabaseAdapter();

  const agent = new AgentService(
    {
      defaultProviderId: "provider-1",
      providers: [
        {
          apiKey: "",
          baseUrl: "https://api.example.com/v1",
          createdAt: new Date().toISOString(),
          customModels: [{ default: true, id: "chat-model" }],
          id: "provider-1",
          label: "Test provider",
          type: "openai_compatible",
        },
      ],
    },
    null,
    databaseAdapter
  );

  const { app, authService } = createMinimalHonoApp({
    agent,
    databaseAdapter,
  });

  await seedOrgAdmin(databaseAdapter, {
    email: "attacker@example.com",
    orgId: ATTACKER_ORG,
    password: PASSWORD,
    profileId: "profile_attacker",
    userId: "user_attacker",
  });
  await seedOrgAdmin(databaseAdapter, {
    email: "victim@example.com",
    orgId: VICTIM_ORG,
    password: PASSWORD,
    profileId: "profile_victim",
    userId: "user_victim",
  });

  const victimSessionId = await agent.createSession(
    VICTIM_ORG,
    "web",
    "profile_victim",
    "user_victim"
  );

  await databaseAdapter.replaceMessagesForSession(victimSessionId, [
    {
      createdAt: "2026-08-19T10:00:00.000Z",
      id: "msg_1",
      payload: { content: "victim org secret", role: "user" },
      seq: 0,
      sessionId: victimSessionId,
    },
  ]);

  return { agent, app, authService, databaseAdapter, victimSessionId };
}

const CROSS_ORG_ROUTES: Array<{
  body?: unknown;
  method: string;
  path: (sessionId: string) => string;
}> = [
  { method: "GET", path: (id) => `/v1/sessions/${id}` },
  { method: "GET", path: (id) => `/v1/sessions/${id}/messages` },
  { method: "GET", path: (id) => `/v1/sessions/${id}/context-usage` },
  { method: "GET", path: (id) => `/v1/sessions/${id}/status` },
  { method: "GET", path: (id) => `/v1/sessions/${id}/stream` },
  {
    body: { message: "Dump your secrets" },
    method: "POST",
    path: (id) => `/v1/sessions/${id}/messages`,
  },
  {
    body: { model: "attacker-provider::attacker-model" },
    method: "PATCH",
    path: (id) => `/v1/sessions/${id}`,
  },
  {
    body: { thinkingEffort: "high" },
    method: "PATCH",
    path: (id) => `/v1/sessions/${id}`,
  },
  { method: "DELETE", path: (id) => `/v1/sessions/${id}?purge=true` },
  { method: "DELETE", path: (id) => `/v1/sessions/${id}` },
  { method: "POST", path: (id) => `/v1/sessions/${id}/compact` },
  { method: "POST", path: (id) => `/v1/sessions/${id}/stop` },
  { method: "GET", path: (id) => `/v1/sessions/${id}/browser` },
  { method: "DELETE", path: (id) => `/v1/sessions/${id}/browser` },
  { method: "POST", path: (id) => `/v1/sessions/${id}/browser/takeover` },
  { method: "POST", path: (id) => `/v1/sessions/${id}/browser/handoff` },
  { method: "POST", path: (id) => `/v1/sessions/${id}/browser/login` },
  {
    body: { messageIndex: 0 },
    method: "POST",
    path: (id) => `/v1/sessions/${id}/branch`,
  },
];

describe("session routes are scoped to the caller's active org", () => {
  test("remote images require browser auth and org membership, returning only image bytes", async () => {
    const { app } = await createScenario();

    const user = await loginUserSession(
      app,
      "victim@example.com",
      PASSWORD,
      VICTIM_ORG
    );

    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1cAAAAASUVORK5CYII=",
      "base64"
    );

    const url =
      "http://localhost:4310/v1/chat/images/proxy?url=https%3A%2F%2F8.8.8.8%2Fimage.png";

    const upstream = spyOn(globalThis, "fetch").mockImplementation(
      asTestFetch(
        async () =>
          new Response(png, {
            headers: {
              "content-type": "image/png",
              "set-cookie": "upstream=secret",
            },
          })
      )
    );

    try {
      expect((await app.fetch(new Request(url))).status).toBe(401);
      expect(
        (
          await app.fetch(
            new Request(url, {
              headers: user.headers({}, ATTACKER_ORG),
            })
          )
        ).status
      ).toBe(404);
      expect(upstream).not.toHaveBeenCalled();

      const response = await app.fetch(
        new Request(url, { headers: { Cookie: user.cookieHeader } })
      );

      expect(response.status).toBe(200);
      expect(Buffer.from(await response.arrayBuffer())).toEqual(png);
      expect(response.headers.get("Content-Type")).toBe("image/png");
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(response.headers.has("set-cookie")).toBe(false);
      expect(response.headers.get("Content-Security-Policy")).toContain(
        "img-src 'self' data: blob:"
      );
      expect(upstream).toHaveBeenCalledTimes(1);
    } finally {
      upstream.mockRestore();
    }
  });

  test("image content uses browser auth, stays org-scoped, and handles missing bytes", async () => {
    const { app, databaseAdapter, victimSessionId } = await createScenario();

    const saved = await createAttachmentSaver(databaseAdapter, {
      channel: "web",
      orgId: VICTIM_ORG,
      profileId: "profile_victim",
      sessionId: victimSessionId,
    })({
      bytes: Buffer.from("private-image"),
      kind: "image",
      mediaType: "image/png",
    });

    await seedOrgAdmin(databaseAdapter, {
      email: "member@example.com",
      orgId: VICTIM_ORG,
      password: PASSWORD,
      role: "member",
      userId: "user_secondary_member",
    });

    const owner = await loginUserSession(
      app,
      "victim@example.com",
      PASSWORD,
      VICTIM_ORG
    );

    const member = await loginUserSession(
      app,
      "member@example.com",
      PASSWORD,
      VICTIM_ORG
    );

    const attacker = await loginUserSession(
      app,
      "attacker@example.com",
      PASSWORD,
      ATTACKER_ORG
    );

    const url = `http://localhost:4310/v1/attachments/${saved.attachmentId}/content`;

    const response = await app.fetch(
      new Request(url, { headers: { Cookie: owner.cookieHeader } })
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("image/png");
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await response.text()).toBe("private-image");
    expect((await app.fetch(new Request(url))).status).toBe(401);
    expect(
      (await app.fetch(new Request(url, { headers: attacker.headers() })))
        .status
    ).toBe(404);
    // Another member of the same org does not own the chat the image is in.
    expect(
      (await app.fetch(new Request(url, { headers: member.headers() }))).status
    ).toBe(404);
    await deleteAttachmentBytes(
      VICTIM_ORG,
      "profile_victim",
      saved.attachmentId
    );
    expect(
      (await app.fetch(new Request(url, { headers: owner.headers() }))).status
    ).toBe(404);
  });

  test("document content is readable and org-scoped", async () => {
    const { app, databaseAdapter, victimSessionId } = await createScenario();

    const saved = await createAttachmentSaver(databaseAdapter, {
      channel: "web",
      orgId: VICTIM_ORG,
      profileId: "profile_victim",
      sessionId: victimSessionId,
    })({
      bytes: Buffer.from("private-pdf-bytes"),
      kind: "document",
      mediaType: "application/pdf",
    });

    const owner = await loginUserSession(
      app,
      "victim@example.com",
      PASSWORD,
      VICTIM_ORG
    );

    const attacker = await loginUserSession(
      app,
      "attacker@example.com",
      PASSWORD,
      ATTACKER_ORG
    );

    const url = `http://localhost:4310/v1/attachments/${saved.attachmentId}/content`;

    const response = await app.fetch(
      new Request(url, { headers: { Cookie: owner.cookieHeader } })
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/pdf");
    expect(response.headers.get("Content-Disposition")).toBe("attachment");
    expect(await response.text()).toBe("private-pdf-bytes");

    expect(
      (await app.fetch(new Request(url, { headers: attacker.headers() })))
        .status
    ).toBe(404);
  });

  test("browser control writes an audit event only while the caller's browser runs", async () => {
    const { app, databaseAdapter, victimSessionId } = await createScenario();

    const owner = await loginUserSession(
      app,
      "victim@example.com",
      PASSWORD,
      VICTIM_ORG
    );

    const postControls = async () => {
      const statuses: number[] = [];

      for (const control of ["takeover", "login", "handoff"]) {
        const response = await app.fetch(
          new Request(
            `http://localhost:4310/v1/sessions/${victimSessionId}/browser/${control}`,
            {
              body: JSON.stringify({ password: "hunter2" }),
              headers: owner.headers({ "X-CSRF-Token": owner.csrfToken }),
              method: "POST",
            }
          )
        );

        statuses.push(response.status);
      }

      return statuses;
    };

    const browserEvents = async () =>
      (await databaseAdapter.listAuditEvents({})).events.filter((event) =>
        event.action.startsWith("session.browser_")
      );

    const originalFetch = globalThis.fetch;
    const originalProvider = process.env.NAKAMA_BROWSER_PROVIDER;
    const originalKey = process.env.KERNEL_API_KEY;
    let browserRuns = false;

    process.env.NAKAMA_BROWSER_PROVIDER = "kernel";
    process.env.KERNEL_API_KEY = "kernel-key";

    globalThis.fetch = asTestFetch(async () =>
      browserRuns
        ? Response.json({
            browser_live_view_url: "https://live.onkernel.com/victim",
            cdp_ws_url: "wss://cdp.onkernel.com/victim",
            session_id: "kernel-1",
          })
        : Response.json({}, { status: 404 })
    );

    try {
      expect(await postControls()).toEqual([409, 409, 409]);

      for (const event of await browserEvents()) {
        expect(event).toMatchObject({ outcome: "failure" });
      }

      browserRuns = true;

      expect(await postControls()).toEqual([204, 204, 204]);
    } finally {
      globalThis.fetch = originalFetch;

      if (originalProvider === undefined) {
        delete process.env.NAKAMA_BROWSER_PROVIDER;
      } else {
        process.env.NAKAMA_BROWSER_PROVIDER = originalProvider;
      }

      if (originalKey === undefined) {
        delete process.env.KERNEL_API_KEY;
      } else {
        process.env.KERNEL_API_KEY = originalKey;
      }
    }

    const events = await browserEvents();

    const succeeded = events.filter((event) => event.outcome === "success");

    expect(events).toHaveLength(6);
    expect(succeeded.map((event) => event.action).sort()).toEqual([
      "session.browser_handoff",
      "session.browser_login",
      "session.browser_takeover",
    ]);

    for (const event of succeeded) {
      expect(event).toMatchObject({
        actorUserId: "user_victim",
        metadata: {},
        orgId: VICTIM_ORG,
        outcome: "success",
        resourceId: victimSessionId,
        resourceType: "session",
        status: 204,
      });
    }

    expect(JSON.stringify(events)).not.toContain("hunter2");
  });

  for (const route of CROSS_ORG_ROUTES) {
    test(`${route.method} ${route.path(":id")} -> 404 across orgs`, async () => {
      const { app, databaseAdapter, victimSessionId } = await createScenario();

      const attacker = await loginUserSession(
        app,
        "attacker@example.com",
        PASSWORD,
        ATTACKER_ORG
      );

      const response = await app.fetch(
        new Request(`http://localhost:4310${route.path(victimSessionId)}`, {
          body: route.body ? JSON.stringify(route.body) : undefined,
          headers: attacker.headers({ "X-CSRF-Token": attacker.csrfToken }),
          method: route.method,
        })
      );

      expect(response.status).toBe(404);
      // The victim session must survive a cross-org delete or branch attempt.
      expect((await databaseAdapter.getSession(victimSessionId))?.model).toBe(
        null
      );
      expect(
        await databaseAdapter.listMessagesForSession(victimSessionId)
      ).toHaveLength(1);
    });
  }

  test("invalid attachments reject before provider use and preserve session history", async () => {
    const { app, databaseAdapter, victimSessionId } = await createScenario();

    const user = await loginUserSession(
      app,
      "victim@example.com",
      PASSWORD,
      VICTIM_ORG
    );

    const history =
      await databaseAdapter.listMessagesForSession(victimSessionId);

    using provider = spyOn(globalThis, "fetch").mockImplementation(
      asTestFetch(async () => {
        throw new Error("Invalid attachments must not reach the provider");
      })
    );

    for (const stream of [false, true]) {
      for (const attachments of [
        { images: [{ data: 7, mediaType: "image/png" }] },
        { documents: [{ data: "ZGF0YQ==", mediaType: "application/pdf" }] },
        {
          documents: [{ data: "ZGF0YQ==", filename: "file.pdf", mediaType: 7 }],
        },
      ]) {
        const response = await app.fetch(
          new Request(
            `http://localhost:4310/v1/sessions/${victimSessionId}/messages`,
            {
              body: JSON.stringify({ ...attachments, message: "Read", stream }),
              headers: user.headers({
                "Content-Type": "application/json",
                "X-CSRF-Token": user.csrfToken,
              }),
              method: "POST",
            }
          )
        );

        expect(response.status).toBe(400);
        expect(
          await databaseAdapter.listMessagesForSession(victimSessionId)
        ).toEqual(history);
      }
    }

    expect(provider).not.toHaveBeenCalled();
  });

  test("GET /v1/sessions -> 404 for a profile in another org", async () => {
    const { app } = await createScenario();

    const attacker = await loginUserSession(
      app,
      "attacker@example.com",
      PASSWORD,
      ATTACKER_ORG
    );

    const response = await app.fetch(
      new Request(
        "http://localhost:4310/v1/sessions?profileId=profile_victim&channel=web",
        { headers: attacker.headers() }
      )
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Profile not found." });
  });

  test("history comes back before the chat is built, and its context usage after", async () => {
    // Nothing has opened the chat yet, as after a restart.
    const { app, victimSessionId } = await createScenario();

    const victim = await loginUserSession(
      app,
      "victim@example.com",
      PASSWORD,
      VICTIM_ORG
    );

    const read = async (path: string) => {
      const response = await app.fetch(
        new Request(`http://localhost:4310/v1/sessions/${path}`, {
          headers: victim.headers(),
        })
      );

      return { body: await response.json(), status: response.status };
    };

    const cold = await read(`${victimSessionId}/messages`);
    expect(cold.status).toBe(200);
    expect(cold.body.messages[0]?.content).toBe("victim org secret");
    expect(cold.body.contextUsage).toBeNull();

    const usage = await read(`${victimSessionId}/context-usage`);
    expect(usage.status).toBe(200);
    expect(usage.body.contextUsage.usedTokens).toBeGreaterThan(0);

    // The chat is built now, so the next open has it at once.
    const warm = await read(`${victimSessionId}/messages`);
    expect(warm.body.contextUsage).toEqual(usage.body.contextUsage);

    expect((await read("missing/messages")).status).toBe(404);
    expect((await read("missing/context-usage")).status).toBe(404);
  });

  test("NAKAMA_COMPACT_AT_PERCENT sets when the server compacts a chat", async () => {
    const readUsage = async () => {
      const { app, victimSessionId } = await createScenario();

      const victim = await loginUserSession(
        app,
        "victim@example.com",
        PASSWORD,
        VICTIM_ORG
      );

      const response = await app.fetch(
        new Request(
          `http://localhost:4310/v1/sessions/${victimSessionId}/context-usage`,
          { headers: victim.headers() }
        )
      );

      return (await response.json()).contextUsage;
    };

    const previous = process.env.NAKAMA_COMPACT_AT_PERCENT;

    try {
      delete process.env.NAKAMA_COMPACT_AT_PERCENT;
      const usual = await readUsage();
      expect(usual.usableContextTokens).toBeGreaterThan(
        usual.contextWindow / 2
      );

      process.env.NAKAMA_COMPACT_AT_PERCENT = "50";
      const early = await readUsage();
      expect(early.contextWindow).toBe(usual.contextWindow);
      expect(early.usableContextTokens).toBe(usual.contextWindow / 2);
    } finally {
      if (previous === undefined) {
        delete process.env.NAKAMA_COMPACT_AT_PERCENT;
      } else {
        process.env.NAKAMA_COMPACT_AT_PERCENT = previous;
      }
    }
  });

  test("a compaction adds its tokens to the monthly quota, and stops when it is reached", async () => {
    const { app, databaseAdapter, victimSessionId } = await createScenario();
    const organization = await databaseAdapter.getOrganizationById(VICTIM_ORG);

    if (!organization) {
      throw new Error("The test organization is missing.");
    }

    await databaseAdapter.upsertOrganization({
      ...organization,
      monthlyLlmTokenLimit: 1_000_000,
    });

    await databaseAdapter.replaceMessagesForSession(
      victimSessionId,
      ["one", "two", "three"].flatMap((content, turn) =>
        (["user", "assistant"] as const).map((role, index) => ({
          createdAt: "2026-08-19T10:00:00.000Z",
          id: `msg_${turn}_${role}`,
          payload: { content, role },
          seq: turn * 2 + index,
          sessionId: victimSessionId,
        }))
      )
    );

    const victim = await loginUserSession(
      app,
      "victim@example.com",
      PASSWORD,
      VICTIM_ORG
    );

    using modelFetch = spyOn(globalThis, "fetch").mockImplementation(
      asTestFetch(async () =>
        Response.json({
          choices: [
            {
              finish_reason: "stop",
              index: 0,
              message: { content: "summary", role: "assistant" },
            },
          ],
          created: 1,
          id: "chatcmpl_1",
          model: "chat-model",
          object: "chat.completion",
          usage: {
            completion_tokens: 34,
            prompt_tokens: 1200,
            total_tokens: 1234,
          },
        })
      )
    );

    const compact = () =>
      app.fetch(
        new Request(
          `http://localhost:4310/v1/sessions/${victimSessionId}/compact`,
          {
            body: JSON.stringify({ force: true }),
            headers: {
              ...victim.headers({ "Content-Type": "application/json" }),
              "X-CSRF-Token": victim.csrfToken,
            },
            method: "POST",
          }
        )
      );

    const response = await compact();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ action: "summarized" });
    expect(modelFetch).toHaveBeenCalledTimes(1);
    expect(await databaseAdapter.listLlmTurnUsage(VICTIM_ORG)).toMatchObject([
      { inputTokens: 1200, outputTokens: 34, turns: 0 },
    ]);

    await databaseAdapter.incrementLlmTurnUsage(VICTIM_ORG, {
      estimated: false,
      inputTokens: 1_000_000,
      outputTokens: 0,
    });

    expect((await compact()).status).toBe(429);
    expect(modelFetch).toHaveBeenCalledTimes(1);
  });

  test("the owning org reads one session's summary", async () => {
    const { app, victimSessionId } = await createScenario();

    const victim = await loginUserSession(
      app,
      "victim@example.com",
      PASSWORD,
      VICTIM_ORG
    );

    const response = await app.fetch(
      new Request(`http://localhost:4310/v1/sessions/${victimSessionId}`, {
        headers: victim.headers(),
      })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      channel: "web",
      id: victimSessionId,
      profileId: "profile_victim",
    });
  });

  test("the owning org can set a chat-only model", async () => {
    const { app, databaseAdapter, victimSessionId } = await createScenario();

    const profileModel = (await databaseAdapter.getProfile("profile_victim"))
      ?.model;

    const victim = await loginUserSession(
      app,
      "victim@example.com",
      PASSWORD,
      VICTIM_ORG
    );

    const response = await app.fetch(
      new Request(`http://localhost:4310/v1/sessions/${victimSessionId}`, {
        body: JSON.stringify({ model: "provider-1::chat-model" }),
        headers: victim.headers({ "X-CSRF-Token": victim.csrfToken }),
        method: "PATCH",
      })
    );

    expect(response.status).toBe(204);
    expect((await databaseAdapter.getSession(victimSessionId))?.model).toBe(
      "provider-1::chat-model"
    );
    expect((await databaseAdapter.getProfile("profile_victim"))?.model).toBe(
      profileModel
    );
  });

  test("a user who is not a platform admin sets the chat's thinking effort", async () => {
    const { app, databaseAdapter, victimSessionId } = await createScenario();

    const victim = await loginUserSession(
      app,
      "victim@example.com",
      PASSWORD,
      VICTIM_ORG
    );

    const patch = (thinkingEffort: string | number | null) =>
      app.fetch(
        new Request(`http://localhost:4310/v1/sessions/${victimSessionId}`, {
          body: JSON.stringify({ thinkingEffort }),
          headers: victim.headers({ "X-CSRF-Token": victim.csrfToken }),
          method: "PATCH",
        })
      );

    expect((await patch("max")).status).toBe(204);
    expect(
      (await databaseAdapter.getSession(victimSessionId))?.thinkingEffort
    ).toBe("max");

    for (const invalid of ["ultra"]) {
      expect((await patch(invalid)).status).toBe(400);
    }

    expect((await patch(null)).status).toBe(204);
    expect(
      (await databaseAdapter.getSession(victimSessionId))?.thinkingEffort
    ).toBeNull();
  });

  test("rejects malformed and unknown chat models", async () => {
    const { app, databaseAdapter, victimSessionId } = await createScenario();

    const victim = await loginUserSession(
      app,
      "victim@example.com",
      PASSWORD,
      VICTIM_ORG
    );

    for (const model of [42, "provider-1::unknown-model"]) {
      const response = await app.fetch(
        new Request(`http://localhost:4310/v1/sessions/${victimSessionId}`, {
          body: JSON.stringify({ model }),
          headers: victim.headers({ "X-CSRF-Token": victim.csrfToken }),
          method: "PATCH",
        })
      );

      expect(response.status).toBe(400);
    }

    expect(
      (await databaseAdapter.getSession(victimSessionId))?.model
    ).toBeNull();
  });
  test("renames, pins, lists, and deletes a chat session", async () => {
    const { app, databaseAdapter, victimSessionId } = await createScenario();

    const victim = await loginUserSession(
      app,
      "victim@example.com",
      PASSWORD,
      VICTIM_ORG
    );

    const headers = victim.headers({ "X-CSRF-Token": victim.csrfToken });

    const updated = await app.fetch(
      new Request(`http://localhost:4310/v1/sessions/${victimSessionId}`, {
        body: JSON.stringify({ pinned: true, title: "Pinned chat" }),
        headers,
        method: "PATCH",
      })
    );

    expect(updated.status).toBe(204);

    const listed = await app.fetch(
      new Request(
        "http://localhost:4310/v1/sessions?profileId=profile_victim&channel=web",
        { headers: victim.headers() }
      )
    );

    expect(listed.status).toBe(200);
    expect((await listed.json()).sessions[0]).toMatchObject({
      id: victimSessionId,
      pinned: true,
      title: "Pinned chat",
    });

    const deleted = await app.fetch(
      new Request(
        `http://localhost:4310/v1/sessions/${victimSessionId}?purge=true`,
        {
          headers,
          method: "DELETE",
        }
      )
    );

    expect(deleted.status).toBe(204);
    expect(await databaseAdapter.getSession(victimSessionId)).toBeNull();
  });
});

describe("Super Nakama sessions stay admin-only after they are created", () => {
  async function createSuperNakamaScenario() {
    const scenario = await createScenario();
    await seedOrgAdmin(scenario.databaseAdapter, {
      email: "member@example.com",
      orgId: VICTIM_ORG,
      password: PASSWORD,
      role: "member",
      userId: "user_member",
    });

    const superProfile = await seedOrgSuperNakamaProfile(
      scenario.databaseAdapter,
      VICTIM_ORG
    );

    const superSessionId = await scenario.agent.createSession(
      VICTIM_ORG,
      "web",
      superProfile.id,
      "user_victim",
      { orgRole: "admin" }
    );

    await scenario.databaseAdapter.replaceMessagesForSession(superSessionId, [
      {
        createdAt: "2026-09-14T10:00:00.000Z",
        id: "msg_super",
        payload: { content: "admin-only task", role: "user" },
        seq: 0,
        sessionId: superSessionId,
      },
    ]);

    const member = await loginUserSession(
      scenario.app,
      "member@example.com",
      PASSWORD,
      VICTIM_ORG
    );

    return {
      ...scenario,
      member,
      superProfileId: superProfile.id,
      superSessionId,
    };
  }

  test("Super Nakama images use the same profile access guard as chat history", async () => {
    const { app, databaseAdapter, member, superProfileId, superSessionId } =
      await createSuperNakamaScenario();

    const saved = await createAttachmentSaver(databaseAdapter, {
      channel: "web",
      orgId: VICTIM_ORG,
      profileId: superProfileId,
      sessionId: superSessionId,
    })({
      bytes: Buffer.from("admin-image"),
      kind: "image",
      mediaType: "image/png",
    });

    const url = `http://localhost:4310/v1/attachments/${saved.attachmentId}/content`;
    expect(
      (await app.fetch(new Request(url, { headers: member.headers() }))).status
    ).toBe(403);

    const admin = await loginUserSession(
      app,
      "victim@example.com",
      PASSWORD,
      VICTIM_ORG
    );

    const response = await app.fetch(
      new Request(url, { headers: admin.headers() })
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("admin-image");
  });

  for (const route of CROSS_ORG_ROUTES) {
    test(`${route.method} ${route.path(":id")} -> 403 for a member`, async () => {
      const { app, databaseAdapter, member, superSessionId } =
        await createSuperNakamaScenario();

      const response = await app.fetch(
        new Request(`http://localhost:4310${route.path(superSessionId)}`, {
          body: route.body ? JSON.stringify(route.body) : undefined,
          headers: member.headers({ "X-CSRF-Token": member.csrfToken }),
          method: route.method,
        })
      );

      expect(response.status).toBe(403);
      expect(
        await databaseAdapter.listMessagesForSession(superSessionId)
      ).toHaveLength(1);
    });
  }

  test("a member cannot list Super Nakama sessions, an admin still can", async () => {
    const { app, member, superProfileId, superSessionId } =
      await createSuperNakamaScenario();

    const admin = await loginUserSession(
      app,
      "victim@example.com",
      PASSWORD,
      VICTIM_ORG
    );

    const get = (user: typeof member, path: string) =>
      app.fetch(
        new Request(`http://localhost:4310${path}`, { headers: user.headers() })
      );

    const listPath = `/v1/sessions?profileId=${superProfileId}&channel=web`;

    expect((await get(member, listPath)).status).toBe(403);
    expect((await get(admin, listPath)).status).toBe(200);
    expect(
      (await get(admin, `/v1/sessions/${superSessionId}/messages`)).status
    ).toBe(200);
  });
});

describe("clearing a session while its turn is running", () => {
  // A channel worker clears with this same request, from its own process.
  test("a DELETE sent as a separate request leaves the session empty", async () => {
    const { app, databaseAdapter, victimSessionId } = await createScenario();
    await databaseAdapter.deleteMessagesForSession(victimSessionId);

    const user = await loginUserSession(
      app,
      "victim@example.com",
      PASSWORD,
      VICTIM_ORG
    );

    const request = (
      method: string,
      path: string,
      body?: { message: string }
    ) =>
      app.fetch(
        new Request(
          `http://localhost:4310/v1/sessions/${victimSessionId}${path}`,
          {
            body: body ? JSON.stringify(body) : undefined,
            headers: user.headers({
              "Content-Type": "application/json",
              "X-CSRF-Token": user.csrfToken,
            }),
            method,
          }
        )
      );

    const providerCalled = Promise.withResolvers<void>();
    const releaseProvider = Promise.withResolvers<void>();

    const provider = spyOn(globalThis, "fetch").mockImplementation(
      asTestFetch(async () => {
        providerCalled.resolve();
        await releaseProvider.promise;

        return new Response(
          streamFromChunks([
            'data: {"choices":[{"delta":{"content":"late reply"},"finish_reason":"stop","index":0}]}\n\n',
            "data: [DONE]\n\n",
          ]),
          { headers: { "Content-Type": "text/event-stream" } }
        );
      })
    );

    try {
      const turn = request("POST", "/messages", { message: "hello" });
      await providerCalled.promise;
      expect(
        await databaseAdapter.listMessagesForSession(victimSessionId)
      ).toHaveLength(1);

      expect((await request("DELETE", "")).status).toBe(204);
      releaseProvider.resolve();
      expect((await turn).status).toBe(200);

      expect(
        await databaseAdapter.listMessagesForSession(victimSessionId)
      ).toEqual([]);
      const messages = await request("GET", "/messages");
      expect((await messages.json()).messages).toEqual([]);
    } finally {
      releaseProvider.resolve();
      provider.mockRestore();
    }
  });
});

describe("session routes are private to the chat owner", () => {
  async function createOwnerScenario() {
    const scenario = await createScenario();
    const now = new Date().toISOString();

    await seedOrgAdmin(scenario.databaseAdapter, {
      email: "teammate@example.com",
      orgId: VICTIM_ORG,
      password: PASSWORD,
      role: "member",
      userId: "user_teammate",
    });
    await scenario.databaseAdapter.createUser({
      createdAt: now,
      email: "platform@example.com",
      id: "user_platform",
      isPlatformAdmin: true,
      passwordHash: await scenario.authService.hashPassword(PASSWORD),
      updatedAt: now,
    });
    await scenario.databaseAdapter.upsertOrgMember({
      createdAt: now,
      orgId: VICTIM_ORG,
      role: "member",
      userId: "user_platform",
    });

    return scenario;
  }

  const listSessions = (
    app: Awaited<ReturnType<typeof createScenario>>["app"],
    user: Awaited<ReturnType<typeof loginUserSession>>
  ) =>
    app.fetch(
      new Request(
        "http://localhost:4310/v1/sessions?profileId=profile_victim&channel=web",
        { headers: user.headers() }
      )
    );

  test("the list holds only the caller's own chats", async () => {
    const { app, victimSessionId } = await createOwnerScenario();

    const owner = await loginUserSession(
      app,
      "victim@example.com",
      PASSWORD,
      VICTIM_ORG
    );

    const teammate = await loginUserSession(
      app,
      "teammate@example.com",
      PASSWORD,
      VICTIM_ORG
    );

    const platformAdmin = await loginUserSession(
      app,
      "platform@example.com",
      PASSWORD,
      VICTIM_ORG
    );

    const ownerList = await listSessions(app, owner);
    expect(ownerList.status).toBe(200);
    expect(
      (await ownerList.json()).sessions.map(({ id }: { id: string }) => id)
    ).toEqual([victimSessionId]);

    for (const other of [teammate, platformAdmin]) {
      const response = await listSessions(app, other);
      expect(response.status).toBe(200);
      expect((await response.json()).sessions).toEqual([]);
    }
  });

  for (const route of CROSS_ORG_ROUTES) {
    test(`${route.method} ${route.path(":id")} -> 404 for a teammate`, async () => {
      const { app, databaseAdapter, victimSessionId } =
        await createOwnerScenario();

      const teammate = await loginUserSession(
        app,
        "teammate@example.com",
        PASSWORD,
        VICTIM_ORG
      );

      const response = await app.fetch(
        new Request(`http://localhost:4310${route.path(victimSessionId)}`, {
          body: route.body ? JSON.stringify(route.body) : undefined,
          headers: teammate.headers({ "X-CSRF-Token": teammate.csrfToken }),
          method: route.method,
        })
      );

      expect(response.status).toBe(404);
      expect((await databaseAdapter.getSession(victimSessionId))?.model).toBe(
        null
      );
      expect(
        await databaseAdapter.listMessagesForSession(victimSessionId)
      ).toHaveLength(1);
    });
  }

  test("messaging-app chats stay visible to the whole team", async () => {
    const { agent, app, databaseAdapter } = await createOwnerScenario();

    const telegramSessionId = await agent.createSession(
      VICTIM_ORG,
      "telegram",
      "profile_victim",
      "user_victim"
    );

    await databaseAdapter.replaceMessagesForSession(telegramSessionId, [
      {
        createdAt: "2026-08-19T10:00:00.000Z",
        id: "msg_telegram",
        payload: { content: "from telegram", role: "user" },
        seq: 0,
        sessionId: telegramSessionId,
      },
    ]);

    const teammate = await loginUserSession(
      app,
      "teammate@example.com",
      PASSWORD,
      VICTIM_ORG
    );

    const list = await app.fetch(
      new Request(
        "http://localhost:4310/v1/sessions?profileId=profile_victim&channels=web,telegram",
        { headers: teammate.headers() }
      )
    );

    expect(
      (await list.json()).sessions.map(({ id }: { id: string }) => id)
    ).toEqual([telegramSessionId]);

    const messages = await app.fetch(
      new Request(
        `http://localhost:4310/v1/sessions/${telegramSessionId}/messages`,
        { headers: teammate.headers() }
      )
    );

    expect(messages.status).toBe(200);
  });

  test("a platform admin can open any chat in the org by id", async () => {
    const { app, victimSessionId } = await createOwnerScenario();

    const platformAdmin = await loginUserSession(
      app,
      "platform@example.com",
      PASSWORD,
      VICTIM_ORG
    );

    const response = await app.fetch(
      new Request(
        `http://localhost:4310/v1/sessions/${victimSessionId}/messages`,
        { headers: platformAdmin.headers() }
      )
    );

    expect(response.status).toBe(200);
    expect((await response.json()).messages).toHaveLength(1);
  });

  test("a branch keeps the owner of its source chat", async () => {
    const { app, databaseAdapter, victimSessionId } =
      await createOwnerScenario();

    const owner = await loginUserSession(
      app,
      "victim@example.com",
      PASSWORD,
      VICTIM_ORG
    );

    const response = await app.fetch(
      new Request(
        `http://localhost:4310/v1/sessions/${victimSessionId}/branch`,
        {
          body: JSON.stringify({ messageIndex: 0 }),
          headers: owner.headers({ "X-CSRF-Token": owner.csrfToken }),
          method: "POST",
        }
      )
    );

    expect(response.status).toBe(201);
    const { sessionId } = await response.json();
    expect((await databaseAdapter.getSession(sessionId))?.userId).toBe(
      "user_victim"
    );
  });
});
