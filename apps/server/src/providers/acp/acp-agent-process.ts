import {
  type ChildProcessWithoutNullStreams,
  type SpawnOptionsWithStdioTuple,
  spawn,
} from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
import { isSecretEnvKey, removeDir } from "@nakama/core";
import type { z } from "zod";

export interface AcpAgentLaunch {
  args: string[];
  command: string;
  cwd: string;
  /** Extra variables for the agent process. Merged over the server environment. */
  env?: NodeJS.ProcessEnv;
  /** Run through the system shell, for Windows `.cmd` / `.bat` shims. */
  shell?: boolean;
  /** The client opens URLs that the agent asks for, such as an MCP sign-in page. */
  urlElicitation?: boolean;
}

export interface AcpAgentProcess {
  connection: acp.ClientContext;
  /** Resolves when the agent process exits, for any reason. */
  exited: Promise<void>;
  kill(): void;
}

const STDERR_TAIL_CHARS = 2000;

/** How long a failed agent gets to stop before SIGKILL, and SIGKILL to land. */
const STOP_TIMEOUT_MS = 2000;

/** How long a new agent gets to answer `initialize`. */
const INITIALIZE_TIMEOUT_MS = 60_000;

/** A CLI asked directly is stopped if it has not answered by then. */
const CLI_ANSWER_TIMEOUT_MS = 10_000;

/** Claude's `initialize` answer lists every command and model. */
const CLI_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

// The agent logs in with its own keys (ANTHROPIC_API_KEY, OPENAI_API_KEY), so only
// Nakama's own secrets are cut, not every key-shaped variable.
function agentEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !(key.startsWith("NAKAMA_") && isSecretEnvKey(key))
    )
  );
}

/**
 * Starts an ACP agent as a child process that speaks JSON-RPC over stdio, then
 * runs `initialize`. Nakama never gives the agent file or terminal access:
 * the agent works in its own cwd, and Nakama tools arrive over MCP.
 */
export async function startAcpAgentProcess(
  launch: AcpAgentLaunch,
  app: acp.ClientApp
): Promise<AcpAgentProcess> {
  const child: ChildProcessWithoutNullStreams = spawn(
    launch.command,
    launch.args,
    {
      cwd: launch.cwd,
      env: { ...agentEnv(), ...launch.env },
      shell: launch.shell ?? false,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    }
  );

  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.once("error", () => resolve());
  });

  // "close" comes after the last stdio data, so the stderr tail is complete.
  const closed = new Promise<void>((resolve) => {
    child.once("close", () => resolve());
    child.once("error", () => resolve());
  });

  // Keep the end of stderr, so a start failure says why the agent stopped.
  let stderrTail = "";

  const keepStderrTail = (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString()).slice(-STDERR_TAIL_CHARS);
  };

  child.stderr.on("data", keepStderrTail);

  // SAFETY: Node's byte stream implements the SDK's DOM stream contract; only reader overload declarations differ.
  const stdout = Readable.toWeb(child.stdout) as ReturnType<
    typeof Readable.toWeb
  > &
    ReadableStream<Uint8Array>;

  const stream = acp.ndJsonStream(Writable.toWeb(child.stdin), stdout);

  const connection = app.connect(stream).agent;

  let initializeTimer: ReturnType<typeof setTimeout> | undefined;

  try {
    // An agent that never answers, such as one waiting on a login prompt,
    // must not hold the chat and the calls queued behind it forever.
    await Promise.race([
      connection.request(acp.methods.agent.initialize, {
        clientCapabilities: {
          ...(launch.urlElicitation && { elicitation: { url: {} } }),
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        protocolVersion: acp.PROTOCOL_VERSION,
      }),
      new Promise<never>((_, reject) => {
        initializeTimer = setTimeout(
          () =>
            reject(
              new Error(
                `The agent did not answer in ${INITIALIZE_TIMEOUT_MS / 1000} seconds.`
              )
            ),
          INITIALIZE_TIMEOUT_MS
        );
      }),
    ]);
  } catch (error) {
    killAgent(child);

    if (!(await settlesWithin(closed, STOP_TIMEOUT_MS))) {
      child.kill("SIGKILL");
      await settlesWithin(closed, STOP_TIMEOUT_MS);
    }

    throw new Error(
      `${[launch.command, ...launch.args].join(" ")} did not start an ACP agent. ${Bun.stripANSI(stderrTail).trim() || String(error)}`,
      { cause: error }
    );
  } finally {
    clearTimeout(initializeTimer);
  }

  // The tail is only for start errors. Keep draining stderr, stop keeping it.
  child.stderr.off("data", keepStderrTail);
  child.stderr.resume();

  return {
    connection,
    exited,
    kill: () => {
      killAgent(child);
    },
  };
}

export async function settlesWithin(
  promise: Promise<void>,
  ms: number
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });

  try {
    return await Promise.race([promise.then(() => true), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * On Windows the child can be `cmd.exe` (a `.cmd` shim) or a launcher, and
 * `kill()` stops only that process. taskkill /T stops the whole tree.
 */
function killAgent(child: ChildProcessWithoutNullStreams): void {
  if (process.platform === "win32" && child.pid !== undefined) {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    }).once("error", () => child.kill());

    return;
  }

  child.kill();
}

/**
 * Starts the agent's CLI in a private, empty folder, writes JSON lines to it
 * and collects the answers that `answerId` names, then stops it. Rejects on
 * a deadline, an exit before all answers, or output over the cap.
 */
export async function askAgentCli(
  cli: { args: string[]; command: string; env?: Record<string, string> },
  requests: object[],
  answerId: z.ZodType<string>,
  wanted: string[]
): Promise<Map<string, unknown>> {
  // An agent reads project config (such as hooks) from its folder.
  const cwd = await mkdtemp(path.join(tmpdir(), "nakama-agent-cli-"));

  const options: SpawnOptionsWithStdioTuple<"pipe", "pipe", "ignore"> = {
    cwd,
    env: { ...agentEnv(), ...cli.env },
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  };

  // A Windows `.cmd` / `.bat` shim (an npm-installed CLI) only runs through
  // a shell: one quoted command line, as in resolveAcpAgentLaunch. The args
  // are fixed here, never user input.
  const child =
    process.platform === "win32" && /\.(?:cmd|bat)$/i.test(cli.command)
      ? spawn([`"${cli.command}"`, ...cli.args].join(" "), [], {
          ...options,
          shell: true,
        })
      : spawn(cli.command, cli.args, options);

  const answers = new Map<string, unknown>();

  try {
    return await new Promise((resolve, reject) => {
      let buffered = "";
      let bytes = 0;

      const timer = setTimeout(
        () => reject(new Error("no answer before the deadline")),
        CLI_ANSWER_TIMEOUT_MS
      );

      const finish = (error?: Error) => {
        clearTimeout(timer);

        if (error) {
          reject(error);
        } else {
          resolve(answers);
        }
      };

      child.on("error", finish);
      // "close": after the last output, which "exit" can come before.
      child.on("close", (code) =>
        finish(new Error(`exited with code ${code} before it answered`))
      );
      child.stdin.on("error", finish);

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        bytes += Buffer.byteLength(chunk);

        if (bytes > CLI_MAX_OUTPUT_BYTES) {
          finish(new Error("output over the size cap"));

          return;
        }

        buffered += chunk;
        const lines = buffered.split("\n");
        buffered = lines.pop() ?? "";

        for (const line of lines) {
          let message: unknown;

          try {
            message = JSON.parse(line);
          } catch {
            // Not a protocol line, such as a startup warning.
            continue;
          }

          const id = answerId.safeParse(message).data;

          if (id !== undefined && wanted.includes(id)) {
            answers.set(id, message);
          }
        }

        if (wanted.every((id) => answers.has(id))) {
          finish();
        }
      });

      child.stdin.write(
        requests.map((request) => `${JSON.stringify(request)}\n`).join("")
      );
    });
  } finally {
    // End of input stops the CLI behind a Windows shell, which kill does not reach.
    child.stdin.end();
    child.kill("SIGKILL");

    await removeDir(cwd).catch((error: Error) =>
      console.warn("Could not remove the agent CLI folder", {
        error: error.message,
      })
    );
  }
}
