import path from "node:path";
import {
  type AnswerPermissionRequest,
  type CodePermissionMode,
  nanoid,
  type PermissionRequest,
  previewFileChange,
  type StreamEvent,
  type ToolContext,
  type ToolDefinition,
} from "@nakama/core";
import { z } from "zod";
import { bashTool } from "../tools/bash";

/** A file over this is asked about without its diff. */
const MAX_DIFF_CHARS = 200_000;

/** A longer command is asked about each time. */
const MAX_ALWAYS_CHARS = 200;

const MAX_RULES_PER_CHAT = 100;

const EDITS_RULE = "edits";

const bashInputSchema = z.object({
  command: z.string(),
  cwd: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
});

/** The chat whose mode and answers count: a sub-agent chat uses its parent's. */
interface PermissionOwner {
  id: string;
  mode: CodePermissionMode;
}

type Distribute<T> = T extends unknown ? Omit<T, "id"> : never;

type RequestBody = Distribute<PermissionRequest>;

type Answer = Pick<AnswerPermissionRequest, "decision" | "message">;

interface PendingRequest {
  /** True when a rule the user made since then allows it. */
  isAllowed: () => boolean;
  ownerId: string;
  request: PermissionRequest;
  sessionId: string;
  settle: (answer: Answer) => void;
}

type PermissionEvent = Extract<StreamEvent, { type: "permission_updated" }>;

type Watcher = (event: PermissionEvent) => void;

// No quote, variable, glob, redirect or separator, so the words are the command.
const PLAIN_COMMAND_RE = /^[\w./:@=+,%-]+(?: +[\w./:@=+,%-]+)*$/;

const GIT_SUBCOMMANDS = new Set([
  "add",
  "branch",
  "checkout",
  "commit",
  "diff",
  "fetch",
  "log",
  "merge",
  "pull",
  "push",
  "show",
  "stash",
  "status",
  "switch",
]);

const SCRIPT_RUNNERS = new Set(["bun", "npm", "pnpm", "yarn"]);

/** Git options that run a program. Git also takes any unique start of one. */
const GIT_PROGRAM_OPTIONS = ["--exec", "--receive-pack", "--upload-pack"];

/**
 * What "always" allows for a command: the git or script words it starts with,
 * so `git push -u origin x` gives `git push`, else that exact command.
 */
export function commandRule(command: string): string {
  const trimmed = command.trim();

  if (!PLAIN_COMMAND_RE.test(trimmed)) {
    return trimmed;
  }

  const words = trimmed.split(/ +/);
  const [program = "", action = "", script = ""] = words;

  if (program === "git" && GIT_SUBCOMMANDS.has(action)) {
    const runsProgram = words.slice(2).some((word) => {
      const [option = ""] = word.split("=");

      return (
        option.length > 2 &&
        GIT_PROGRAM_OPTIONS.some((name) => name.startsWith(option))
      );
    });

    return runsProgram ? trimmed : `git ${action}`;
  }

  if (SCRIPT_RUNNERS.has(program)) {
    if (action === "test") {
      return `${program} test`;
    }

    if (action === "run" && script && !script.startsWith("-")) {
      return `${program} run ${script}`;
    }
  }

  return trimmed;
}

/** The whole command as the user must see it: its folder and variables too. */
function describeCommand(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- This is the model's raw tool input; the schema below decodes it.
  input: unknown
) {
  const { command, cwd, env } = bashInputSchema.parse(input);

  const variables = Object.entries(env ?? {}).map(
    ([key, value]) => `${key}=${JSON.stringify(value)} `
  );

  const folder = cwd?.trim();
  const rule = commandRule(command);

  return {
    // A variable can change what the same words run, and a rule has no folder.
    always:
      variables.length > 0 || folder || rule.length > MAX_ALWAYS_CHARS
        ? null
        : rule,
    command: `${folder ? `cd ${JSON.stringify(folder)}\n` : ""}${variables.join("")}${command}`,
  };
}

async function describeCall(
  tool: ToolDefinition,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- This is the model's raw tool input; each tool's own schema decodes it.
  input: unknown,
  context: ToolContext
): Promise<RequestBody> {
  if (tool.name === bashTool.name) {
    return { kind: "command", ...describeCommand(input) };
  }

  const change = await previewFileChange(
    tool.name,
    input,
    context,
    MAX_DIFF_CHARS
  );

  if (!change) {
    return {
      always: tool.name,
      input: JSON.stringify(input, null, 2),
      kind: "tool",
      tool: tool.name,
    };
  }

  const { action, after, before } = change;

  const relative = path.relative(
    context.codingWorkspaceRoot ?? "",
    change.path
  );

  const outside =
    !context.codingWorkspaceRoot ||
    relative.startsWith("..") ||
    path.isAbsolute(relative);

  return {
    action,
    // A delete, and a file outside the project, are asked about each time.
    always: outside || action === "delete" ? null : EDITS_RULE,
    change:
      before === null || before.length + after.length > MAX_DIFF_CHARS
        ? null
        : { after, before },
    kind: "file",
    path: outside ? change.path : relative,
  };
}

/**
 * Holds the tool calls of Code chats that wait for the user, and what the user
 * allowed for the rest of a chat. In memory on purpose: after a restart Nakama
 * asks again.
 */
export class CodePermissions {
  private readonly pending = new Map<string, PendingRequest>();
  private readonly rules = new Map<string, Set<string>>();
  private readonly watchers = new Map<string, Set<Watcher>>();

  constructor(
    private readonly ownerOf: (sessionId: string) => Promise<PermissionOwner>
  ) {}

  /** The tool, asking first when the chat's mode says so. */
  guard(tool: ToolDefinition, sessionId: string): ToolDefinition {
    return {
      ...tool,
      run: async (input, context) => {
        // Read for each call, so a change of mode works in the running turn.
        const owner = await this.ownerOf(sessionId);

        if (owner.mode === "full") {
          return tool.run(input, context);
        }

        const body = await describeCall(tool, input, context);

        const answer = await this.ask(
          body,
          owner.id,
          sessionId,
          context.signal
        );

        if (answer.decision === "deny") {
          const message = answer.message?.trim();

          return {
            error: message
              ? `The user refused this call and said: ${message}`
              : "The user refused this call. Do not try it again another way. Continue without it, or ask what to do.",
          };
        }

        return tool.run(input, context);
      },
    };
  }

  private ask(
    body: RequestBody,
    ownerId: string,
    sessionId: string,
    signal: AbortSignal | undefined
  ): Promise<Answer> {
    signal?.throwIfAborted();

    const rule = body.always === null ? null : `${body.kind}:${body.always}`;

    const isAllowed = () =>
      rule !== null && this.rules.get(ownerId)?.has(rule) === true;

    if (isAllowed()) {
      return Promise.resolve({ decision: "allow" });
    }

    const id = nanoid();

    return new Promise<Answer>((resolve, reject) => {
      const close = () => {
        signal?.removeEventListener("abort", onAbort);
        this.pending.delete(id);
        this.publish(sessionId, ownerId);
      };

      // Stop, and the turn's own deadline, both end the wait here.
      const onAbort = () => {
        close();
        reject(signal?.reason);
      };

      signal?.addEventListener("abort", onAbort, { once: true });

      this.pending.set(id, {
        isAllowed,
        ownerId,
        // SAFETY: the body is one member of the union, with only its id left out.
        request: { ...body, id } as PermissionRequest,
        sessionId,
        settle: (answer) => {
          if (answer.decision === "always" && rule !== null) {
            this.addRule(ownerId, rule);
          }

          close();
          resolve(answer);
        },
      });
      this.publish(sessionId, ownerId);
    });
  }

  /** False when the request is gone: answered, stopped, or of another chat. */
  answer(sessionId: string, input: AnswerPermissionRequest): boolean {
    const entry = this.pending.get(input.requestId);

    if (
      !entry ||
      (entry.sessionId !== sessionId && entry.ownerId !== sessionId)
    ) {
      return false;
    }

    entry.settle(input);

    if (input.decision === "always") {
      this.settleAllowed(entry.ownerId, (other) => other.isAllowed());
    }

    return true;
  }

  /** Full access also lets the calls that already wait run. */
  allowPending(ownerId: string): void {
    this.settleAllowed(ownerId, () => true);
  }

  /** Reports the call a chat waits for, now and on each change. */
  watch(sessionId: string, watcher: Watcher): () => void {
    const watchers = this.watchers.get(sessionId) ?? new Set();
    watchers.add(watcher);
    this.watchers.set(sessionId, watchers);

    const request = this.current(sessionId);

    if (request) {
      watcher({ request, type: "permission_updated" });
    }

    return () => {
      watchers.delete(watcher);

      if (watchers.size === 0) {
        this.watchers.delete(sessionId);
      }
    };
  }

  clearSession(sessionId: string): void {
    this.rules.delete(sessionId);
  }

  private addRule(ownerId: string, rule: string): void {
    const rules = this.rules.get(ownerId) ?? new Set();

    if (rules.size < MAX_RULES_PER_CHAT) {
      rules.add(rule);
    }

    this.rules.set(ownerId, rules);
  }

  private settleAllowed(
    ownerId: string,
    allowed: (entry: PendingRequest) => boolean
  ): void {
    for (const entry of [...this.pending.values()]) {
      if (entry.ownerId === ownerId && allowed(entry)) {
        entry.settle({ decision: "allow" });
      }
    }
  }

  /** The oldest call the chat, or a sub-agent of it, waits for. */
  private current(sessionId: string): PermissionRequest | null {
    for (const entry of this.pending.values()) {
      if (entry.sessionId === sessionId || entry.ownerId === sessionId) {
        return entry.request;
      }
    }

    return null;
  }

  private publish(...sessionIds: string[]): void {
    for (const sessionId of new Set(sessionIds)) {
      const request = this.current(sessionId);

      for (const watcher of this.watchers.get(sessionId) ?? []) {
        watcher({ request, type: "permission_updated" });
      }
    }
  }
}
