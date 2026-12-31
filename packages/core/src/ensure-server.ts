import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { NAKAMA_API_VERSION } from "./contract";
import { withDevSecretsKey } from "./dev-secrets-key";
import { resolveServerUrl } from "./runtime";

const STARTUP_TIMEOUT_MS = 30_000;

const POLL_INTERVAL_MS = 200;

const ServerHealthSchema = z.object({
  apiVersion: z.number().optional(),
  builtinTools: z.array(z.string()).optional(),
  ok: z.boolean().optional(),
});

export interface EnsureServerResult {
  serverUrl: string;
  spawnedChild: Bun.Subprocess | null;
}

export async function ensureServerRunning(
  options: { spawn?: boolean } = {}
): Promise<EnsureServerResult> {
  const serverUrl = resolveServerUrl();

  if (await isServerHealthy(serverUrl)) {
    return { serverUrl, spawnedChild: null };
  }

  if (options.spawn === false) {
    throw new Error(
      "Start the Nakama API server before starting an agent worker."
    );
  }

  const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");
  const serverEntry = join(projectRoot, "apps/server/src/index.ts");

  // Not "bun": on Windows that can be a launcher, and stopping the launcher
  // leaves the server it started running.
  const child = Bun.spawn([process.execPath, "run", serverEntry], {
    cwd: projectRoot,
    env: withDevSecretsKey(),
    stderr: "inherit",
    stdin: "ignore",
    stdout: "inherit",
  });

  console.warn("Starting Nakama server...");

  const readyUrl = await waitForServer(STARTUP_TIMEOUT_MS);

  if (!readyUrl) {
    stopSpawnedServer(child);
    throw new Error(
      `Server failed to start within ${STARTUP_TIMEOUT_MS / 1000}s (${serverUrl})`
    );
  }

  if (child.exitCode !== null) {
    return { serverUrl: readyUrl, spawnedChild: null };
  }

  return { serverUrl: readyUrl, spawnedChild: child };
}

export function stopSpawnedServer(child: Bun.Subprocess | null): void {
  if (!child || child.exitCode !== null) {
    return;
  }

  child.kill();
}

const REQUIRED_BUILTIN_TOOLS = [
  "write_file",
  "delete_file",
  "edit_file",
  "read_file",
  "search_files",
  "web_search",
] as const;

async function isServerHealthy(serverUrl: string): Promise<boolean> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 800);

  try {
    const response = await fetch(`${serverUrl}/health`, {
      signal: controller.signal,
    });

    if (!response.ok) {
      return false;
    }

    const payload = ServerHealthSchema.parse(await response.json());

    if (payload.ok !== true || payload.apiVersion !== NAKAMA_API_VERSION) {
      return false;
    }

    const toolNames = new Set(payload.builtinTools ?? []);

    return REQUIRED_BUILTIN_TOOLS.every((name) => toolNames.has(name));
  } catch {
    return false;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function waitForServer(timeoutMs: number): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const serverUrl = resolveServerUrl();

    if (await isServerHealthy(serverUrl)) {
      return serverUrl;
    }

    await Bun.sleep(POLL_INTERVAL_MS);
  }

  return null;
}

/**
 * Calls `stop` when the worker is told to stop: a signal, or on Windows the
 * "shutdown" message pm2 sends instead of a signal.
 */
export function onWorkerStop(
  stop: (
    reason: "SIGINT" | "SIGTERM" | "SIGHUP" | "shutdown"
  ) => void | Promise<void>
): void {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => stop(signal));
  }

  if (process.platform === "win32") {
    process.on("message", (message) => {
      if (message === "shutdown") {
        stop("shutdown");
      }
    });
  }
}
