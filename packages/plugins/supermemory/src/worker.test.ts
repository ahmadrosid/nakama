import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installServer } from "./worker";

type JsonValue =
  | boolean
  | null
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

type JsonRecord = { [key: string]: JsonValue };

function asJsonRecord(value: JsonValue): JsonRecord {
  if (!(value instanceof Object) || Array.isArray(value)) {
    throw new Error("Expected a JSON object");
  }

  return value;
}

test("the worker rejects a binary whose checksum does not match the pinned release", async () => {
  const directory = await mkdtemp(join(tmpdir(), "supermemory-download-"));
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response("not-a-server");

  try {
    await expect(installServer(directory)).rejects.toThrow("checksum mismatch");
    expect(
      await Bun.file(join(directory, "supermemory-server-0.0.8")).exists()
    ).toBe(false);
  } finally {
    globalThis.fetch = original;
    await rm(directory, { force: true, recursive: true });
  }
});

test("worker refuses inherited chat credentials without explicit extraction settings", async () => {
  const directory = await mkdtemp(join(tmpdir(), "supermemory-provider-"));

  try {
    await Bun.write(
      join(directory, "llm.json"),
      JSON.stringify({
        apiKey: "inherited-secret",
        model: "big-pickle",
        type: "openai_compatible",
      })
    );

    const child = Bun.spawn(
      [process.execPath, new URL("./worker.ts", import.meta.url).pathname],
      {
        env: {
          ...process.env,
          NAKAMA_PLUGIN_DATA_DIR: directory,
          NAKAMA_WORKER_DATA_DIR: directory,
        },
        stderr: "pipe",
        stdout: "pipe",
      }
    );

    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);

    expect(code).not.toBe(0);
    expect(await Bun.file(join(directory, "status.json")).json()).toMatchObject(
      { state: "error" }
    );
    expect(await Bun.file(join(directory, "connection.json")).exists()).toBe(
      false
    );
    expect(stdout + stderr).not.toContain("inherited-secret");
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test("extraction proxy translates legacy parameters and restricts access", async () => {
  const { startExtractionProxy } = await import("./worker");
  const requests: JsonRecord[] = [];

  const upstream = Bun.serve({
    async fetch(request) {
      expect(request.headers.get("Authorization")).toBe("Bearer real-key");
      const body = asJsonRecord(await request.json());
      requests.push(body);

      return Response.json({ choices: [{ message: { content: "ok" } }] });
    },
    hostname: "127.0.0.1",
    port: 0,
  });

  const proxy = startExtractionProxy({
    apiKey: "real-key",
    baseUrl: `http://127.0.0.1:${upstream.port}/v1`,
    model: "gpt-5.6-luna",
    revision: "test",
  });

  try {
    const url = proxy.baseUrl + "/chat/completions";
    expect((await fetch(url, { body: "{}", method: "POST" })).status).toBe(401);

    const headers = {
      Authorization: `Bearer ${proxy.token}`,
      "Content-Type": "application/json",
    };

    expect(
      (
        await fetch(proxy.baseUrl + "/other", {
          body: "{}",
          headers,
          method: "POST",
        })
      ).status
    ).toBe(404);

    const response = await fetch(url, {
      body: JSON.stringify({
        max_tokens: 100,
        messages: [],
        model: "other",
        serviceTier: "auto",
      }),
      headers,
      method: "POST",
    });

    expect(response.status).toBe(200);
    expect(requests).toEqual([
      {
        max_completion_tokens: 100,
        messages: [],
        model: "gpt-5.6-luna",
        service_tier: "auto",
      },
    ]);
    await fetch(url, {
      body: JSON.stringify({
        max_completion_tokens: 200,
        max_tokens: 1,
        service_tier: "default",
        serviceTier: "auto",
      }),
      headers,
      method: "POST",
    });
    expect(requests[1]).toEqual({
      max_completion_tokens: 200,
      model: "gpt-5.6-luna",
      service_tier: "default",
    });
    await fetch(url, {
      body: JSON.stringify({
        messages: [{ content: "Extract facts", role: "user" }],
        reasoning_effort: "medium",
        response_format: { type: "json_object" },
        tools: [{ type: "function" }],
      }),
      headers,
      method: "POST",
    });
    expect(requests[2]).toMatchObject({
      messages: [
        { content: "Return valid JSON.", role: "system" },
        { content: "Extract facts", role: "user" },
      ],
      reasoning_effort: "none",
    });
  } finally {
    await proxy.server.stop(true);
    await upstream.stop(true);
  }
});

test("crash count grows on quick crashes and starts over after a healthy run", async () => {
  const { recordCrash } = await import("./worker");
  const directory = await mkdtemp(join(tmpdir(), "supermemory-crashes-"));

  try {
    expect(await recordCrash(directory, 1000)).toBe(1);
    expect(await recordCrash(directory, 1000)).toBe(2);
    expect(await recordCrash(directory, 1000)).toBe(3);
    expect(await recordCrash(directory, 11 * 60_000)).toBe(1);
    expect(await recordCrash(directory, 1000)).toBe(2);
    // A crash long after the last one (such as after a reboot) starts over.
    expect(await recordCrash(directory, 1000, Date.now() + 60 * 60_000)).toBe(
      1
    );
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test("server log keeps the previous run and stays under its size cap", async () => {
  const { writeServerLog } = await import("./worker");
  const directory = await mkdtemp(join(tmpdir(), "supermemory-log-"));
  const path = join(directory, "server.log");

  const stream = (chunks: string[]) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(new TextEncoder().encode(chunk));
        }

        controller.close();
      },
    });

  try {
    await writeServerLog(path, [stream(["first run\n"])]);
    await writeServerLog(path, [stream(["second "]), stream(["run\n"])]);

    expect(await Bun.file(path + ".1").text()).toBe("first run\n");
    expect((await Bun.file(path).text()).length).toBe("second run\n".length);
    expect((await Bun.file(path).stat()).mode.toString(8).slice(-3)).toBe(
      "600"
    );

    const big = "x".repeat(64 * 1024);
    await writeServerLog(path, [stream(Array.from({ length: 40 }, () => big))]);

    expect(Bun.file(path).size).toBeLessThanOrEqual(1024 * 1024);
    expect(Bun.file(path + ".1").size).toBeLessThanOrEqual(1024 * 1024);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});
