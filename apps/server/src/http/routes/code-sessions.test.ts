import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type {
  ChatMessage,
  CodeSessionChangesResponse,
  CodeSessionTurnFilesResponse,
  ListSessionsResponse,
} from "@nakama/core";
import { CodeTurnChanges } from "../../services/code-git";
import { setupTestConfigDir } from "../../test-config-dir";
import { loginUserSession, seedOrgAdmin } from "../test-session-helpers";
import {
  BASE,
  CODE_TOOLS,
  createScenario,
  ORG_ID,
  PASSWORD,
  restore,
  tempFolder,
  tempRepo,
  useCodeModeTestEnv,
} from "./code-session-test-helpers";

// Each test starts many Git processes, which are slow on Windows.
setDefaultTimeout(20_000);

setupTestConfigDir("nakama-code-sessions-test-");

useCodeModeTestEnv();

const store = (id: string, payload: ChatMessage, seq: number) => ({
  createdAt: new Date().toISOString(),
  id: `msg_${id}_${seq}`,
  payload,
  seq,
  sessionId: id,
});

async function pullRequestLinks(
  call: Awaited<ReturnType<typeof createScenario>>["call"],
  folder: string
) {
  const response = await call(
    `/v1/code/sessions?projectPath=${encodeURIComponent(folder)}`
  );

  // SAFETY: the route returns ListSessionsResponse.
  const { sessions } = (await response.json()) as ListSessionsResponse;

  return Object.fromEntries(
    sessions.map((session) => [session.id, session.pullRequestUrl])
  );
}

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

  test("a new code chat keeps the picked thinking effort", async () => {
    const { addProject, call, databaseAdapter } = await createScenario();
    const folder = tempRepo();
    await addProject(folder);

    const created = await call("/v1/code/sessions", "POST", {
      projectPath: folder,
      thinkingEffort: "high",
    });

    expect(created.status).toBe(201);

    // SAFETY: the route returns CreateCodeSessionResponse.
    const { sessionId } = (await created.json()) as { sessionId: string };

    expect((await databaseAdapter.getSession(sessionId))?.thinkingEffort).toBe(
      "high"
    );

    const withAgent = await call("/v1/code/sessions", "POST", {
      codingAgent: { agent: "codex", modelId: "gpt-5.2" },
      projectPath: folder,
      thinkingEffort: "high",
    });

    expect(withAgent.status).toBe(400);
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

  test("search keeps the project's code chats whose messages match", async () => {
    const { addProject, call, createCodeSession } = await createScenario();
    const first = tempRepo();
    const second = tempRepo();
    await addProject(first);
    await addProject(second);
    const match = await createCodeSession(first);
    const noMatch = await createCodeSession(first);
    const otherProject = await createCodeSession(second);

    for (const [id, message] of [
      [match, "fix the flaky deploy"],
      [noMatch, "hello"],
      [otherProject, "fix the flaky deploy"],
    ]) {
      await call(`/v1/sessions/${id}/messages`, "POST", { message });
    }

    const search = (query: string) =>
      call(
        `/v1/code/sessions?${new URLSearchParams({ projectPath: first, q: query })}`
      );

    const response = await search("FLAKY");

    // SAFETY: the route returns ListSessionsResponse.
    const body = (await response.json()) as { sessions: { id: string }[] };

    expect(response.status).toBe(200);
    expect(body.sessions.map((session) => session.id)).toEqual([match]);
    expect((await search("x".repeat(201))).status).toBe(400);
  });

  test("the list names what each code chat runs on, without its settings or keys", async () => {
    const { addProject, agent, call, databaseAdapter } = await createScenario();
    const folder = tempRepo();
    await addProject(folder);

    const createdAt = new Date().toISOString();

    const provider = (id: string, label: string, type: string) => ({
      apiKey: "secret-key",
      createdAt,
      id,
      label,
      type,
    });

    Object.assign(agent, {
      userConfig: {
        defaultProviderId: "default",
        providers: [
          provider("default", "My ChatGPT", "chatgpt"),
          provider("other", "My Groq", "groq"),
        ],
      },
    });

    const owner = await databaseAdapter.getProfile("profile_owner");

    if (!owner) {
      throw new Error("The owner profile is missing.");
    }

    await databaseAdapter.upsertProfile({ ...owner, model: null });

    const add = async (
      id: string,
      options: { agent?: "codex"; channel?: string; model?: string } = {}
    ) => {
      const channel = options.channel ?? "code";

      await databaseAdapter.upsertSession({
        agentQuestionnaire: null,
        agentTodos: [],
        channel,
        codingAgent: options.agent
          ? { agent: options.agent, settings: { model: "secret-model" } }
          : null,
        codingWorkspaceRoot: channel === "code" ? folder : null,
        createdAt,
        id,
        model: options.model ?? null,
        profileId: "profile_owner",
        title: null,
        userId: "user_owner",
      });
      await databaseAdapter.appendMessagesForSession(id, [
        {
          createdAt,
          id: `msg_${id}`,
          payload: { content: "hi", role: "user" },
          seq: 0,
          sessionId: id,
        },
      ]);
    };

    await add("agent", { agent: "codex" });
    await add("default_model");
    await add("own_model", { model: "other::llama" });
    await add("removed_provider", { model: "gone::model" });
    await add("web", { channel: "web", model: "other::llama" });

    const list = async (route: string) => {
      const response = await call(route);
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toContain("secret-");

      // SAFETY: both routes return ListSessionsResponse.
      const { sessions } = JSON.parse(text) as ListSessionsResponse;

      return Object.fromEntries(
        sessions.map((session) => [
          session.id,
          { codingAgent: session.codingAgent, provider: session.provider },
        ])
      );
    };

    const codeList = `/v1/code/sessions?projectPath=${encodeURIComponent(folder)}`;

    const chatgpt = { label: "My ChatGPT", type: "chatgpt" as const };

    expect(await list(codeList)).toEqual({
      agent: { codingAgent: "codex", provider: null },
      default_model: { codingAgent: null, provider: chatgpt },
      own_model: {
        codingAgent: null,
        provider: { label: "My Groq", type: "groq" as const },
      },
      removed_provider: { codingAgent: null, provider: null },
    });

    await databaseAdapter.upsertProfile({ ...owner, model: "gone::model" });
    expect((await list(codeList)).default_model?.provider).toEqual(chatgpt);

    expect(
      await list("/v1/sessions?profileId=profile_owner&channel=web")
    ).toEqual({
      web: { codingAgent: null, provider: null },
    });
  });

  test("keeps the link of a pull request the chat made, also after compaction", async () => {
    const { addProject, call, databaseAdapter } = await createScenario();
    const folder = tempRepo();
    await addProject(folder);
    const createdAt = new Date().toISOString();
    const url = "https://github.com/acme/app/pull/12";

    const chats = {
      api: {
        command: "gh api repos/acme/app/pulls --input body.json",
        stdout: JSON.stringify({
          html_url: url,
          body: "Follows https://github.com/acme/app/pull/9",
        }),
      },
      comment: {
        command: "gh api repos/acme/app/pulls/12/comments --input b.json",
        stdout: url,
      },
      created: {
        command: "git push && gh pr create --fill",
        stdout: `Follows https://github.com/acme/app/pull/9\n${url}\n`,
      },
      failed: { command: "gh pr create --fill", stdout: "must be on a branch" },
      viewed: { command: "gh pr view 12", stdout: url },
    };

    for (const [id, { command, stdout }] of Object.entries(chats)) {
      await databaseAdapter.upsertSession({
        agentQuestionnaire: null,
        agentTodos: [],
        channel: "code",
        codingWorkspaceRoot: folder,
        createdAt,
        id,
        model: null,
        profileId: "profile_owner",
        title: null,
        userId: "user_owner",
      });
      await databaseAdapter.appendMessagesForSession(id, [
        store(id, { content: "ship it", role: "user" }, 0),
        store(
          id,
          {
            content: "",
            role: "assistant",
            toolCalls: [{ arguments: { command }, id: "call_1", name: "bash" }],
          },
          1
        ),
        store(
          id,
          {
            content: JSON.stringify({ exitCode: 0, stdout }),
            name: "bash",
            role: "tool",
            toolCallId: "call_1",
          },
          2
        ),
      ]);
    }

    const expected = {
      api: url,
      comment: null,
      created: url,
      failed: null,
      viewed: null,
    };

    expect(await pullRequestLinks(call, folder)).toEqual(expected);

    await databaseAdapter.replaceMessagesForSession("created", [
      store("created", { content: "summary", role: "user" }, 0),
    ]);
    expect(await pullRequestLinks(call, folder)).toEqual(expected);
  });

  test("shows the pull request the first message links until the chat makes one", async () => {
    const { addProject, call, databaseAdapter } = await createScenario();
    const folder = tempRepo();
    await addProject(folder);
    const createdAt = new Date().toISOString();
    const linked = "https://github.com/acme/app/pull/9";
    const made = "https://github.com/acme/app/pull/12";

    const first = {
      later: { content: "hello", role: "user" },
      parts: {
        content: [{ text: `Review ${linked}`, type: "text" }],
        role: "user",
      },
      text: { content: `Fix ${linked}/files, please`, role: "user" },
    } satisfies Record<string, ChatMessage>;

    for (const [id, payload] of Object.entries(first)) {
      await databaseAdapter.upsertSession({
        agentQuestionnaire: null,
        agentTodos: [],
        channel: "code",
        codingWorkspaceRoot: folder,
        createdAt,
        id,
        model: null,
        profileId: "profile_owner",
        title: null,
        userId: "user_owner",
      });
      await databaseAdapter.appendMessagesForSession(id, [
        store(id, payload, 0),
      ]);
    }

    await databaseAdapter.appendMessagesForSession("later", [
      store("later", { content: linked, role: "user" }, 1),
    ]);

    expect(await pullRequestLinks(call, folder)).toEqual({
      later: null,
      parts: linked,
      text: linked,
    });

    // A compaction leaves its summary as the first message.
    await databaseAdapter.replaceMessagesForSession("text", [
      store("text", { content: "summary", role: "assistant" }, 0),
      store("text", { content: "go on", role: "user" }, 1),
    ]);
    await databaseAdapter.appendMessagesForSession("parts", [
      store(
        "parts",
        {
          content: "",
          role: "assistant",
          toolCalls: [
            {
              arguments: { command: "gh pr create --fill" },
              id: "call_1",
              name: "bash",
            },
          ],
        },
        1
      ),
      store(
        "parts",
        {
          content: JSON.stringify({ stdout: made }),
          name: "bash",
          role: "tool",
          toolCallId: "call_1",
        },
        2
      ),
    ]);

    expect(await pullRequestLinks(call, folder)).toEqual({
      later: null,
      parts: made,
      text: linked,
    });
  });

  test("a pull request that a sub-agent made shows on the chat that started it", async () => {
    const { addProject, call, databaseAdapter } = await createScenario();
    const folder = tempRepo();
    await addProject(folder);
    const createdAt = new Date().toISOString();
    const url = "https://github.com/acme/app/pull/12";

    for (const id of ["parent", "child"]) {
      await databaseAdapter.upsertSession({
        agentQuestionnaire: null,
        agentTodos: [],
        channel: "code",
        codingWorkspaceRoot: folder,
        createdAt,
        id,
        model: null,
        parentSessionId: id === "child" ? "parent" : null,
        profileId: "profile_owner",
        title: null,
        userId: "user_owner",
      });
      await databaseAdapter.appendMessagesForSession(id, [
        {
          createdAt,
          id: `msg_${id}`,
          payload: { content: "ship it", role: "user" },
          seq: 0,
          sessionId: id,
        },
      ]);
    }

    const payloads: ChatMessage[] = [
      {
        content: "",
        role: "assistant",
        toolCalls: [
          {
            arguments: { command: "gh pr create --fill" },
            id: "call_1",
            name: "bash",
          },
        ],
      },
      {
        content: JSON.stringify({ stdout: url }),
        name: "bash",
        role: "tool",
        toolCallId: "call_1",
      },
    ];

    await databaseAdapter.appendMessagesForSession(
      "child",
      payloads.map((payload, index) => ({
        createdAt,
        id: `msg_child_${index}`,
        payload,
        seq: index + 1,
        sessionId: "child",
      }))
    );

    const response = await call(
      `/v1/code/sessions?projectPath=${encodeURIComponent(folder)}`
    );

    // SAFETY: the route returns ListSessionsResponse.
    const { sessions } = (await response.json()) as ListSessionsResponse;

    expect(
      sessions.map((session) => [session.id, session.pullRequestUrl])
    ).toEqual([["parent", url]]);
  });

  // The fake `gh` is a shell script, which Windows cannot run.
  test.skipIf(process.platform === "win32")(
    "reads the state of every chat's pull request in one GitHub request",
    async () => {
      const { addProject, call, databaseAdapter } = await createScenario();
      const folder = tempRepo();
      const binDir = tempFolder();
      const log = path.join(binDir, "calls");
      await addProject(folder);
      const createdAt = new Date().toISOString();

      const url = (number: number) =>
        `https://github.com/acme/app${number}/pull/${number}`;

      for (const number of [1, 2, 3, 4, 5]) {
        const id = `chat_${number}`;

        await databaseAdapter.upsertSession({
          agentQuestionnaire: null,
          agentTodos: [],
          channel: "code",
          codingWorkspaceRoot: folder,
          createdAt,
          id,
          model: null,
          profileId: "profile_owner",
          title: null,
          userId: "user_owner",
        });

        const payloads: ChatMessage[] = [
          {
            content: "",
            role: "assistant",
            toolCalls: [
              {
                arguments: { command: "gh pr create --fill" },
                id: "call_1",
                name: "bash",
              },
            ],
          },
          {
            content: JSON.stringify({ stdout: url(number) }),
            name: "bash",
            role: "tool",
            toolCallId: "call_1",
          },
        ];

        await databaseAdapter.appendMessagesForSession(
          id,
          payloads.map((payload, seq) => ({
            createdAt,
            id: `msg_${id}_${seq}`,
            payload,
            seq,
            sessionId: id,
          }))
        );
      }

      // Answers each link by its number. It fails like `gh` does when GitHub
      // refuses one link and still sends the others.
      writeFileSync(
        path.join(binDir, "gh"),
        `#!/bin/sh
echo call >> '${log}'
row() { printf '"%s":{"state":"%s","commits":{"nodes":[{"commit":{"statusCheckRollup":%s}}]}},' "$1" "$2" "$3"; }
printf '{"data":{'
for arg in "$@"; do
  key="p$(printf '%s' "$arg" | sed -n 's/^u\\([0-9]*\\)=.*/\\1/p')"
  case "$arg" in
    u*/pull/1) row "$key" OPEN '{"state":"SUCCESS"}' ;;
    u*/pull/2) row "$key" OPEN '{"state":"FAILURE"}' ;;
    u*/pull/3) row "$key" MERGED '{"state":"FAILURE"}' ;;
    u*/pull/4) row "$key" CLOSED null ;;
  esac
done
printf '"none":null}}'
exit 1
`,
        { mode: 0o755 }
      );

      const saved = {
        fixPath: process.env.NAKAMA_DISABLE_FIX_PATH,
        path: process.env.PATH,
      };

      process.env.NAKAMA_DISABLE_FIX_PATH = "1";
      process.env.PATH = `${binDir}${path.delimiter}${saved.path}`;

      try {
        const response = await call(
          `/v1/code/session-pull-requests?projectPath=${encodeURIComponent(folder)}`
        );

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
          states: {
            [url(1)]: "open",
            [url(2)]: "failing",
            [url(3)]: "merged",
            [url(4)]: "closed",
          },
        });
        expect(readFileSync(log, "utf8")).toBe("call\n");
      } finally {
        restore("NAKAMA_DISABLE_FIX_PATH", saved.fixPath);
        restore("PATH", saved.path);
      }
    }
  );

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

  test("leaves out a folder that is empty or holds only ignored files", async () => {
    const { addProject, call, createCodeSession } = await createScenario();
    const folder = tempRepo();
    writeFileSync(path.join(folder, ".git", "info", "exclude"), "ignored\n");
    mkdirSync(path.join(folder, "empty"));
    mkdirSync(path.join(folder, "leftover", "ignored"), { recursive: true });
    writeFileSync(path.join(folder, "leftover", "ignored", "a.txt"), "a\n");
    await addProject(folder);
    const sessionId = await createCodeSession(folder);

    const readPaths = async () => {
      const response = await call(`/v1/code/sessions/${sessionId}/changes`);
      expect(response.status).toBe(200);
      // SAFETY: the route returns CodeSessionChangesResponse.
      const body = (await response.json()) as CodeSessionChangesResponse;

      return body.files.map((file) => file.path);
    };

    expect(await readPaths()).toEqual([]);

    writeFileSync(path.join(folder, "leftover", "new.txt"), "new\n");
    expect(await readPaths()).toEqual(["leftover/"]);
  });

  describe("the last turn's changes", () => {
    const readTurn = async (
      call: Awaited<ReturnType<typeof createScenario>>["call"],
      sessionId: string
    ) => {
      const response = await call(`/v1/code/sessions/${sessionId}/changes`);

      // SAFETY: the route returns CodeSessionChangesResponse.
      return ((await response.json()) as CodeSessionChangesResponse).turn;
    };

    const readTurnFiles = async (
      call: Awaited<ReturnType<typeof createScenario>>["call"],
      sessionId: string
    ) => {
      const response = await call(
        `/v1/code/sessions/${sessionId}/changes/turn`
      );

      // SAFETY: the route returns CodeSessionTurnFilesResponse.
      return ((await response.json()) as CodeSessionTurnFilesResponse).files;
    };

    test("leave out edits made before the turn, and the repository is not written", async () => {
      const { addProject, call, callToolNext, createCodeSession } =
        await createScenario();

      const folder = tempRepo();
      await addProject(folder);
      const sessionId = await createCodeSession(folder);
      writeFileSync(path.join(folder, "f.txt"), "mine\n");
      writeFileSync(path.join(folder, "mine.txt"), "mine\n");

      const objects = () =>
        readdirSync(path.join(folder, ".git", "objects"), {
          recursive: true,
        }).length;

      const before = {
        index: readFileSync(path.join(folder, ".git", "index")),
        objects: objects(),
      };

      expect(await readTurn(call, sessionId)).toBeNull();

      callToolNext({
        arguments: { content: "a\nb\n", path: "agent.txt" },
        id: "call-1",
        name: "write_file",
      });
      await call(`/v1/sessions/${sessionId}/messages`, "POST", {
        message: "write agent.txt",
      });

      expect(await readTurn(call, sessionId)).toEqual({
        added: 2,
        files: 1,
        removed: 0,
      });
      expect(objects()).toBe(before.objects);
      expect(
        readFileSync(path.join(folder, ".git", "index")).equals(before.index)
      ).toBe(true);

      await call(`/v1/sessions/${sessionId}/messages`, "POST", {
        message: "only a question",
      });

      expect(await readTurn(call, sessionId)).toEqual({
        added: 0,
        files: 0,
        removed: 0,
      });
    });

    test("stay when the agent commits them", async () => {
      const { addProject, call, callToolNext, createCodeSession } =
        await createScenario();

      const folder = tempRepo();
      await addProject(folder);
      const sessionId = await createCodeSession(folder);

      callToolNext({
        arguments: {
          command:
            "echo c >> f.txt && git -c user.email=t@t -c user.name=t commit -qam work",
        },
        id: "call-1",
        name: "bash",
      });
      await call(`/v1/sessions/${sessionId}/messages`, "POST", {
        message: "commit",
      });

      expect(
        execFileSync("git", ["status", "--porcelain"], { cwd: folder }).length
      ).toBe(0);
      expect(await readTurn(call, sessionId)).toEqual({
        added: 1,
        files: 1,
        removed: 0,
      });
    });

    test("count edits inside a nested repository, and skip one with no commit", async () => {
      const { addProject, call, callToolNext, createCodeSession } =
        await createScenario();

      const folder = tempRepo();
      const commit = ["-c", "user.email=t@t", "-c", "user.name=t", "commit"];

      for (const name of ["clean", "dirty", "empty"]) {
        const cwd = path.join(folder, name);
        mkdirSync(cwd);
        execFileSync("git", ["init", "-q"], { cwd });

        if (name !== "empty") {
          writeFileSync(path.join(cwd, "x.txt"), "1\n");
          execFileSync("git", ["add", "."], { cwd });
          execFileSync("git", [...commit, "-qm", "x"], { cwd });
        }
      }

      writeFileSync(path.join(folder, "dirty", "x.txt"), "mine\nmine\n");
      await addProject(folder);
      const sessionId = await createCodeSession(folder);

      callToolNext({
        arguments: {
          command:
            "echo 2 >> clean/x.txt && echo 2 >> dirty/x.txt && echo c >> f.txt",
        },
        id: "call-1",
        name: "bash",
      });
      await call(`/v1/sessions/${sessionId}/messages`, "POST", {
        message: "edit",
      });

      expect(await readTurn(call, sessionId)).toEqual({
        added: 3,
        files: 3,
        removed: 0,
      });

      const files = await readTurnFiles(call, sessionId);
      expect(files?.map((file) => file.path).sort()).toEqual([
        "clean/x.txt",
        "dirty/x.txt",
        "f.txt",
      ]);
      expect(files?.find((file) => file.path === "f.txt")?.diff).toContain(
        "+c"
      );
      expect(
        files?.find((file) => file.path === "dirty/x.txt")?.diff
      ).toContain("+2");

      await call(`/v1/sessions/${sessionId}/messages`, "POST", {
        message: "only a question",
      });

      expect((await readTurn(call, sessionId))?.files).toBe(0);
      expect(await readTurnFiles(call, sessionId)).toBeNull();
    });

    test("each file keeps its own diff, whatever its kind", async () => {
      const { addProject, call, callToolNext, createCodeSession } =
        await createScenario();

      const folder = tempRepo();
      writeFileSync(path.join(folder, "link"), "text\n");
      execFileSync("git", ["config", "color.ui", "always"], { cwd: folder });
      execFileSync("git", ["add", "."], { cwd: folder });
      await addProject(folder);
      const sessionId = await createCodeSession(folder);

      callToolNext({
        arguments: {
          command:
            "printf 'a\\000b' > 'a b.bin'; echo 'diff --git a/x b/x' > f.txt; rm link; ln -s f.txt link; touch zero",
        },
        id: "call-1",
        name: "bash",
      });
      await call(`/v1/sessions/${sessionId}/messages`, "POST", {
        message: "edit",
      });

      const files = await readTurnFiles(call, sessionId);

      // Without symlinks, as on Windows, `ln -s` makes a copy of the file.
      const linkDiff = lstatSync(path.join(folder, "link")).isSymbolicLink()
        ? "+f.txt"
        : "+diff --git a/x b/x";

      expect(files).toEqual([
        {
          added: null,
          diff: expect.stringContaining("Binary files"),
          path: "a b.bin",
          removed: null,
        },
        {
          added: 1,
          diff: expect.stringContaining("+diff --git a/x b/x"),
          path: "f.txt",
          removed: 2,
        },
        {
          added: 1,
          diff: expect.stringContaining(linkDiff),
          path: "link",
          removed: 1,
        },
        {
          added: 0,
          diff: expect.stringContaining("new file"),
          path: "zero",
          removed: 0,
        },
      ]);
    });

    test("a turn with too much text keeps its list of files", async () => {
      const { addProject, call, callToolNext, createCodeSession } =
        await createScenario();

      const folder = tempRepo();
      await addProject(folder);
      const sessionId = await createCodeSession(folder);

      callToolNext({
        arguments: { command: "yes 0123456789 | head -n 120000 > big.txt" },
        id: "call-1",
        name: "bash",
      });
      await call(`/v1/sessions/${sessionId}/messages`, "POST", {
        message: "write",
      });

      expect(await readTurnFiles(call, sessionId)).toEqual([
        { added: 120_000, diff: null, path: "big.txt", removed: 0 },
      ]);
    });

    test("one large file does not hide the diffs of the others", async () => {
      const { addProject, call, callToolNext, createCodeSession } =
        await createScenario();

      const folder = tempRepo();
      await addProject(folder);
      const sessionId = await createCodeSession(folder);

      callToolNext({
        arguments: {
          command:
            "yes 0123456789 | head -n 120000 > a.lock; for i in 1 2 3 4 5; do echo $i > z$i.txt; done",
        },
        id: "call-1",
        name: "bash",
      });
      await call(`/v1/sessions/${sessionId}/messages`, "POST", {
        message: "write",
      });

      const files = await readTurnFiles(call, sessionId);

      expect(files?.map((file) => [file.path, file.added])).toEqual([
        ["a.lock", 120_000],
        ...[1, 2, 3, 4, 5].map((i) => [`z${i}.txt`, 1]),
      ]);
      expect(files?.[0]?.diff).toBeNull();

      for (const i of [1, 2, 3, 4, 5]) {
        expect(files?.[i]?.diff).toContain(`b/z${i}.txt`);
        expect(files?.[i]?.diff).toContain(`\n+${i}\n`);
      }
    });

    test("count the files of a commit made in a nested repository", async () => {
      const { addProject, call, callToolNext, createCodeSession } =
        await createScenario();

      const folder = tempRepo();

      const commit =
        "git add . && git -c user.name=t -c user.email=t@example.com commit -qm x";

      const shell = (command: string) =>
        execFileSync("bash", ["-c", command], { cwd: folder, stdio: "pipe" });

      shell(
        `git init -q lib && cd lib && echo a > a && echo b > b && ${commit}`
      );
      shell(commit);
      await addProject(folder);
      const sessionId = await createCodeSession(folder);

      callToolNext({
        arguments: {
          command: `cd lib && echo x >> a && echo x >> b && echo c > c && ${commit}`,
        },
        id: "call-1",
        name: "bash",
      });
      await call(`/v1/sessions/${sessionId}/messages`, "POST", {
        message: "commit",
      });

      expect(await readTurn(call, sessionId)).toEqual({
        added: 3,
        files: 3,
        removed: 0,
      });
      expect(
        (await readTurnFiles(call, sessionId))?.map((file) => file.path)
      ).toEqual(["lib/a", "lib/b", "lib/c"]);
    });

    test("count new files outside a sparse checkout", async () => {
      const { addProject, call, callToolNext, createCodeSession } =
        await createScenario();

      const folder = tempRepo();

      const shell = (command: string) =>
        execFileSync("bash", ["-c", command], { cwd: folder, stdio: "pipe" });

      shell(
        "mkdir in out && echo 1 > in/x && echo 1 > out/x && git add . && git -c user.name=t -c user.email=t@example.com commit -qm x && git sparse-checkout set in"
      );
      await addProject(folder);
      const sessionId = await createCodeSession(folder);

      callToolNext({
        arguments: { command: "mkdir -p out && echo n > out/new" },
        id: "call-1",
        name: "bash",
      });
      await call(`/v1/sessions/${sessionId}/messages`, "POST", {
        message: "write",
      });

      // `out/x` is not on disk, and that is not a change.
      expect(
        (await readTurnFiles(call, sessionId))?.map((file) => file.path)
      ).toEqual(["out/new"]);
    });

    test("are stored with the chat", async () => {
      const {
        addProject,
        call,
        callToolNext,
        createCodeSession,
        databaseAdapter,
      } = await createScenario();

      const folder = tempRepo();
      await addProject(folder);
      const sessionId = await createCodeSession(folder);

      callToolNext({
        arguments: { content: "a\n", path: "agent.txt" },
        id: "call-1",
        name: "write_file",
      });
      await call(`/v1/sessions/${sessionId}/messages`, "POST", {
        message: "write",
      });

      expect(
        (await databaseAdapter.getSession(sessionId))?.turnChanges
      ).toEqual({ added: 1, files: 1, removed: 0 });
    });

    test.skipIf(process.platform === "win32")(
      "a folder that is too slow delays only one turn",
      async () => {
        const folder = tempRepo();
        const binDir = tempFolder();
        const log = path.join(binDir, "calls");

        writeFileSync(
          path.join(binDir, "git"),
          `#!/bin/sh\necho call >> '${log}'\ncase " $* " in *" add "*) exec sleep 10 ;; esac\nexec '${Bun.which("git")}' "$@"\n`,
          { mode: 0o755 }
        );

        const saved = {
          fixPath: process.env.NAKAMA_DISABLE_FIX_PATH,
          path: process.env.PATH,
        };

        process.env.NAKAMA_DISABLE_FIX_PATH = "1";
        process.env.PATH = `${binDir}${path.delimiter}${saved.path}`;

        try {
          const turns = new CodeTurnChanges(async () => undefined);
          await (
            await turns.start("s", folder)
          )();
          const calls = readFileSync(log, "utf8");
          expect(calls).not.toBe("");

          await (
            await turns.start("s", folder)
          )();
          expect(readFileSync(log, "utf8")).toBe(calls);
        } finally {
          restore("NAKAMA_DISABLE_FIX_PATH", saved.fixPath);
          restore("PATH", saved.path);
        }
      }
    );

    test("a folder without Git still gets a reply", async () => {
      const { addProject, call, createCodeSession } = await createScenario();
      const folder = tempFolder();
      await addProject(folder);
      const sessionId = await createCodeSession(folder);

      const response = await call(
        `/v1/sessions/${sessionId}/messages`,
        "POST",
        { message: "hello" }
      );

      expect(response.status).toBe(200);
    });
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
  test("plan mode writes the plan and changes no file", async () => {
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

    const refused = await call(`/v1/sessions/${sessionId}/messages`, "POST", {
      message: "write hello.txt",
      planMode: true,
    });

    expect(refused.status).toBe(200);
    expect(existsSync(path.join(folder, "hello.txt"))).toBe(false);

    callToolNext({
      arguments: { content: "no\n", path: "hello.txt" },
      id: "call-stored-mode",
      name: "write_file",
    });

    const stillPlanning = await call(
      `/v1/sessions/${sessionId}/messages`,
      "POST",
      {
        message: "write hello.txt",
        planMode: false,
      }
    );

    expect(stillPlanning.status).toBe(200);
    expect(existsSync(path.join(folder, "hello.txt"))).toBe(false);

    callToolNext({
      arguments: { plan: "# Goal\n\n1. Add hello.txt" },
      id: "call-2",
      name: "write_plan",
    });

    await call(`/v1/sessions/${sessionId}/messages`, "POST", {
      message: "plan it",
      planMode: true,
    });

    const read = async () =>
      // SAFETY: the route returns SessionMessagesResponse.
      (await (await call(`/v1/sessions/${sessionId}/messages`)).json()) as {
        plan: string | null;
        planReview: { ready: boolean; revision: number; mode: string };
      };

    const first = await read();
    expect(first.plan).toBe("# Goal\n\n1. Add hello.txt");
    expect(first.planReview).toMatchObject({ mode: "plan", ready: true });

    const saved = await call(`/v1/sessions/${sessionId}/plan`, "PUT", {
      plan: "1. Add hello.txt\n2. Test it",
      revision: first.planReview.revision,
    });

    expect(saved.status).toBe(204);
    const edited = await read();
    expect(edited.plan).toBe("1. Add hello.txt\n2. Test it");
    expect(edited.planReview.revision).toBeGreaterThan(
      first.planReview.revision
    );

    const stale = await call(`/v1/sessions/${sessionId}/messages`, "POST", {
      approvePlanRevision: first.planReview.revision,
      message: "",
    });

    expect(stale.status).toBe(409);
    expect(existsSync(path.join(folder, "hello.txt"))).toBe(false);

    callToolNext({
      arguments: { content: "hi\n", path: "hello.txt" },
      id: "build-1",
      name: "write_file",
    });

    const approved = await call(`/v1/sessions/${sessionId}/messages`, "POST", {
      approvePlanRevision: edited.planReview.revision,
      message: "",
    });

    expect(approved.status).toBe(200);
    expect(readFileSync(path.join(folder, "hello.txt"), "utf8")).toBe("hi\n");
    expect((await read()).planReview.mode).toBe("build");

    const duplicate = await call(`/v1/sessions/${sessionId}/messages`, "POST", {
      approvePlanRevision: edited.planReview.revision,
      message: "",
    });

    expect(duplicate.status).toBe(409);
  });

  test("a skipped blocking question prevents plan approval", async () => {
    const { addProject, call, callToolNext, createCodeSession } =
      await createScenario();

    const folder = tempRepo();
    await addProject(folder);
    const sessionId = await createCodeSession(folder);
    const route = `/v1/sessions/${sessionId}/messages`;

    callToolNext({
      arguments: {
        title: "Requirements",
        questions: [
          {
            allowCustomAnswer: true,
            blocking: true,
            choices: ["Stop (Recommended)", "Retry"],
            prompt: "What happens at the limit?",
          },
        ],
      },
      id: "question",
      name: "ask_user_question",
    });
    expect(
      (
        await call(route, "POST", {
          message: "Plan a retry limit",
          planMode: true,
        })
      ).status
    ).toBe(200);

    const read = async () =>
      // SAFETY: the session messages route returns SessionMessagesResponse.
      (await (
        await call(route)
      ).json()) as import("@nakama/core").SessionMessagesResponse;

    const question = (await read()).questionnaire;
    expect(question?.questions[0]?.blocking).toBe(true);

    const reply = {
      id: question!.id,
      answers: [{ questionId: question!.questions[0]!.id, answer: "" }],
    };

    callToolNext({
      arguments: { plan: "# Retry limit\n\n1. Add the retry limit" },
      id: "draft",
      name: "write_plan",
    });
    expect(
      (
        await call(route, "POST", {
          message: "Skip",
          planQuestionnaireReply: reply,
        })
      ).status
    ).toBe(200);
    const skipped = await read();
    expect(skipped.questionnaire?.id).toBe(question?.id);
    expect(skipped.planReview?.ready).toBe(false);
    expect(
      (
        await call(route, "POST", {
          approvePlanRevision: skipped.planReview?.revision,
          message: "",
        })
      ).status
    ).toBe(409);

    callToolNext({
      arguments: { plan: "# Retry limit\n\n1. Stop at the limit" },
      id: "revised",
      name: "write_plan",
    });
    expect(
      (
        await call(route, "POST", {
          message: "Stop",
          planQuestionnaireReply: {
            id: reply.id,
            answers: [{ ...reply.answers[0], answer: "Stop" }],
          },
        })
      ).status
    ).toBe(200);
    const answered = await read();
    expect(answered.questionnaire).toBeNull();
    expect(answered.planReview?.ready).toBe(true);
    expect(answered.planReview?.revision).toBeGreaterThan(
      skipped.planReview?.revision ?? 0
    );
  });

  test("a web chat has no plan mode and no plan", async () => {
    const { call } = await createScenario();

    const created = await call("/v1/sessions", "POST", {
      channel: "web",
      profileId: "profile_owner",
    });

    // SAFETY: the route returns CreateSessionResponse.
    const { sessionId } = (await created.json()) as { sessionId: string };

    const sent = await call(`/v1/sessions/${sessionId}/messages`, "POST", {
      message: "plan it",
      planMode: true,
    });

    expect(sent.status).toBe(400);

    const saved = await call(`/v1/sessions/${sessionId}/plan`, "PUT", {
      plan: "1. Step",
    });

    expect(saved.status).toBe(404);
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
