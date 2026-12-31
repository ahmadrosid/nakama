import {
  cp,
  mkdir,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));

const output = join(root, "apps/desktop/dist/runtime");

if (
  !(
    (process.platform === "darwin" && process.arch === "arm64") ||
    (process.platform === "win32" && process.arch === "x64") ||
    (process.platform === "linux" && process.arch === "x64")
  )
) {
  throw new Error(
    "Build the desktop runtime on macOS ARM64, Windows x64 or Linux x64."
  );
}

// The temporary browser package opts into Code mode by staging a pinned driver.
const privateBrowser = process.env.NAKAMA_DESKTOP_PRIVATE_BROWSER;

const simulatorCompanion = process.env.NAKAMA_DESKTOP_SIMULATOR_COMPANION;

if (simulatorCompanion && process.platform !== "darwin") {
  throw new Error("The simulator runtime requires macOS.");
}

const codeMode =
  process.argv.includes("--code-mode") ||
  Boolean(privateBrowser || simulatorCompanion);

const web = Bun.spawn(
  [process.execPath, "run", "--filter", "@nakama/web", "build"],
  {
    cwd: root,
    env: codeMode ? { ...process.env, VITE_CODE_MODE: "1" } : process.env,
    stderr: "inherit",
    stdout: "inherit",
  }
);

if ((await web.exited) !== 0) {
  throw new Error("Web build failed");
}

// One file starts faster than thousands of modules; Docker runs the same build.
const serverBundle = Bun.spawn(
  [process.execPath, "run", "--filter", "@nakama/server", "build"],
  { cwd: root, stderr: "inherit", stdout: "inherit" }
);

if ((await serverBundle.exited) !== 0) {
  throw new Error("Server build failed");
}

await rm(output, { force: true, recursive: true });

await mkdir(join(output, "bin"), { recursive: true });

await cp(
  process.execPath,
  join(output, "bin", process.platform === "win32" ? "bun.exe" : "bun")
);

for (const name of ["package.json", "bun.lock"]) {
  await cp(join(root, name), join(output, name));
}

await mkdir(join(output, "patches"), { recursive: true });

await cp(
  join(root, "patches/@electron%2Fosx-sign@1.3.3.patch"),
  join(output, "patches/@electron%2Fosx-sign@1.3.3.patch")
);

// Only tracked runtime files: never package local .env files or development databases.
const tracked = Bun.spawnSync(
  [
    "git",
    "ls-files",
    "-z",
    "apps/server",
    "apps/platform",
    "packages",
    "patches",
  ],
  { cwd: root }
);

if (tracked.exitCode !== 0) {
  throw new Error("Build from a Git checkout of Nakama");
}

for (const file of tracked.stdout.toString().split("\0").filter(Boolean)) {
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(file)) {
    continue;
  }

  await mkdir(dirname(join(output, file)), { recursive: true });
  await cp(join(root, file), join(output, file));
}

// Keep every workspace manifest so the frozen lockfile stays valid.
for (const name of await readdir(join(root, "apps"))) {
  const manifest = join(root, "apps", name, "package.json");

  if (await Bun.file(manifest).exists()) {
    await mkdir(join(output, "apps", name), { recursive: true });
    await cp(manifest, join(output, "apps", name, "package.json"));
  }
}

// The app reads this to skip the setup wizard; release builds do not have it.
if (codeMode) {
  await writeFile(join(output, "code-mode"), "");
}

if (privateBrowser) {
  await cp(
    resolve(privateBrowser),
    join(
      output,
      "bin",
      process.platform === "win32" ? "agent-browser.exe" : "agent-browser"
    )
  );
}

if (simulatorCompanion) {
  const native = join(root, "apps/desktop/native/simulator");

  const build = Bun.spawn(
    [
      "go",
      "build",
      "-mod=readonly",
      "-trimpath",
      "-ldflags",
      "-s -w",
      "-o",
      join(output, "bin/nakama-simulator"),
      ".",
    ],
    {
      cwd: native,
      env: { ...process.env, CGO_ENABLED: "0" },
      stdout: "inherit",
      stderr: "inherit",
    }
  );

  if ((await build.exited) !== 0) {
    throw new Error("Simulator helper build failed.");
  }

  const companion = resolve(simulatorCompanion);
  const companionDir = dirname(companion);
  await cp(companion, join(output, "bin/idb_companion"));

  // idb v1.8.0 keeps its Swift libraries in Resources/ and its SwiftPM
  // resources in *.bundle folders beside idb_companion. The idb-repl and
  // sim-video tools beside it are not used.
  for (const entry of await readdir(companionDir, { withFileTypes: true })) {
    if (
      entry.isDirectory() &&
      (entry.name === "Resources" || entry.name.endsWith(".bundle"))
    ) {
      await cp(
        join(companionDir, entry.name),
        join(output, "bin", entry.name),
        {
          recursive: true,
          verbatimSymlinks: true,
        }
      );
    }
  }

  // Older releases keep the frameworks in @executable_path/../Frameworks.
  const frameworks = join(companionDir, "../Frameworks");

  if (await stat(frameworks).catch(() => null)) {
    await cp(frameworks, join(output, "Frameworks"), {
      recursive: true,
      verbatimSymlinks: true,
    });
  }

  await cp(join(native, "idb-LICENSE"), join(output, "bin/idb-LICENSE"));
}

for (const name of ["server", "web"]) {
  await cp(
    join(root, "apps", name, "dist"),
    join(output, "apps", name, "dist"),
    { recursive: true }
  );
}

const install = Bun.spawn(
  [
    process.execPath,
    "install",
    "--frozen-lockfile",
    "--production",
    "--ignore-scripts",
    // MakeAppx cannot package Bun's isolated dependency directory links.
    ...(process.platform === "win32" ? ["--linker", "hoisted"] : []),
    ...[
      "server",
      "automation",
      "telegram",
      "whatsapp",
      "discord",
      "slack",
      "teams",
    ].flatMap((name) => ["--filter", `@nakama/${name}`]),
  ],
  { cwd: output, stderr: "inherit", stdout: "inherit" }
);

if ((await install.exited) !== 0) {
  throw new Error("Runtime dependency installation failed");
}

if (process.platform !== "win32") {
  // The server bundle keeps this native package external, but only core has it.
  // Windows hoists it, so the bundle finds it there.
  const scope = join(output, "apps/server/node_modules/@firecrawl");
  await mkdir(scope, { recursive: true });
  await symlink(
    "../../../../packages/core/node_modules/@firecrawl/anydoc",
    join(scope, "anydoc")
  );
}

// The Codex and Claude Code binaries are more than half of the installer.
// Drop them: the server uses the CLI installed on the machine, or CODEX_PATH /
// CLAUDE_CODE_EXECUTABLE. The packages stay, so no dependency link breaks.
const target = `${process.platform}-${process.arch}`;

const server = createRequire(join(output, "apps/server/package.json"));

const codex = createRequire(
  createRequire(
    server.resolve("@agentclientprotocol/codex-acp/package.json")
  ).resolve("@openai/codex/package.json")
).resolve(`@openai/codex-${target}/package.json`);

const claude = createRequire(
  createRequire(
    server.resolve("@agentclientprotocol/claude-agent-acp/package.json")
  ).resolve("@anthropic-ai/claude-agent-sdk")
);

await rm(join(dirname(codex), "vendor"), { recursive: true });

// Bun installs both libc builds on Linux. One that stays makes the server treat
// Claude as bundled, so it would not look for the user's own CLI.
for (const name of process.platform === "linux"
  ? [target, `${target}-musl`]
  : [target]) {
  await rm(
    join(
      dirname(
        claude.resolve(`@anthropic-ai/claude-agent-sdk-${name}/package.json`)
      ),
      process.platform === "win32" ? "claude.exe" : "claude"
    )
  );
}

if (process.platform === "win32") {
  // Hoisting removes dependency links, but workspace packages remain junctions.
  // Replace those with real directories before electron-builder walks the files.
  const scope = join(output, "node_modules/@nakama");

  for (const entry of await readdir(scope, { withFileTypes: true })) {
    if (!entry.isSymbolicLink()) {
      continue;
    }

    const link = join(scope, entry.name);
    const target = await realpath(link);
    const staged = `${link}.msix-stage`;
    await cp(target, staged, { dereference: true, recursive: true });
    await rm(link, { force: true });
    await rename(staged, link);
  }
}

console.log(`Desktop runtime ready: ${resolve(output)}`);
