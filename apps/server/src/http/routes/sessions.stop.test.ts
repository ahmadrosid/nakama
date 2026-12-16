import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  CHAT_RETRY_PROMPT_UNAVAILABLE_CODE,
  type SendMessageInput,
} from "@nakama/core";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { AgentService } from "../../services/agent-service";
import { sessionTurnRegistry } from "../../services/session-turn-registry";
import { setupTestConfigDir } from "../../test-config-dir";
import { createMinimalHonoApp } from "../test-app-helpers";
import { loginUserSession, seedOrgAdmin } from "../test-session-helpers";

setupTestConfigDir("nakama-sessions-stop-test-");

const ORG = "org_stop";

describe("POST /v1/sessions/:id/stop", () => {
  test("ends the turn running in the caller's chat", async () => {
    const databaseAdapter = createInMemoryDatabaseAdapter();
    const agent = new AgentService(null, null, databaseAdapter);
    const { app } = createMinimalHonoApp({ agent, databaseAdapter });

    const { email, password } = await seedOrgAdmin(databaseAdapter, {
      orgId: ORG,
      profileId: "profile_stop",
      userId: "user_stop",
    });

    const session = await loginUserSession(app, email, password, ORG);

    const sessionId = await agent.createSession(
      ORG,
      "web",
      "profile_stop",
      "user_stop"
    );

    const turn = new AbortController();
    sessionTurnRegistry.beginTurn(sessionId);
    sessionTurnRegistry.attachAbort(sessionId, turn);

    const response = await app.fetch(
      new Request(`http://localhost:4310/v1/sessions/${sessionId}/stop`, {
        headers: session.headers({ "X-CSRF-Token": session.csrfToken }),
        method: "POST",
      })
    );

    expect(response.status).toBe(204);
    expect(turn.signal.aborted).toBe(true);
    sessionTurnRegistry.cancelTurn(sessionId);
  });

  test("a browser stream that drops leaves the turn running", async () => {
    const databaseAdapter = createInMemoryDatabaseAdapter();
    const agent = new AgentService(null, null, databaseAdapter);
    const { app } = createMinimalHonoApp({ agent, databaseAdapter });

    const { email, password } = await seedOrgAdmin(databaseAdapter, {
      orgId: ORG,
      profileId: "profile_stop",
      userId: "user_stop",
    });

    const session = await loginUserSession(app, email, password, ORG);

    const sessionId = await agent.createSession(
      ORG,
      "web",
      "profile_stop",
      "user_stop"
    );

    let signal: AbortSignal | undefined;
    let started = false;

    spyOn(agent.turns, "start").mockImplementation(
      async (_id, _org, _input, options = {}) => {
        started = true;
        signal = options.signal;

        return { status: "busy" };
      }
    );

    const request = new AbortController();

    await app.fetch(
      new Request(
        `http://localhost:4310/v1/sessions/${sessionId}/messages?stream=true`,
        {
          body: JSON.stringify({ message: "hi" }),
          headers: session.headers({
            "Content-Type": "application/json",
            "X-CSRF-Token": session.csrfToken,
          }),
          method: "POST",
          signal: request.signal,
        }
      )
    );

    request.abort();

    // Only /stop ends a web turn; a locked phone must not.
    expect(started).toBe(true);
    expect(signal?.aborted ?? false).toBe(false);
  });
});

describe("POST /v1/sessions/:id/messages", () => {
  const savedPublicUrl = process.env.NAKAMA_WEB_PUBLIC_URL;

  afterEach(() => {
    if (savedPublicUrl === undefined) {
      delete process.env.NAKAMA_WEB_PUBLIC_URL;
    } else {
      process.env.NAKAMA_WEB_PUBLIC_URL = savedPublicUrl;
    }
  });

  test("a JSON reply keeps the error code of the turn", async () => {
    const databaseAdapter = createInMemoryDatabaseAdapter();
    const agent = new AgentService(null, null, databaseAdapter);
    const { app } = createMinimalHonoApp({ agent, databaseAdapter });

    const { email, password } = await seedOrgAdmin(databaseAdapter, {
      orgId: ORG,
      profileId: "profile_stop",
      userId: "user_stop",
    });

    const session = await loginUserSession(app, email, password, ORG);

    const sessionId = await agent.createSession(
      ORG,
      "web",
      "profile_stop",
      "user_stop"
    );

    spyOn(agent.turns, "start").mockResolvedValue({
      done: Promise.resolve({
        code: CHAT_RETRY_PROMPT_UNAVAILABLE_CODE,
        kind: "error",
        message: "This message is no longer waiting for a reply.",
        reason: "failed",
        status: 409,
      }),
      status: "started",
    });

    const response = await app.fetch(
      new Request(`http://localhost:4310/v1/sessions/${sessionId}/messages`, {
        body: JSON.stringify({ message: "", retryPromptId: "prompt_1" }),
        headers: session.headers({
          "Content-Type": "application/json",
          "X-CSRF-Token": session.csrfToken,
        }),
        method: "POST",
      })
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: CHAT_RETRY_PROMPT_UNAVAILABLE_CODE,
    });
  });

  async function sendFrom(
    origin: string,
    publicUrl: string | null = "https://team.example.com"
  ) {
    if (publicUrl) {
      process.env.NAKAMA_WEB_PUBLIC_URL = publicUrl;
    } else {
      delete process.env.NAKAMA_WEB_PUBLIC_URL;
    }

    const databaseAdapter = createInMemoryDatabaseAdapter();
    const agent = new AgentService(null, null, databaseAdapter);
    const { app } = createMinimalHonoApp({ agent, databaseAdapter });

    const { email, password } = await seedOrgAdmin(databaseAdapter, {
      orgId: ORG,
      profileId: "profile_stop",
      userId: "user_stop",
    });

    const session = await loginUserSession(app, email, password, ORG);

    const sessionId = await agent.createSession(
      ORG,
      "web",
      "profile_stop",
      "user_stop"
    );

    const started: { clientOrigin?: string }[] = [];

    spyOn(agent.turns, "start").mockImplementation(async (_id, _org, input) => {
      started.push(input);

      return {
        done: Promise.resolve({ kind: "done", reply: "hello" }),
        status: "started",
      };
    });

    const response = await app.fetch(
      new Request(`http://localhost:4310/v1/sessions/${sessionId}/messages`, {
        body: JSON.stringify({ clientOrigin: origin, message: "hi" }),
        headers: session.headers({
          "Content-Type": "application/json",
          "X-CSRF-Token": session.csrfToken,
        }),
        method: "POST",
      })
    );

    return { body: await response.json(), response, started };
  }

  test("retries only the requested saved prompt through HTTP", async () => {
    const databaseAdapter = createInMemoryDatabaseAdapter();
    const agent = new AgentService(null, null, databaseAdapter);
    const { app } = createMinimalHonoApp({ agent, databaseAdapter });

    const { email, password } = await seedOrgAdmin(databaseAdapter, {
      orgId: ORG,
      profileId: "profile_stop",
      userId: "user_stop",
    });

    const auth = await loginUserSession(app, email, password, ORG);

    const sessionId = await agent.createSession(
      ORG,
      "web",
      "profile_stop",
      "user_stop"
    );

    const payload = {
      content: [
        {
          data: "bm90ZXM=",
          filename: "notes.txt",
          mediaType: "text/plain",
          type: "document",
        },
      ],
      promptId: "saved-prompt",
      role: "user",
    };

    await databaseAdapter.appendMessagesForSession(sessionId, [
      {
        createdAt: new Date().toISOString(),
        id: "msg_saved",
        payload,
        seq: 0,
        sessionId,
      },
    ]);

    const send = (input: SendMessageInput) =>
      app.fetch(
        new Request(`http://localhost:4310/v1/sessions/${sessionId}/messages`, {
          body: JSON.stringify(input),
          headers: auth.headers({
            "Content-Type": "application/json",
            "X-CSRF-Token": auth.csrfToken,
          }),
          method: "POST",
        })
      );

    const questionnaire = {
      id: "existing",
      questions: [],
      title: "Existing questions",
    };

    await databaseAdapter.updateSessionQuestionnaire(sessionId, questionnaire);

    expect(
      (await send({ message: "", retryPromptId: "different-prompt" })).status
    ).toBe(409);
    expect(await databaseAdapter.getSessionQuestionnaire(sessionId)).toEqual(
      questionnaire
    );
    expect(
      (await send({ message: "", retryPromptId: "saved-prompt" })).status
    ).toBe(200);
    expect(
      (await send({ message: "", retryPromptId: "saved-prompt" })).status
    ).toBe(409);
    expect(
      (
        await send({
          documents: [
            {
              data: "bm90ZXM=",
              filename: "notes.txt",
              mediaType: "text/plain",
            },
          ],
          message: "",
          promptId: "saved-prompt",
        })
      ).status
    ).toBe(409);

    const messages = await databaseAdapter.listMessagesForSession(sessionId);
    expect(messages.map((entry) => entry.payload)).toEqual([
      payload,
      expect.objectContaining({ role: "assistant" }),
    ]);

    expect(
      (
        await send({
          documents: [
            { data: "bmV3", filename: "new.txt", mediaType: "text/plain" },
          ],
          message: "",
          promptId: "new-prompt",
        })
      ).status
    ).toBe(200);

    const next = await databaseAdapter.listMessagesForSession(sessionId);
    expect(next.at(-2)?.payload).toMatchObject({
      promptId: "new-prompt",
      role: "user",
    });
  });

  test("an origin the server cannot vouch for still runs the turn", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);

    try {
      const { body, response, started } = await sendFrom(
        "https://team.old-domain.example"
      );

      expect(response.status).toBe(200);
      expect(body.reply).toBe("hello");
      expect(started).toHaveLength(1);
      expect(started[0]?.clientOrigin).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  test("an unvouched origin is refused when no public URL can replace it", async () => {
    const { response, started } = await sendFrom(
      "https://team.old-domain.example",
      null
    );

    expect(response.status).toBe(400);
    expect(started).toHaveLength(0);
  });

  test("a malformed origin is refused", async () => {
    const { response, started } = await sendFrom("javascript:alert(1)");

    expect(response.status).toBe(400);
    expect(started).toHaveLength(0);
  });

  test("a vouched origin reaches the turn", async () => {
    const { response, started } = await sendFrom("https://team.example.com");

    expect(response.status).toBe(200);
    expect(started[0]?.clientOrigin).toBe("https://team.example.com");
  });
});
