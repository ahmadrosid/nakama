import { afterAll, expect, mock, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { removeDir } from "../../../packages/core/src/fs";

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
  dropAppImagePaths,
  serverPath,
  startLocalServer,
} = await import("../main.mjs");

// The app reads the login shell once. Its own copy of the module keeps that
// read apart from the other tests, which can run first.
const { startLocalServer: startWithFreshLoginShell } =
  await import("../main.mjs?login-shell");

process.argv.pop();

const root = await mkdtemp(join(tmpdir(), "nakama-desktop-runtime-"));

afterAll(() => removeDir(root));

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
    await Bun.write(join(process.env.NAKAMA_CONFIG_DIR, 'path'), process.env.PATH);
    process.send({ type: 'nakama:open-url', url: 'file:///etc/passwd' });
    process.send({ type: 'nakama:open-url', url: 'not a url' });
    process.send({ type: 'nakama:open-url', url: 'https://auth.example.com/authorize' });
    process.send({ type: 'nakama-ready', url: 'http://127.0.0.1:12345' });
    setInterval(() => {}, 1000);
  `
  );
  const order = [];

  const shell = join(root, "login-shell");
  const shellRan = join(root, "login-shell-ran");

  await writeFile(
    shell,
    `#!/bin/sh\ntouch '${shellRan}'\necho Welcome\nPATH=/login/bin:$PATH\neval "$3"\n`,
    { mode: 0o755 }
  );

  const previousShell = process.env.SHELL;
  process.env.SHELL = shell;

  // The window opens from this callback, so it must not wait for the login
  // shell or the server.
  const starting = startWithFreshLoginShell(runtime, data, () => {
    expect(existsSync(shellRan)).toBe(false);
    order.push("spawn");
  });

  void starting.then(() => order.push("ready"));

  const local = await starting.finally(() => {
    if (previousShell === undefined) {
      delete process.env.SHELL;
    } else {
      process.env.SHELL = previousShell;
    }
  });

  try {
    if (process.platform !== "win32") {
      const path = await readFile(join(data, "path"), "utf8");
      expect(path.split(delimiter)).toContain("/login/bin");
    }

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

test("the server PATH keeps the runtime first and adds login-shell tools", () => {
  const path = serverPath(
    "/app/runtime/bin",
    ["/usr/bin", "/bin"].join(delimiter),
    ["/opt/homebrew/bin", "/usr/bin"].join(delimiter)
  );

  expect(path.split(delimiter)).toEqual([
    "/app/runtime/bin",
    "/usr/bin",
    "/bin",
    "/opt/homebrew/bin",
  ]);
});

// AppImages are Linux only, and a Windows path has the `:` that splits PATH.
test.skipIf(process.platform === "win32")(
  "child processes do not inherit the AppImage's own folders",
  async () => {
    const appDir = join(root, "mount_NakamaX");
    const executable = join(appDir, "nakama");
    await mkdir(appDir);
    await writeFile(executable, "");

    // What AppRun exports, with and without a value from the user's session.
    const env = {
      APPDIR: appDir,
      APPIMAGE: "/home/me/Nakama.AppImage",
      ARGV0: "./Nakama.AppImage",
      GSETTINGS_SCHEMA_DIR: `${appDir}/usr/share/glib-2.0/schemas`,
      HOME: "/home/me",
      LD_LIBRARY_PATH: `${appDir}/usr/lib:/opt/cuda/lib`,
      PATH: `${appDir}:${appDir}/usr/sbin:/usr/bin:/tmp/mount_NakamaXtra/bin`,
      XDG_DATA_DIRS: `${appDir}/usr/share/::/usr/local/share/:/usr/share/`,
    };

    const inherited = { ...env };
    dropAppImagePaths(env, executable);

    expect(env).toEqual({
      APPIMAGE: "/home/me/Nakama.AppImage",
      HOME: "/home/me",
      LD_LIBRARY_PATH: "/opt/cuda/lib",
      PATH: "/usr/bin:/tmp/mount_NakamaXtra/bin",
      XDG_DATA_DIRS: "/usr/local/share/:/usr/share/",
    });

    // Nakama runs outside the AppImage that started it, such as an editor: a
    // restart must not open that app.
    dropAppImagePaths(inherited, process.execPath);
    const { APPIMAGE, ...withoutAppImage } = env;
    expect(inherited).toEqual(withoutAppImage);

    // A terminal in the installed Nakama keeps APPIMAGE but has no APPDIR.
    const terminal = { APPIMAGE, PATH: "/usr/bin" };
    dropAppImagePaths(terminal, process.execPath);
    expect(terminal).toEqual({ PATH: "/usr/bin" });

    // Not an AppImage: another program's APPDIR is not ours to touch.
    const other = { APPDIR: "/usr", PATH: "/usr/bin" };
    dropAppImagePaths(other);
    expect(other).toEqual({ APPDIR: "/usr", PATH: "/usr/bin" });
  }
);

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

    // Settings writes a config file with no DSN when a person turns reports off.
    await mkdir(join(dataDir, "error-tracking"), { recursive: true });
    await writeFile(join(dataDir, "error-tracking/config.ini"), "");
    expect(await exited(start()(error))).toBe(0);
    expect(bodies).toHaveLength(1);
  } finally {
    await tracker.stop(true);
  }
}, 30_000);
