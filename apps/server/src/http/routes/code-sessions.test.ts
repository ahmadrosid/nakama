import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type GenerateChatInput,
  getProfileSoulDir,
  type ToolCall,
} from "@nakama/core";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { AgentService } from "../../services/agent-service";
import { setupTestConfigDir } from "../../test-config-dir";
import { createMinimalHonoApp } from "../test-app-helpers";
import { loginUserSession, seedOrgAdmin } from "../test-session-helpers";

setupTestConfigDir("nakama-code-sessions-test-");

const BASE = "http://localhost:4310";

const ORG_ID = "org_code";

const PASSWORD = "password123";

const CODE_TOOLS = [
  "bash",
  "delete_file",
  "edit_file",
  "read_file",
  "search_files",
  "write_file",
];

const saved = {
  codeMode: process.env.NAKAMA_DESKTOP_CODE_MODE,
  desktop: process.env.NAKAMA_DESKTOP,
};

const folders: string[] = [];

function restore(key: string, value: string | undefined) {
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}

function tempFolder(): string {
  const folder = realpathSync(mkdtempSync(path.join(tmpdir(), "code-dir-")));
  folders.push(folder);

  return folder;
}

function tempRepo(): string {
  const folder = realpathSync(mkdtempSync(path.join(tmpdir(), "code-repo-")));
  folders.push(folder);

  const run = (...args: string[]) =>
    execFileSync("git", args, { cwd: folder, stdio: "ignore" });

  run("init", "-q");
  writeFileSync(path.join(folder, "f.txt"), "a\nb\n");
  run("add", ".");
  run("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init");

  return folder;
}

async function createScenario() {
  const databaseAdapter = createInMemoryDatabaseAdapter();

  const agent = new AgentService(
    {
      defaultProviderId: "provider-test",
      providers: [
        {
          apiKey: "test-key",
          createdAt: new Date().toISOString(),
          id: "provider-test",
          label: "Test provider",
          type: "openai",
        },
      ],
    },
    null,
    databaseAdapter
  );

  const seenTools: string[][] = [];

  const answer = {
    assistantMessage: { content: "ok", role: "assistant", toolCalls: [] },
    content: "ok",
    toolCalls: [],
  };

  let pendingToolCall: ToolCall | null = null;

  const reply = (input: GenerateChatInput) => {
    seenTools.push((input.tools ?? []).map((tool) => tool.name).sort());

    const toolCall = pendingToolCall;

    pendingToolCall = null;

    if (!toolCall) {
      return Promise.resolve(answer);
    }

    return Promise.resolve({
      assistantMessage: {
        content: "",
        role: "assistant",
        toolCalls: [toolCall],
      },
      content: "",
      toolCalls: [toolCall],
    });
  };

  Object.assign(agent, {
    _providerConfigured: true,
    createHarnessForProfile: () => ({
      provider: { generateChat: reply, name: "openai", streamChat: reply },
    }),
  });

  const { app } = createMinimalHonoApp({ agent, databaseAdapter });

  await seedOrgAdmin(databaseAdapter, {
    email: "owner@example.com",
    orgId: ORG_ID,
    password: PASSWORD,
    profileId: "profile_owner",
    userId: "user_owner",
  });

  // Code mode chats use the default profile.
  const profile = await databaseAdapter.getProfile("profile_owner");

  if (!profile) {
    throw new Error("seedOrgAdmin did not create the profile.");
  }

  await databaseAdapter.upsertProfile({ ...profile, isDefault: true });

  // The file tools' guards read the profile folder.
  mkdirSync(getProfileSoulDir(ORG_ID, "profile_owner"), { recursive: true });

  const session = await loginUserSession(
    app,
    "owner@example.com",
    PASSWORD,
    ORG_ID
  );

  const call = (
    route: string,
    method = "GET",
    body?: Record<string, string | number>
  ) =>
    app.fetch(
      new Request(`${BASE}${route}`, {
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: session.headers({
          "Content-Type": "application/json",
          "X-CSRF-Token": session.csrfToken,
        }),
        method,
      })
    );

  const addProject = async (folder: string) => {
    expect(
      (await call("/v1/code/projects", "POST", { path: folder })).status
    ).toBe(200);
  };

  const createCodeSession = async (folder: string) => {
    const response = await call("/v1/code/sessions", "POST", {
      projectPath: folder,
    });

    expect(response.status).toBe(201);

    // SAFETY: the route returns CreateCodeSessionResponse.
    const body = (await response.json()) as {
      profileId: string;
      sessionId: string;
    };

    // The chat page needs the profile.
    expect(body.profileId).toBe("profile_owner");

    return body.sessionId;
  };

  const callToolNext = (toolCall: ToolCall) => {
    pendingToolCall = toolCall;
  };

  return {
    addProject,
    app,
    call,
    callToolNext,
    createCodeSession,
    databaseAdapter,
    seenTools,
  };
}

beforeEach(() => {
  process.env.NAKAMA_DESKTOP = "1";
  process.env.NAKAMA_DESKTOP_CODE_MODE = "1";
});

afterEach(() => {
  restore("NAKAMA_DESKTOP", saved.desktop);
  restore("NAKAMA_DESKTOP_CODE_MODE", saved.codeMode);

  for (const folder of folders.splice(0)) {
    rmSync(folder, { force: true, recursive: true });
  }
});

describe("code sessions", () => {
  test("is not served outside desktop Code mode", async () => {
    const { call } = await createScenario();
    process.env.NAKAMA_DESKTOP_CODE_MODE = "0";

    const response = await call("/v1/code/sessions", "POST", {
      projectPath: tmpdir(),
    });

    expect(response.status).toBe(404);
  });

  test("starts a chat only in a saved project", async () => {
    const { addProject, call, createCodeSession } = await createScenario();
    const folder = tempRepo();

    const unsaved = await call("/v1/code/sessions", "POST", {
      projectPath: folder,
    });

    expect(unsaved.status).toBe(400);

    await addProject(folder);
    expect(await createCodeSession(folder)).toBeString();
  });

  test("the sessions route refuses the code channel", async () => {
    const { call } = await createScenario();

    const response = await call("/v1/sessions", "POST", {
      channel: "code",
      profileId: "profile_owner",
    });

    expect(response.status).toBe(400);
  });

  test("a code chat sends from the browser and gets the coding tools", async () => {
    const { addProject, call, createCodeSession, seenTools } =
      await createScenario();

    const folder = tempRepo();
    await addProject(folder);
    const sessionId = await createCodeSession(folder);

    const response = await call(`/v1/sessions/${sessionId}/messages`, "POST", {
      message: "hello",
    });

    expect(response.status).toBe(200);
    expect(
      seenTools.at(-1)?.filter((name) => CODE_TOOLS.includes(name))
    ).toEqual(CODE_TOOLS);
  });

  test("a web chat keeps its profile tools", async () => {
    const { call, seenTools } = await createScenario();

    const created = await call("/v1/sessions", "POST", {
      channel: "web",
      profileId: "profile_owner",
    });

    // SAFETY: the route returns CreateSessionResponse.
    const { sessionId } = (await created.json()) as { sessionId: string };

    await call(`/v1/sessions/${sessionId}/messages`, "POST", {
      message: "hello",
    });

    expect(seenTools.at(-1)).not.toContain("bash");
  });

  test("lists only the code chats of one project", async () => {
    const { addProject, call, createCodeSession } = await createScenario();
    const first = tempRepo();
    const second = tempRepo();
    await addProject(first);
    await addProject(second);
    const mine = await createCodeSession(first);
    const other = await createCodeSession(second);

    // The list leaves out chats with no messages.
    for (const id of [mine, other]) {
      await call(`/v1/sessions/${id}/messages`, "POST", { message: "hi" });
    }

    const response = await call(
      `/v1/code/sessions?projectPath=${encodeURIComponent(first)}`
    );

    // SAFETY: the route returns ListSessionsResponse.
    const body = (await response.json()) as { sessions: { id: string }[] };

    expect(response.status).toBe(200);
    expect(body.sessions.map((session) => session.id)).toEqual([mine]);
  });

  test("keeps a project's code chats listed after the default profile changes", async () => {
    const { addProject, call, createCodeSession, databaseAdapter } =
      await createScenario();

    const folder = tempRepo();
    await addProject(folder);
    const sessionId = await createCodeSession(folder);
    await call(`/v1/sessions/${sessionId}/messages`, "POST", { message: "hi" });

    const owner = await databaseAdapter.getProfile("profile_owner");

    if (!owner) {
      throw new Error("The owner profile is missing.");
    }

    await databaseAdapter.upsertProfile({ ...owner, isDefault: false });
    await databaseAdapter.upsertProfile({
      ...owner,
      id: "profile_other",
      isDefault: true,
      name: "Other",
    });

    const response = await call(
      `/v1/code/sessions?projectPath=${encodeURIComponent(folder)}`
    );

    // SAFETY: the route returns ListSessionsResponse.
    const body = (await response.json()) as { sessions: { id: string }[] };

    expect(response.status).toBe(200);
    expect(body.sessions.map((session) => session.id)).toEqual([sessionId]);
  });

  test("reports changed and new files, and a file's diff", async () => {
    const { addProject, call, createCodeSession } = await createScenario();
    const folder = tempRepo();
    await addProject(folder);
    const sessionId = await createCodeSession(folder);
    writeFileSync(path.join(folder, "f.txt"), "a\nc\nd\n");
    writeFileSync(path.join(folder, "new.txt"), "hi\n");

    const changes = await call(`/v1/code/sessions/${sessionId}/changes`);

    expect(changes.status).toBe(200);
    expect(await changes.json()).toMatchObject({
      added: 2,
      files: [
        { added: 2, path: "f.txt", removed: 1, untracked: false },
        { added: null, path: "new.txt", removed: null, untracked: true },
      ],
      removed: 1,
    });

    const diff = await call(
      `/v1/code/sessions/${sessionId}/changes/diff?path=f.txt`
    );

    expect(diff.status).toBe(200);
    // SAFETY: the route returns CodeSessionDiffResponse.
    expect(((await diff.json()) as { diff: string }).diff).toContain("+c");
  });

  test("refuses a diff path outside the project", async () => {
    const { addProject, call, createCodeSession } = await createScenario();
    const folder = tempRepo();
    await addProject(folder);
    const sessionId = await createCodeSession(folder);

    const response = await call(
      `/v1/code/sessions/${sessionId}/changes/diff?path=${encodeURIComponent("../secret")}`
    );

    expect(response.status).toBe(400);
  });
  test("a code chat's file tools write in the project folder", async () => {
    const { addProject, call, callToolNext, createCodeSession } =
      await createScenario();

    const folder = tempRepo();

    await addProject(folder);

    const sessionId = await createCodeSession(folder);

    callToolNext({
      arguments: { content: "hi\n", path: "hello.txt" },
      id: "call-1",
      name: "write_file",
    });

    const response = await call(`/v1/sessions/${sessionId}/messages`, "POST", {
      message: "write hello.txt",
    });

    expect(response.status).toBe(200);
    expect(readFileSync(path.join(folder, "hello.txt"), "utf8")).toBe("hi\n");
  });
  test("only an org admin starts a code chat", async () => {
    const { addProject, app, databaseAdapter } = await createScenario();

    const folder = tempRepo();

    await addProject(folder);

    await seedOrgAdmin(databaseAdapter, {
      email: "member@example.com",
      orgId: ORG_ID,
      password: PASSWORD,
      role: "member",
      userId: "user_member",
    });

    const member = await loginUserSession(
      app,
      "member@example.com",
      PASSWORD,
      ORG_ID
    );

    const response = await app.fetch(
      new Request(`${BASE}/v1/code/sessions`, {
        body: JSON.stringify({ projectPath: folder }),
        headers: member.headers({
          "Content-Type": "application/json",
          "X-CSRF-Token": member.csrfToken,
        }),
        method: "POST",
      })
    );

    expect(response.status).toBe(403);
  });
  test("a removed or deleted project stops its chats", async () => {
    const { addProject, call, createCodeSession } = await createScenario();

    const removed = tempRepo();
    const deleted = tempRepo();
    await addProject(removed);
    await addProject(deleted);
    const removedChat = await createCodeSession(removed);
    const deletedChat = await createCodeSession(deleted);

    await call(
      `/v1/code/projects?path=${encodeURIComponent(removed)}`,
      "DELETE"
    );
    rmSync(deleted, { force: true, recursive: true });

    for (const sessionId of [removedChat, deletedChat]) {
      const response = await call(
        `/v1/sessions/${sessionId}/messages`,
        "POST",
        {
          message: "hello",
        }
      );

      expect(response.status).toBe(409);
    }
  });
  test("changes stay inside a subfolder project and keep odd file names", async () => {
    const { addProject, call, createCodeSession } = await createScenario();

    const repo = tempRepo();

    const project = path.join(repo, "app");

    mkdirSync(project);
    writeFileSync(path.join(project, "x.txt"), "x\n");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync(
      "git",
      ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "app"],
      { cwd: repo }
    );

    // A change outside the project must not show up.
    writeFileSync(path.join(repo, "f.txt"), "outside\n");
    writeFileSync(path.join(project, "x.txt"), "y\n");
    writeFileSync(path.join(project, "café.txt"), "c\n");

    await addProject(project);

    const sessionId = await createCodeSession(project);

    const changes = await call(`/v1/code/sessions/${sessionId}/changes`);

    // SAFETY: the route returns CodeSessionChangesResponse.
    const body = (await changes.json()) as {
      files: { path: string; untracked: boolean }[];
    };

    expect(body.files).toEqual([
      expect.objectContaining({ path: "x.txt", untracked: false }),
      expect.objectContaining({ path: "café.txt", untracked: true }),
    ]);

    for (const file of ["x.txt", "café.txt"]) {
      const diff = await call(
        `/v1/code/sessions/${sessionId}/changes/diff?path=${encodeURIComponent(file)}`
      );

      // SAFETY: the route returns CodeSessionDiffResponse.
      expect(((await diff.json()) as { diff: string }).diff).not.toBe("");
    }
  });

  test("a new folder is one entry in the changes, however many files it holds", async () => {
    const { addProject, call, createCodeSession } = await createScenario();
    const folder = tempRepo();
    mkdirSync(path.join(folder, "node_modules", "pkg"), { recursive: true });

    for (const name of ["a.js", "b.js", "c.js"]) {
      writeFileSync(path.join(folder, "node_modules", "pkg", name), "x\n");
    }

    await addProject(folder);
    const sessionId = await createCodeSession(folder);

    const changes = await call(`/v1/code/sessions/${sessionId}/changes`);

    // SAFETY: the route returns CodeSessionChangesResponse.
    const body = (await changes.json()) as { files: { path: string }[] };

    expect(changes.status).toBe(200);
    expect(body.files.map((file) => file.path)).toEqual(["node_modules/"]);
  });

  test("a repo with no commits lists its files and hides ignored ones", async () => {
    const { addProject, call, createCodeSession } = await createScenario();
    const folder = tempFolder();
    execFileSync("git", ["init", "-q"], { cwd: folder });
    writeFileSync(path.join(folder, ".gitignore"), ".env\n");
    writeFileSync(path.join(folder, ".env"), "SECRET=1\n");
    writeFileSync(path.join(folder, "a.txt"), "hi\n");
    await addProject(folder);
    const sessionId = await createCodeSession(folder);

    const changes = await call(`/v1/code/sessions/${sessionId}/changes`);

    // SAFETY: the route returns CodeSessionChangesResponse.
    const body = (await changes.json()) as { files: { path: string }[] };

    expect(changes.status).toBe(200);
    expect(body.files.map((file) => file.path).sort()).toEqual([
      ".gitignore",
      "a.txt",
    ]);

    const diff = await call(
      `/v1/code/sessions/${sessionId}/changes/diff?path=a.txt`
    );

    expect(diff.status).toBe(200);
    // SAFETY: the route returns CodeSessionDiffResponse.
    expect(((await diff.json()) as { diff: string }).diff).toContain("+hi");

    for (const file of [".env", ".git/config"]) {
      const hidden = await call(
        `/v1/code/sessions/${sessionId}/changes/diff?path=${encodeURIComponent(file)}`
      );

      expect(hidden.status).toBe(400);
    }
  });

  test("a folder that is not a repo gets no raw git error", async () => {
    const { addProject, call, createCodeSession } = await createScenario();
    const folder = tempFolder();
    await addProject(folder);
    const sessionId = await createCodeSession(folder);

    const response = await call(`/v1/code/sessions/${sessionId}/changes`);

    expect(response.status).toBe(409);
    expect(await response.text()).not.toContain("fatal:");
  });

  test("refuses the diff of a folder", async () => {
    const { addProject, call, createCodeSession } = await createScenario();
    const folder = tempRepo();
    mkdirSync(path.join(folder, "newdir"));
    writeFileSync(path.join(folder, "newdir", "x.txt"), "x\n");
    // A tracked folder.
    mkdirSync(path.join(folder, "sub"));
    writeFileSync(path.join(folder, "sub", "y.txt"), "y\n");
    execFileSync("git", ["add", "sub"], { cwd: folder });
    execFileSync(
      "git",
      ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "sub"],
      { cwd: folder }
    );
    writeFileSync(path.join(folder, "sub", "y.txt"), "z\n");
    await addProject(folder);
    const sessionId = await createCodeSession(folder);

    for (const folderPath of ["newdir", "sub"]) {
      const response = await call(
        `/v1/code/sessions/${sessionId}/changes/diff?path=${folderPath}`
      );

      expect(response.status).toBe(400);
    }
  });

  test("a removed project also stops branching its chats", async () => {
    const { addProject, call, createCodeSession } = await createScenario();
    const folder = tempRepo();
    await addProject(folder);
    const sessionId = await createCodeSession(folder);
    await call(`/v1/sessions/${sessionId}/messages`, "POST", { message: "hi" });

    await call(
      `/v1/code/projects?path=${encodeURIComponent(folder)}`,
      "DELETE"
    );

    const response = await call(`/v1/sessions/${sessionId}/branch`, "POST", {
      messageIndex: 0,
    });

    expect(response.status).toBe(409);
  });

  test("a code chat's file tools use the project's own attachments folder", async () => {
    const { addProject, call, callToolNext, createCodeSession } =
      await createScenario();

    const folder = tempRepo();
    await addProject(folder);
    const sessionId = await createCodeSession(folder);

    callToolNext({
      arguments: { content: "upload\n", path: "attachments/upload.ts" },
      id: "call-1",
      name: "write_file",
    });

    await call(`/v1/sessions/${sessionId}/messages`, "POST", {
      message: "write attachments/upload.ts",
    });

    expect(
      readFileSync(path.join(folder, "attachments", "upload.ts"), "utf8")
    ).toBe("upload\n");
  });
});
