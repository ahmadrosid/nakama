import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type {
  PermissionRequest,
  SessionMessagesResponse,
  StreamEvent,
  ToolCall,
} from "@nakama/core";
import type { AgentService } from "../../services/agent-service";
import { commandRule } from "../../services/code-permissions";
import { setupTestConfigDir } from "../../test-config-dir";
import {
  createScenario,
  tempRepo,
  useCodeModeTestEnv,
} from "./code-session-test-helpers";

setupTestConfigDir("nakama-code-permissions-test-");

useCodeModeTestEnv();

/** The next request a chat shows, or the one it shows already. */
function nextRequest(
  agent: AgentService,
  sessionId: string
): Promise<PermissionRequest> {
  return new Promise((resolve) => {
    const stop = agent.codePermissions.watch(sessionId, ({ request }) => {
      if (request) {
        queueMicrotask(() => stop());
        resolve(request);
      }
    });
  });
}

function write(name: string, content = "new\n"): ToolCall {
  return {
    arguments: { content, path: name },
    id: `call-${name}`,
    name: "write_file",
  };
}

async function askScenario(permissionMode = "ask") {
  const scenario = await createScenario();
  const folder = tempRepo();
  await scenario.addProject(folder);

  const created = await scenario.call("/v1/code/sessions", "POST", {
    permissionMode,
    projectPath: folder,
  });

  expect(created.status).toBe(201);

  // SAFETY: the route returns CreateCodeSessionResponse.
  const { sessionId } = (await created.json()) as { sessionId: string };

  /** Sends a message whose reply starts with this call. */
  const send = (toolCall: ToolCall, id = sessionId) => {
    scenario.callToolNext(toolCall);

    return scenario.call(`/v1/sessions/${id}/messages`, "POST", {
      message: "go",
    });
  };

  const answer = (
    requestId: string,
    decision: string,
    message = "",
    id = sessionId
  ) =>
    scenario.call(`/v1/sessions/${id}/permission`, "POST", {
      decision,
      message,
      requestId,
    });

  return {
    ...scenario,
    answer,
    file: (name: string) => path.join(folder, name),
    folder,
    send,
    sessionId,
  };
}

describe("code permissions", () => {
  test("Ask mode holds a write until the user allows it", async () => {
    const { agent, answer, call, file, send, sessionId } = await askScenario();
    const turn = send(write("a.txt"));
    const request = await nextRequest(agent, sessionId);

    expect(request).toMatchObject({
      action: "create",
      change: { after: "new\n", before: "" },
      kind: "file",
      path: "a.txt",
    });
    expect(existsSync(file("a.txt"))).toBe(false);

    expect((await answer(request.id, "allow")).status).toBe(204);
    expect((await turn).status).toBe(200);
    expect(readFileSync(file("a.txt"), "utf8")).toBe("new\n");

    // The wait is over, so a second click changes nothing.
    expect((await answer(request.id, "allow")).status).toBe(409);

    const stored = await call(`/v1/sessions/${sessionId}/messages`);

    // SAFETY: the route returns SessionMessagesResponse.
    expect(
      ((await stored.json()) as SessionMessagesResponse).permissionMode
    ).toBe("ask");
  });

  test("a refused write changes nothing, and the model gets the user's words", async () => {
    const { agent, answer, file, seenMessages, send, sessionId } =
      await askScenario();

    const turn = send(write("a.txt"));
    const request = await nextRequest(agent, sessionId);

    await answer(request.id, "deny", "use b.txt");
    await turn;

    expect(existsSync(file("a.txt"))).toBe(false);
    expect(JSON.stringify(seenMessages.at(-1)?.at(-1))).toContain("use b.txt");
  });

  test("always allows the next edits in the project, but not a delete", async () => {
    const { agent, answer, file, folder, send, sessionId } =
      await askScenario();

    const first = send(write("a.txt"));

    await answer((await nextRequest(agent, sessionId)).id, "always");
    await first;
    await send(write("b.txt"));

    expect(existsSync(file("b.txt"))).toBe(true);

    const deletes = send({
      arguments: { path: "f.txt" },
      id: "call-delete",
      name: "delete_file",
    });

    const request = await nextRequest(agent, sessionId);

    expect(request).toMatchObject({ action: "delete", always: null });
    expect(existsSync(path.join(folder, "f.txt"))).toBe(true);

    await answer(request.id, "deny");
    await deletes;
    expect(existsSync(path.join(folder, "f.txt"))).toBe(true);
  });

  test("a read does not ask", async () => {
    const { seenMessages, send } = await askScenario();

    await send({
      arguments: { path: "f.txt" },
      id: "call-read",
      name: "read_file",
    });

    expect(JSON.stringify(seenMessages.at(-1)?.at(-1))).toContain("bytesRead");
  });

  test("a todo list does not ask, and plan mode does not push its open todos", async () => {
    const { call, databaseAdapter, seenMessages, send, sessionId } =
      await askScenario();

    const todo = { content: "Add a.txt", id: "1" };

    const writeTodo = (status: string): ToolCall => ({
      arguments: { merge: false, todos: [{ ...todo, status }] },
      id: `call-${status}`,
      name: "todo_write",
    });

    expect((await send(writeTodo("in_progress"))).status).toBe(200);
    expect(await databaseAdapter.getSessionTodos(sessionId)).toEqual([
      { ...todo, status: "in_progress" as const },
    ]);

    // The tool call, its reply, then two reminders of the open todo.
    expect(seenMessages).toHaveLength(4);
    seenMessages.length = 0;

    const planned = await call(`/v1/sessions/${sessionId}/messages`, "POST", {
      message: "plan it",
      planMode: true,
    });

    expect(planned.status).toBe(200);
    expect(seenMessages).toHaveLength(1);
  });

  test("a command shows its folder and variables, and cannot be allowed for good with them", async () => {
    const { agent, answer, send, sessionId } = await askScenario();

    const turn = send({
      arguments: { command: "echo hi", cwd: "src", env: { A: "1" } },
      id: "call-bash",
      name: "bash",
    });

    const request = await nextRequest(agent, sessionId);

    expect(request).toMatchObject({
      always: null,
      command: 'cd "src"\nA="1" echo hi',
      kind: "command",
    });

    await answer(request.id, "deny");
    await turn;
  });

  test("a change to full access lets the waiting call run", async () => {
    const { agent, call, file, send, sessionId } = await askScenario();
    const turn = send(write("a.txt"));

    await nextRequest(agent, sessionId);

    const changed = await call(`/v1/sessions/${sessionId}`, "PATCH", {
      permissionMode: "full",
    });

    expect(changed.ok).toBe(true);
    await turn;
    expect(existsSync(file("a.txt"))).toBe(true);
  });

  test("Stop ends the wait and the call does not run", async () => {
    const { agent, answer, call, file, send, sessionId } = await askScenario();
    const turn = send(write("a.txt"));
    const request = await nextRequest(agent, sessionId);

    await call(`/v1/sessions/${sessionId}/stop`, "POST");
    await turn;

    expect(existsSync(file("a.txt"))).toBe(false);
    expect((await answer(request.id, "allow")).status).toBe(409);
  });

  test("the stream shows the request, then that the wait is over", async () => {
    const { agent, answer, app, callToolNext, session, sessionId } =
      await askScenario();

    callToolNext(write("a.txt"));

    const response = await app.fetch(
      new Request(`http://localhost:4310/v1/sessions/${sessionId}/messages`, {
        body: JSON.stringify({ message: "go", stream: true }),
        headers: session.headers({
          Accept: "text/event-stream",
          "Content-Type": "application/json",
          "X-CSRF-Token": session.csrfToken,
        }),
        method: "POST",
      })
    );

    const body = response.text();
    const request = await nextRequest(agent, sessionId);
    await answer(request.id, "allow");

    const lines = (await body)
      .split("\n")
      .filter((line) => line.startsWith("data: {"));

    // SAFETY: each data line of this route is one StreamEvent.
    const sent = lines.map((line) => JSON.parse(line.slice(6)) as StreamEvent);

    const events = sent.filter((event) => event.type === "permission_updated");

    expect(events.map((event) => event.request?.id ?? null)).toEqual([
      request.id,
      null,
    ]);
  });

  test("a sub-agent chat asks in its parent, and only that chat's answer counts", async () => {
    const { agent, answer, call, databaseAdapter, file, folder, send } =
      await askScenario();

    const createdAt = new Date().toISOString();

    for (const id of ["parent", "child", "stranger"]) {
      await databaseAdapter.upsertSession({
        agentQuestionnaire: null,
        agentTodos: [],
        channel: "code",
        codingWorkspaceRoot: folder,
        createdAt,
        id,
        model: null,
        parentSessionId: id === "child" ? "parent" : null,
        // The parent's mode counts, whatever the child holds.
        permissionMode: id === "child" ? "full" : "ask",
        profileId: "profile_owner",
        title: null,
        userId: "user_owner",
      });
    }

    const turn = send(write("a.txt"), "child");
    const request = await nextRequest(agent, "parent");

    expect((await answer(request.id, "allow", "", "stranger")).status).toBe(
      409
    );
    expect(existsSync(file("a.txt"))).toBe(false);

    await answer(request.id, "allow", "", "parent");
    await turn;
    expect(existsSync(file("a.txt"))).toBe(true);
    expect((await call("/v1/sessions/child/messages")).status).toBe(200);
  });

  test("a chat without the setting runs as before", async () => {
    const { createCodeSession, databaseAdapter, file, folder, send } =
      await askScenario("full");

    const old = await createCodeSession(folder);
    expect((await databaseAdapter.getSession(old))?.permissionMode).toBeNull();

    await send(write("a.txt"), old);
    expect(existsSync(file("a.txt"))).toBe(true);
  });

  test("a coding agent chat and a web chat have no permission mode", async () => {
    const { call, folder } = await askScenario();

    const created = await call("/v1/code/sessions", "POST", {
      codingAgent: { agent: "codex", modelId: "gpt-5.2" },
      permissionMode: "ask",
      projectPath: folder,
    });

    expect(created.status).toBe(400);

    const web = await call("/v1/sessions", "POST", {
      channel: "web",
      profileId: "profile_owner",
    });

    // SAFETY: the route returns CreateSessionResponse.
    const { sessionId } = (await web.json()) as { sessionId: string };

    const changed = await call(`/v1/sessions/${sessionId}`, "PATCH", {
      permissionMode: "ask",
    });

    expect(changed.status).toBe(400);
  });

  test("an edit that cannot work fails without a question", async () => {
    const { file, send } = await askScenario();
    writeFileSync(file("f.txt"), "a\nb\n");

    const turn = await send({
      arguments: {
        edits: [{ newText: "x", oldText: "not in the file" }],
        path: "f.txt",
      },
      id: "call-edit",
      name: "edit_file",
    });

    expect(turn.status).toBe(200);
    expect(readFileSync(file("f.txt"), "utf8")).toBe("a\nb\n");
  });
});

describe("commandRule", () => {
  test.each([
    ["git push -u origin main", "git push"],
    ["bun run check:ci --quiet", "bun run check:ci"],
    ["npm test", "npm test"],
    // Not one plain command, so only the same text again.
    ["git push && rm -rf x", "git push && rm -rf x"],
    ["git push $(x)", "git push $(x)"],
    ["git push\nrm x", "git push\nrm x"],
    // These run another program or script.
    ["git push --receive-pack=./x", "git push --receive-pack=./x"],
    ["git -c a.b=c push", "git -c a.b=c push"],
    ["bun run ./x.ts", "bun run ./x.ts"],
    ["rm x", "rm x"],
  ])("%s", (command, rule) => {
    expect(commandRule(command)).toBe(rule);
  });
});
