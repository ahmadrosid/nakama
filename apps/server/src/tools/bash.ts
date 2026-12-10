import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import {
  mkdir,
  readdir,
  realpath,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import {
  comparablePath,
  getProfileSoulDir,
  getUserConfigDir,
  guardFilePath,
  resolveWithRealpath,
  type ToolContext,
  type ToolDefinition,
} from "@nakama/core";
import { getToolExecutionEnv } from "../lib/ensure-process-path";
import { mergeCodingAgentSpawnEnv } from "../services/coding-agent-spawn-env";
import { killProcessTree } from "../services/custom-tool-subprocess";
import {
  isTenantBashEnabled,
  resolveBashBackend,
  TENANT_BASH_DISABLED,
} from "./bash-config";
import { remoteBashDescription, runRemoteBash } from "./bash-remote";
import {
  commandLooksLikeCursorAgent,
  formatCodingAgentBashStdout,
} from "./cursor-agent-output";

const DEFAULT_TIMEOUT_MS = 30_000;

const MAX_TIMEOUT_MS = 30 * 60_000;

const MAX_OUTPUT_CHARS = 32_000;

const EXIT_STDIO_GRACE_MS = 100;

/** In-memory capture for coding-agent runs before summarize / keep-tail. */
const CODING_AGENT_MAX_CAPTURE_CHARS = 5_000_000;

/** Keep the newest N coding-agent logs; prune the rest after each write. */
const CODING_AGENT_LOG_RETENTION = 10;

export interface BashInput {
  codingAgent?: boolean;
  command: string;
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
}

export interface BashOutput {
  exitCode: number | null;
  stderr: string;
  stdout: string;
  timedOut: boolean;
}

interface BashRunOptions {
  workspaceRoot?: string;
}

interface ShellRunOptions {
  codingAgentMode: boolean;
  signal?: AbortSignal;
  workspaceRoot: string;
}

const BASH_TOOL_DESCRIPTION_BASE =
  "Run a one-off shell command and return stdout, stderr, and exit code. In local CLI sessions, commands start in the directory where the CLI was launched; otherwise they start in the active profile workspace. Do not use this to create persistent tools, tool files, shell wrappers, or .sh scripts. If the user wants a reusable tool, translate shell examples into JavaScript instead.";

function bashToolDescription(): string {
  if (resolveBashBackend() === "remote") {
    return `${BASH_TOOL_DESCRIPTION_BASE} ${remoteBashDescription()}`;
  }

  return `${BASH_TOOL_DESCRIPTION_BASE} Host execution is unrestricted by Nakama and uses the server process's OS permissions. Commands can access files outside the profile workspace, including other profiles' files when OS permissions allow. Assign host bash only to trusted profiles.`;
}

export const bashTool: ToolDefinition<BashInput, BashOutput> = {
  description: bashToolDescription(),
  name: "bash",
  parameters: {
    additionalProperties: false,
    properties: {
      codingAgent: {
        description:
          "When true, Nakama merges coding-agent spawn env (provider passthrough) for this command.",
        type: "boolean",
      },
      command: { description: "Shell command to run.", type: "string" },
      cwd: {
        description:
          "Optional working directory within the active shell workspace. Defaults to the CLI launch directory in local CLI sessions, or the profile workspace otherwise.",
        type: "string",
      },
      env: {
        additionalProperties: { type: "string" },
        description:
          "Optional environment variables to merge into the spawned shell process.",
        type: "object",
      },
      timeoutMs: {
        description:
          "Timeout in milliseconds. Defaults to 30000, max 1800000 (30 minutes).",
        type: "number",
      },
    },
    required: ["command"],
    type: "object",
  },
  run(input, context) {
    return runBash(input, context);
  },
};

export async function runBash(
  input: BashInput,
  context: ToolContext,
  options: BashRunOptions = {}
): Promise<BashOutput> {
  const profileId = context.profileId?.trim();
  const orgId = context.orgId?.trim();

  if (!profileId) {
    throw new Error("profileId is required.");
  }

  if (!orgId) {
    throw new Error("orgId is required.");
  }

  // Seeding and assignment also drop bash when it is off, but a profile can
  // still hold it from before (or via clone), so this is the gate that counts.
  // The CLI channel is the operator's own terminal.
  if (context.channel !== "cli" && !isTenantBashEnabled()) {
    throw new Error(TENANT_BASH_DISABLED);
  }

  const command = input.command.trim();

  if (!command) {
    throw new Error("command is required.");
  }

  const codingAgentMode =
    input.codingAgent === true || commandLooksLikeCursorAgent(command);

  // The CLI channel stays on host bash: it is the operator's own terminal.
  if (context.channel !== "cli" && resolveBashBackend() === "remote") {
    return runRemoteBash({
      codingAgent: codingAgentMode,
      command,
      cwd: input.cwd,
      env: input.env,
      orgId,
      profileId,
      signal: context.signal,
      timeoutMs: readTimeout(input.timeoutMs),
    });
  }

  const codingWorkspace =
    context.channel === "cli" || codingAgentMode
      ? context.codingWorkspaceRoot
      : undefined;

  const workspaceRoot = await resolveWorkspaceRoot(
    options.workspaceRoot ??
      codingWorkspace ??
      context.workspaceRoot ??
      getProfileSoulDir(orgId, profileId)
  );

  const rawCwd = input.cwd?.trim() ?? "";

  const cwd = rawCwd
    ? (
        await guardFilePath(rawCwd, workspaceRoot, undefined, {
          allowedDirs: [workspaceRoot],
          cwd: workspaceRoot,
        })
      ).resolved
    : workspaceRoot;

  const timeoutMs = readTimeout(input.timeoutMs);
  const env = input.env ?? {};

  refuseNakamaStateAccess(
    command,
    cwd,
    [workspaceRoot, getProfileSoulDir(orgId, profileId)],
    env
  );

  return runShellCommand(command, cwd, timeoutMs, env, {
    codingAgentMode,
    signal: context.signal,
    workspaceRoot,
  });
}

/** Names that only Nakama's own secret state uses, refused wherever they appear. */
const NAKAMA_SECRET_FILE_PATTERN =
  /(?:^|[\s/=:<>(`])(?:config\.ini|local-auth-token|tool-credentials\.key|whatsapp-context-token|nakama\.(?:sqlite|db))(?=$|[\s;|&)<>`])/i;

/** Credential or database shapes, refused when the command also reaches the config dir. */
const NAKAMA_STATE_PATTERN =
  /\.(?:sqlite3?|db|ini|key)\b|\bsqlite3\b|token|\/auth\b/i;

const OTHER_WORKSPACE_REFUSAL =
  "Refused: this command reaches into Nakama's org data outside this profile's workspace. Bash can only read this profile's own files. Use the Nakama tools assigned to this profile for anything else.";

const NAKAMA_STATE_REFUSAL =
  "Refused: this command reads Nakama's internal state (local auth token, config.ini, credential keys, or server SQLite databases). The bash tool cannot call the Nakama API or read its databases. Use the Nakama tools assigned to this profile; if no tool fits, tell the user what is missing.";

const UNRESOLVED_COMMAND_REFUSAL =
  "Refused: this command uses eval, a directory change or source outside this profile's workspace, or dynamic shell expansion that the bash gate cannot resolve safely. Use literal workspace paths or the Nakama tools assigned to this profile.";

const REFUSED_CMD_RE =
  /^(?:eval|pushd|popd|builtin|command|exec|declare|typeset|local|readonly|read|mapfile|readarray)$/;

const BREAK_WORD_RE =
  /^(?:then|do|else|elif|fi|done|esac|if|while|until|case|in|[{}]|!|time|nohup)$/;

const OP_RE =
  /^(?:\d*[<>]\(|\d*(?:<<<|<<-|<<|>>|<>|<&|>&|[<>])|&>>|&>|&&|\|\||\|&|;;|[;|&()\n])/;

const DOUBLE_DOT_RE = /(?:^|[\\/])\.\.(?:$|[\\/])/;

/**
 * Defense in depth, not a sandbox: refuse Nakama secret files, config-dir
 * state access, workspace escapes, and unpinned dynamic expansion.
 */
function refuseNakamaStateAccess(
  command: string,
  cwd: string,
  workspaceDirs: string[],
  env: Record<string, string> = {}
): void {
  if (env.CDPATH?.trim()) {
    throw new Error(UNRESOLVED_COMMAND_REFUSAL);
  }

  const configDir = path.resolve(getUserConfigDir());
  const configRoots = [configDir, resolveWithRealpath(configDir)];
  const homeDir = env.HOME ? path.resolve(env.HOME) : homedir();
  const initialCwd = path.resolve(cwd);

  // Exclude config roots and their ancestors so pinning never covers .nakama.
  const pinDirs = workspaceDirs
    .flatMap((d) => [path.resolve(d), resolveWithRealpath(d)])
    .filter((d) => !configRoots.some((r) => isInsideDir(r, d)));

  const exemptDirs = pinDirs.filter((d) =>
    configRoots.some((r) => isInsideDir(d, r) && d !== r)
  );

  const orgsScopes = configRoots.map((r) => path.join(r, "orgs"));
  const orgsSegs = orgsScopes.map(pathSegments);
  const rootSegs = configRoots.map(pathSegments);

  const prefixes = [
    "$NAKAMA_CONFIG_DIR",
    ...configRoots.map((r) => r.replaceAll("\\", "/")),
    ...[homedir(), homeDir].flatMap((b) => {
      const r = path.relative(b, configDir).replaceAll("\\", "/");

      return r && !r.startsWith("..") ? [`~/${r}`, `$HOME/${r}`] : [];
    }),
  ];

  const configPathRe = new RegExp(
    `(?:${[...new Set(prefixes)].map(escapeRegExpChar).join("|")})(/[^\\s;|&<>()\`"']*)?(?=$|[\\s;|&<>()\`"'])`,
    "g"
  );

  let branched = false;
  let cwds = [initialCwd];
  let subDepth = 0;
  let reachesConfig = false;
  let sawStatePattern = false;
  const globVars = new Set<string>();

  let vars = new Map<string, string[] | null>([
    ["HOME", [homeDir]],
    ["NAKAMA_CONFIG_DIR", [env.NAKAMA_CONFIG_DIR ?? configDir]],
  ]);

  const checkPath = (target: string) => {
    if (
      !configRoots.some((r) => isInsideDir(target, r)) ||
      exemptDirs.some((d) => isInsideDir(target, d))
    ) {
      return;
    }

    // Include configDir itself because `ls ~/.nakama` or `grep -r x ~/.nakama` reads orgs/.
    if (
      orgsScopes.some((o) => isInsideDir(target, o) || isInsideDir(o, target))
    ) {
      throw new Error(OTHER_WORKSPACE_REFUSAL);
    }

    reachesConfig = true;
  };

  const checkLiteral = (text: string) => {
    const norm = text.replaceAll("\\", "/");

    if (NAKAMA_SECRET_FILE_PATTERN.test(norm)) {
      throw new Error(NAKAMA_STATE_REFUSAL);
    }

    // Substitution output concatenated onto a workspace prefix can climb out via `..`.
    if (subDepth > 0 && DOUBLE_DOT_RE.test(norm)) {
      throw new Error(UNRESOLVED_COMMAND_REFUSAL);
    }

    sawStatePattern ||= NAKAMA_STATE_PATTERN.test(norm);

    for (const m of norm.matchAll(configPathRe)) {
      checkPath(path.join(configDir, m[1] ?? ""));
    }
  };

  const checkCandidate = (value: string, hasGlob: boolean) => {
    checkLiteral(value);
    const exp = expandHomePrefix(value, homeDir);

    for (const alt of hasGlob && hasGlobChars(exp)
      ? expandBraces(exp)
      : [exp]) {
      if (alt !== exp) {
        checkLiteral(alt);
      }

      for (const dir of cwds) {
        const p = path.resolve(dir, alt);

        if (!(hasGlob && hasGlobChars(alt))) {
          checkPath(p);
        } else if (
          orgsSegs.some((s) => globWordReachesScope(p, s, exemptDirs))
        ) {
          throw new Error(OTHER_WORKSPACE_REFUSAL);
        } else if (
          rootSegs.some((s) => globWordReachesScope(p, s, exemptDirs))
        ) {
          // The state patterns test literal text, so `config.in[i]` slips past them.
          throw new Error(NAKAMA_STATE_REFUSAL);
        }
      }
    }
  };

  const isWsPath = (raw: string, mode: "exact" | "glob" | "prefix") => {
    if (!raw || /^~[^/]/.test(raw)) {
      return false;
    }

    const exp = expandHomePrefix(raw, homeDir);

    return (mode === "glob" ? expandBraces(exp) : [exp]).every((alt) =>
      cwds.every((dir) => {
        const p = path.resolve(dir, alt);

        return mode === "exact"
          ? pinDirs.some((pin) => isInsideDir(p, pin))
          : isPathPinnedToDirs(p, pinDirs, mode === "prefix");
      })
    );
  };

  const resolveWord = (
    raw: string,
    mode: "arg" | "cmd" | "heredoc" | "raw" = "raw"
  ) => {
    const isHeredoc = mode === "heredoc";
    let inDq = isHeredoc;
    let hasUnresolved = false;
    let hasGlob = false;
    let prefixGlob = false;
    let usedVar = false;
    let trailing = "";
    let values = [""];

    const addLit = (text: string, unquoted: boolean) => {
      if (hasUnresolved) {
        trailing += text;
      } else {
        const glob = unquoted && hasGlobChars(text);
        prefixGlob ||= glob;
        hasGlob ||= glob;
        values = values.map((v) => `${v}${text}`);
      }
    };

    const markDyn = () => {
      hasUnresolved = true;
      trailing += "\0";
    };

    for (let i = 0; i < raw.length; i += 1) {
      const ch = raw[i]!;

      if (!inDq && i === 0 && ch === "~" && raw[1] && raw[1] !== "/") {
        markDyn();
      } else if (ch === "'" && !inDq) {
        const end = raw.indexOf("'", i + 1);
        addLit(raw.slice(i + 1, end === -1 ? undefined : end), false);
        i = end === -1 ? raw.length : end;
      } else if (ch === '"' && !isHeredoc) {
        inDq = !inDq;
      } else if (ch === "\\") {
        const next = raw[i + 1];

        if (!isHeredoc && next === "\n") {
          i += 1;
        } else {
          const esc =
            !inDq ||
            (!isHeredoc && next === '"') ||
            (next !== undefined && /[$`\\]/.test(next));

          addLit(esc ? (next ?? "\\") : "\\", false);
          i += esc && next !== undefined ? 1 : 0;
        }
      } else if (ch === "`" || (ch === "$" && raw[i + 1] === "(")) {
        if (ch === "$" && raw[i + 2] === "(") {
          throw new Error(UNRESOLVED_COMMAND_REFUSAL);
        }

        const bt = ch === "`";
        const sub = scanSub(raw, i + (bt ? 1 : 2), bt ? "`" : ")", inDq);
        const saved = [vars, cwds] as const;
        [vars, cwds] = [new Map(vars), cwds.slice()];
        subDepth += 1;
        checkCommand(sub.inner);
        subDepth -= 1;
        [vars, cwds] = saved;
        markDyn();
        i = sub.nextIndex - 1;
      } else if (ch === "$") {
        const next = raw[i + 1] ?? "";

        if (!inDq && next === "'") {
          throw new Error(UNRESOLVED_COMMAND_REFUSAL);
        } else if (!inDq && next === '"') {
          inDq = true;
          i += 1;
        } else if (/^[{A-Za-z_$!?#*@0-9-]$/.test(next)) {
          const sub = next === "{" ? scanSub(raw, i + 2, "}") : null;

          const expr = sub
            ? sub.inner
            : (/^[A-Za-z_]\w*/.exec(raw.slice(i + 1))?.[0] ?? next);

          i = (sub ? sub.nextIndex : i + 1 + expr.length) - 1;

          if (/^[$!?#-]$/.test(expr)) {
            addLit("0", false);
          } else if (/^[0-9*@]$/.test(expr)) {
            markDyn();
          } else if (/^[A-Za-z_]\w*$/.test(expr)) {
            usedVar = true;
            const bound = expr === "PWD" ? cwds : vars.get(expr);

            if (!bound) {
              markDyn();
            } else if (hasUnresolved) {
              trailing +=
                bound.length === 1 ? bound[0]! : `\0${bound.join("\0")}\0`;
            } else {
              const valGlob =
                globVars.has(expr) || (!inDq && bound.some(hasGlobChars));

              prefixGlob ||= !inDq && valGlob;
              hasGlob ||= valGlob;
              values = values.flatMap((l) => bound.map((r) => `${l}${r}`));

              if (
                values.length > MAX_BRACE_ALTERNATIVES ||
                values.some((v) => v.length > 8192)
              ) {
                throw new Error(NAKAMA_STATE_REFUSAL);
              }
            }
          } else {
            subDepth += 1;
            resolveWord(expr, "heredoc");
            subDepth -= 1;
            markDyn();
          }
        } else {
          addLit("$", !inDq);
        }
      } else {
        addLit(ch, !inDq);
      }
    }

    if (hasUnresolved) {
      // Check literal parts even when unresolved so secrets still get caught.
      checkLiteral(`${values.join(" ")} ${trailing.replaceAll("\0", " ")}`);

      // Command position cannot hide builtins (`eval`/`cd`/`source`) behind a prefix.
      if (
        (mode === "cmd" &&
          values.some((v) => !v.replaceAll("\\", "/").includes("/"))) ||
        trailing.split("\0").some((s) => DOUBLE_DOT_RE.test(s)) ||
        prefixGlob ||
        values.length === 0 ||
        values.some((v) => !isWsPath(v, "prefix"))
      ) {
        throw new Error(UNRESOLVED_COMMAND_REFUSAL);
      }

      values = [];
    } else {
      for (const val of values) {
        checkCandidate(val, hasGlob);
      }
    }

    const keyMatch =
      mode === "arg" && /^"?(?:--?[A-Za-z0-9_-]+|[A-Za-z_]\w*)=/.exec(raw);

    if (keyMatch) {
      resolveWord(
        (raw.startsWith('"') ? '"' : "") + raw.slice(keyMatch[0].length)
      );
    }

    return { hasGlob, hasUnresolved, usedVar, values };
  };

  const checkSimple = (rawWords: string[], prevOp: string, nextOp: string) => {
    const start = rawWords.findIndex((w) => !BREAK_WORD_RE.test(w));
    branched ||= rawWords
      .slice(0, start === -1 ? undefined : start)
      .some((w) => /^(?:if|case|while|until|elif|else)$/.test(w));

    if (start === -1) {
      return;
    }

    const words = rawWords.slice(start);

    if (words[0] === "for" || words[0] === "select") {
      const name = words[1];

      if (name && /^[A-Za-z_]\w*$/.test(name)) {
        const items =
          words[2] === "in" ? words.slice(3).map((w) => resolveWord(w)) : [];

        const ok =
          words[2] === "in" &&
          items.every(
            (r) =>
              !r.hasUnresolved &&
              (!r.hasGlob || r.values.every((v) => isWsPath(v, "glob")))
          );

        vars.set(name, ok ? items.flatMap((r) => r.values) : null);
        globVars[ok && items.some((r) => r.hasGlob) ? "add" : "delete"](name);
      }

      return;
    }

    const assign = (raw: string, persist: boolean) => {
      const m = /^([A-Za-z_]\w*)(\+?=)(.*)$/s.exec(raw);

      if (!(m?.[1] && m[2]) || m[2] === "+=" || m[1] === "CDPATH") {
        throw new Error(UNRESOLVED_COMMAND_REFUSAL);
      }

      const r = resolveWord(m[3] ?? "");

      // Refuse variable-from-variable assignments that leave the workspace.
      if (r.usedVar && r.values.some((v) => !isWsPath(v, "exact"))) {
        throw new Error(UNRESOLVED_COMMAND_REFUSAL);
      }

      if (persist) {
        const ok = !(
          branched ||
          prevOp === "&&" ||
          prevOp === "||" ||
          r.hasUnresolved ||
          vars.has(m[1])
        );

        vars.set(m[1], ok ? r.values : null);
        globVars[ok && r.hasGlob ? "add" : "delete"](m[1]);
      }
    };

    const assignEnd = words.findIndex((w) => !/^[A-Za-z_]\w*\+?=/.test(w));

    for (let i = 0; i < (assignEnd === -1 ? words.length : assignEnd); i += 1) {
      assign(words[i]!, assignEnd === -1);
    }

    if (assignEnd === -1) {
      return;
    }

    const cmdRes = resolveWord(words[assignEnd]!, "cmd");
    const args = words.slice(assignEnd + 1);

    const cmd =
      !cmdRes.hasUnresolved && cmdRes.values.length === 1
        ? cmdRes.values[0]!
        : null;

    const baseOf = (v: string) => path.posix.basename(v.replaceAll("\\", "/"));
    const isShell = (v: string) => /^(?:sh|bash|zsh|dash)$/.test(baseOf(v));

    if (
      cmdRes.values.some(
        (v) =>
          REFUSED_CMD_RE.test(v) ||
          (cmdRes.values.length > 1 &&
            (isShell(v) || /^(?:cd|source|\.)$/.test(baseOf(v))))
      ) ||
      (cmd === "printf" && args.includes("-v")) ||
      (cmd === "env" && args.some((a) => /^-C$|^--chdir(?:=|$)/.test(a))) ||
      (cmd && isShell(cmd) && args.some((a) => /^-[a-zA-Z]*c/.test(a)))
    ) {
      throw new Error(UNRESOLVED_COMMAND_REFUSAL);
    }

    if (cmd === "cd") {
      let i = args.findIndex((a) => !/^-[LPe@]+$/.test(a));
      i = i === -1 ? args.length : i + (args[i] === "--" ? 1 : 0);
      const r = i === args.length - 1 ? resolveWord(args[i]!) : null;

      const ok =
        !branched &&
        r &&
        !r.hasUnresolved &&
        !r.hasGlob &&
        r.values.length === 1;

      const dir = ok ? r.values[0]! : "";

      if (!dir || dir === "-" || !isWsPath(dir, "exact")) {
        throw new Error(UNRESOLVED_COMMAND_REFUSAL);
      }

      const next = cwds.map((d) =>
        path.resolve(d, expandHomePrefix(dir, homeDir))
      );

      cwds = [...new Set(nextOp === "&&" ? next : [...next, ...cwds])];

      return;
    }

    if (cmd === "source" || cmd === ".") {
      const idx = args[0] === "--" ? 1 : 0;
      const r = args[idx] ? resolveWord(args[idx]!) : null;

      if (
        !r ||
        r.hasUnresolved ||
        r.values.length === 0 ||
        r.values.some((v) => !isWsPath(v, r.hasGlob ? "glob" : "exact"))
      ) {
        throw new Error(UNRESOLVED_COMMAND_REFUSAL);
      }

      for (const arg of args.slice(idx + 1)) {
        resolveWord(arg, "arg");
      }

      return;
    }

    for (const arg of args) {
      if (cmd === "export" && /^[A-Za-z_]\w*\+?=/.test(arg)) {
        assign(arg, true);
      } else {
        resolveWord(arg, cmd === "export" || cmd === "unset" ? "raw" : "arg");

        if (cmd === "unset" && /^[A-Za-z_]\w*$/.test(arg)) {
          vars.set(arg, null);
          globVars.delete(arg);
        }
      }
    }
  };

  const checkCommand = (text: string) => {
    if (subDepth > 16) {
      throw new Error(UNRESOLVED_COMMAND_REFUSAL);
    }

    const stripped = text.replaceAll("\\", "/").replace(/["']/g, "");

    if (NAKAMA_SECRET_FILE_PATTERN.test(stripped)) {
      throw new Error(NAKAMA_STATE_REFUSAL);
    }

    sawStatePattern ||= NAKAMA_STATE_PATTERN.test(stripped);

    let heredoc: { delim: string; quoted: boolean } | null = null;
    let words: string[] = [];
    let expectRedir = false;
    let prevOp = ";";

    const flush = (op: string) => {
      if (words.length > 0) {
        checkSimple(words, prevOp, op);

        if (op !== "&&" && !cwds.includes(initialCwd)) {
          cwds.push(initialCwd);
        }
      }

      words = [];
      expectRedir = false;
      prevOp = op;
    };

    for (let i = 0; i < text.length;) {
      const rest = text.slice(i);
      const skip = /^(?:[ \t\r]+|#[^\n]*)/.exec(rest);

      if (skip) {
        i += skip[0].length;
        continue;
      }

      const op = OP_RE.exec(rest)?.[0];

      if (op) {
        if (op.length > 1 && op.endsWith("(")) {
          throw new Error(UNRESOLVED_COMMAND_REFUSAL);
        }

        i += op.length;

        if (op === "\n") {
          flush("\n");

          if (heredoc) {
            const tail = text.slice(i);

            const m = new RegExp(
              `^\\t*${escapeRegExpChar(heredoc.delim)}\\r?$`,
              "m"
            ).exec(tail);

            const end = m ? m.index + m[0].length : tail.length;
            const body = tail.slice(0, m ? m.index : tail.length);
            i += end + (tail[end] === "\n" ? 1 : 0);
            checkLiteral(body);

            for (const line of heredoc.quoted ? [] : body.split("\n")) {
              if (line.trim()) {
                resolveWord(line, "heredoc");
              }
            }

            heredoc = null;
          }
        } else if (/<<-?$/.test(op) && !op.endsWith("<<<")) {
          const m = /^[ \t]*([^\s;|&()<>]+)/.exec(text.slice(i));

          if (m?.[1]) {
            const delim = m[1].replace(/["'\\]/g, "");
            heredoc = delim ? { delim, quoted: /["'\\]/.test(m[1]) } : null;
            i += m[0].length;
          }
        } else if (/^\d*[<>]|^&>/.test(op)) {
          expectRedir = true;
        } else {
          flush(op);
        }

        continue;
      }

      const end = scanSub(text, i, null).nextIndex;
      const raw = text.slice(i, end);
      i = end;

      if (expectRedir) {
        resolveWord(raw);
        expectRedir = false;
      } else if (words.length > 0 && raw === "}") {
        flush(";");
      } else {
        words.push(raw);
      }
    }

    flush(";");

    if (sawStatePattern && reachesConfig) {
      throw new Error(NAKAMA_STATE_REFUSAL);
    }
  };

  for (const [key, value] of Object.entries(env)) {
    checkCandidate(value, false);
    vars.set(key, [value]);
  }

  checkCommand(command);
}

function scanSub(
  src: string,
  start: number,
  close: ")" | "}" | "`" | null,
  outerDq = false
) {
  if (close === "`") {
    const m = /^(?:\\.|[^`])*`/s.exec(src.slice(start));

    if (!m) {
      throw new Error(UNRESOLVED_COMMAND_REFUSAL);
    }

    return {
      inner: m[0]
        .slice(0, -1)
        .replace(outerDq ? /\\([$"`\\])/g : /\\([$`\\])/g, "$1"),
      nextIndex: start + m[0].length,
    };
  }

  let depth = 1;
  let inDq = false;

  for (let i = start; i < src.length; i += 1) {
    const ch = src[i]!;

    if (!inDq && close === null && /[\s;|&()<>]/.test(ch)) {
      if ((ch === "<" || ch === ">") && src[i + 1] === "(") {
        throw new Error(UNRESOLVED_COMMAND_REFUSAL);
      }

      return { inner: "", nextIndex: i };
    }

    if (ch === "\\") {
      i += 1;
    } else if (ch === '"') {
      inDq = !inDq;
    } else if (!inDq && ch === "'") {
      i = src.indexOf("'", i + 1);

      if (i === -1) {
        break;
      }
    } else if (ch === "`") {
      i = scanSub(src, i + 1, "`", inDq).nextIndex - 1;
    } else if (
      ch === "$" &&
      (src[i + 1] === "(" || (close === null && src[i + 1] === "{"))
    ) {
      if (src[i + 1] === "(" && src[i + 2] === "(") {
        throw new Error(UNRESOLVED_COMMAND_REFUSAL);
      }

      i = scanSub(src, i + 2, src[i + 1] === "(" ? ")" : "}").nextIndex - 1;
    } else if (!inDq && close && ch === (close === ")" ? "(" : "{")) {
      depth += 1;
    } else if (!inDq && close && ch === close) {
      depth -= 1;

      if (depth === 0) {
        return { inner: src.slice(start, i), nextIndex: i + 1 };
      }
    }
  }

  if (close !== null) {
    throw new Error(UNRESOLVED_COMMAND_REFUSAL);
  }

  return { inner: "", nextIndex: src.length };
}

function isInsideDir(target: string, dir: string): boolean {
  const relative = path.relative(comparablePath(dir), comparablePath(target));

  return (
    relative === "" || !(relative.startsWith("..") || path.isAbsolute(relative))
  );
}

/** Fold separators (and case on Windows) so glob words compare against real paths. */
function globComparable(value: string): string {
  const slashes = value.replaceAll("\\", "/");

  return process.platform === "win32" ? slashes.toLowerCase() : slashes;
}

function pathSegments(value: string): string[] {
  return globComparable(value)
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".");
}

/** Every shell glob family this gate can resolve: `*`, `?`, `[...]` and `{a,b}`. */
function hasGlobChars(word: string): boolean {
  return /[*?[{]/.test(word);
}

function segmentMatches(word: string, actual: string): boolean {
  return hasGlobChars(word)
    ? globWordToRegExp(word).test(actual)
    : word === actual;
}

/**
 * A shell word as a matcher for one concrete segment. `*` and `?` stay inside
 * the segment, `[...]` becomes a character class, and `{a,b}` becomes an
 * alternation, so a pattern that can name the scope root also matches it.
 */
function globWordToRegExp(word: string): RegExp {
  const source = translateGlob(word);

  return new RegExp(`^${source}$`);
}

const POSIX_CLASSES = {
  "[:alnum:]": "a-zA-Z0-9",
  "[:alpha:]": "a-zA-Z",
  "[:blank:]": " \\t",
  "[:digit:]": "0-9",
  "[:lower:]": "a-z",
  "[:space:]": "\\s",
  "[:upper:]": "A-Z",
  "[:word:]": "a-zA-Z0-9_",
  "[:xdigit:]": "0-9a-fA-F",
} satisfies Record<string, string>;

function findClosingBracket(word: string, openIndex: number): number {
  let index = openIndex + 1;

  if (word[index] === "!" || word[index] === "^") {
    index += 1;
  }

  if (word[index] === "]") {
    index += 1;
  }

  while (index < word.length) {
    if (word[index] === "[" && word[index + 1] === ":") {
      const classEnd = word.indexOf(":]", index + 2);

      if (classEnd !== -1) {
        index = classEnd + 2;
        continue;
      }
    }

    if (word[index] === "]") {
      return index;
    }

    index += 1;
  }

  return -1;
}

function translateGlob(word: string): string {
  let source = "";

  for (let index = 0; index < word.length; index += 1) {
    const ch = word[index] ?? "";

    if (ch === "?") {
      source += "[^/]";
      continue;
    }

    if (ch === "*") {
      source += "[^/]*";
      continue;
    }

    if (ch === "[") {
      const close = findClosingBracket(word, index);

      if (close !== -1) {
        source += translateBracket(word.slice(index + 1, close));
        index = close;
        continue;
      }
    }

    if (ch === "{") {
      const close = word.indexOf("}", index + 1);

      if (close !== -1) {
        const alternatives = word
          .slice(index + 1, close)
          .split(",")
          .map((part) => translateGlob(part));

        source += `(?:${alternatives.join("|")})`;
        index = close;
        continue;
      }
    }

    source += escapeRegExpChar(ch);
  }

  return source;
}

/** `[abc]`, `[a-z]`, `[]8]`, `[[:alnum:]]` and `[!abc]` as a character class. */
function translateBracket(body: string): string {
  if (body === "") {
    return "\\[\\]";
  }

  const negated = body.startsWith("!") || body.startsWith("^");
  const content = negated ? body.slice(1) : body;

  // One pass: escape backslash and `]`, and expand POSIX classes, so the
  // `\s` from `[:space:]` is not escaped again into a literal backslash.
  const escaped = content.replace(/\[:[a-z]+:\]|[\\\]]/g, (match) =>
    match.length === 1 ? `\\${match}` : (POSIX_CLASSES[match] ?? "")
  );

  return negated ? `[^/${escaped}]` : `[${escaped}]`;
}

function escapeRegExpChar(ch: string): string {
  return ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function expandHomePrefix(word: string, homeDir: string): string {
  if (word === "~" || word.startsWith("~/")) {
    return `${homeDir}${word.slice(1)}`;
  }

  return word;
}

const MAX_BRACE_ALTERNATIVES = 1000;

function expandNumericSequence(
  startStr: string,
  endStr: string,
  stepStr?: string
): string[] {
  const start = Number.parseInt(startStr, 10);
  const end = Number.parseInt(endStr, 10);
  let step = stepStr === undefined ? 1 : Math.abs(Number.parseInt(stepStr, 10));

  if (step === 0) {
    step = 1;
  }

  const isZeroPadded =
    (startStr.length > 1 && startStr.startsWith("0")) ||
    (endStr.length > 1 && endStr.startsWith("0"));

  const width = Math.max(startStr.length, endStr.length);
  const count = Math.floor(Math.abs(end - start) / step) + 1;

  if (count > MAX_BRACE_ALTERNATIVES) {
    throw new Error(NAKAMA_STATE_REFUSAL);
  }

  const result: string[] = [];
  const dir = start <= end ? 1 : -1;
  const actualStep = step * dir;

  for (let val = start; dir > 0 ? val <= end : val >= end; val += actualStep) {
    let str = String(val);

    if (isZeroPadded && str.length < width && val >= 0) {
      str = str.padStart(width, "0");
    }

    result.push(str);
  }

  return result;
}

function expandCharSequence(
  startChar: string,
  endChar: string,
  stepStr?: string
): string[] {
  const start = startChar.charCodeAt(0);
  const end = endChar.charCodeAt(0);
  let step = stepStr === undefined ? 1 : Math.abs(Number.parseInt(stepStr, 10));

  if (step === 0) {
    step = 1;
  }

  const count = Math.floor(Math.abs(end - start) / step) + 1;

  if (count > MAX_BRACE_ALTERNATIVES) {
    throw new Error(NAKAMA_STATE_REFUSAL);
  }

  const result: string[] = [];
  const dir = start <= end ? 1 : -1;
  const actualStep = step * dir;

  for (let val = start; dir > 0 ? val <= end : val >= end; val += actualStep) {
    result.push(String.fromCharCode(val));
  }

  return result;
}

function expandBraceInner(inner: string): string[] | null {
  const numMatch = /^([+-]?\d+)\.\.([+-]?\d+)(?:\.\.([+-]?\d+))?$/.exec(inner);

  if (numMatch?.[1] && numMatch[2]) {
    return expandNumericSequence(numMatch[1], numMatch[2], numMatch[3]);
  }

  const charMatch = /^([a-zA-Z])\.\.([a-zA-Z])(?:\.\.([+-]?\d+))?$/.exec(inner);

  if (charMatch?.[1] && charMatch[2]) {
    return expandCharSequence(charMatch[1], charMatch[2], charMatch[3]);
  }

  if (inner.includes(",")) {
    return inner.split(",");
  }

  return null;
}

/**
 * Expand brace lists and sequences (`~/.nak{ma,x}/...`, `{8..8}`, `{a..z}`).
 * Capped at 1,000 alternatives to prevent denial-of-service stalls.
 */
function expandBraces(word: string): string[] {
  let current = [word];

  for (let depth = 0; depth < 8; depth += 1) {
    let hasMore = false;
    const next: string[] = [];

    for (const item of current) {
      const open = item.indexOf("{");

      if (open === -1) {
        next.push(item);
        continue;
      }

      const close = item.indexOf("}", open + 1);

      if (close === -1) {
        next.push(item);
        continue;
      }

      const inner = item.slice(open + 1, close);
      const alternatives = expandBraceInner(inner);

      if (!alternatives) {
        next.push(item);
        continue;
      }

      hasMore = true;
      const prefix = item.slice(0, open);
      const suffix = item.slice(close + 1);

      for (const alt of alternatives) {
        next.push(`${prefix}${alt}${suffix}`);

        if (next.length > MAX_BRACE_ALTERNATIVES) {
          throw new Error(NAKAMA_STATE_REFUSAL);
        }
      }
    }

    current = next;

    if (!hasMore) {
      break;
    }
  }

  return current;
}

function isPathPinnedToDirs(
  resolvedPath: string,
  dirs: string[],
  requireDeeperSegment = false
): boolean {
  const words = pathSegments(resolvedPath);

  for (const dir of dirs) {
    const dirSegments = pathSegments(dir);

    if (
      dirSegments.length === 0 ||
      (requireDeeperSegment
        ? words.length <= dirSegments.length
        : words.length < dirSegments.length)
    ) {
      continue;
    }

    let pinned = true;

    for (let index = 0; pinned && index < dirSegments.length; index += 1) {
      pinned = words[index] === dirSegments[index];
    }

    if (pinned) {
      return true;
    }
  }

  return false;
}

/**
 * True when the glob word can name the scope root or anything under it. A word
 * whose leading segments equal an exempt workspace path is pinned there, so
 * its trailing globs can only name workspace files.
 */
function globWordReachesScope(
  word: string,
  scopeSegments: string[],
  exemptDirs: string[]
): boolean {
  const words = pathSegments(word);

  if (words.length < scopeSegments.length) {
    // A strict ancestor (or an unrelated path): the literal pass owns those.
    return false;
  }

  for (let index = 0; index < scopeSegments.length; index += 1) {
    if (!segmentMatches(words[index] ?? "", scopeSegments[index] ?? "")) {
      return false;
    }
  }

  return !isPathPinnedToDirs(word, exemptDirs);
}

export function resolveHostBash(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (file: string) => boolean = existsSync,
  which: (name: string) => string | null = Bun.which
): string {
  if (platform !== "win32") {
    const shell = exists("/bin/bash") ? "/bin/bash" : which("bash");

    if (shell) {
      return shell;
    }

    throw new Error("No Bash shell found. Install Bash and add it to PATH.");
  }

  for (const root of [env.ProgramFiles, env["ProgramFiles(x86)"]]) {
    if (root) {
      // Use Bash itself, rather than Git's launcher, so its PID owns the tree.
      const shell = path.win32.join(root, "Git", "usr", "bin", "bash.exe");

      if (exists(shell)) {
        return shell;
      }
    }
  }

  const shell = which("bash.exe");

  // The WSL launcher uses a different filesystem and toolchain from the host.
  if (
    shell &&
    !/^[a-z]:\\windows\\(?:system32|sysnative)\\bash\.exe$/i.test(
      shell.replaceAll("/", "\\")
    )
  ) {
    return shell;
  }

  throw new Error(
    "No native Bash shell found. Install Git for Windows (https://git-scm.com/download/win) or add a native Bash executable to PATH."
  );
}

function runShellCommand(
  command: string,
  cwd: string,
  timeoutMs: number,
  envOverrides: Record<string, string> = {},
  options: ShellRunOptions
): Promise<BashOutput> {
  return new Promise((resolve, reject) => {
    options.signal?.throwIfAborted();
    const env = mergeCodingAgentSpawnEnv(getToolExecutionEnv(), envOverrides);

    // A login shell may rebuild PATH from /etc/profile, as Debian in the Docker
    // image does. Put back the dirs the harness probe finds CLIs in, after the
    // profile's own so nothing that resolved before changes.
    const restorePath =
      process.platform !== "win32" && env.PATH
        ? 'PATH="$PATH:$NAKAMA_TOOL_PATH"; unset NAKAMA_TOOL_PATH; '
        : "";

    const child = spawn(resolveHostBash(), ["-lc", restorePath + command], {
      cwd,
      detached: process.platform !== "win32",
      env: restorePath ? { ...env, NAKAMA_TOOL_PATH: env.PATH } : env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let stdoutOverflow = false;
    let stderrOverflow = false;
    let exitTimer: ReturnType<typeof setTimeout> | undefined;
    let exited = false;
    let settled = false;
    let abortHandled = false;
    let treeKilled: Promise<void> | undefined;

    const killCommand = () => {
      treeKilled ??= killProcessTree(child, "SIGKILL");
    };

    const onAbort = () => {
      if (abortHandled) {
        return;
      }

      abortHandled = true;
      killCommand();
    };

    options.signal?.addEventListener("abort", onAbort, { once: true });

    if (options.signal?.aborted) {
      onAbort();
    }

    const timeoutId = setTimeout(() => {
      timedOut = true;
      killCommand();
    }, timeoutMs);

    // A descendant may retain the pipes after the shell exits. Keep draining
    // active output, but release idle inherited handles like Pi does.
    const armExitTimer = () => {
      if (exited && !settled) {
        clearTimeout(exitTimer);
        exitTimer = setTimeout(
          () => finish(child.exitCode),
          EXIT_STDIO_GRACE_MS
        );
      }
    };

    child.stdout?.on("data", (chunk: Buffer | string) => {
      armExitTimer();

      if (options.codingAgentMode) {
        const next = appendCodingAgentCapture(stdout, String(chunk));
        stdout = next.value;
        stdoutOverflow = stdoutOverflow || next.overflowed;

        return;
      }

      stdout = appendOutput(stdout, String(chunk));
    });

    child.stderr?.on("data", (chunk: Buffer | string) => {
      armExitTimer();

      if (options.codingAgentMode) {
        const next = appendCodingAgentCapture(stderr, String(chunk));
        stderr = next.value;
        stderrOverflow = stderrOverflow || next.overflowed;

        return;
      }

      stderr = appendOutput(stderr, String(chunk));
    });

    async function finish(exitCode: number | null, error?: Error) {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timeoutId);
      clearTimeout(exitTimer);
      options.signal?.removeEventListener("abort", onAbort);
      child.stdout?.destroy();
      child.stderr?.destroy();
      // The shell can exit before taskkill finishes terminating descendants.
      await treeKilled;

      if (error || abortHandled) {
        reject(
          error ?? new DOMException("The operation was aborted", "AbortError")
        );

        return;
      }

      void finalizeCodingAgentOutput({
        codingAgentMode: options.codingAgentMode,
        exitCode,
        stderr,
        stderrOverflow,
        stdout,
        stdoutOverflow,
        timedOut,
        workspaceRoot: options.workspaceRoot,
      })
        .then(resolve)
        .catch(reject);
    }

    child.once("error", (error) => finish(null, error));
    child.once("exit", () => {
      exited = true;
      armExitTimer();
    });
    child.once("close", (exitCode) => finish(exitCode));
  });
}

async function finalizeCodingAgentOutput(args: {
  codingAgentMode: boolean;
  workspaceRoot: string;
  stdout: string;
  stderr: string;
  stdoutOverflow: boolean;
  stderrOverflow: boolean;
  exitCode: number | null;
  timedOut: boolean;
}): Promise<BashOutput> {
  if (!args.codingAgentMode) {
    return {
      exitCode: args.exitCode,
      stderr: args.stderr,
      stdout: args.stdout,
      timedOut: args.timedOut,
    };
  }

  const logPath = await writeCodingAgentLog(
    args.workspaceRoot,
    args.stdout,
    args.stderr
  );

  let stdout = formatCodingAgentBashStdout(args.stdout, {
    exitCode: args.exitCode,
    logPath,
  });

  if (args.stdoutOverflow) {
    stdout = `${stdout}\n\n(stdout capture hit ${CODING_AGENT_MAX_CAPTURE_CHARS} char limit; see full log)`;
  }

  let stderr = keepTail(args.stderr, MAX_OUTPUT_CHARS);

  if (args.stderrOverflow) {
    stderr = `${stderr}\n\n(stderr capture hit ${CODING_AGENT_MAX_CAPTURE_CHARS} char limit; see full log)`;
  }

  return {
    exitCode: args.exitCode,
    stderr,
    stdout,
    timedOut: args.timedOut,
  };
}

async function writeCodingAgentLog(
  workspaceRoot: string,
  stdout: string,
  stderr: string
): Promise<string | null> {
  if (!path.isAbsolute(workspaceRoot)) {
    throw new Error(
      "workspaceRoot must be an absolute path; relative roots resolve against process.cwd() and break profile isolation."
    );
  }

  try {
    const dir = path.join(workspaceRoot, "artifacts", "coding-agent-runs");
    await mkdir(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const fileName = `${stamp}-${Math.random().toString(36).slice(2, 8)}.log`;
    const absolutePath = path.join(dir, fileName);

    const body = [
      "=== stdout ===",
      stdout,
      "",
      "=== stderr ===",
      stderr,
      "",
    ].join("\n");

    await writeFile(absolutePath, body, "utf8");
    await pruneCodingAgentLogs(dir);

    return path.join("artifacts", "coding-agent-runs", fileName);
  } catch {
    return null;
  }
}

async function pruneCodingAgentLogs(dir: string): Promise<void> {
  const names = await readdir(dir);
  const logs = names.filter((name) => name.endsWith(".log"));

  if (logs.length <= CODING_AGENT_LOG_RETENTION) {
    return;
  }

  const ranked = await Promise.all(
    logs.map(async (name) => {
      try {
        const info = await stat(path.join(dir, name));

        return { mtimeMs: info.mtimeMs, name };
      } catch {
        return { mtimeMs: 0, name };
      }
    })
  );

  ranked.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.name < b.name ? 1 : -1));

  for (const stale of ranked.slice(CODING_AGENT_LOG_RETENTION)) {
    await unlink(path.join(dir, stale.name)).catch(() => undefined);
  }
}

function appendOutput(current: string, chunk: string): string {
  const combined = current + chunk;

  if (combined.length <= MAX_OUTPUT_CHARS) {
    return combined;
  }

  return combined.slice(0, MAX_OUTPUT_CHARS) + "\n...[truncated]";
}

interface CodingAgentCapture {
  overflowed: boolean;
  value: string;
}

function appendCodingAgentCapture(
  current: string,
  chunk: string
): CodingAgentCapture {
  if (current.length >= CODING_AGENT_MAX_CAPTURE_CHARS) {
    return { overflowed: true, value: current };
  }

  const remaining = CODING_AGENT_MAX_CAPTURE_CHARS - current.length;

  if (chunk.length <= remaining) {
    return { overflowed: false, value: current + chunk };
  }

  return {
    overflowed: true,
    value: current + chunk.slice(0, remaining),
  };
}

function keepTail(value: string, maxChars: number): string {
  if (value.length <= maxChars) {
    return value;
  }

  return `...[truncated]\n${value.slice(value.length - maxChars)}`;
}

async function resolveWorkspaceRoot(rawWorkspaceRoot: string): Promise<string> {
  if (!path.isAbsolute(rawWorkspaceRoot)) {
    throw new Error(
      "workspaceRoot must be an absolute path; relative roots resolve against process.cwd() and break profile isolation."
    );
  }

  try {
    return await realpath(rawWorkspaceRoot);
  } catch {
    return rawWorkspaceRoot;
  }
}

function readTimeout(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_TIMEOUT_MS;
  }

  return Math.min(value, MAX_TIMEOUT_MS);
}
