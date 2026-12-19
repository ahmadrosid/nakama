import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { rm } from "node:fs/promises";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
import { isSecretEnvKey, isToolHiddenEnvKey } from "@nakama/core";

export interface AcpAgentLaunch {
  args: string[];
  command: string;
  cwd: string;
  /** Extra variables for the agent process. Merged over the server environment. */
  env?: NodeJS.ProcessEnv;
  /** Run through the system shell, for Windows `.cmd` / `.bat` shims. */
  shell?: boolean;
}

export interface AcpAgentProcess {
  connection: acp.ClientContext;
  /** Resolves when the agent process exits, for any reason. */
  exited: Promise<void>;
  /** Asks the agent to stop, then forces it after STOP_TIMEOUT_MS. */
  kill(): Promise<boolean>;
}

const STDERR_TAIL_CHARS = 2000;

/** How long a failed agent gets to stop before SIGKILL, and SIGKILL to land. */
const STOP_TIMEOUT_MS = 2000;

/** How long a new agent gets to answer `initialize`. */
const INITIALIZE_TIMEOUT_MS = 60_000;

// Nakama's own credentials are cut, as for bash. The agent logs in with its
// vendor's key (ANTHROPIC_API_KEY, OPENAI_API_KEY), so those stay: outside
// NAKAMA_, isSecretEnvKey holds only key-shaped names.
export function agentEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !(
          isToolHiddenEnvKey(key) &&
          (key.startsWith("NAKAMA_") || !isSecretEnvKey(key))
        )
    )
  );
}

/**
 * Starts an ACP agent as a child process that speaks JSON-RPC over stdio, then
 * runs `initialize`. Nakama never gives the agent file or terminal access:
 * the agent works in its own cwd, and Nakama tools arrive over MCP. An abort
 * before `initialize` answers stops the agent and rejects.
 */
export async function startAcpAgentProcess(
  launch: AcpAgentLaunch,
  app: acp.ClientApp,
  signal?: AbortSignal
): Promise<AcpAgentProcess> {
  const child: ChildProcessWithoutNullStreams = spawn(
    launch.command,
    launch.args,
    {
      cwd: launch.cwd,
      detached: process.platform !== "win32",
      env: { ...agentEnv(), ...launch.env },
      shell: launch.shell ?? false,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    }
  );

  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => {
      // The CLI may exit before a command it started.
      if (process.platform !== "win32") {
        killAgent(child, "SIGKILL");
      }

      resolve();
    });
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
  let onAbort: (() => void) | undefined;

  try {
    // An agent that never answers, such as one waiting on a login prompt,
    // must not hold the chat and the calls queued behind it forever.
    await Promise.race([
      connection.request(acp.methods.agent.initialize, {
        clientCapabilities: {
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
      new Promise<never>((_, reject) => {
        onAbort = () => reject(new Error("The agent was stopped."));

        if (signal?.aborted) {
          onAbort();
        }

        signal?.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
  } catch (error) {
    killAgent(child);

    if (!(await settlesWithin(closed, STOP_TIMEOUT_MS))) {
      killAgent(child, "SIGKILL");
      await settlesWithin(closed, STOP_TIMEOUT_MS);
    }

    throw new Error(
      `${[launch.command, ...launch.args].join(" ")} did not start an ACP agent. ${Bun.stripANSI(stderrTail).trim() || String(error)}`,
      { cause: error }
    );
  } finally {
    clearTimeout(initializeTimer);

    if (onAbort) {
      signal?.removeEventListener("abort", onAbort);
    }
  }

  // The tail is only for start errors. Keep draining stderr, stop keeping it.
  child.stderr.off("data", keepStderrTail);
  child.stderr.resume();

  let stopping: Promise<boolean> | undefined;

  const stop = async () => {
    killAgent(child);

    if (await settlesWithin(exited, STOP_TIMEOUT_MS)) {
      return true;
    }

    killAgent(child, "SIGKILL");

    return settlesWithin(exited, STOP_TIMEOUT_MS);
  };

  return {
    connection,
    exited,
    kill: () => (stopping ??= stop()),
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
 * Removes the private folder of a stopped agent. Windows can hold the folder
 * for a moment after the process stops, so a busy folder is tried again. Bun
 * 1.4 does not apply rm's maxRetries. A folder that stays is logged and never
 * thrown: the caller already has its result or its error.
 */
export async function removeAgentFolder(folder: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await rm(folder, { force: true, recursive: true });

      return;
    } catch (error) {
      // SAFETY: file-system errors carry Node's errno code.
      const { code, message } = error as NodeJS.ErrnoException;

      if (
        attempt > 5 ||
        !["EBUSY", "EPERM", "ENOTEMPTY"].includes(code ?? "")
      ) {
        console.warn("[acp] could not remove the agent folder", {
          error: message,
          folder,
        });

        return;
      }

      await Bun.sleep(100 * attempt);
    }
  }
}

/**
 * On Windows the child can be `cmd.exe` (a `.cmd` shim) or a launcher, and
 * `kill()` stops only that process. taskkill /T stops the whole tree.
 */
function killAgent(
  child: ChildProcessWithoutNullStreams,
  signal: "SIGTERM" | "SIGKILL" = "SIGTERM"
): void {
  if (!child.pid || child.pid <= 1) {
    return;
  }

  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    }).once("error", () => child.kill());

    return;
  }

  // A detached POSIX child leads its own process group.
  try {
    process.kill(-child.pid, signal);
  } catch {
    // The group may have exited already.
    if (child.exitCode === null && child.signalCode === null) {
      child.kill(signal);
    }
  }
}
