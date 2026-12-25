import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import path from "node:path";
import { z } from "zod";
import { setupTestConfigDir } from "../../test-config-dir";
import {
  createScenario,
  restore,
  tempRepo,
  useCodeModeTestEnv,
} from "./code-session-test-helpers";

setupTestConfigDir("nakama-code-terminals-test-");

useCodeModeTestEnv();

// Longer than one waitFor below, so a slow shell is named in the failure.
setDefaultTimeout(30_000);

/** What one test viewer of a terminal has received. */
type ViewerState = {
  closed: number | null;
  controls: unknown[];
  output: string;
};

describe("code terminals", () => {
  const savedShell = process.env.SHELL;

  // A plain shell, so the user's own profile cannot slow or change the test.
  beforeEach(() => {
    process.env.SHELL = "/bin/sh";
  });

  afterEach(() => {
    restore("SHELL", savedShell);
  });

  async function terminalScenario() {
    const scenario = await createScenario();
    const folder = tempRepo();
    await scenario.addProject(folder);
    const sessionId = await scenario.createCodeSession(folder);

    const server = Bun.serve({
      fetch: (request, bunServer) =>
        scenario.app.fetch(request, { server: bunServer }),
      port: 0,
      websocket: scenario.codeTerminals.socket,
    });

    const createTerminal = async (command?: string) => {
      const response = await scenario.call(
        `/v1/code/sessions/${sessionId}/terminals`,
        "POST",
        command ? { cols: 100, command, rows: 30 } : { cols: 100, rows: 30 }
      );

      expect(response.status).toBe(201);

      // SAFETY: the route returns CodeTerminal.
      return (await response.json()) as {
        cols: number;
        command: string | null;
        id: string;
      };
    };

    /** Collects the output and control messages of one viewer. */
    const connect = (terminalId: string, cursor = 0) => {
      // The browser sends the cookie and Origin itself; Bun takes headers.
      const options: Bun.WebSocketOptions = {
        headers: scenario.session.headers({ Origin: server.url.origin }),
      };

      // The project's DOM WebSocket type lacks Bun's options overload.
      const socket: WebSocket = Reflect.construct(WebSocket, [
        `${server.url.origin.replace("http", "ws")}/v1/code/sessions/${sessionId}/terminals/${terminalId}/connect?cursor=${cursor}`,
        options,
      ]);

      socket.binaryType = "arraybuffer";

      const state: ViewerState = { closed: null, controls: [], output: "" };

      const decoder = new TextDecoder();

      socket.addEventListener("message", (event) => {
        if (event.data instanceof ArrayBuffer) {
          state.output += decoder.decode(event.data, { stream: true });
        } else {
          state.controls.push(JSON.parse(String(event.data)));
        }
      });

      socket.addEventListener("close", (event) => {
        state.closed = event.code;
      });

      const opened = new Promise<void>((resolve, reject) => {
        socket.addEventListener("open", () => resolve());
        socket.addEventListener("error", () => reject(new Error("no socket")));
      });

      return { opened, socket, state };
    };

    return { ...scenario, connect, createTerminal, folder, server, sessionId };
  }

  // The first PowerShell on a cold Windows runner takes more than 5 s to start.
  async function waitFor(
    check: () => boolean | Promise<boolean>,
    label: string
  ) {
    const deadline = Date.now() + 15_000;

    while (!(await check())) {
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for ${label}`);
      }

      await Bun.sleep(20);
    }
  }

  test("runs a shell in the project and replays output after a reconnect", async () => {
    const { connect, createTerminal, folder, server } =
      await terminalScenario();

    try {
      const terminal = await createTerminal();
      expect(terminal.cols).toBe(100);

      const first = connect(terminal.id);
      await first.opened;

      // The shell starts at the first viewer's size.
      first.socket.send(JSON.stringify({ resize: [120, 40] }));
      first.socket.send(
        new TextEncoder().encode("pwd; stty size; echo nakama-$((40+2))\r")
      );
      await waitFor(() => first.state.output.includes("nakama-42"), "echo");
      expect(first.state.output).toContain(path.basename(folder));
      expect(first.state.output).toContain("40 120");
      first.socket.close();

      // From the start: the earlier output comes back.
      const replay = connect(terminal.id);
      await replay.opened;
      await waitFor(() => replay.state.controls.length > 0, "cursor");
      expect(replay.state.output).toContain("nakama-42");

      // From the last cursor: only new output.
      const { cursor } = z
        .object({ cursor: z.number() })
        .parse(replay.state.controls[0]);

      replay.socket.close();

      const resumed = connect(terminal.id, cursor);
      await resumed.opened;
      await waitFor(() => resumed.state.controls.length > 0, "cursor");
      expect(resumed.state.output).not.toContain("nakama-42");
      resumed.socket.close();
    } finally {
      server.stop(true);
    }
  });

  test("runs one command in the project and reports its exit code", async () => {
    const { call, connect, createTerminal, folder, server, sessionId } =
      await terminalScenario();

    try {
      // A command that fails, so its own exit code comes back.
      const command =
        process.platform === "win32"
          ? "pwd; echo nakama-$((40+2)); cmd /c exit 3"
          : "pwd; echo nakama-$((40+2)); sh -c 'exit 3'";

      const terminal = await createTerminal(command);
      expect(terminal.command).toBe(command);

      const viewer = connect(terminal.id);
      await viewer.opened;
      viewer.socket.send(JSON.stringify({ resize: [120, 24] }));

      await waitFor(
        () =>
          viewer.state.controls.some(
            (control) =>
              z.object({ exit: z.literal(3) }).safeParse(control).success
          ),
        "exit"
      );
      expect(viewer.state.output).toContain("nakama-42");
      expect(viewer.state.output).toContain(path.basename(folder));
      viewer.socket.close();

      // The ended command keeps its tab, so its output can still be read.
      const list = await call(`/v1/code/sessions/${sessionId}/terminals`);
      expect(await list.json()).toMatchObject({
        terminals: [{ exitCode: 3, id: terminal.id }],
      });
    } finally {
      server.stop(true);
    }
  });

  /** Ids and exit codes of a chat's terminals. */
  const terminalListSchema = z.object({
    terminals: z.array(
      z.object({ exitCode: z.number().nullable(), id: z.string() })
    ),
  });

  test("a command runs with no viewer, and once ended makes room at the cap", async () => {
    const { call, createTerminal, server, sessionId } =
      await terminalScenario();

    const list = async () =>
      terminalListSchema.parse(
        await (await call(`/v1/code/sessions/${sessionId}/terminals`)).json()
      ).terminals;

    try {
      // No viewer connects: the command still starts and ends.
      const ended = await createTerminal("exit 0");

      const exitCode = async () =>
        (await list()).find((terminal) => terminal.id === ended.id)?.exitCode ??
        null;

      await waitFor(
        async () => (await exitCode()) !== null,
        "the command to end"
      );
      expect(await exitCode()).toBe(0);

      for (let index = 0; index < 8; index += 1) {
        await createTerminal();
      }

      const terminals = await list();
      expect(terminals).toHaveLength(8);
      expect(terminals.map((terminal) => terminal.id)).not.toContain(ended.id);
    } finally {
      server.stop(true);
    }
  });

  test("the cap does not close an ended terminal of another chat", async () => {
    const scenarioParts = await terminalScenario();
    const { call, createTerminal, folder, server, sessionId } = scenarioParts;

    try {
      const otherId = await scenarioParts.createCodeSession(folder);

      const created = await call(
        `/v1/code/sessions/${otherId}/terminals`,
        "POST",
        { command: "exit 0" }
      );

      expect(created.status).toBe(201);

      const ended = z.object({ id: z.string() }).parse(await created.json());

      const otherList = async () =>
        terminalListSchema.parse(
          await (await call(`/v1/code/sessions/${otherId}/terminals`)).json()
        ).terminals;

      await waitFor(
        async () => (await otherList())[0]?.exitCode !== null,
        "the command to end"
      );

      for (let index = 0; index < 7; index += 1) {
        await createTerminal();
      }

      const full = await call(
        `/v1/code/sessions/${sessionId}/terminals`,
        "POST",
        { cols: 80, rows: 24 }
      );

      expect(full.status).not.toBe(201);
      expect((await otherList()).map((terminal) => terminal.id)).toEqual([
        ended.id,
      ]);
    } finally {
      server.stop(true);
    }
  });

  test("refuses a socket from another site", async () => {
    const { createTerminal, server, session, sessionId } =
      await terminalScenario();

    try {
      const terminal = await createTerminal();

      for (const origin of ["https://evil.example", null]) {
        const headers = new Headers(
          session.headers({
            Connection: "Upgrade",
            "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
            "Sec-WebSocket-Version": "13",
            Upgrade: "websocket",
          })
        );

        if (origin) {
          headers.set("Origin", origin);
        }

        const response = await fetch(
          `${server.url.origin}/v1/code/sessions/${sessionId}/terminals/${terminal.id}/connect`,
          { headers }
        );

        expect(response.status).toBe(403);
      }
    } finally {
      server.stop(true);
    }
  });

  test("closing a terminal ends its shell and disconnects viewers", async () => {
    const { call, connect, createTerminal, server, sessionId } =
      await terminalScenario();

    try {
      const terminal = await createTerminal();
      const viewer = connect(terminal.id);
      await viewer.opened;
      viewer.socket.send(JSON.stringify({ resize: [80, 24] }));
      await waitFor(() => viewer.state.output.length > 0, "prompt");

      const closed = await call(
        `/v1/code/sessions/${sessionId}/terminals/${terminal.id}`,
        "DELETE"
      );

      expect(closed.status).toBe(204);
      await waitFor(() => viewer.state.closed !== null, "close");
      expect(viewer.state.closed).toBe(1000);

      const list = await call(`/v1/code/sessions/${sessionId}/terminals`);
      expect(await list.json()).toEqual({ terminals: [] });

      const again = await call(
        `/v1/code/sessions/${sessionId}/terminals/${terminal.id}`,
        "DELETE"
      );

      expect(again.status).toBe(404);
    } finally {
      server.stop(true);
    }
  });

  test("deleting the chat ends its terminals", async () => {
    const { call, codeTerminals, createTerminal, server, sessionId } =
      await terminalScenario();

    try {
      await createTerminal();
      await createTerminal();

      expect(
        (await call(`/v1/sessions/${sessionId}?purge=true`, "DELETE")).status
      ).toBe(204);

      // The chat is gone, so its routes answer 404: ask the service.
      expect(codeTerminals.list(sessionId)).toEqual([]);
    } finally {
      server.stop(true);
    }
  });

  test("caps the number of running shells", async () => {
    const { call, createTerminal, server, sessionId } =
      await terminalScenario();

    try {
      for (let index = 0; index < 8; index += 1) {
        await createTerminal();
      }

      const ninth = await call(
        `/v1/code/sessions/${sessionId}/terminals`,
        "POST",
        {}
      );

      expect(ninth.status).toBe(429);
    } finally {
      server.stop(true);
    }
  });

  test("is not served outside desktop Code mode", async () => {
    const { call, server, sessionId } = await terminalScenario();

    try {
      process.env.NAKAMA_DESKTOP_CODE_MODE = "0";

      const response = await call(
        `/v1/code/sessions/${sessionId}/terminals`,
        "POST",
        {}
      );

      expect(response.status).toBe(404);
    } finally {
      server.stop(true);
    }
  });
});
