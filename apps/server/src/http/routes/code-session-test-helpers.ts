import { afterEach, beforeEach, expect } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type GenerateChatInput,
  getProfileSoulDir,
  type JsonValue,
  removeDir,
  type ToolCall,
} from "@nakama/core";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { z } from "zod";
import { stopAllAcpSessions } from "../../providers/acp/acp-provider";
import { AgentService } from "../../services/agent-service";
import { CodeTerminalService } from "../../services/code-terminals";
import { createMinimalHonoApp } from "../test-app-helpers";
import { loginUserSession, seedOrgAdmin } from "../test-session-helpers";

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

/** Renames two folders into each other's paths. */
export function swapFolders(a: string, b: string): void {
  const held = `${a}-held`;

  renameSync(a, held);
  renameSync(b, a);
  renameSync(held, b);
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

export async function createScenario({
  nativeProvider = true,
  platformAdmin = false,
}: { nativeProvider?: boolean; platformAdmin?: boolean } = {}) {
  const databaseAdapter = createInMemoryDatabaseAdapter();

  const agent = new AgentService(
    nativeProvider
      ? {
          defaultProviderId: "provider-test",
          providers: [
            {
              apiKey: "test-key",
              createdAt: new Date().toISOString(),
              customModels: [{ id: "text-only", supportsVision: false }],
              id: "provider-test",
              label: "Test provider",
              type: "openai",
            },
          ],
        }
      : null,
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

  if (nativeProvider) {
    Object.assign(agent, {
      _providerConfigured: true,
      createHarnessForProfile: () => ({
        provider: { generateChat: reply, name: "openai", streamChat: reply },
      }),
    });
  }

  const codeTerminals = new CodeTerminalService();
  terminalServices.push(codeTerminals);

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
    body?: Record<string, JsonValue>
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
    codeTerminals,
    createCodeSession,
    databaseAdapter,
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

export const FAKE_AGENT = fileURLToPath(
  new URL("../../testing/acp-fake-agent.ts", import.meta.url)
);

export const createdSession = z.object({ sessionId: z.string() });

const ENV_KEYS = [
  "FAKE_ACP_IGNORE_CANCEL",
  "FAKE_ACP_LOG",
  "FAKE_ACP_START_DELAY_MS",
  "NAKAMA_SECRETS_KEY",
  "OPENCODE_PATH",
] as const;

const savedEnv = Object.fromEntries(
  ENV_KEYS.map((key) => [key, process.env[key]])
);

let agentLog = "";

const logEntrySchema = z.object({
  cwd: z.string(),
  event: z.enum(["session", "start", "terminate"]),
  pid: z.number(),
});

type LogEntry = z.infer<typeof logEntrySchema>;

export function logEntries(): LogEntry[] {
  if (!existsSync(agentLog)) {
    return [];
  }

  return readFileSync(agentLog, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => logEntrySchema.parse(JSON.parse(line)));
}

export function isModelRead(entry: LogEntry): boolean {
  return path.basename(entry.cwd).startsWith("nakama-agent-models-");
}

export function startsIn(folder: string): LogEntry[] {
  return logEntries().filter(
    (entry) => entry.event === "start" && entry.cwd === folder
  );
}

export function sessionsIn(folder: string): LogEntry[] {
  return logEntries().filter(
    (entry) => entry.event === "session" && entry.cwd === folder
  );
}

/** The pid of a logged agent. 0 or a negative id would signal a process group. */
export function pidOf(entry: LogEntry | undefined): number {
  const pid = entry?.pid;

  if (pid === undefined || !Number.isInteger(pid) || pid <= 0) {
    throw new Error("The fake agent did not log a process id.");
  }

  return pid;
}

export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
}

export async function waitUntil(
  check: () => boolean,
  ms = 10_000
): Promise<void> {
  const deadline = Date.now() + ms;

  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error("Timed out waiting.");
    }

    await Bun.sleep(20);
  }
}

export function useCodingAgentTestEnv() {
  beforeEach(() => {
    const folder = tempFolder();

    // Windows runs a .cmd launcher through cmd.exe, as the preset does for one.
    const script = path.join(
      folder,
      process.platform === "win32" ? "opencode.cmd" : "opencode"
    );

    writeFileSync(
      script,
      process.platform === "win32"
        ? `@"${process.execPath}" "${FAKE_AGENT}" %*\r\n`
        : `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}" "$@"\n`,
      { mode: 0o755 }
    );

    agentLog = path.join(folder, "agent.log");
    process.env.OPENCODE_PATH = script;
    process.env.FAKE_ACP_LOG = agentLog;
  });

  afterEach(async () => {
    await stopAllAcpSessions();

    for (const entry of logEntries()) {
      const pid = pidOf(entry);

      if (isRunning(pid)) {
        process.kill(pid, "SIGKILL");
      }
    }

    for (const key of ENV_KEYS) {
      restore(key, savedEnv[key]);
    }
  });

  // Last, so agents stop before their folders are removed. Windows refuses to
  // delete a folder that is still in use.
  useCodeModeTestEnv();
}

export async function codingAgentScenario({
  platformAdmin = true,
  nativeProvider = false,
} = {}) {
  const scenario = await createScenario({ nativeProvider, platformAdmin });
  const { addProject, call, databaseAdapter } = scenario;

  const addOpencode = async () => {
    const response = await call("/v1/coding-agent-providers", "POST", {
      agent: "opencode",
      enabledModelIds: ["fake-fast", "fake-smart"],
      modelEfforts: { "fake-smart": "high" },
    });

    expect(response.status).toBe(200);
  };

  const project = async () => {
    const folder = tempRepo();
    await addProject(folder);

    return folder;
  };

  const start = (
    projectPath: string,
    codingAgent: Record<string, string>,
    extra: Record<string, string> = {}
  ) =>
    call("/v1/code/sessions", "POST", { codingAgent, projectPath, ...extra });

  const startOpencode = async (projectPath: string, modelId = "fake-smart") => {
    const response = await start(projectPath, { agent: "opencode", modelId });

    expect(response.status).toBe(201);

    return createdSession.parse(await response.json()).sessionId;
  };

  const send = async (sessionId: string, message: string) => {
    const response = await call(`/v1/sessions/${sessionId}/messages`, "POST", {
      message,
    });

    const body = z
      .object({ error: z.string().optional(), reply: z.string().optional() })
      .parse(await response.json());

    return { body, status: response.status };
  };

  const messages = async (sessionId: string) => {
    const response = await call(`/v1/sessions/${sessionId}/messages`);

    const body = z
      .object({
        codingAgent: z.unknown(),
        codingAgentContextReset: z.boolean().optional(),
        messages: z.array(z.unknown()),
      })
      .parse(await response.json());

    return { body, status: response.status };
  };

  const sessionCount = async () =>
    (await databaseAdapter.listSessions()).length;

  return {
    ...scenario,
    addOpencode,
    messages,
    project,
    send,
    sessionCount,
    start,
    startOpencode,
  };
}
