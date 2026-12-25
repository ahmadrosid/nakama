import { mkdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

// Runs this checkout's Nakama server as the desktop app runs it, the web dev
// server on top of it, and opens Electron on that, so web edits reload in the
// desktop window. A server another checkout already runs is never reused: it
// may lack this checkout's routes. With NAKAMA_DESKTOP_URL set, it opens
// Electron on that URL and starts nothing.
const root = fileURLToPath(new URL("../../../", import.meta.url));

// By path: this package does not depend on @nakama/core.
const { withDevSecretsKey } = await import(
  join(root, "packages/core/src/dev-secrets-key.ts")
);

const desktopRoot = fileURLToPath(new URL("../", import.meta.url));

// A free port of our own: another checkout's dev server may hold 3003.
const probe = Bun.listen({
  hostname: "localhost",
  port: 0,
  socket: { data() {} },
});

const webPort = probe.port;

probe.stop(true);

const webUrl = `http://localhost:${webPort}`;

const remoteUrl = process.env.NAKAMA_DESKTOP_URL;

// Its own data, so it never shares a database or workers with a server that
// runs on `~/.nakama`.
const dataDir = join(homedir(), ".nakama-desktop-dev-source");

// The Code mode browser panel: the absolute path of a patched agent-browser
// (see the README). The server and Electron reach each other through this
// process, so it is only for the local server.
const browserDriver = process.env.NAKAMA_DESKTOP_PRIVATE_BROWSER;

if (
  browserDriver &&
  (remoteUrl ||
    !isAbsolute(browserDriver) ||
    !statSync(browserDriver, { throwIfNoEntry: false })?.isFile())
) {
  throw new Error(
    "Set NAKAMA_DESKTOP_PRIVATE_BROWSER to the absolute path of agent-browser, without NAKAMA_DESKTOP_URL."
  );
}

// The Code mode Simulator panel: the absolute path of idb_companion (see the
// README). It runs where it is; only the Nakama helper is built here. Unset,
// it is found in ~/.local/share/idb-companion or on PATH, by its real path
// because it loads its libraries from beside itself.
function findCompanion() {
  if (remoteUrl || process.platform !== "darwin") {
    return;
  }

  const found = [
    join(homedir(), ".local/share/idb-companion/idb_companion"),
    Bun.which("idb_companion"),
  ].find((path) => path && statSync(path, { throwIfNoEntry: false })?.isFile());

  return found ? realpathSync(found) : undefined;
}

const simulatorCompanion =
  process.env.NAKAMA_DESKTOP_SIMULATOR_COMPANION || findCompanion();

if (
  simulatorCompanion &&
  (remoteUrl ||
    process.platform !== "darwin" ||
    !isAbsolute(simulatorCompanion) ||
    !statSync(simulatorCompanion, { throwIfNoEntry: false })?.isFile())
) {
  throw new Error(
    "Set NAKAMA_DESKTOP_SIMULATOR_COMPANION to the absolute path of idb_companion on macOS, without NAKAMA_DESKTOP_URL."
  );
}

const simulatorHelper = join(
  desktopRoot,
  "dist/dev-simulator/nakama-simulator"
);

if (simulatorCompanion) {
  const build = Bun.spawn(
    ["go", "build", "-mod=readonly", "-trimpath", "-o", simulatorHelper, "."],
    {
      cwd: join(desktopRoot, "native/simulator"),
      env: { ...process.env, CGO_ENABLED: "0" },
      stderr: "inherit",
      stdout: "inherit",
    }
  );

  if ((await build.exited) !== 0) {
    throw new Error("Simulator helper build failed.");
  }
}

let server = null;

let web = null;

let electron = null;

function stop() {
  electron?.kill();
  web?.kill();
  server?.kill();
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    stop();
    process.exit(0);
  });
}

if (!remoteUrl) {
  mkdirSync(join(dataDir, "sqlite"), { recursive: true });

  const serverUrl = await new Promise((resolve, reject) => {
    // The desktop server only runs with a parent channel, and reports its
    // address on it.
    server = Bun.spawn(
      [process.execPath, "run", join(root, "apps/server/src/index.ts")],
      {
        cwd: root,
        env: {
          ...withDevSecretsKey(),
          DATABASE_URL: `file:${join(dataDir, "sqlite/nakama.sqlite")}`,
          NAKAMA_CONFIG_DIR: dataDir,
          NAKAMA_DESKTOP: "1",
          NAKAMA_DESKTOP_CODE_MODE: "1",
          NAKAMA_DESKTOP_PRIVATE_BROWSER: browserDriver ? "1" : "0",
          NAKAMA_DESKTOP_SIMULATOR: simulatorCompanion ? "1" : "0",
          NAKAMA_HOST: "127.0.0.1",
          NAKAMA_PORT: "0",
        },
        ipc(message) {
          if (message?.type === "nakama-ready") {
            resolve(message.url);
          } else if (
            message?.type === "code-browser-command" ||
            message?.type === "code-simulator-command" ||
            message?.type === "code-simulator-turn-ended" ||
            message?.type === "nakama:simulator-grant"
          ) {
            electron?.send(message);
          }
        },
        stderr: "inherit",
        stdin: "ignore",
        stdout: "inherit",
      }
    );

    void server.exited.then((code) =>
      reject(new Error(`Nakama server stopped before it was ready (${code}).`))
    );
  }).catch((error) => {
    stop();
    throw error;
  });

  web = Bun.spawn([process.execPath, "run", "dev:web"], {
    cwd: root,
    env: {
      ...process.env,
      NAKAMA_SERVER_URL: serverUrl,
      NAKAMA_WEB_PORT: String(webPort),
      VITE_CODE_MODE: "1",
    },
    stderr: "inherit",
    stdin: "ignore",
    stdout: "inherit",
  });
}

void server?.exited.then((code) => {
  console.error(`Nakama server stopped (${code}).`);
  stop();
  process.exit(1);
});

void web?.exited.then((code) => {
  if (!electron) {
    console.error(`Web dev server stopped before it was ready (${code}).`);
    stop();
    process.exit(1);
  }
});

async function webReady() {
  try {
    return (await fetch(webUrl)).ok;
  } catch {
    return false;
  }
}

const deadline = Date.now() + 120_000;

while (web && !(await webReady())) {
  if (Date.now() > deadline) {
    stop();
    throw new Error(`Web dev server did not start at ${webUrl}.`);
  }

  await Bun.sleep(500);
}

const electronEnv = {
  ...process.env,
  NAKAMA_DESKTOP_URL: remoteUrl ?? `${webUrl}/chat`,
};

// The app signs its window in to this computer's account, which needs the
// server's local token. Not for a server somewhere else.
if (!remoteUrl) {
  electronEnv.NAKAMA_DEV_DATA_DIR = dataDir;
}

// A DevTools port lets an agent drive and screenshot the window. Off unless
// set, and bound to 127.0.0.1 by Chromium.
const debugPort = process.env.NAKAMA_DESKTOP_DEBUG_PORT;

if (!browserDriver) {
  delete electronEnv.NAKAMA_DESKTOP_PRIVATE_BROWSER;
}

if (simulatorCompanion) {
  electronEnv.NAKAMA_DESKTOP_SIMULATOR_COMPANION = simulatorCompanion;
  electronEnv.NAKAMA_DESKTOP_SIMULATOR_HELPER = simulatorHelper;
} else {
  delete electronEnv.NAKAMA_DESKTOP_SIMULATOR_COMPANION;
}

// The browser and the simulator talk to the server through this process.
const channel = Boolean(browserDriver || simulatorCompanion);

electron = Bun.spawn(
  [
    // The npm `electron` script starts the app as its own child, so the
    // channel needs the app binary itself.
    channel
      ? (await import("electron")).default
      : process.platform === "win32"
        ? "electron.cmd"
        : "electron",
    ".",
    ...(debugPort ? [`--remote-debugging-port=${debugPort}`] : []),
  ],
  {
    cwd: desktopRoot,
    env: electronEnv,
    // Browser and simulator results go back to the server that asked.
    ...(channel && {
      ipc(message) {
        if (
          message?.type === "code-browser-result" ||
          message?.type === "code-simulator-result"
        ) {
          server?.send(message);
        }
      },
      serialization: "json",
    }),
    stderr: "inherit",
    stdin: "inherit",
    stdout: "inherit",
  }
);

const code = await electron.exited;

stop();

process.exit(code ?? 0);
