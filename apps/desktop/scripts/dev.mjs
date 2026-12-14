import { fileURLToPath } from "node:url";

// Runs the web dev server (it starts the Nakama server when none runs) and
// opens Electron on it, so web edits reload in the desktop window. With
// NAKAMA_DESKTOP_URL set, it opens Electron on that URL and starts nothing.
const root = fileURLToPath(new URL("../../../", import.meta.url));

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

const web = remoteUrl
  ? null
  : Bun.spawn([process.execPath, "run", "dev:web"], {
      cwd: root,
      env: {
        ...process.env,
        NAKAMA_WEB_PORT: String(webPort),
        VITE_CODE_MODE: "1",
      },
      stderr: "inherit",
      stdin: "ignore",
      stdout: "inherit",
    });

let electron = null;

function stop() {
  electron?.kill();
  web?.kill();
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    stop();
    process.exit(0);
  });
}

void web?.exited.then((code) => {
  if (!electron) {
    console.error(`Web dev server stopped before it was ready (${code}).`);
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

electron = Bun.spawn(
  [process.platform === "win32" ? "electron.cmd" : "electron", "."],
  {
    cwd: desktopRoot,
    env: {
      ...process.env,
      NAKAMA_DESKTOP_URL: remoteUrl ?? `${webUrl}/chat`,
    },
    stderr: "inherit",
    stdin: "inherit",
    stdout: "inherit",
  }
);

const code = await electron.exited;

stop();

process.exit(code ?? 0);
