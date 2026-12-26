import { afterEach, beforeEach, expect } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type GenerateChatInput,
  getProfileSoulDir,
  removeDir,
  type SendMessageRequest,
  type ToolCall,
} from "@nakama/core";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { AgentService } from "../../services/agent-service";
import { CodeTerminalService } from "../../services/code-terminals";
import { createSubAgentTool } from "../../tools/sub-agent-tool";
import { createMinimalHonoApp } from "../test-app-helpers";
import { loginUserSession, seedOrgAdmin } from "../test-session-helpers";
import { isCodeProjectSaved } from "./code-projects";

export const BASE = "http://localhost:4310";

export const ORG_ID = "org_code";

export const PASSWORD = "password123";

export const CODE_TOOLS = [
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

const terminalServices: CodeTerminalService[] = [];

export function restore(key: string, value: string | undefined) {
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}

export function tempFolder(): string {
  const folder = realpathSync(mkdtempSync(path.join(tmpdir(), "code-dir-")));
  folders.push(folder);

  return folder;
}

/**
 * A fake agent CLI: it logs each start to `starts`, skips a warning line,
 * and answers each request line with `answer(request)`. Null: no answer.
 */
export function fakeAgentCli(answerSource: string) {
  const folder = tempFolder();
  const starts = path.join(folder, "starts");
  const script = path.join(folder, "cli.js");

  writeFileSync(
    script,
    `#!/usr/bin/env bun
require("node:fs").appendFileSync(${JSON.stringify(starts)}, "start\\n");
console.log("WARNING: not a protocol line");
const answer = ${answerSource};
for await (const line of console) {
  const reply = answer(JSON.parse(line));
  if (reply === "exit") process.exit(1);
  if (reply) console.log(JSON.stringify(reply));
}
`
  );
  chmodSync(script, 0o755);

  // Windows runs no shebang: a `.cmd` shim, like an npm-installed CLI.
  const shim = path.join(folder, "cli.cmd");

  writeFileSync(shim, `@"${process.execPath}" "${script}" %*\r\n`);

  return {
    path: process.platform === "win32" ? shim : script,
    starts: () =>
      existsSync(starts)
        ? readFileSync(starts, "utf8").trim().split("\n").length
        : 0,
  };
}

export function tempRepo(): string {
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

export async function createScenario({ platformAdmin = false } = {}) {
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

  /** The messages of each model call, as the model gets them. */
  const seenMessages: GenerateChatInput["messages"][] = [];

  const reply = (input: GenerateChatInput) => {
    seenMessages.push(input.messages);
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

  agent.setServerTools({ subAgent: createSubAgentTool(agent) });

  const codeTerminals = new CodeTerminalService();
  terminalServices.push(codeTerminals);
  agent.enableBackgroundJobs(codeTerminals, isCodeProjectSaved);

  const { app } = createMinimalHonoApp({
    agent,
    codeTerminals,
    databaseAdapter,
  });

  await seedOrgAdmin(databaseAdapter, {
    email: "owner@example.com",
    isPlatformAdmin: platformAdmin,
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
    body?:
      | Record<
          string,
          string | number | boolean | string[] | Record<string, string>
        >
      | Pick<
          SendMessageRequest,
          "message" | "planQuestionnaireReply" | "approvePlanRevision"
        >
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
    agent,
    app,
    call,
    callToolNext,
    codeTerminals,
    createCodeSession,
    databaseAdapter,
    seenMessages,
    seenTools,
    session,
  };
}

/** Desktop Code mode on for each test; temp folders and shells cleaned after. */
export function useCodeModeTestEnv() {
  beforeEach(() => {
    process.env.NAKAMA_DESKTOP = "1";
    process.env.NAKAMA_DESKTOP_CODE_MODE = "1";
  });

  afterEach(async () => {
    for (const service of terminalServices.splice(0)) {
      service.closeAll();
    }

    restore("NAKAMA_DESKTOP", saved.desktop);
    restore("NAKAMA_DESKTOP_CODE_MODE", saved.codeMode);

    // A just-closed shell can still hold its project folder on Windows.
    for (const folder of folders.splice(0)) {
      await removeDir(folder);
    }
  });
}
