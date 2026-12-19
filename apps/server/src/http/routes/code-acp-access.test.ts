import { describe, expect, spyOn, test } from "bun:test";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { getUserConfigDir } from "@nakama/core";
import { z } from "zod";
import { waitForExit } from "../../services/coding-agent-test-fixtures";
import { setupTestConfigDir } from "../../test-config-dir";
import { loginUserSession, seedOrgAdmin } from "../test-session-helpers";
import {
  BASE,
  codingAgentScenario,
  createdSession,
  isModelRead,
  isRunning,
  logEntries,
  ORG_ID,
  PASSWORD,
  pidOf,
  sessionsIn,
  startsIn,
  swapFolders,
  tempFolder,
  useCodingAgentTestEnv,
  waitUntil,
} from "./code-session-test-helpers";

setupTestConfigDir("nakama-code-acp-access-test-");

useCodingAgentTestEnv();

describe("Coding agent project access", () => {
  test.skipIf(process.platform === "win32")(
    "a folder replaced while waiting for an idle agent to exit gets no launch",
    async () => {
      const { addOpencode, project, send, startOpencode } =
        await codingAgentScenario();

      await addOpencode();
      const first = await project();
      process.env.FAKE_ACP_IGNORE_CANCEL = "1";
      expect((await send(await startOpencode(first), "hello")).status).toBe(
        200
      );
      delete process.env.FAKE_ACP_IGNORE_CANCEL;
      const second = await startOpencode(await project());
      expect((await send(second, "hello")).status).toBe(200);
      const folder = await project();
      const other = await project();
      writeFileSync(path.join(other, "item.txt"), "unchanged");
      const pending = send(await startOpencode(folder), "edit item.txt");
      await waitUntil(() =>
        logEntries().some(
          (entry) => entry.cwd === first && entry.event === "terminate"
        )
      );
      swapFolders(folder, other);

      const result = await pending;
      expect(readFileSync(path.join(folder, "item.txt"), "utf8")).toBe(
        "unchanged"
      );
      expect(result.status).toBe(409);
      expect(startsIn(folder)).toHaveLength(0);
    },
    20_000
  );

  test.each(["project", "provider"])(
    "losing the %s while loading history prevents the first launch",
    async (resource) => {
      const {
        addOpencode,
        call,
        databaseAdapter,
        project,
        send,
        startOpencode,
      } = await codingAgentScenario();

      await addOpencode();
      const folder = await project();
      const id = await startOpencode(folder);
      const read = databaseAdapter.listMessagesForSession.bind(databaseAdapter);

      const route =
        resource === "project"
          ? `/v1/code/projects?path=${encodeURIComponent(folder)}`
          : "/v1/coding-agent-providers/opencode";

      using history = spyOn(databaseAdapter, "listMessagesForSession");
      history.mockImplementationOnce(async (...args) => {
        expect((await call(route, "DELETE")).status).toBe(204);

        return read(...args);
      });

      expect((await send(id, "edit item.txt")).status).toBe(409);
      expect(startsIn(folder)).toHaveLength(0);
      expect(existsSync(path.join(folder, "item.txt"))).toBe(false);
    }
  );

  test.each(["PATCH", "DELETE"])(
    "revoking the model during startup prevents a retry (%s)",
    async (method) => {
      const { addOpencode, call, project, send, startOpencode } =
        await codingAgentScenario();

      await addOpencode();
      const folder = await project();
      const id = await startOpencode(folder);
      process.env.FAKE_ACP_START_DELAY_MS = "1500";
      const pending = send(id, "edit item.txt");
      await waitUntil(() => startsIn(folder).length === 1);
      delete process.env.FAKE_ACP_START_DELAY_MS;

      const response = await call(
        "/v1/coding-agent-providers/opencode",
        method,
        method === "PATCH" ? { enabledModelIds: ["fake-fast"] } : undefined
      );

      expect(response.status).toBe(method === "PATCH" ? 200 : 204);
      expect((await pending).status).toBe(409);
      expect(startsIn(folder)).toHaveLength(1);
      expect(existsSync(path.join(folder, "item.txt"))).toBe(false);
    },
    20_000
  );

  test("a disabled model cannot create a branch", async () => {
    const { addOpencode, call, project, send, sessionCount, startOpencode } =
      await codingAgentScenario();

    await addOpencode();
    const id = await startOpencode(await project());
    expect((await send(id, "hello")).status).toBe(200);
    expect(
      (
        await call("/v1/coding-agent-providers/opencode", "PATCH", {
          enabledModelIds: ["fake-fast"],
        })
      ).status
    ).toBe(200);

    const result = await call(`/v1/sessions/${id}/branch`, "POST", {
      messageIndex: 0,
    });

    expect(result.status).toBe(409);
    expect(await sessionCount()).toBe(1);
  });

  test("a text-only profile never routes a Code agent's attachment through native vision", async () => {
    const {
      addOpencode,
      call,
      databaseAdapter,
      project,
      startOpencode,
      seenTools,
    } = await codingAgentScenario({ nativeProvider: true });

    const profile = await databaseAdapter.getProfile("profile_owner");

    if (!profile) {
      throw new Error("Missing test profile.");
    }

    await databaseAdapter.upsertProfile({
      ...profile,
      model: "provider-test::text-only",
    });
    await addOpencode();
    const folder = await project();
    const id = await startOpencode(folder);

    const data =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

    const result = await call(`/v1/sessions/${id}/messages`, "POST", {
      images: [{ data, mediaType: "image/png" }],
      message: "check screenshot",
    });

    expect(result.status).toBe(200);
    expect(sessionsIn(folder)).toHaveLength(1);
    expect(seenTools).toHaveLength(0);
  });

  test("removing a project stops its agents, even one still starting", async () => {
    const { addOpencode, call, project, send, startOpencode } =
      await codingAgentScenario();

    await addOpencode();
    const projectA = await project();
    const projectB = await project();
    const idle = await startOpencode(projectB);
    expect((await send(idle, "hello")).status).toBe(200);
    const idleAgent = pidOf(startsIn(projectB)[0]);

    process.env.FAKE_ACP_START_DELAY_MS = "1500";
    const sessionId = await startOpencode(projectA);
    const pending = send(sessionId, "edit notes.txt");
    await waitUntil(() => startsIn(projectA).length === 1);

    const remove = (folder: string) =>
      call(`/v1/code/projects?path=${encodeURIComponent(folder)}`, "DELETE");

    expect((await remove(projectA)).status).toBe(204);
    expect((await pending).status).toBe(409);
    expect(await waitForExit(pidOf(startsIn(projectA)[0]), 10_000)).toBe(true);
    expect(sessionsIn(projectA)).toEqual([]);
    expect(existsSync(path.join(projectA, "notes.txt"))).toBe(false);
    expect((await send(sessionId, "edit notes.txt")).status).toBe(409);

    // Only the removed project's agent stops.
    expect(isRunning(idleAgent)).toBe(true);
    expect((await remove(projectB)).status).toBe(204);
    expect(await waitForExit(idleAgent, 10_000)).toBe(true);
  }, 30_000);

  // Windows does not rename a folder that a running agent works in.
  test.skipIf(process.platform === "win32")(
    "a folder swapped in while the agent starts gets no edit",
    async () => {
      const { addOpencode, project, send, startOpencode } =
        await codingAgentScenario();

      await addOpencode();
      process.env.FAKE_ACP_START_DELAY_MS = "1500";
      const projectA = await project();
      const projectB = await project();
      writeFileSync(path.join(projectB, "item.txt"), "unchanged");
      const sessionId = await startOpencode(projectA);
      const pending = send(sessionId, "edit item.txt");

      await waitUntil(() => startsIn(projectA).length === 1);
      swapFolders(projectA, projectB);

      expect((await pending).body.reply).toBe("edit refused");
      expect(readFileSync(path.join(projectA, "item.txt"), "utf8")).toBe(
        "unchanged"
      );
    },
    20_000
  );

  test("a legacy project under a linked home still works for native chats", async () => {
    const { call, start } = await codingAgentScenario({ nativeProvider: true });
    const home = tempFolder();
    const link = path.join(tempFolder(), "home");
    symlinkSync(home, link, "junction");
    const projectPath = path.join(link, "old-project");
    mkdirSync(projectPath);
    writeFileSync(
      path.join(getUserConfigDir(), "code-projects.json"),
      JSON.stringify({ projects: [{ name: "old-project", path: projectPath }] })
    );

    const sessions = "/v1/code/sessions";
    expect((await call(sessions, "POST", { projectPath })).status).toBe(201);
    expect(
      (await call(`${sessions}?projectPath=${encodeURIComponent(projectPath)}`))
        .status
    ).toBe(200);
    expect(
      (await start(projectPath, { agent: "opencode", modelId: "fake-smart" }))
        .status
    ).toBe(409);
  });

  test("a project folder swapped for a link stops its chat, even when the target is saved", async () => {
    const { addOpencode, call, project, send, start, startOpencode } =
      await codingAgentScenario();

    await addOpencode();
    const other = await project();
    const folder = await project();
    const sessionId = await startOpencode(folder);

    rmSync(folder, { force: true, recursive: true });
    symlinkSync(other, folder);

    expect((await send(sessionId, "cwd")).status).toBe(409);
    expect((await call(`/v1/sessions/${sessionId}/acp-settings`)).status).toBe(
      409
    );

    const res = await start(folder, {
      agent: "opencode",
      modelId: "fake-smart",
    });

    expect([400, 409]).toContain(res.status);
    expect(logEntries().filter((entry) => !isModelRead(entry))).toEqual([]);
  });

  // Windows does not rename a folder that a running agent works in.
  test.skipIf(process.platform === "win32")(
    "folders that swap places stop their chats until one is added again",
    async () => {
      const { addOpencode, addProject, project, send, startOpencode } =
        await codingAgentScenario();

      await addOpencode();
      const projectA = await project();
      const projectB = await project();
      const sessionId = await startOpencode(projectA);

      expect((await send(sessionId, "cwd")).status).toBe(200);
      const firstAgent = pidOf(startsIn(projectA)[0]);
      writeFileSync(path.join(projectB, "item.txt"), "unchanged");

      swapFolders(projectA, projectB);

      // A retried turn is refused too.
      expect((await send(sessionId, "edit item.txt")).status).toBe(409);
      expect((await send(sessionId, "edit item.txt")).status).toBe(409);
      expect(readFileSync(path.join(projectA, "item.txt"), "utf8")).toBe(
        "unchanged"
      );

      // Adding the path again trusts the folder now there, never the agent
      // that still works in the old one.
      await addProject(projectA);
      expect((await send(sessionId, "cwd")).status).toBe(409);
      expect(await waitForExit(firstAgent, 10_000)).toBe(true);
      expect((await send(sessionId, "edit item.txt")).body.reply).toBe(
        "edit allowed"
      );
      expect(startsIn(projectA)).toHaveLength(2);
    },
    30_000
  );

  test("refuses an edit through a file that also has a name outside the project", async () => {
    const { addOpencode, project, send, startOpencode } =
      await codingAgentScenario();

    await addOpencode();
    const projectA = await project();
    const projectB = tempFolder();
    const shared = path.join(projectB, "item.txt");
    writeFileSync(shared, "unchanged");
    linkSync(shared, path.join(projectA, "item.txt"));
    const sessionId = await startOpencode(projectA);

    expect((await send(sessionId, "edit item.txt")).body.reply).toBe(
      "edit refused"
    );
    expect(readFileSync(shared, "utf8")).toBe("unchanged");
    expect((await send(sessionId, "edit f.txt")).body.reply).toBe(
      "edit allowed"
    );
  });

  test("a project saved before folder identities stops its chat when another folder takes its path", async () => {
    const { call, send } = await codingAgentScenario({ nativeProvider: true });
    const projectA = tempFolder();
    const projectB = tempFolder();
    writeFileSync(
      path.join(getUserConfigDir(), "code-projects.json"),
      JSON.stringify({
        projects: [
          { name: "Project A", path: projectA },
          { name: "Project B", path: projectB },
        ],
      })
    );

    const created = await call("/v1/code/sessions", "POST", {
      projectPath: projectA,
    });

    expect(created.status).toBe(201);
    const { sessionId } = createdSession.parse(await created.json());
    expect((await send(sessionId, "hello")).status).toBe(200);

    swapFolders(projectA, projectB);

    expect((await send(sessionId, "hello")).status).toBe(409);
  });

  test("only the chat's owner, an admin in desktop Code mode, runs it", async () => {
    const {
      addOpencode,
      app,
      call,
      databaseAdapter,
      project,
      send,
      startOpencode,
    } = await codingAgentScenario();

    await addOpencode();
    const folder = await project();
    const sessionId = await startOpencode(folder);

    await seedOrgAdmin(databaseAdapter, {
      email: "other@example.com",
      isPlatformAdmin: true,
      orgId: ORG_ID,
      password: PASSWORD,
      userId: "user_other",
    });

    const other = await loginUserSession(
      app,
      "other@example.com",
      PASSWORD,
      ORG_ID
    );

    const foreign = await app.fetch(
      new Request(`${BASE}/v1/sessions/${sessionId}/messages`, {
        body: JSON.stringify({ message: "cwd" }),
        headers: other.headers({
          "Content-Type": "application/json",
          "X-CSRF-Token": other.csrfToken,
        }),
        method: "POST",
      })
    );

    expect(foreign.status).toBeGreaterThanOrEqual(403);
    expect(foreign.status).toBeLessThan(500);

    for (const path of [
      `sessions/${sessionId}/messages`,
      `sessions/${sessionId}/acp-settings`,
      `sessions/${sessionId}/status`,
      `code/sessions/${sessionId}/terminals`,
      `code/sessions/${sessionId}/changes`,
    ]) {
      const res = await app.fetch(
        new Request(`${BASE}/v1/${path}`, { headers: other.headers({}) })
      );

      expect([403, 404]).toContain(res.status);
    }

    process.env.NAKAMA_DESKTOP_CODE_MODE = "0";
    expect((await call(`/v1/sessions/${sessionId}/acp-settings`)).status).toBe(
      403
    );
    expect((await send(sessionId, "cwd")).status).toBe(403);
    process.env.NAKAMA_DESKTOP_CODE_MODE = "1";

    expect(
      await databaseAdapter.updateOrgMemberRole(ORG_ID, "user_owner", "member")
    ).toBe(true);

    expect((await send(sessionId, "cwd")).status).toBe(403);
    expect(sessionsIn(folder)).toEqual([]);
  });

  test("a demoted owner cannot search the contents of coding agent chats", async () => {
    const { addOpencode, call, databaseAdapter, project, send, startOpencode } =
      await codingAgentScenario();

    await addOpencode();
    const folder = await project();
    const id = await startOpencode(folder);
    expect((await send(id, "secret")).status).toBe(200);

    const list = async () => {
      const response = await call(
        `/v1/code/sessions?q=secret&projectPath=${encodeURIComponent(folder)}`
      );

      expect(response.status).toBe(200);

      return z
        .object({ sessions: z.array(z.unknown()) })
        .parse(await response.json()).sessions;
    };

    expect(await list()).toHaveLength(1);
    await seedOrgAdmin(databaseAdapter, {
      email: "other@example.com",
      orgId: ORG_ID,
      password: PASSWORD,
      userId: "user_other",
    });
    expect(
      await databaseAdapter.updateOrgMemberRole(ORG_ID, "user_owner", "member")
    ).toBe(true);
    expect(await list()).toEqual([]);
  });

  test("refuses Plan mode, model changes and setting writes", async () => {
    const { addOpencode, call, project, startOpencode } =
      await codingAgentScenario();

    await addOpencode();
    const sessionId = await startOpencode(await project());

    const plan = await call(`/v1/sessions/${sessionId}/messages`, "POST", {
      message: "plan it",
      planMode: true,
    });

    expect(plan.status).toBe(400);

    const changes: Array<Record<string, string>> = [
      { model: "provider-test::gpt-4o" },
      { thinkingEffort: "high" },
    ];

    for (const body of changes) {
      expect(
        (await call(`/v1/sessions/${sessionId}`, "PATCH", body)).status
      ).toBe(409);
    }

    expect(
      (
        await call(`/v1/sessions/${sessionId}/acp-settings/model`, "PUT", {
          value: "fake-fast",
        })
      ).status
    ).toBe(409);
    expect(
      (await call(`/v1/sessions/${sessionId}/plan`, "PUT", { plan: "1. Go" }))
        .status
    ).toBe(409);
  });

  test("allows an edit in the project, and refuses commands and edits outside it", async () => {
    const { addOpencode, project, send, startOpencode } =
      await codingAgentScenario();

    process.env.NAKAMA_SECRETS_KEY = "secret-for-test";
    await addOpencode();
    const folder = await project();
    const outside = tempFolder();
    const sessionId = await startOpencode(folder);

    expect((await send(sessionId, "edit notes.txt")).body.reply).toBe(
      "edit allowed"
    );
    expect(readFileSync(path.join(folder, "notes.txt"), "utf8")).toBe(
      "edited by the agent\n"
    );

    const outsideFile = path.join(outside, "x.txt");

    expect((await send(sessionId, `edit ${outsideFile}`)).body.reply).toBe(
      "edit refused"
    );
    expect(existsSync(outsideFile)).toBe(false);

    mkdirSync(path.join(folder, "sub"));
    symlinkSync(outside, path.join(folder, "sub", "link"));
    expect(
      (await send(sessionId, "edit sub/link/../escape.txt")).body.reply
    ).toBe("edit refused");

    expect((await send(sessionId, "command")).body.reply).toBe(
      "command refused"
    );
    expect((await send(sessionId, "env")).body.reply).toBe("env: ");
  });
});
