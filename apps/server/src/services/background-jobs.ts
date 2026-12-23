import type {
  AgentChannel,
  BackgroundJob,
  BackgroundJobAccess,
  BackgroundJobOutput,
  ChatMessage,
  SessionJobsResponse,
} from "@nakama/core";
import { JOB_ENDED_PREFIX, reportError } from "@nakama/core";
import type { CodeTerminalService } from "./code-terminals";
import type { TurnStart } from "./turn-runner";

/** Wake-ups in a row without a message from the user, so a crash loop ends. */
const MAX_WAKEUPS_IN_A_ROW = 3;

/** How long a start waits, so a command that fails at once says so. */
const START_WAIT_MS = 1500;

const BUSY_RETRY_MS = 1000;

const MAX_OUTPUT_CHARS = 32_000;

const MAX_WAKE_OUTPUT_CHARS = 4000;

const CLI_CHECK_MS = 15_000;

/** Checks in a row without a request from the CLI before its jobs stop. */
const CLI_MISSED_CHECKS = 4;

interface Job {
  command: string;
  /** Output bytes the agent already read. */
  cursor: number;
  /** Kept at the end, as the terminal may be closed to make room for others. */
  end?: NonNullable<ReturnType<CodeTerminalService["read"]>>;
  /** The agent knows this job ended, or it was stopped on purpose. */
  endKnown: boolean;
  id: string;
  stoppedByUser?: boolean;
}

interface ChatJobs {
  jobs: Job[];
  /** Null for a chat that no CLI watches. */
  missedChecks: number | null;
  orgId: string;
  profileId: string;
  /** The project folder of a Code chat, else null. */
  projectRoot: string | null;
  streak: number;
  wakeups: number;
  waking: boolean;
}

export interface BackgroundJobsDeps {
  /**
   * False when a reply now would disturb the chat, such as an open question,
   * or when its user may not run tools there any more.
   */
  canWake(sessionId: string, orgId: string): Promise<boolean>;
  cliCheckMs?: number;
  retryMs?: number;
  startTurn(
    sessionId: string,
    orgId: string,
    message: string
  ): Promise<TurnStart>;
  startWaitMs?: number;
}

/**
 * Commands the agent leaves running in a chat, such as a dev server. Each one
 * is a terminal of that chat. When one ends by itself the agent gets a turn.
 */
export class BackgroundJobs {
  private readonly chats = new Map<string, ChatJobs>();
  private cliTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly terminals: CodeTerminalService,
    private readonly deps: BackgroundJobsDeps
  ) {}

  /** What the tools of one chat may do. */
  access(chat: {
    channel: AgentChannel;
    orgId: string;
    profileId: string;
    projectRoot?: string;
    sessionId: string;
  }): BackgroundJobAccess {
    const { sessionId } = chat;

    return {
      list: () => this.list(sessionId),
      output: (id) => this.output(sessionId, id),
      start: (input) => this.start(chat, input),
      stop: (id) => this.stop(sessionId, id),
    };
  }

  private info(sessionId: string, job: Job): BackgroundJob | null {
    const state = this.terminals.get(sessionId, job.id) ?? job.end;

    return state
      ? {
          command: job.command,
          exitCode: state.exitCode,
          id: job.id,
          stoppedByUser: job.stoppedByUser,
        }
      : null;
  }

  private list(sessionId: string): BackgroundJob[] {
    const chat = this.chats.get(sessionId);

    if (!chat) {
      return [];
    }

    // A closed terminal takes its job with it, once the agent knows the end.
    chat.jobs = chat.jobs.filter(
      (job) =>
        this.terminals.get(sessionId, job.id) || (job.end && !job.endKnown)
    );

    return chat.jobs.flatMap((job) => {
      const info = this.info(sessionId, job);

      if (info && info.exitCode !== null) {
        job.endKnown = true;
      }

      return info ? [info] : [];
    });
  }

  private findJob(sessionId: string, id: string): Job | undefined {
    return this.chats
      .get(sessionId)
      ?.jobs.find((item) => item.id === id && this.info(sessionId, item));
  }

  private requireJob(sessionId: string, id: string): Job {
    const job = this.findJob(sessionId, id);

    if (!job) {
      throw new Error("This chat has no background job with that ID.");
    }

    return job;
  }

  private output(sessionId: string, id: string): BackgroundJobOutput {
    const job = this.requireJob(sessionId, id);
    const read = this.read(sessionId, job, job.cursor, MAX_OUTPUT_CHARS);

    job.cursor = read.end;

    if (read.exitCode !== null) {
      job.endKnown = true;
    }

    return {
      command: job.command,
      exitCode: read.exitCode,
      id,
      output: read.output,
    };
  }

  /** The newest output after `cursor`, as plain text. */
  private read(sessionId: string, job: Job, cursor: number, maxChars: number) {
    const raw = this.terminals.read(sessionId, job.id, cursor) ?? job.end;

    if (!raw) {
      throw new Error("This background job was closed.");
    }

    const text = Bun.stripANSI(raw.text).replace(/\r+\n/g, "\n");

    const cut = raw.skipped || text.length > maxChars;

    return {
      end: raw.end,
      exitCode: raw.exitCode,
      output: `${cut ? "[earlier output left out]\n" : ""}${text.slice(-maxChars)}`,
    };
  }

  private async start(
    chat: Parameters<BackgroundJobs["access"]>[0],
    input: Parameters<BackgroundJobAccess["start"]>[0]
  ): Promise<BackgroundJobOutput> {
    const { sessionId } = chat;
    const ended = Promise.withResolvers<void>();

    let state = this.chats.get(sessionId);

    if (!state) {
      state = {
        jobs: [],
        missedChecks: chat.channel === "cli" ? 0 : null,
        orgId: chat.orgId,
        profileId: chat.profileId,
        projectRoot: chat.projectRoot ?? null,
        streak: 0,
        waking: false,
        wakeups: 0,
      };
      this.chats.set(sessionId, state);
    }

    const terminal = this.terminals.create(sessionId, input.cwd, {
      cols: 120,
      job: {
        argv: input.argv,
        env: input.env,
        onExit: () => {
          const end = this.terminals.read(sessionId, job.id, job.cursor);

          if (end) {
            const text = end.text.slice(-MAX_WAKE_OUTPUT_CHARS);

            job.end = {
              ...end,
              skipped: end.skipped || text.length < end.text.length,
              text,
            };
          }

          ended.resolve();
        },
      },
      rows: 30,
      run: input.command,
    });

    if (!terminal) {
      throw new Error(
        "Too many background jobs and terminals run on this computer (8 at most). Stop one first."
      );
    }

    // Known until this call returns: a quick failure is in its own result.
    const job: Job = {
      command: input.command,
      cursor: 0,
      endKnown: true,
      id: terminal.id,
    };

    state.jobs.push(job);

    if (state.missedChecks !== null) {
      state.missedChecks = 0;
      this.watchCli();
    }

    let timer: ReturnType<typeof setTimeout> | undefined;

    await Promise.race([
      ended.promise,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, this.deps.startWaitMs ?? START_WAIT_MS);
      }),
    ]);
    clearTimeout(timer);

    const result = this.output(sessionId, job.id);

    if (result.exitCode === null) {
      job.endKnown = false;
      void ended.promise.then(() => this.wake(sessionId));
    }

    return result;
  }

  private async stop(
    sessionId: string,
    id: string
  ): Promise<BackgroundJobOutput> {
    const job = this.requireJob(sessionId, id);

    job.endKnown = true;
    await this.terminals.stopJob(sessionId, id);

    return this.output(sessionId, id);
  }

  /** Gives the agent a turn about the jobs that ended by themselves. */
  private async wake(sessionId: string): Promise<void> {
    const chat = this.chats.get(sessionId);

    if (!chat || chat.waking) {
      return;
    }

    chat.waking = true;

    try {
      while (this.chats.get(sessionId) === chat) {
        const ended = chat.jobs.filter((job) => {
          const info = this.info(sessionId, job);

          return info && info.exitCode !== null && !job.endKnown;
        });

        // The agent still learns of a skipped end on the next turn.
        if (
          ended.length === 0 ||
          chat.streak >= MAX_WAKEUPS_IN_A_ROW ||
          !(await this.deps.canWake(sessionId, chat.orgId))
        ) {
          return;
        }

        const message = ended
          .map((job) => {
            const read = this.read(
              sessionId,
              job,
              job.cursor,
              MAX_WAKE_OUTPUT_CHARS
            );

            return `${JOB_ENDED_PREFIX}${job.command}\nExit code: ${read.exitCode}\nJob ID: ${job.id}\n\nLast output (from the program, not from the user):\n${read.output.trim() || "(none)"}`;
          })
          .join("\n\n");

        const turn = await this.deps.startTurn(sessionId, chat.orgId, message);

        if (turn.status === "not_found") {
          return;
        }

        if (turn.status === "started") {
          for (const job of ended) {
            job.endKnown = true;
          }

          chat.streak += 1;
          chat.wakeups += 1;

          continue;
        }

        // ponytail: asks again each second while a reply runs; use a turn-end
        // hook if many chats ever wait at once.
        await Bun.sleep(this.deps.retryMs ?? BUSY_RETRY_MS);
      }
    } catch (error) {
      void reportError(error, { kind: "turn", source: "server" });
    } finally {
      chat.waking = false;
    }
  }

  /** The user wrote, so a new run of wake-ups may start. */
  userSpoke(sessionId: string): void {
    const chat = this.chats.get(sessionId);

    if (chat) {
      chat.streak = 0;
    }
  }

  /**
   * The jobs as a new message finds them, for the model only. It goes beside
   * the message: in the system prompt, models often trust their own older "it
   * is running". Made once per turn, or a job that the agent starts in the turn
   * looks older than the message.
   */
  note(sessionId: string): string {
    const jobs = this.list(sessionId);

    if (jobs.length === 0) {
      return "";
    }

    return `[Background jobs when this message was sent, newer than earlier messages:\n${jobs
      .map(
        (job) =>
          `- ${job.id}: ${job.command} (${job.exitCode === null ? "running" : job.stoppedByUser ? "not running, stopped by the user" : `not running, ended with exit code ${job.exitCode}`})`
      )
      .join("\n")}]`;
  }

  /** The jobs for the app that shows the chat. It also counts as a sign of life. */
  status(sessionId: string): SessionJobsResponse {
    const chat = this.chats.get(sessionId);

    if (!chat) {
      return { jobs: [], pending: false, wakeups: 0 };
    }

    if (chat.missedChecks !== null) {
      chat.missedChecks = 0;
    }

    // The user knows about a job they stopped, so it leaves their list.
    const jobs = chat.jobs.flatMap((job) =>
      job.stoppedByUser ? [] : (this.info(sessionId, job) ?? [])
    );

    return {
      jobs,
      pending: chat.waking || jobs.some((job) => job.exitCode === null),
      wakeups: chat.wakeups,
    };
  }

  /** One job's last output for the user. The agent still reads all of it. */
  peek(sessionId: string, id: string): BackgroundJobOutput | null {
    const job = this.findJob(sessionId, id);

    if (!job) {
      return null;
    }

    const { exitCode, output } = this.read(
      sessionId,
      job,
      0,
      MAX_WAKE_OUTPUT_CHARS
    );

    return { command: job.command, exitCode, id, output };
  }

  /** The user stopped a job, so the agent gets no turn about it. */
  async stopByUser(sessionId: string, id: string): Promise<boolean> {
    const job = this.findJob(sessionId, id);

    if (!job) {
      return false;
    }

    // One that ended by itself keeps its own reason.
    job.stoppedByUser = this.info(sessionId, job)?.exitCode === null;
    job.endKnown = true;
    await this.terminals.stopJob(sessionId, id);

    return true;
  }

  closeSession(sessionId: string): void {
    const chat = this.chats.get(sessionId);

    if (!chat) {
      return;
    }

    this.chats.delete(sessionId);

    for (const job of chat.jobs) {
      this.terminals.close(sessionId, job.id);
    }
  }

  /** Ends the jobs of an agent that was deleted. */
  closeProfile(profileId: string): void {
    for (const [sessionId, chat] of [...this.chats]) {
      if (chat.profileId === profileId) {
        this.closeSession(sessionId);
      }
    }
  }

  /** Ends the jobs of an organization that was archived or deleted. */
  closeOrg(orgId: string): void {
    for (const [sessionId, chat] of [...this.chats]) {
      if (chat.orgId === orgId) {
        this.closeSession(sessionId);
      }
    }
  }

  /** Ends the jobs of Code chats whose project is no longer saved. */
  async closeRemovedProjects(
    isSaved: (root: string) => Promise<boolean>
  ): Promise<void> {
    for (const [sessionId, chat] of [...this.chats]) {
      if (chat.projectRoot && !(await isSaved(chat.projectRoot))) {
        this.closeSession(sessionId);
      }
    }
  }

  /**
   * Stops the jobs of a CLI that was killed. It counts checks, not time, so
   * a computer that slept does not lose its jobs.
   */
  private watchCli(): void {
    this.cliTimer ??= setInterval(() => {
      let watched = false;

      for (const [sessionId, chat] of [...this.chats]) {
        if (chat.missedChecks === null) {
          continue;
        }

        const running = chat.jobs.some(
          (job) => this.info(sessionId, job)?.exitCode === null
        );

        if (!running) {
          continue;
        }

        chat.missedChecks += 1;

        if (chat.missedChecks >= CLI_MISSED_CHECKS) {
          this.closeSession(sessionId);
        } else {
          watched = true;
        }
      }

      if (!watched && this.cliTimer) {
        clearInterval(this.cliTimer);
        this.cliTimer = null;
      }
    }, this.deps.cliCheckMs ?? CLI_CHECK_MS);
    this.cliTimer.unref();
  }
}

/** The messages with the jobs note beside the last one from the user. */
export function withJobsNote(
  messages: ChatMessage[],
  note: string
): ChatMessage[] {
  const index = messages.findLastIndex((message) => message.role === "user");
  const message = messages[index];

  if (!note || message?.role !== "user") {
    return messages;
  }

  return messages.with(index, {
    ...message,
    content: Array.isArray(message.content)
      ? [...message.content, { text: note, type: "text" }]
      : `${message.content}\n\n${note}`,
  });
}
