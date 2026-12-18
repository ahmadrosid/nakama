import { readFile } from "node:fs/promises";

export async function withFastCliProbes<T>(run: () => Promise<T>): Promise<T> {
  const previous = {
    grace: process.env.NAKAMA_CLI_SIGTERM_GRACE_MS,
    timeout: process.env.NAKAMA_CLI_PROBE_TIMEOUT_MS,
  };

  process.env.NAKAMA_CLI_PROBE_TIMEOUT_MS = "1000";
  process.env.NAKAMA_CLI_SIGTERM_GRACE_MS = "100";

  try {
    return await run();
  } finally {
    if (previous.timeout === undefined) {
      delete process.env.NAKAMA_CLI_PROBE_TIMEOUT_MS;
    } else {
      process.env.NAKAMA_CLI_PROBE_TIMEOUT_MS = previous.timeout;
    }

    if (previous.grace === undefined) {
      delete process.env.NAKAMA_CLI_SIGTERM_GRACE_MS;
    } else {
      process.env.NAKAMA_CLI_SIGTERM_GRACE_MS = previous.grace;
    }
  }
}

export async function waitForPidFile(
  pidFile: string,
  timeoutMs: number
): Promise<number> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    try {
      const pid = Number.parseInt(await readFile(pidFile, "utf8"), 10);

      if (isProcessId(pid)) {
        return pid;
      }
    } catch {
      // Child has not written the pid yet.
    }

    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  throw new Error(`pid file was not written: ${pidFile}`);
}

/** 0 and negative ids signal a whole process group, never one process. */
function isProcessId(pid: number): boolean {
  return Number.isInteger(pid) && pid > 0;
}

export async function waitForExit(
  pid: number,
  timeoutMs: number
): Promise<boolean> {
  if (!isProcessId(pid)) {
    throw new Error(`Not a process id: ${pid}`);
  }

  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }

    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  return false;
}
