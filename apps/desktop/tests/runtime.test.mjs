import { afterAll, expect, mock, test } from "bun:test";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const openExternal = mock(async () => {});

mock.module("electron", () => ({
  app: { getPath: () => join(root, "userData") },
  BrowserWindow: {},
  dialog: {},
  ipcMain: {},
  Menu: {},
  nativeTheme: {},
  safeStorage: {
    decryptString: (value) => value.toString(),
    encryptString: (value) => Buffer.from(value),
    getSelectedStorageBackend: () => "mock",
    isEncryptionAvailable: () => true,
  },
  session: {},
  shell: { openExternal },
  systemPreferences: {},
}));

process.argv.push("--smoke-test");

const {
  createErrorReporter,
  desktopIdentity,
  showCrashReportNotice,
  startLocalServer,
} = await import("../main.mjs");

process.argv.pop();

const root = await mkdtemp(join(tmpdir(), "nakama-desktop-runtime-"));

afterAll(() => rm(root, { force: true, recursive: true }));

test("stopping the local server disconnects IPC and waits for cleanup", async () => {
  const runtime = join(root, "runtime");
  const data = join(root, "data");
  await mkdir(join(runtime, "bin"), { recursive: true });
  await mkdir(join(runtime, "apps/server/dist"), { recursive: true });
  await cp(
    process.execPath,
    join(runtime, "bin", process.platform === "win32" ? "bun.exe" : "bun")
  );
  await writeFile(
    join(runtime, "apps/server/dist/index.js"),
    `
    import { join } from 'node:path';
    process.on('disconnect', async () => {
      await Bun.sleep(50);
      await Bun.write(join(process.env.NAKAMA_CONFIG_DIR, 'cleaned'), 'yes');
      process.exit(0);
    });
    process.send({ type: 'nakama:open-url', url: 'file:///etc/passwd' });
    process.send({ type: 'nakama:open-url', url: 'not a url' });
    process.send({ type: 'nakama:open-url', url: 'https://auth.example.com/authorize' });
    process.send({ type: 'nakama-ready', url: 'http://127.0.0.1:12345' });
    setInterval(() => {}, 1000);
  `
  );
  const order = [];

  // The window opens from this callback, so it must not wait for the server.
  const starting = startLocalServer(runtime, data, () => order.push("spawn"));
  void starting.then(() => order.push("ready"));
  const local = await starting;

  try {
    expect(order).toEqual(["spawn", "ready"]);
    expect(local.url).toBe("http://127.0.0.1:12345");
    expect(openExternal.mock.calls).toEqual([
      ["https://auth.example.com/authorize"],
    ]);
    await local.stop();
    expect(await readFile(join(data, "cleaned"), "utf8")).toBe("yes");
    expect(local.child.exitCode).toBe(0);
    await local.stop();
  } finally {
    local.child.kill();
  }
});

test("the root manifest has no dependencies, because the runtime install skips them", async () => {
  const manifest = JSON.parse(
    await readFile(join(import.meta.dirname, "../../../package.json"), "utf8")
  );

  expect(manifest.dependencies ?? {}).toEqual({});
});

test("a missing runtime rejects instead of hanging", async () => {
  await expect(
    startLocalServer(join(root, "missing"), join(root, "missing-data"))
  ).rejects.toThrow();
});

test("a run from source shares no name or folder with an installed app", () => {
  const installed = desktopIdentity(true);
  const source = desktopIdentity(false);

  expect(installed).toEqual({
    dataDirName: ".nakama-desktop",
    name: "Nakama",
    userDataName: "Nakama Desktop Electron",
  });

  for (const key of Object.keys(installed)) {
    expect(source[key]).not.toBe(installed[key]);
  }
});

test("a crash is scrubbed and sent once with the server down, unless reports are off", async () => {
  const runtime = join(root, "report-runtime");
  const dataDir = join(root, "report-data");
  await mkdir(join(runtime, "bin"), { recursive: true });
  await mkdir(dataDir, { recursive: true });
  await cp(
    process.execPath,
    join(runtime, "bin", process.platform === "win32" ? "bun.exe" : "bun")
  );
  await symlink(
    join(import.meta.dirname, "../../../packages"),
    join(runtime, "packages"),
    "junction"
  );
  const bodies = [];

  const tracker = Bun.serve({
    async fetch(request) {
      bodies.push(await request.text());

      return new Response("{}");
    },
    port: 0,
  });

  const start = () =>
    createErrorReporter({
      dataDir,
      env: {
        DO_NOT_TRACK: "",
        NAKAMA_DESKTOP_ERROR_DSN: `http://key@127.0.0.1:${tracker.port}/7`,
        NAKAMA_DESKTOP_RELEASE: "0.1.10",
      },
      runtime,
    });

  const exited = (child) =>
    new Promise((resolve) => child.once("exit", resolve));

  try {
    const report = start();
    const error = new Error("Startup failed for person@example.com");

    expect(await exited(report(error))).toBe(0);
    expect(report(error)).toBeUndefined();
    expect(report(new Error("net::ERR_INTERNET_DISCONNECTED"))).toBeUndefined();
    expect(bodies).toHaveLength(1);

    const event = JSON.parse(bodies[0].split("\n")[2]);

    expect(event.exception.values[0].value).toBe("Startup failed for <email>");
    expect(event).toMatchObject({
      release: "nakama-desktop@0.1.10",
      tags: { desktop: "true", source: "desktop" },
    });

    await showCrashReportNotice({
      dataDir,
      env: {},
      prompt: async () => ({ response: 1 }),
      userDataDir: root,
    });
    expect(await exited(start()(error))).toBe(0);
    expect(bodies).toHaveLength(1);
  } finally {
    await tracker.stop(true);
  }
}, 30_000);

test("the crash report notice shows once and keeps reports on", async () => {
  const dataDir = join(root, "notice-data");
  const userDataDir = join(root, "notice-user");
  await mkdir(userDataDir, { recursive: true });
  const prompt = mock(async () => ({ response: 0 }));
  const options = { dataDir, env: {}, prompt, userDataDir };

  await showCrashReportNotice(options);
  await showCrashReportNotice(options);

  expect(prompt).toHaveBeenCalledTimes(1);
  await expect(
    stat(join(dataDir, "error-tracking/config.ini"))
  ).rejects.toThrow();
});
