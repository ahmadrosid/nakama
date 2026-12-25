import { afterAll, expect, mock, test } from "bun:test";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

const { desktopIdentity, startLocalServer } = await import("../main.mjs");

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
