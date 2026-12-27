import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NAKAMA_API_VERSION } from "@nakama/core/contract";

// The image ships only the build output, so a file the bundle leaves behind in
// node_modules stops the worker at startup while every source test passes.
test("the built worker starts with no node_modules beside it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nakama-whatsapp-build-"));

  const server = Bun.serve({
    fetch: () =>
      Response.json({
        apiVersion: NAKAMA_API_VERSION,
        builtinTools: [
          "write_file",
          "delete_file",
          "edit_file",
          "read_file",
          "search_files",
          "web_search",
        ],
        ok: true,
      }),
    hostname: "127.0.0.1",
    port: 0,
  });

  try {
    const build = Bun.spawn(
      [process.execPath, join(import.meta.dir, "../build.ts"), dir],
      { stderr: "pipe", stdout: "ignore" }
    );

    const buildError = await new Response(build.stderr).text();
    expect(await build.exited, buildError).toBe(0);

    const worker = Bun.spawn([process.execPath, join(dir, "index.js")], {
      cwd: dir,
      env: {
        ...process.env,
        NAKAMA_CONFIG_DIR: join(dir, "config"),
        NAKAMA_SERVER_URL: `http://127.0.0.1:${server.port}`,
        NAKAMA_WHATSAPP_HOST: "1",
      },
      stderr: "pipe",
      stdout: "pipe",
    });

    const errors = new Response(worker.stderr).text();
    let output = "";

    // Host mode prints its server once it is up, then waits for channels.
    for await (const chunk of worker.stdout) {
      output += Buffer.from(chunk).toString();

      if (output.includes(`127.0.0.1:${server.port}`)) {
        break;
      }
    }

    worker.kill();
    await worker.exited;
    expect(output, await errors).toContain(`127.0.0.1:${server.port}`);
  } finally {
    await server.stop(true);
    await rm(dir, { force: true, recursive: true });
  }
}, 30_000);
