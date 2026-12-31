import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import type { AcpAgentConfig } from "@nakama/core";
import type { DatabaseAdapter } from "@nakama/db";
import { z } from "zod";

/**
 * Agents Nakama ships with. They are pinned in the runtime manifest, so each
 * one runs from node_modules: no download when a chat starts.
 */
const BUNDLED_AGENTS = [
  {
    id: "claude",
    label: "Claude",
    packageName: "@agentclientprotocol/claude-agent-acp",
  },
  {
    id: "codex",
    label: "Codex",
    packageName: "@agentclientprotocol/codex-acp",
  },
] as const;

/**
 * OpenCode has no separate ACP adapter: its own CLI speaks ACP. The profile
 * keeps the bare command, and `resolveAcpAgentLaunch` finds the binary when
 * the agent starts.
 */
const OPENCODE_AGENT = {
  agent: { args: ["acp"], command: "opencode" },
  id: "opencode",
  label: "OpenCode",
} as const;

export interface AcpAgentPreset {
  agent: AcpAgentConfig;
  id: string;
  label: string;
}

// A package can declare its bin as one path or as a map. Both become a map here.
const packageManifestSchema = z.object({
  bin: z
    .union([
      z.string().transform((entry) => ({ default: entry })),
      z.record(z.string(), z.string()),
    ])
    .optional(),
});

/** The agents a profile can pick, with bundled entry points resolved on this server. */
export function listAcpAgentPresets(): AcpAgentPreset[] {
  const bundled = BUNDLED_AGENTS.map(({ id, label, packageName }) => ({
    agent: resolveBundledAgent(packageName),
    id,
    label,
  }));

  return [
    ...bundled,
    {
      agent: {
        args: [...OPENCODE_AGENT.agent.args],
        command: OPENCODE_AGENT.agent.command,
      },
      id: OPENCODE_AGENT.id,
      label: OPENCODE_AGENT.label,
    },
  ];
}

/**
 * Runs the agent's JavaScript entry with the server's own Bun binary. The
 * entry comes from the package's `bin` field.
 */
function resolveBundledAgent(packageName: string): AcpAgentConfig {
  const require = createRequire(import.meta.url);
  const manifestPath = require.resolve(`${packageName}/package.json`);

  const manifest = packageManifestSchema.parse(
    JSON.parse(readFileSync(manifestPath, "utf8"))
  );

  const entry = Object.values(manifest.bin ?? {})[0];

  if (!entry) {
    throw new Error(`${packageName} has no bin entry.`);
  }

  return {
    args: [join(dirname(manifestPath), entry)],
    command: process.execPath,
  };
}

export interface AcpAgentLaunchCommand {
  args: string[];
  command: string;
  /** Set when the agent's own binary is not bundled and one was found on the host. */
  env?: Record<string, string>;
  /** Windows `.cmd` / `.bat` shims only run through a shell. */
  shell: boolean;
}

/** Only for tests: the server's own values are the default. */
export interface AcpAgentLaunchOptions {
  arch?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

/** Windows env names ignore case (`Path`); Linux and macOS names do not. */
function readEnv(
  host: Required<AcpAgentLaunchOptions>,
  name: string
): string | undefined {
  if (host.platform !== "win32") {
    return host.env[name];
  }

  const key = Object.keys(host.env).find(
    (entry) => entry.toUpperCase() === name.toUpperCase()
  );

  return key ? host.env[key] : undefined;
}

/**
 * The platform binary that `opencode-ai` installs as an optional dependency.
 * Its own bin is a stub until postinstall runs, and Nakama installs with
 * `--ignore-scripts`, so the platform package is the reliable path.
 */
function findOpencodePackageBinary(platform: NodeJS.Platform): string | null {
  const os = platform === "win32" ? "windows" : platform;
  const binary = platform === "win32" ? "opencode.exe" : "opencode";
  const base = `opencode-${os}-${process.arch}`;
  const require = createRequire(import.meta.url);

  // `-baseline` first: it runs on every x64 CPU. The plain x64 build needs
  // AVX2 and fails with `Illegal instruction` without it.
  for (const suffix of ["-baseline", "", "-baseline-musl", "-musl"]) {
    let manifest: string;

    try {
      manifest = require.resolve(`${base}${suffix}/package.json`);
    } catch {
      continue;
    }

    const path = join(dirname(manifest), "bin", binary);

    // A half-installed package has no binary. Fall through to PATH then.
    if (existsSync(path)) {
      return path;
    }
  }

  return null;
}

/**
 * The server PATH misses common install folders: the desktop app starts the
 * server with a minimal GUI PATH, and Docker keeps `bun add -g` binaries in
 * BUN_INSTALL_BIN.
 */
function agentSearchPath(host: Required<AcpAgentLaunchOptions>): string {
  const sep = host.platform === "win32" ? ";" : ":";

  const home =
    readEnv(host, host.platform === "win32" ? "USERPROFILE" : "HOME") ??
    homedir();

  const appData = readEnv(host, "APPDATA");

  const extras = [
    readEnv(host, "BUN_INSTALL_BIN"),
    join(home, ".bun", "bin"),
    join(home, ".opencode", "bin"),
    // Where the Claude Code native installer puts `claude`.
    join(home, ".local", "bin"),
    // npm's global bin on Windows, where `npm i -g` puts `.cmd` shims.
    ...(host.platform === "win32"
      ? [appData ? join(appData, "npm") : undefined]
      : ["/opt/homebrew/bin", "/usr/local/bin"]),
  ];

  return [readEnv(host, "PATH"), ...extras]
    .filter((entry): entry is string => Boolean(entry))
    .join(sep);
}

export const CODEX_NOT_INSTALLED_MESSAGE =
  "Codex can't run here yet: the Codex CLI isn't installed on this machine. Install the Codex CLI, or pick another chat agent for this profile. On Docker, use the -full image, or set CODEX_PATH to a codex binary.";

export const CLAUDE_NOT_INSTALLED_MESSAGE =
  "Claude can't run here yet: Claude Code isn't installed on this machine. Install Claude Code, or pick another chat agent for this profile. On Docker, use the -full image, or set CLAUDE_CODE_EXECUTABLE to a claude binary.";

const CODEX_TARGETS = new Map([
  ["darwin-arm64", "aarch64-apple-darwin"],
  ["darwin-x64", "x86_64-apple-darwin"],
  ["linux-arm64", "aarch64-unknown-linux-musl"],
  ["linux-x64", "x86_64-unknown-linux-musl"],
  ["win32-arm64", "aarch64-pc-windows-msvc"],
  ["win32-x64", "x86_64-pc-windows-msvc"],
]);

function codexHostKey(host: Required<AcpAgentLaunchOptions>): string {
  return `${host.platform === "android" ? "linux" : host.platform}-${host.arch}`;
}

/**
 * Whether the native Codex binary that codex-acp spawns is on this server.
 * The slim Docker image deletes `@openai/codex-<os>-<arch>` and keeps only
 * the JavaScript wrapper, which then exits 1 on every chat. An unknown
 * platform counts as installed, so Codex reports its own error there.
 */
function hasCodexBinary(
  codexAcpEntry: string,
  host: Required<AcpAgentLaunchOptions>
): boolean {
  return (
    !CODEX_TARGETS.has(codexHostKey(host)) ||
    findCodexBinary(codexAcpEntry, host) !== null
  );
}

/** The bundled native Codex binary. This follows the wrapper's own lookup. */
function findCodexBinary(
  codexAcpEntry: string,
  host: Required<AcpAgentLaunchOptions>
): string | null {
  const key = codexHostKey(host);
  const target = CODEX_TARGETS.get(key);

  if (!target) {
    return null;
  }

  let codexRoot: string;

  try {
    codexRoot = dirname(
      createRequire(codexAcpEntry).resolve("@openai/codex/package.json")
    );
  } catch {
    return null;
  }

  let vendorRoot = join(codexRoot, "vendor");

  try {
    vendorRoot = join(
      dirname(
        createRequire(join(codexRoot, "package.json")).resolve(
          `@openai/codex-${key}/package.json`
        )
      ),
      "vendor"
    );
  } catch {
    // Older Codex builds keep the binary in their own vendor folder.
  }

  const binary = join(
    vendorRoot,
    target,
    "bin",
    host.platform === "win32" ? "codex.exe" : "codex"
  );

  return existsSync(binary) ? binary : null;
}

function hasClaudeBinary(
  claudeAcpEntry: string,
  host: Required<AcpAgentLaunchOptions>
): boolean {
  return findClaudeBinary(claudeAcpEntry, host) !== null;
}

/**
 * The native Claude binary that claude-agent-acp spawns. The desktop app and
 * the slim Docker image drop it. This follows the adapter's own lookup: the
 * platform package of the Claude Agent SDK, with both libc builds on Linux.
 */
function findClaudeBinary(
  claudeAcpEntry: string,
  host: Required<AcpAgentLaunchOptions>
): string | null {
  let sdk: string;

  try {
    sdk = createRequire(claudeAcpEntry).resolve(
      "@anthropic-ai/claude-agent-sdk"
    );
  } catch {
    return null;
  }

  const base = `@anthropic-ai/claude-agent-sdk-${host.platform}-${host.arch}`;
  const binary = host.platform === "win32" ? "claude.exe" : "claude";
  const require = createRequire(sdk);

  for (const name of host.platform === "linux"
    ? [base, `${base}-musl`]
    : [base]) {
    let path: string;

    try {
      path = join(dirname(require.resolve(`${name}/package.json`)), binary);
    } catch {
      continue;
    }

    if (existsSync(path)) {
      return path;
    }
  }

  return null;
}

/**
 * A saved Claude or Codex agent runs the bundled adapter entry, and the
 * adapter spawns a native binary. Its env variable replaces the bundled binary.
 */
const ADAPTER_BINARIES = [
  {
    command: "codex",
    envName: "CODEX_PATH",
    locate: findCodexBinary,
    has: hasCodexBinary,
    message: CODEX_NOT_INSTALLED_MESSAGE,
    pattern: /[\\/]@agentclientprotocol[\\/]codex-acp[\\/]/,
    // codex-acp starts a `.cmd` shim through cross-spawn.
    windowsCommand: "codex",
  },
  {
    command: "claude",
    envName: "CLAUDE_CODE_EXECUTABLE",
    locate: findClaudeBinary,
    has: hasClaudeBinary,
    message: CLAUDE_NOT_INSTALLED_MESSAGE,
    pattern: /[\\/]@agentclientprotocol[\\/]claude-agent-acp[\\/]/,
    // The Claude SDK starts the binary without a shell, so a `.cmd` shim fails.
    windowsCommand: "claude.exe",
  },
];

/**
 * The env that points the adapter to the CLI installed on this machine, when
 * the adapter's binary is not bundled and no env variable names one.
 */
function hostBinaryEnv(
  agent: AcpAgentConfig,
  host: Required<AcpAgentLaunchOptions>
): Record<string, string> | undefined {
  for (const bundled of ADAPTER_BINARIES) {
    const entry = agent.args.find((arg) => bundled.pattern.test(arg));

    if (!entry || readEnv(host, bundled.envName) || bundled.has(entry, host)) {
      continue;
    }

    const path = agentSearchPath(host);

    // Only the desktop app drops the binaries for the user's own CLI. On a
    // server, a folder that members can write to must not supply the binary.
    const installed =
      readEnv(host, "NAKAMA_DESKTOP") === "1"
        ? Bun.which(
            host.platform === "win32"
              ? bundled.windowsCommand
              : bundled.command,
            { PATH: path }
          )
        : null;

    if (!installed) {
      throw new Error(bundled.message);
    }

    // An npm-installed CLI is a Node script: it needs `node` from the same
    // folders. Windows keeps its own `Path`, which GUI apps get in full.
    if (host.platform === "win32") {
      return { [bundled.envName]: installed };
    }

    return { [bundled.envName]: installed, PATH: path };
  }
}

/**
 * A profile keeps the full paths of its bundled agent. Those paths move with
 * the app: an AppImage mounts in a new folder on each start. An agent whose
 * adapter is gone gets the paths of this server; any other stays as saved.
 */
function relocateBundledAgent(agent: AcpAgentConfig): AcpAgentConfig {
  for (const [index, arg] of agent.args.entries()) {
    const id = ADAPTER_BINARIES.find(({ pattern }) =>
      pattern.test(arg)
    )?.command;

    const bundled = BUNDLED_AGENTS.find((entry) => entry.id === id);

    if (bundled && isAbsolute(arg) && !existsSync(arg)) {
      const current = resolveBundledAgent(bundled.packageName);

      return {
        ...agent,
        args: agent.args.with(index, current.args[0] ?? arg),
        command:
          isBareCommand(agent.command) || existsSync(agent.command)
            ? agent.command
            : current.command,
      };
    }
  }

  return agent;
}

/** Runs at startup, before anything starts or shows a saved agent. */
export async function relocateSavedAcpAgents(
  db: Pick<DatabaseAdapter, "listProfiles" | "upsertProfile">
): Promise<void> {
  for (const profile of await db.listProfiles()) {
    if (!profile.acpAgent) {
      continue;
    }

    const acpAgent = relocateBundledAgent(profile.acpAgent);

    if (acpAgent !== profile.acpAgent) {
      await db.upsertProfile({ ...profile, acpAgent });
    }
  }
}

function isBareCommand(command: string): boolean {
  return !/[\\/]/.test(command);
}

/**
 * Turns a profile's saved agent into the command to spawn. Bundled agents
 * already carry absolute paths. A bare command (`opencode`, `gemini`) is found
 * here, at start time, so the preset stays the same whether or not the agent
 * is installed yet.
 */
export function resolveAcpAgentLaunch(
  agent: AcpAgentConfig,
  options: AcpAgentLaunchOptions = {}
): AcpAgentLaunchCommand {
  const host: Required<AcpAgentLaunchOptions> = {
    arch: options.arch ?? process.arch,
    env: options.env ?? process.env,
    platform: options.platform ?? process.platform,
  };

  const env = hostBinaryEnv(agent, host);
  const hostBinary = env ? { env } : {};

  const isOpencode = agent.command === OPENCODE_AGENT.agent.command;

  const found =
    (isOpencode
      ? readEnv(host, "OPENCODE_PATH") ||
        findOpencodePackageBinary(host.platform)
      : null) ||
    (isBareCommand(agent.command)
      ? Bun.which(agent.command, { PATH: agentSearchPath(host) })
      : agent.command);

  if (!found) {
    if (isOpencode) {
      throw new Error(
        "OpenCode is not installed on the Nakama server. Install opencode-ai (OpenCode 0.15.10 or later), or set OPENCODE_PATH to the opencode binary."
      );
    }

    // Spawn fails with ENOENT, and the start error names the command.
    return { args: agent.args, command: agent.command, shell: false };
  }

  if (host.platform === "win32" && /\.(?:cmd|bat)$/i.test(found)) {
    // Same as codex-acp with CODEX_PATH: one quoted command line for cmd.exe.
    return {
      args: [],
      command: [`"${found}"`, ...agent.args].join(" "),
      shell: true,
      ...hostBinary,
    };
  }

  return { args: agent.args, command: found, shell: false, ...hostBinary };
}

/**
 * Whether this server can start the agent: its binary is bundled, set by env,
 * or found on PATH. A cloud install without the CLI answers false.
 */
export function isAcpAgentInstalled(
  agent: AcpAgentConfig,
  options: AcpAgentLaunchOptions = {}
): boolean {
  let launch: AcpAgentLaunchCommand;

  try {
    launch = resolveAcpAgentLaunch(agent, options);
  } catch {
    // resolveAcpAgentLaunch throws only when the binary is missing.
    return false;
  }

  // A bare command that was not found comes back unchanged and fails to spawn.
  return launch.shell || !isBareCommand(launch.command);
}

/**
 * The native CLI behind a bundled Claude or Codex agent, for a one-shot read
 * such as plan limits. The same lookup as a chat: the env variable, then the
 * bundled binary, then the desktop user's own CLI. Null when the agent is not
 * one of them or its CLI is not on this server.
 */
export function resolveCodingAgentCli(
  agent: AcpAgentConfig,
  options: AcpAgentLaunchOptions = {}
): { command: string; env?: Record<string, string> } | null {
  const host: Required<AcpAgentLaunchOptions> = {
    arch: options.arch ?? process.arch,
    env: options.env ?? process.env,
    platform: options.platform ?? process.platform,
  };

  for (const bundled of ADAPTER_BINARIES) {
    const entry = agent.args.find((arg) => bundled.pattern.test(arg));

    if (!entry) {
      continue;
    }

    const command =
      readEnv(host, bundled.envName) || bundled.locate(entry, host);

    if (command) {
      return { command };
    }

    let env: Record<string, string> | undefined;

    try {
      env = hostBinaryEnv(agent, host);
    } catch {
      // hostBinaryEnv throws only when the binary is missing.
      return null;
    }

    const installed = env?.[bundled.envName];

    return installed ? { command: installed, env } : null;
  }

  return null;
}
