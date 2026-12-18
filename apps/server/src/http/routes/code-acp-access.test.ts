import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { getUserConfigDir } from "@nakama/core";
import { z } from "zod";
import { setupTestConfigDir } from "../../test-config-dir";
import { loginUserSession, seedOrgAdmin } from "../test-session-helpers";
import {
  BASE,
  codingAgentScenario,
  isModelRead,
  logEntries,
  ORG_ID,
  PASSWORD,
  sessionsIn,
  tempFolder,
  useCodingAgentTestEnv,
} from "./code-session-test-helpers";

setupTestConfigDir("nakama-code-acp-access-test-");

useCodingAgentTestEnv();

describe("Coding agent project access", () => {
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
