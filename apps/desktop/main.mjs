import { execFile, spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import {
  access,
  mkdir,
  open,
  readFile,
  rename,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { userInfo } from "node:os";
import { delimiter, isAbsolute, join, sep } from "node:path";
import { promisify } from "node:util";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  session,
  shell,
  systemPreferences,
} from "electron";
import {
  createAskAgain,
  createLocalSignIn,
  isCodeModeRuntime,
  prepareFirstLaunch,
  readDesktopConfig,
  runFirstRun,
  signWindowInToThisComputer,
  startsInAgentMode,
  watchCloudSignIn,
} from "./first-run.mjs";
import {
  exportRecoveryKey,
  importRecoveryKey,
  loadDesktopSecretsKey,
} from "./secrets-key.mjs";
import {
  syncFullScreen,
  titleBarOverlay,
  windowFrame,
} from "./window-frame.mjs";

// Public by design: a DSN can only send events. Packaged builds use it by default.
const NAKAMA_ERROR_DSN =
  "https://33d2529b166f4e86bb7a595d72575255@rustrak.withnakama.com/67";

const MAX_REPORTS_PER_RUN = 10;

// Offline, or a window that closed during a request: not bugs.
const EXPECTED_ERROR =
  /Render frame was disposed|net::ERR_|ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|ENETUNREACH/;

function errorReportEnv() {
  return app.isPackaged
    ? {
        NAKAMA_DESKTOP_ERROR_DSN: NAKAMA_ERROR_DSN,
        NAKAMA_DESKTOP_RELEASE: app.getVersion(),
      }
    : {};
}

/**
 * Reports errors of this process. The bundled Bun sends them, so the scrubber
 * and the off switch are the server's own, and it works with the server down.
 */
export function createErrorReporter({ dataDir, runtime, env = {} }) {
  const seen = new Set();

  return (error) => {
    const message = String(error?.message ?? error).slice(0, 4000);

    if (
      seen.has(message) ||
      seen.size >= MAX_REPORTS_PER_RUN ||
      EXPECTED_ERROR.test(message)
    ) {
      return;
    }

    seen.add(message);

    const child = spawn(
      join(runtime, "bin", process.platform === "win32" ? "bun.exe" : "bun"),
      ["run", "packages/core/src/error-tracking-report.ts"],
      {
        cwd: runtime,
        // It must outlive an app that quits because of this error.
        detached: true,
        env: { ...process.env, ...env, NAKAMA_CONFIG_DIR: dataDir },
        stdio: ["pipe", "ignore", "ignore"],
        windowsHide: true,
      }
    );

    const failed = (cause) =>
      console.warn("Could not send the crash report:", cause.message);

    child.once("error", failed);
    child.stdin.once("error", failed);
    child.stdin.end(
      JSON.stringify({
        message,
        name: String(error?.name ?? "Error").slice(0, 200),
        stack: String(error?.stack ?? "").slice(0, 16_000),
      })
    );
    child.unref();

    return child;
  };
}

/** Crashes of this process, its windows and its helper processes. */
function watchCrashes(report) {
  // The monitor leaves Electron's own error dialog as it is.
  process.on("uncaughtExceptionMonitor", report);
  process.on("unhandledRejection", (reason) => {
    console.error("Unhandled rejection:", reason);
    report(reason);
  });
  app.on("render-process-gone", (_event, _contents, { exitCode, reason }) => {
    if (reason !== "clean-exit") {
      report(new Error(`Window crashed: ${reason} (code ${exitCode})`));
    }
  });
  app.on("child-process-gone", (_event, { exitCode, reason, type }) => {
    if (reason !== "clean-exit" && reason !== "killed") {
      report(new Error(`${type} process: ${reason} (code ${exitCode})`));
    }
  });
}

function installDesktopMenu(updateItem = null, recovery = null) {
  const recoveryItems = recovery
    ? [
        {
          click: () =>
            void exportRecoveryKey().catch((error) =>
              dialog.showErrorBox(
                "Could not export recovery key",
                error.message
              )
            ),
          label: "Export recovery key…",
        },
        {
          click: () =>
            void importRecoveryKey(recovery.runtime, recovery.dataDir).catch(
              (error) =>
                dialog.showErrorBox(
                  "Could not import recovery key",
                  error.message
                )
            ),
          label: "Import recovery key…",
        },
      ]
    : [];

  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === "darwin"
        ? [
            {
              label: app.name,
              submenu: [
                { role: "about" },
                ...(updateItem ? [updateItem] : []),
                { type: "separator" },
                { role: "services" },
                { type: "separator" },
                { role: "hide" },
                { role: "hideOthers" },
                { role: "unhide" },
                { type: "separator" },
                { role: "quit" },
              ],
            },
          ]
        : []),
      {
        label: "File",
        submenu: [
          ...recoveryItems,
          ...(recoveryItems.length ? [{ type: "separator" }] : []),
          { role: "close" },
        ],
      },
      { role: "editMenu" },
      { role: "viewMenu" },
      { role: "windowMenu" },
      ...(process.platform === "darwin" || !updateItem
        ? []
        : [{ role: "help", submenu: [updateItem] }]),
    ])
  );
}

export function configureUpdates(
  updater,
  stopServer,
  prompt = dialog.showMessageBox,
  recovery = null,
  report = () => {}
) {
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = false;
  updater.allowPrerelease = false;
  updater.allowDowngrade = false;
  let installing = false;

  const updateFailed = (error) => {
    console.warn("Desktop update failed:", error.message);
    report(error);

    if (installing) {
      dialog.showErrorBox(
        "Could not install update",
        "Reopen Nakama to try again."
      );
      app.quit();
    }
  };

  const check = async (manual = false) => {
    const item =
      Menu.getApplicationMenu()?.getMenuItemById("check-for-updates");

    if (manual && item) {
      item.enabled = false;
      item.label = "Checking for Updates…";
    }

    try {
      const result = await updater.checkForUpdates();

      if (manual) {
        await prompt({
          detail: result?.isUpdateAvailable
            ? "You’ll be asked to restart when the update is ready."
            : undefined,
          message: result?.isUpdateAvailable
            ? `Downloading Nakama ${result.updateInfo.version}`
            : result
              ? "Nakama is up to date"
              : "Updates are unavailable in this build",
          type: "info",
        });
      }
    } catch (error) {
      console.warn("Update check failed:", error.message);

      if (manual) {
        await prompt({
          detail: "Check your internet connection and try again.",
          message: "Could not check for updates",
          type: "error",
        });
      }
    } finally {
      if (manual && item) {
        item.enabled = true;
        item.label = "Check for Updates…";
      }
    }
  };

  const updateItem = {
    click: () => void check(true),
    id: "check-for-updates",
    label: "Check for Updates…",
  };

  installDesktopMenu(updateItem, recovery);

  updater.on("error", updateFailed);
  updater.on("update-downloaded", async ({ version }) => {
    try {
      const { response } = await prompt({
        buttons: ["Restart now", "Later"],
        cancelId: 1,
        defaultId: 1,
        detail:
          "Restarting stops running local tasks. Your saved data is kept.",
        message: `Nakama ${version} is ready to install`,
        type: "info",
      });

      if (response === 0 && (await stopServer())) {
        installing = true;
        updater.quitAndInstall();
      }
    } catch (error) {
      updateFailed(error);
    }
  });
  check();
  const timer = setInterval(check, 6 * 60 * 60 * 1000);
  timer.unref();

  return () => clearInterval(timer);
}

/**
 * The port of the last start, or 0 for any. The page's localStorage belongs to
 * one port, so a new port would forget the mode, the project and the theme.
 */
async function lastPort(file) {
  const port = Number(await readFile(file, "utf8").catch(() => 0));

  if (!(Number.isInteger(port) && port > 1023 && port < 65_536)) {
    return 0;
  }

  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(0));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(port)));
  });
}

const run = promisify(execFile);

let loginPath;

/** By real path: the temp folder an AppImage mounts in can be a link. */
function isInsideFolder(file, folder) {
  try {
    return realpathSync(file).startsWith(`${realpathSync(folder)}${sep}`);
  } catch {
    // A folder that is gone holds nothing.
    return false;
  }
}

/**
 * AppRun puts the AppImage's own folders in these variables, and every child
 * process inherits them: a system program would then load our libraries.
 * APPIMAGE stays when it is our own file, as a restart needs its path. One
 * inherited from another app, such as an editor's terminal, goes.
 */
export function dropAppImagePaths(env, execPath = process.execPath) {
  const { APPDIR: appDir, APPIMAGE: appImage } = env;

  if (!(appDir && isInsideFolder(execPath, appDir))) {
    delete env.APPIMAGE;
  }

  if (!(appImage && appDir)) {
    return;
  }

  for (const key of [
    "GSETTINGS_SCHEMA_DIR",
    "LD_LIBRARY_PATH",
    "PATH",
    "XDG_DATA_DIRS",
  ]) {
    const kept = (env[key] ?? "")
      .split(":")
      .filter(
        (entry) => entry && entry !== appDir && !entry.startsWith(`${appDir}/`)
      );

    if (kept.length > 0) {
      env[key] = kept.join(":");
    } else {
      delete env[key];
    }
  }

  delete env.APPDIR;
  // zsh gives this name to every program it starts.
  delete env.ARGV0;
}

/**
 * An app launched from Finder or a Linux app menu can miss folders that the
 * login shell adds, such as Homebrew's bin or `~/.local/bin`: the server then
 * cannot find tools like `gh`. Read the login shell's PATH once.
 */
function loginShellPath() {
  if (process.platform === "win32") {
    return Promise.resolve("");
  }

  // Login files can print too, so only the text between the markers is PATH.
  const marker = "__NAKAMA_PATH__";

  loginPath ??= run(
    // A desktop app opened from the Dock can start with no SHELL.
    process.env.SHELL?.trim() ||
      userInfo().shell ||
      (process.platform === "darwin" ? "/bin/zsh" : "/bin/sh"),
    ["-l", "-c", `printf '${marker}%s${marker}' "$PATH"`],
    // A login file can ignore SIGTERM and hold up the start.
    { encoding: "utf8", killSignal: "SIGKILL", timeout: 3000 }
  ).then(
    ({ stdout }) => stdout.split(marker)[1] ?? "",
    () => ""
  );

  return loginPath;
}

/**
 * `runtime/bin` first, so the bundled bun and browsers win, then the PATH this
 * process inherited, then the login shell's PATH for tools the app cannot see
 * on its own.
 */
export function serverPath(runtimeBin, inherited, shellPath) {
  const entries = [runtimeBin, inherited, shellPath]
    .flatMap((value) => value.split(delimiter))
    .flatMap((entry) => entry.trim() || []);

  return [...new Set(entries)].join(delimiter);
}

/** `onSpawn` runs while the server starts, before it is ready. */
export async function startLocalServer(runtime, dataDir, onSpawn = () => {}) {
  await mkdir(dataDir, { mode: 0o700, recursive: true });
  const secretsKey = await loadDesktopSecretsKey();
  const log = await open(join(dataDir, "server.log"), "w", 0o600);
  const codeMode = await isCodeModeRuntime(runtime);
  const portFile = join(dataDir, "desktop-port");
  const port = await lastPort(portFile);

  const executable = join(
    runtime,
    "bin",
    process.platform === "win32" ? "agent-browser.exe" : "agent-browser"
  );

  const privateBrowser =
    codeMode &&
    (
      await stat(executable).catch((error) => {
        if (error.code !== "ENOENT") {
          throw error;
        }

        return null;
      })
    )?.isFile();

  const simulatorTools = ["nakama-simulator", "idb_companion"].map((name) =>
    join(runtime, "bin", name)
  );

  const simulator =
    codeMode &&
    process.platform === "darwin" &&
    (
      await Promise.all(
        simulatorTools.map((file) => stat(file).catch(() => null))
      )
    ).every((file) => file?.isFile());

  // NAKAMA_PYTHON_BIN survives on Windows so users whose Python is not on PATH
  // can point the server at it; the server still checks it against its allowlist.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !key.startsWith("NAKAMA_") ||
        (process.platform === "win32" && key === "NAKAMA_PYTHON_BIN")
    )
  );

  // The window opens here, so it must not wait for the login shell.
  onSpawn({ codeBrowser: privateBrowser, simulator });
  const shellPath = await loginShellPath();

  const child = spawn(
    join(runtime, "bin", process.platform === "win32" ? "bun.exe" : "bun"),
    ["run", "apps/server/dist/index.js"],
    {
      cwd: runtime,
      env: {
        ...env,
        ...errorReportEnv(),
        BUN_INSTALL_BIN: join(dataDir, "bin"),
        BUN_INSTALL_GLOBAL_DIR: join(dataDir, "bun/install/global"),
        DATABASE_URL: `file:${join(dataDir, "sqlite/nakama.sqlite")}`,
        NAKAMA_CONFIG_DIR: dataDir,
        NAKAMA_DESKTOP: "1",
        // The server signs the window in with no password only in Code mode.
        NAKAMA_DESKTOP_CODE_MODE: codeMode ? "1" : "0",
        NAKAMA_DESKTOP_PRIVATE_BROWSER: privateBrowser ? "1" : "0",
        NAKAMA_DESKTOP_SIMULATOR: simulator ? "1" : "0",
        // The app builds PATH itself, so the server must not rebuild it from
        // the login shell and drop runtime/bin.
        NAKAMA_DISABLE_FIX_PATH: "1",
        NAKAMA_HOST: "127.0.0.1",
        NAKAMA_PORT: String(port),
        NAKAMA_SECRETS_KEY: secretsKey,
        // A data restore must not move the log this process writes to.
        NAKAMA_SERVER_LOG: join(dataDir, "server.log"),
        NODE_ENV: "production",
        PATH: serverPath(
          join(runtime, "bin"),
          process.env.PATH ?? "",
          shellPath
        ),
        PM2_HOME: join(dataDir, "pm2"),
      },
      serialization: "json",
      stdio: ["ignore", log.fd, log.fd, "ipc"],
      windowsHide: true,
    }
  );

  void log.close();

  // An MCP server's sign-in page, for a Code chat's `/mcp reconnect`.
  child.on("message", (message) => {
    if (message?.type === "nakama:open-url" && URL.canParse(message.url)) {
      openInBrowser(message.url);
    }
  });

  const stop = async () => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) {
      return;
    }

    await new Promise((resolve) => {
      const timeout = setTimeout(() => child.kill("SIGKILL"), 8000);
      child.once("exit", () => {
        clearTimeout(timeout);
        resolve();
      });

      // Disconnect lets Bun drain workers on Windows, where SIGTERM kills immediately.
      if (child.connected) {
        child.disconnect();
      } else {
        child.kill("SIGTERM");
      }
    });
  };

  try {
    const url = await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => finish(new Error("Local server startup timed out")),
        60_000
      );

      const onExit = (code, signal) =>
        finish(
          new Error(
            `Local server exited during startup (${signal ?? `code ${code}`})`
          )
        );

      const onError = (error) => finish(error);

      const onMessage = (message) => {
        if (message?.type === "nakama-ready") {
          finish(null, message.url);
        }
      };

      function finish(error, value) {
        clearTimeout(timeout);
        child.off("exit", onExit);
        child.off("error", onError);
        child.off("message", onMessage);

        if (error) {
          reject(error);
        } else {
          try {
            resolve(serverUrl(value));
          } catch (invalidUrl) {
            reject(invalidUrl);
          }
        }
      }

      child.once("exit", onExit);
      child.once("error", onError);
      child.on("message", onMessage);
    });

    // Not worth a failed start: the next one takes any port.
    await writeFile(portFile, new URL(url).port, { mode: 0o600 }).catch(
      (error) => console.warn("Could not save the port:", error.message)
    );

    return {
      child,
      codeBrowser: privateBrowser ? { child, executable } : undefined,
      simulator: simulator
        ? { child, helper: simulatorTools[0], companion: simulatorTools[1] }
        : undefined,
      stop,
      url: url.replace(/\/$/, ""),
    };
  } catch (error) {
    await stop();
    throw new Error(`${error.message}. See ${join(dataDir, "server.log")}`);
  }
}

export function serverUrl(value = "http://localhost:4310/chat") {
  const url = new URL(value);

  if (
    url.username ||
    url.password ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    )
  ) {
    throw new Error(
      "Use HTTPS, or HTTP on localhost, without embedded credentials."
    );
  }

  return url.href;
}

function openInBrowser(value) {
  const url = new URL(value);

  if (
    ["https:", "http:"].includes(url.protocol) &&
    !url.username &&
    !url.password
  ) {
    void shell.openExternal(url.href).catch(() => undefined);
  }
}

// Packaged builds get the icon electron-builder sets on their executable. A
// development run starts the stock Electron binary, whose icon is Electron's.
export const windowIcon = app.isPackaged
  ? undefined
  : join(import.meta.dirname, "../web/public/icons/icon-512-v2.png");

/** The main window, still empty: it can open before the server is ready. */
function openWindow({ agentFirst, codeBrowser, show = true, simulator }) {
  const window = new BrowserWindow({
    ...(windowIcon && { icon: windowIcon }),
    // The page's own background, so the empty window does not flash.
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#09090b" : "#ffffff",
    height: 800,
    minHeight: 540,
    minWidth: 720,
    show,
    title: "Nakama",
    ...windowFrame(),
    webPreferences: {
      additionalArguments: [
        ...(agentFirst ? ["--nakama-agent-first"] : []),
        ...(codeBrowser ? ["--nakama-code-browser"] : []),
        ...(simulator ? ["--nakama-code-simulator"] : []),
      ],
      contextIsolation: true,
      nodeIntegration: false,
      preload: join(import.meta.dirname, "preload.cjs"),
      sandbox: true,
    },
    width: 1200,
  });

  return window;
}

export async function createWindow(
  url,
  {
    show = true,
    agentFirst,
    codeBrowser,
    simulator,
    window = openWindow({ agentFirst, codeBrowser, show, simulator }),
  } = {}
) {
  const origin = new URL(serverUrl(url)).origin;

  window.webContents.ipc.on("nakama:theme", (event, theme) => {
    if (
      event.senderFrame === window.webContents.mainFrame &&
      new URL(event.senderFrame.url).origin === origin &&
      ["light", "dark", "system"].includes(theme)
    ) {
      nativeTheme.themeSource = theme;
    }
  });

  const fromThisPage = (event) =>
    event.senderFrame === window.webContents.mainFrame &&
    new URL(event.senderFrame.url).origin === origin;

  // Code mode's "Start from local folder": the page gets only the folder the
  // person picks in the native dialog.
  window.webContents.ipc.handle("nakama:pick-folder", async (event) => {
    if (!fromThisPage(event)) {
      throw new Error("Only the Nakama page can open the folder picker.");
    }

    const { canceled, filePaths } = await dialog.showOpenDialog(window, {
      properties: ["openDirectory", "createDirectory"],
    });

    return canceled ? null : (filePaths[0] ?? null);
  });

  // Code mode's "Show in Finder". It only reveals the item, never opens or
  // runs it, so a page cannot launch an app through it.
  window.webContents.ipc.handle("nakama:show-in-folder", (event, folder) => {
    if (!fromThisPage(event)) {
      throw new Error("Only the Nakama page can show a folder.");
    }

    const target = String(folder);

    if (!isAbsolute(target)) {
      throw new Error("Show in folder needs an absolute path.");
    }

    shell.showItemInFolder(target);
  });

  syncFullScreen(window);

  if (process.platform === "darwin") {
    window.webContents.on("input-event", (_event, input) => {
      if (input.type === "gestureScrollEnd") {
        window.webContents.send("nakama:scroll-end");
      }
    });

    window.webContents.ipc.handle("nakama:swipe-enabled", (event) => {
      if (!fromThisPage(event)) {
        throw new Error("Only the Nakama page can read the swipe setting.");
      }

      return systemPreferences.isSwipeTrackingFromScrollEventsEnabled();
    });
  }

  if (process.platform === "win32") {
    const syncOverlay = () => window.setTitleBarOverlay(titleBarOverlay());

    nativeTheme.on("updated", syncOverlay);
    window.on("closed", () => nativeTheme.off("updated", syncOverlay));
  }

  window.webContents.setWindowOpenHandler(({ url: target }) => {
    openInBrowser(target);

    return { action: "deny" };
  });

  const guardNavigation = (event, target) => {
    if (new URL(target).origin !== origin) {
      event.preventDefault();
      openInBrowser(target);
    }
  };

  window.webContents.on("will-navigate", guardNavigation);
  window.webContents.on("will-redirect", guardNavigation);
  window.webContents.on("will-attach-webview", (event) =>
    event.preventDefault()
  );
  window.webContents.session.setPermissionRequestHandler(
    (contents, permission, callback, details) => {
      const sameServer =
        details.requestingUrl &&
        new URL(details.requestingUrl).origin === origin &&
        new URL(contents.getURL()).origin === origin;

      callback(
        Boolean(
          sameServer &&
          ["clipboard-sanitized-write", "notifications"].includes(permission)
        )
      );
    }
  );

  if (codeBrowser) {
    const { installCodeBrowserPanel } = await import("./code-browser.mjs");

    installCodeBrowserPanel(
      window,
      codeBrowser.child,
      origin,
      codeBrowser.executable
    );
  }

  if (simulator) {
    const { installCodeSimulator } = await import("./code-simulator.mjs");
    installCodeSimulator(window, origin, {
      ...simulator,
      ask: async ({ label, root }) => {
        const { response } = await dialog.showMessageBox(window, {
          buttons: ["Allow", "Don't Allow"],
          cancelId: 1,
          defaultId: 1,
          detail: `${root}\n\nIn this chat, it can then run any code in the project's build scripts on this computer.`,
          message: `Let ${label} build and run this project?`,
          type: "question",
        });

        return response === 0;
      },
    });
  }

  while (!window.isDestroyed()) {
    try {
      await window.loadURL(url);
      break;
    } catch {
      if (window.isDestroyed()) {
        break;
      }

      const { response } = await dialog.showMessageBox(window, {
        buttons: ["Retry", "Close"],
        cancelId: 1,
        defaultId: 0,
        detail: `Start your Nakama server, then retry.\n${url}`,
        message: "Cannot connect to Nakama",
        type: "error",
      });

      if (response !== 0) {
        window.close();
        break;
      }
    }
  }

  return window;
}

// A run from source never uses the key or data of an installed app.
export function desktopIdentity(isPackaged) {
  const dev = isPackaged ? "" : " Dev";

  return {
    dataDirName: isPackaged ? ".nakama-desktop" : ".nakama-desktop-dev",
    name: `Nakama${dev}`,
    userDataName: `Nakama Desktop Electron${dev}`,
  };
}

if (!process.argv.includes("--smoke-test")) {
  let localServer;
  let quitting = false;
  let recovery = null;
  let report = () => {};

  let started = false;
  dropAppImagePaths(process.env);
  const identity = desktopIdentity(app.isPackaged);
  app.setName(identity.name);
  app.setPath("userData", join(app.getPath("appData"), identity.userDataName));

  if (app.requestSingleInstanceLock()) {
    app.on("second-instance", () => {
      const window = BrowserWindow.getAllWindows()[0];

      if (window?.isMinimized()) {
        window.restore();
      }

      window?.show();
      window?.focus();
    });
    app
      .whenReady()
      .then(async () => {
        if (process.env.NAKAMA_DESKTOP_URL) {
          // `bun run desktop` names its server's data folder.
          const url = serverUrl(process.env.NAKAMA_DESKTOP_URL);

          if (process.env.NAKAMA_DEV_DATA_DIR) {
            await signWindowInToThisComputer({
              dataDir: process.env.NAKAMA_DEV_DATA_DIR,
              serverUrl: new URL(url).origin,
              session: session.defaultSession,
            });
          }

          // `bun run desktop` with a driver: its launcher passes the
          // server's browser commands through this process.
          const executable = process.env.NAKAMA_DESKTOP_PRIVATE_BROWSER;
          const companion = process.env.NAKAMA_DESKTOP_SIMULATOR_COMPANION;
          const helper = process.env.NAKAMA_DESKTOP_SIMULATOR_HELPER;

          return createWindow(url, {
            codeBrowser:
              executable && isAbsolute(executable) && process.send
                ? { child: process, executable }
                : undefined,
            // `bun run desktop` with idb_companion: its launcher passes the
            // server's simulator grants through this process.
            simulator:
              process.platform === "darwin" &&
              companion &&
              helper &&
              isAbsolute(companion) &&
              isAbsolute(helper) &&
              process.send
                ? { child: process, companion, helper }
                : undefined,
          });
        }

        const dataDir = join(app.getPath("home"), identity.dataDirName);
        const legacyDataDir = join(app.getPath("userData"), "server");

        try {
          await access(dataDir);
        } catch {
          try {
            await rename(legacyDataDir, dataDir);
          } catch (error) {
            if (error?.code !== "ENOENT") {
              throw error;
            }
          }
        }

        recovery = {
          dataDir,
          runtime: app.isPackaged
            ? join(process.resourcesPath, "runtime")
            : join(app.getAppPath(), "dist/runtime"),
        };
        const userDataDir = app.getPath("userData");
        let window;

        if (app.isPackaged) {
          report = createErrorReporter({
            dataDir,
            env: errorReportEnv(),
            runtime: recovery.runtime,
          });
          watchCrashes(report);
        }

        // Not when the first launch page may open: that page is its own window.
        const opensEarly = await readDesktopConfig(userDataDir);
        const codeFirst = await isCodeModeRuntime(recovery.runtime);
        const agentFirst = await startsInAgentMode(userDataDir);

        localServer = await startLocalServer(
          recovery.runtime,
          dataDir,
          (tools) => {
            if (opensEarly) {
              window = openWindow({ ...tools, agentFirst });
              // Closing it before the server is ready quits the app.
              started = true;
            }
          }
        );

        if (quitting) {
          await localServer.stop();
          app.exit();

          return;
        }

        localServer.child.once("exit", (code, signal) => {
          if (!quitting) {
            report(
              new Error(`Local server stopped (${signal ?? `code ${code}`})`)
            );
            dialog.showErrorBox(
              "Nakama server stopped",
              "Reopen Nakama to restart the local server."
            );
            app.quit();
          }
        });

        const chatUrl = `${localServer.url}/chat`;

        const firstRun = () =>
          runFirstRun({
            BrowserWindow,
            codeFirst,
            frame: windowFrame(),
            ipcMain,
            openExternal: (url) => shell.openExternal(url),
            preload: join(import.meta.dirname, "preload.cjs"),
            signIn: createLocalSignIn({
              dataDir,
              serverUrl: localServer.url,
              session: session.defaultSession,
            }),
            userDataDir,
          });

        await prepareFirstLaunch({
          dataDir,
          firstRun,
          runtime: recovery.runtime,
          serverUrl: localServer.url,
          session: session.defaultSession,
          userDataDir,
        });

        // The person closed the window while the server started.
        if (quitting) {
          return;
        }

        window = await createWindow(chatUrl, {
          // An install from before the first launch page has its choice by now.
          agentFirst: await startsInAgentMode(userDataDir),
          codeBrowser: localServer.codeBrowser,
          simulator: localServer.simulator,
          window,
        });

        const askAgain = createAskAgain({
          chatUrl,
          firstRun,
          onFail: (error) => {
            if (error.message !== "first-run-closed") {
              dialog.showErrorBox("Cannot open Nakama", error.message);
            }

            app.quit();
          },
          userDataDir,
          window,
        });

        watchCloudSignIn(window.webContents, localServer.url, (signIn) => {
          void askAgain(signIn);
        });

        return window;
      })
      .then(async () => {
        started = true;
        installDesktopMenu(null, recovery);

        // Linux has no update feed yet, so every check would fail.
        if (
          app.isPackaged &&
          !process.windowsStore &&
          process.platform !== "linux" &&
          !quitting
        ) {
          const { autoUpdater } = (await import("electron-updater")).default;
          configureUpdates(
            autoUpdater,
            async () => {
              if (quitting) {
                return false;
              }

              quitting = true;
              await localServer?.stop();
              localServer = undefined;

              return true;
            },
            dialog.showMessageBox,
            recovery,
            report
          );
        }
      })
      .catch((error) => {
        // Closing the first launch page is a quit, not an error.
        if (error.message !== "first-run-closed") {
          report(error);
          dialog.showErrorBox("Cannot open Nakama", error.message);
        }

        app.quit();
      });
    app.on("window-all-closed", () => {
      // The first launch page closes before the app window opens.
      if (started) {
        app.quit();
      }
    });
    app.on("before-quit", (event) => {
      quitting = true;

      if (localServer) {
        event.preventDefault();
        void localServer.stop().finally(() => app.exit());
      }
    });
  } else {
    app.quit();
  }
}
