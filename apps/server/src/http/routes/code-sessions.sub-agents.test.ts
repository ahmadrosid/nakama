import { describe, expect, test } from "bun:test";
import { setupTestConfigDir } from "../../test-config-dir";
import {
  CODE_TOOLS,
  createScenario,
  tempRepo,
  useCodeModeTestEnv,
} from "./code-session-test-helpers";

setupTestConfigDir("nakama-code-sub-agents-test-");

useCodeModeTestEnv();

describe("code chat sub-agents", () => {
  test("a code chat's sub-agent is a code chat in the same project", async () => {
    const {
      addProject,
      call,
      callToolNext,
      createCodeSession,
      databaseAdapter,
      seenTools,
    } = await createScenario();

    const folder = tempRepo();
    await addProject(folder);
    const sessionId = await createCodeSession(folder);

    callToolNext({
      arguments: { task: "check the tests" },
      id: "call-1",
      name: "sub_agent",
    });

    const sent = await call(`/v1/sessions/${sessionId}/messages`, "POST", {
      message: "delegate",
    });

    expect(sent.status).toBe(200);

    // Parent turn, then the child's, then the parent's answer.
    expect(seenTools[0]).toContain("sub_agent");
    expect(seenTools[1]?.filter((name) => CODE_TOOLS.includes(name))).toEqual(
      CODE_TOOLS
    );
    expect(seenTools[1]).not.toContain("sub_agent");
    expect(seenTools[0]).toContain("todo_write");
    expect(seenTools[1]).not.toContain("todo_write");

    const children = await databaseAdapter.listChildSessions(sessionId);

    expect(children).toHaveLength(1);
    expect(children[0]?.channel).toBe("code");
    expect(children[0]?.codingWorkspaceRoot).toBe(folder);

    const childId = children[0]?.id ?? "";

    // The child has its own changes, in the parent's project.
    expect((await call(`/v1/code/sessions/${childId}/changes`)).status).toBe(
      200
    );

    // It is in the Agents panel, not in the project's chat list.
    const sessions = await call(
      `/v1/code/sessions?projectPath=${encodeURIComponent(folder)}`
    );

    // SAFETY: the route returns ListSessionsResponse.
    const list = (await sessions.json()) as { sessions: { id: string }[] };

    expect(list.sessions.map((session) => session.id)).toEqual([sessionId]);

    // A browser tab can stop it.
    expect((await call(`/v1/sessions/${childId}/stop`, "POST")).status).toBe(
      204
    );
  });

  test("a code chat's sub-agent cannot start sub-agents", async () => {
    const {
      addProject,
      call,
      callToolNext,
      createCodeSession,
      databaseAdapter,
      seenTools,
    } = await createScenario();

    const folder = tempRepo();
    await addProject(folder);
    const sessionId = await createCodeSession(folder);

    callToolNext({
      arguments: { task: "first" },
      id: "call-1",
      name: "sub_agent",
    });

    await call(`/v1/sessions/${sessionId}/messages`, "POST", {
      message: "delegate",
    });

    const [child] = await databaseAdapter.listChildSessions(sessionId);
    const childId = child?.id ?? "";

    callToolNext({
      arguments: { task: "nested" },
      id: "call-2",
      name: "sub_agent",
    });

    const turns = seenTools.length;

    await call(`/v1/sessions/${childId}/messages`, "POST", {
      message: "delegate again",
    });

    expect(seenTools[turns]).not.toContain("sub_agent");

    expect(await databaseAdapter.listChildSessions(childId)).toEqual([]);
  });
});
