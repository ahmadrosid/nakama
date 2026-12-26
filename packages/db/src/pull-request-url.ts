import {
  type ChatMessage,
  getUserMessageText,
  type JsonValue,
} from "@nakama/core";
import { JOB_ENDED_PREFIX } from "@nakama/core/contract";

// Where the shell starts a command: a new line, after an operator or inside a
// substitution, with any variables or keywords that come before the command.
const COMMAND_START =
  '(?:^|[\\n;&|({`])\\s*(?:(?:\\w+=(?:"[^"]*"|[^\\s"]\\S*)?|!|command|do|else|env|then|time)\\s+)*';

const FLAGS = "(?:\\s+--?[\\w-]+(?:=\\S+|\\s+[^-\\s]\\S*)?)*";

const GH_PR_CREATE = new RegExp(
  `${COMMAND_START}gh${FLAGS}\\s+pr${FLAGS}\\s+(?:create|new)(?![\\w-])`
);

const GH_API = new RegExp(`${COMMAND_START}gh\\s+api\\b([^|;&\\n]*)`, "g");

const PULL_REQUEST_URL =
  /https:\/\/[\w.-]+(?::\d+)?\/[\w.-]+\/[\w.-]+\/pull\/\d+/g;

/** The script without the text in it that only looks like a command. */
function withoutQuotedText(script: string): string {
  return (
    script
      .replace(/\\\r?\n/g, " ")
      // The body of a heredoc. The rest of its first line is still a command.
      .replace(
        /<<-?\s*(["']?)(\w+)\1([^\n]*)\n(?:[\s\S]*?\n)??\s*\2(?=[\s)]|$)/g,
        "<<$3\n"
      )
      .replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, (quoted) =>
        // Double quotes still run what is in a substitution.
        quoted.startsWith('"') && /\$\(|`/.test(quoted)
          ? quoted
          : quoted.replace(/[\s;&|({`]/g, "_")
      )
  );
}

/** `gh pr create`, or a `gh api` POST to a repository's `/pulls`. */
function createsPullRequest(command: string): boolean {
  // Some agents run `bash -lc '<script>'`.
  const wrapped = /^\S*sh\s+-\w*c\s+(["'])([\s\S]*)\1\s*$/.exec(command);
  const script = withoutQuotedText(wrapped?.[2] ?? command);

  return (
    GH_PR_CREATE.test(script) ||
    [...script.matchAll(GH_API)].some(([, request = ""]) => {
      const method = /\s(?:-X|--method)[=\s]*["']?(\w+)/.exec(request)?.[1];

      return (
        /\/pulls["']?(?=\s|$)/.test(request) &&
        // Like `gh`: with fields or a body and no method, it is a POST.
        (method
          ? method.toUpperCase() === "POST"
          : /\s(?:-[fF]|--(?:raw-)?field|--input)(?=[=\s])/.test(request))
      );
    })
  );
}

/** The script of a shell tool's call, or null for any other tool. */
function readCommand(input: Record<string, JsonValue>): string | null {
  const command = input.command ?? input.cmd;

  if (Array.isArray(command)) {
    // For example ["bash", "-lc", "<script>"].
    return /^-\w*c$/.test(String(command.at(-2)))
      ? String(command.at(-1))
      : command.join(" ");
  }

  return command ? String(command) : null;
}

/**
 * The new link in the output of a command that makes a pull request. The API's
 * own `html_url` comes first, since its reply also holds the description, which
 * can link to others. `gh pr create` prints the new link last.
 */
function readPullRequestUrl(output: string): string | null {
  const urls = [...output.matchAll(PULL_REQUEST_URL)];

  const own = urls.find(({ index }) =>
    /\bhtml_url\W+$/.test(output.slice(Math.max(0, index - 20), index))
  );

  return (own ?? urls.at(-1))?.[0] ?? null;
}

/** What `job` returns for a background command, which names the command. */
function readJobResult(content: string) {
  try {
    // SAFETY: only these two fields are read, as text.
    const result = JSON.parse(content) as {
      command?: JsonValue;
      output?: JsonValue;
    } | null;

    return result?.command && result.output
      ? { command: String(result.command), output: String(result.output) }
      : null;
  } catch {
    // A pruned result is not JSON any more and holds no link to read.
    return null;
  }
}

/** The jobs in the message a chat gets when background commands end. */
function readEndedJobs(content: string) {
  return content
    .split(new RegExp(`(?:^|\\n\\n)${JOB_ENDED_PREFIX}`))
    .slice(1)
    .map((job) => {
      const end = job.indexOf("\nExit code: ");

      return { command: job.slice(0, end), output: job.slice(end) };
    });
}

/** The first pull request link in a chat's opening message. */
export function findMentionedPullRequestUrl(
  message: ChatMessage
): string | null {
  return message.role === "user"
    ? (getUserMessageText(message.content).match(PULL_REQUEST_URL)?.[0] ?? null)
    : null;
}

/** The link of the last pull request that a shell command in `messages` made. */
export function findCreatedPullRequestUrl(
  messages: readonly ChatMessage[]
): string | null {
  const callIds = new Set<string>();
  let url: string | null = null;

  for (const message of messages) {
    if (message.role === "assistant") {
      for (const call of message.toolCalls ?? []) {
        const command = readCommand(call.arguments);

        if (command && createsPullRequest(command)) {
          callIds.add(call.id);
        }
      }
    } else if (message.role === "tool") {
      const job =
        message.name === "job" ? readJobResult(message.content) : null;

      if (callIds.has(message.toolCallId)) {
        url = readPullRequestUrl(message.content) ?? url;
      } else if (job && createsPullRequest(job.command)) {
        url = readPullRequestUrl(job.output) ?? url;
      }
    } else if (
      !Array.isArray(message.content) &&
      message.content.startsWith(JOB_ENDED_PREFIX)
    ) {
      for (const job of readEndedJobs(message.content)) {
        if (createsPullRequest(job.command)) {
          url = readPullRequestUrl(job.output) ?? url;
        }
      }
    }
  }

  return url;
}
