import { createHash, createHmac, randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import {
  type ExtractionConfig,
  normalizeUrl,
  validateExtraction,
} from "./client";

const VERSION = "0.0.8";

type JsonValue =
  | boolean
  | null
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

type JsonRecord = { [key: string]: JsonValue };

function isJsonRecord(value: JsonValue): value is JsonRecord {
  return value instanceof Object && !Array.isArray(value);
}

const CHECKSUMS = {
  "darwin-arm64":
    "12b7817a105ed0a9e70f96c461fb6f8dded5d70eaeb6034e774778c257bed78a",
  "darwin-x64":
    "2b50821fc2b0a952d1431fa5daf5af19a350748a82e1242a65c4a1e5cb453beb",
  "linux-arm64":
    "eeb9e62a8bf59646bd799a05d1a2981b945413a03640c3a39f4f267ad2d2bf37",
  "linux-x64":
    "87f32433d0179be80bb9d8a1bafbac65af4128324342a27ecb8bd1a77b5506f3",
} satisfies Record<string, string>;

async function sha256(path: string) {
  const hash = createHash("sha256");

  for await (const chunk of Bun.file(path).stream()) {
    hash.update(chunk);
  }

  return hash.digest("hex");
}

export async function installServer(directory: string, signal?: AbortSignal) {
  await mkdir(directory, { mode: 0o700, recursive: true });
  const platform = `${process.platform}-${process.arch}`;
  const expected = CHECKSUMS[platform];

  if (!expected) {
    throw new Error(
      "Supermemory local supports macOS and Linux on x64 or arm64"
    );
  }

  const path = join(directory, `supermemory-server-${VERSION}`);

  if ((await Bun.file(path).exists()) && (await sha256(path)) === expected) {
    await chmod(path, 0o700);

    return path;
  }

  const response = await fetch(
    `https://github.com/supermemoryai/supermemory/releases/download/server-v${VERSION}/supermemory-server-${platform}`,
    {
      signal: AbortSignal.any([
        AbortSignal.timeout(300_000),
        ...(signal ? [signal] : []),
      ]),
    }
  );

  if (!(response.ok && response.body)) {
    throw new Error(
      "Could not download Supermemory; restart the worker to retry"
    );
  }

  const temporary = path + "." + randomUUID() + ".tmp";

  try {
    const file = Bun.file(temporary).writer();
    let size = 0;

    try {
      for await (const chunk of response.body) {
        size += chunk.byteLength;

        if (size > 512 * 1024 * 1024) {
          throw new Error("Supermemory download exceeds size limit");
        }

        file.write(chunk);
      }
    } finally {
      await file.end();
    }

    if ((await sha256(temporary)) !== expected) {
      throw new Error("Supermemory download checksum mismatch");
    }

    await chmod(temporary, 0o700);
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }

  return path;
}

// The pinned Supermemory server uses legacy Chat Completions parameter names.
export function startExtractionProxy(
  config: ExtractionConfig,
  signal?: AbortSignal
) {
  const token = randomUUID();
  const upstream = `${normalizeUrl(config.baseUrl)}/chat/completions`;

  const server = Bun.serve({
    async fetch(request) {
      if (request.headers.get("Authorization") !== `Bearer ${token}`) {
        return new Response(null, { status: 401 });
      }

      if (
        request.method !== "POST" ||
        new URL(request.url).pathname !== "/v1/chat/completions"
      ) {
        return new Response(null, { status: 404 });
      }

      try {
        const body: JsonValue = await request.json();

        if (!isJsonRecord(body)) {
          return new Response(null, { status: 400 });
        }

        if (body.serviceTier !== undefined) {
          body.service_tier ??= body.serviceTier;
          delete body.serviceTier;
        }

        if (body.max_tokens !== undefined) {
          body.max_completion_tokens ??= body.max_tokens;
          delete body.max_tokens;
        }

        if (
          body.response_format?.type === "json_object" &&
          Array.isArray(body.messages)
        ) {
          body.messages = [
            { content: "Return valid JSON.", role: "system" },
            ...body.messages,
          ];
        }

        if (
          config.model === "gpt-5.6-luna" &&
          Array.isArray(body.tools) &&
          body.tools.length > 0
        ) {
          body.reasoning_effort = "none";
        }

        body.model = config.model;

        const response = await fetch(upstream, {
          body: JSON.stringify(body),
          headers: {
            Authorization: `Bearer ${config.apiKey}`,
            "Content-Type": "application/json",
          },
          method: "POST",
          redirect: "error",
          signal: AbortSignal.any([
            request.signal,
            AbortSignal.timeout(120_000),
            ...(signal ? [signal] : []),
          ]),
        });

        return new Response(response.body, {
          headers: {
            "Content-Type":
              response.headers.get("Content-Type") ?? "application/json",
          },
          status: response.status,
        });
      } catch {
        return Response.json(
          { error: { message: "Extraction provider request failed" } },
          { status: 502 }
        );
      }
    },
    hostname: "127.0.0.1",
    maxRequestBodySize: 2 * 1024 * 1024,
    port: 0,
  });

  return { baseUrl: `http://127.0.0.1:${server.port}/v1`, server, token };
}

// Upstream lets ingestion grow 1 GB above its boot baseline. Small hosts kill
// it first, so ingestion waits in the upstream queue past this limit instead.
const SERVER_MEMORY_ENV = {
  SUPERMEMORY_EMBEDDING_RAM_LIMIT: "256mb",
  SUPERMEMORY_INGEST_CONCURRENCY: "1",
  SUPERMEMORY_LOCAL_EMBEDDING_BATCH_SIZE: "2",
  SUPERMEMORY_LOCAL_EMBEDDING_IDLE_TIMEOUT_MS: "30000",
};

const MAX_CRASHES = 5;

const HEALTHY_UPTIME_MS = 10 * 60_000;

const CRASHES_FILE = "crashes.json";

const SERVER_LOG_LIMIT = 1024 * 1024;

async function writeStatus(directory: string, state: string, message?: string) {
  const path = join(directory, "status.json");
  await writeFile(path + ".tmp", JSON.stringify({ message, state }), {
    mode: 0o600,
  });
  await rename(path + ".tmp", path);
}

/**
 * Counts crashes in a row. A run that stayed up long enough, or a long gap
 * since the last crash (a reboot or a stopped host), starts over.
 */
export async function recordCrash(
  directory: string,
  uptimeMs: number,
  now = Date.now()
) {
  const path = join(directory, CRASHES_FILE);

  const previous = await Bun.file(path)
    .json()
    .then((value: { at?: number; count?: number }) =>
      now - uptimeMs - (value.at ?? 0) < HEALTHY_UPTIME_MS
        ? (value.count ?? 0)
        : 0
    )
    .catch(() => 0);

  const count = uptimeMs >= HEALTHY_UPTIME_MS ? 1 : previous + 1;
  await writeFile(path, JSON.stringify({ at: now, count }), { mode: 0o600 });

  return count;
}

/**
 * Keeps upstream output in a private file. Upstream prints its bearer token at
 * boot, so it stays out of the worker logs that Nakama shows. The previous run
 * moves to server.log.1, and each file stays under SERVER_LOG_LIMIT.
 */
export async function writeServerLog(
  path: string,
  streams: ReadableStream<Uint8Array>[]
) {
  let failed = false;
  let size = 0;
  let queue = Promise.resolve();
  let file: Awaited<ReturnType<typeof open>> | undefined;

  const rotate = async () => {
    await file?.close();
    file = undefined;
    await rename(path, path + ".1").catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") {
        throw error;
      }
    });
    file = await open(path, "w", 0o600);
    size = 0;
  };

  const append = (chunk: Uint8Array) => {
    queue = queue
      .then(async () => {
        if (failed) {
          return;
        }

        if (!file || size + chunk.byteLength > SERVER_LOG_LIMIT) {
          await rotate();
        }

        await file!.write(chunk);
        size += chunk.byteLength;
      })
      .catch((error) => {
        // Keep draining the pipes so a full pipe never blocks the server.
        failed = true;
        console.error(
          "Could not write the Supermemory server log:",
          error instanceof Error ? error.message : error
        );
      });

    return queue;
  };

  try {
    await rotate();
  } catch (error) {
    failed = true;
    console.error(
      "Could not write the Supermemory server log:",
      error instanceof Error ? error.message : error
    );
  }

  try {
    await Promise.all(
      streams.map(async (stream) => {
        for await (const chunk of stream) {
          await append(chunk);
        }
      })
    );
  } finally {
    await queue;
    await file?.close();
  }
}

async function runWorker(directory: string, pluginDataDir: string) {
  await mkdir(directory, { mode: 0o700, recursive: true });

  const status = (state: string, message?: string) =>
    writeStatus(directory, state, message);

  await status("starting");
  let child: Bun.Subprocess<"ignore", "pipe", "pipe"> | undefined;
  let spawnedAt = 0;
  let serverLog: Promise<void> | undefined;
  let proxy: ReturnType<typeof startExtractionProxy> | undefined;
  let stopping = false;
  const abort = new AbortController();

  const stop = () => {
    stopping = true;
    abort.abort();
    child?.kill("SIGTERM");
  };

  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);

  try {
    // Existing externally hosted datasets retain their connection and storage.
    if (await Bun.file(join(pluginDataDir, "connection.json")).exists()) {
      await status("external");
      console.log("Using the existing external Supermemory connection.");

      while (!stopping) {
        await Bun.sleep(1000);
      }

      return;
    }

    const automatic = await Bun.file(join(directory, "auto-provider.json"))
      .json()
      .catch(() => null);

    if (automatic?.type !== "openai" || !automatic.apiKey?.trim()) {
      throw new Error(
        "Add an OpenAI provider in Settings, then restart Supermemory in Workers."
      );
    }

    const config: ExtractionConfig = {
      apiKey: automatic.apiKey,
      baseUrl: automatic.baseUrl?.trim() || "https://api.openai.com/v1",
      model: automatic.model,
      revision: createHmac("sha256", automatic.apiKey)
        .update(
          JSON.stringify([
            "openai-parameters-v1",
            automatic.baseUrl,
            automatic.model,
          ])
        )
        .digest("hex"),
    };

    await status("validating", "Checking the extraction provider");
    await validateExtraction(config);
    proxy = startExtractionProxy(config, abort.signal);
    console.log("Preparing Supermemory server " + VERSION);
    const binary = await installServer(join(directory, "cache"), abort.signal);

    if (stopping) {
      return;
    }

    const store = join(directory, "data");
    const home = join(directory, "home");
    await mkdir(home, { mode: 0o700, recursive: true });
    await mkdir(store, { mode: 0o700, recursive: true });

    // Let the OS choose a free port; publish it only after authenticated readiness.
    const reservation = Bun.serve({
      fetch: () => new Response(),
      hostname: "127.0.0.1",
      port: 0,
    });

    const port = reservation.port!;
    await reservation.stop(true);
    const url = `http://127.0.0.1:${port}`;
    spawnedAt = Date.now();
    child = Bun.spawn([binary], {
      cwd: directory,
      env: {
        ...SERVER_MEMORY_ENV,
        HOME: home,
        OPENAI_API_KEY: proxy.token,
        OPENAI_BASE_URL: proxy.baseUrl,
        OPENAI_MODEL: config.model,
        PATH: process.env.PATH,
        PORT: String(port),
        SUPERMEMORY_DATA_DIR: store,
        SUPERMEMORY_DISABLE_TELEMETRY: "1",
        SUPERMEMORY_EMBEDDING_PROVIDER: "local",
        SUPERMEMORY_PORT: String(port),
        SUPERMEMORY_SKIP_EMBEDDING_PREWARM: "1",
      },
      stderr: "pipe",
      stdin: "ignore",
      stdout: "pipe",
    });
    serverLog = writeServerLog(join(directory, "server.log"), [
      child.stdout,
      child.stderr,
    ]).catch((error) => {
      console.error(
        "Could not read the Supermemory server output:",
        error instanceof Error ? error.message : error
      );
    });
    const deadline = Date.now() + 180_000;
    let ready = false;

    while (
      !stopping &&
      child.exitCode === null &&
      child.signalCode === null &&
      Date.now() < deadline
    ) {
      try {
        const token = (await readFile(join(store, "api-key"), "utf8")).trim();

        if (!token) {
          throw new Error("Waiting for credentials");
        }

        const response = await fetch(url + "/v3/documents/list", {
          body: JSON.stringify({ limit: 1 }),
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          method: "POST",
          signal: AbortSignal.timeout(2000),
        });

        await response.body?.cancel();

        if (response.ok) {
          const path = join(directory, "connection.json");
          await writeFile(
            path + ".tmp",
            JSON.stringify({ revision: config.revision, token, url }),
            {
              mode: 0o600,
            }
          );
          await rename(path + ".tmp", path);
          ready = true;
          await status("ready");
          console.log("Supermemory is ready.");
          break;
        }
      } catch {
        /* Readiness is retried while the child starts. */
      }

      await Bun.sleep(500);
    }

    if (!(ready || stopping)) {
      throw new Error(
        "Supermemory did not become ready; check the configured AI provider and restart the worker"
      );
    }

    await child.exited;

    if (!stopping) {
      throw new Error("Supermemory exited; restart the worker to retry");
    }
  } catch (error) {
    if (stopping) {
      return;
    }

    const message =
      error instanceof Error ? error.message : "Supermemory could not start";

    // A server that keeps dying (often out of memory) redoes its startup work
    // on every restart, so stop restarting it after a few crashes in a row.
    const crashes = child
      ? await recordCrash(directory, Date.now() - spawnedAt).catch(
          (crashError) => {
            console.error(
              "Could not record the Supermemory crash:",
              crashError instanceof Error ? crashError.message : crashError
            );

            return 0;
          }
        )
      : 0;

    if (child && crashes >= MAX_CRASHES) {
      const halted = `Supermemory stopped after ${MAX_CRASHES} crashes in a row, last ended by ${child.signalCode ?? (child.exitCode === null ? "a startup timeout" : "exit code " + child.exitCode)}. It may be out of memory; see server.log, then restart the worker.`;
      await status("error", halted);
      console.error(halted);

      // Listen before the finally block removes the stop handlers, so a signal
      // in between still ends the halt cleanly.
      return {
        halted: new Promise((resolve) => {
          process.once("SIGTERM", resolve);
          process.once("SIGINT", resolve);
        }),
      };
    }

    await status("error", message);
    console.error(message);
    throw error;
  } finally {
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);

    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await Promise.race([child.exited, Bun.sleep(5000)]);

      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        await child.exited;
      }
    }

    await proxy?.server.stop(true);
    // The pipes close with the server; the deadline covers a stray holder.
    await Promise.race([serverLog, Bun.sleep(5000)]);

    if (stopping) {
      // A deliberate stop or restart gives the server a fresh set of tries.
      await rm(join(directory, CRASHES_FILE), { force: true });
      await status("stopped");
    }
  }
}

if (import.meta.main) {
  const directory = process.env.NAKAMA_WORKER_DATA_DIR;
  const pluginDataDir = process.env.NAKAMA_PLUGIN_DATA_DIR;

  if (!(directory && pluginDataDir)) {
    throw new Error("Run this worker through Nakama");
  }

  const result = await runWorker(directory, pluginDataDir);

  if (result) {
    // Stay up so PM2 does not restart it; a stop or restart tries again.
    await result.halted;
    await rm(join(directory, CRASHES_FILE), { force: true });
    await writeStatus(directory, "stopped");
  }
}
