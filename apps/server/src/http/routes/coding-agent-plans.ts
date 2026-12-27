import { z } from "@hono/zod-openapi";
import type {
  AcpAgentConfig,
  CodingAgentId,
  CodingAgentUsageResponse,
} from "@nakama/core";
import { resolveCodingAgentCli } from "../../providers/acp/acp-agent-presets";
import { askAgentCli } from "../../providers/acp/acp-agent-process";

type CodingAgentPlan = NonNullable<
  CodingAgentUsageResponse["accounts"][number]["plan"]
>;

/** Each agent's plan is read at most once in this window, on page open or Refresh. */
const PLAN_CACHE_MS = 30_000;

/** One entry per agent. A changed CLI path, such as a new CODEX_PATH, reads again. */
const planCache = new Map<
  CodingAgentId,
  {
    command: string | null;
    plan: Promise<CodingAgentPlan | null>;
    readAt: number;
  }
>();

/** "pro" → "Pro", "self_serve_business" → "Self serve business". */
function planLabel(name: string | null | undefined): string | null {
  const words = name?.trim().replaceAll("_", " ");

  return words ? `${words[0]?.toUpperCase()}${words.slice(1)}` : null;
}

function windowLabel(minutes: number | null): string {
  if (minutes === 10_080) {
    return "Weekly limit";
  }

  if (minutes !== null && minutes % 1440 === 0) {
    return `${minutes / 1440}-day limit`;
  }

  if (minutes !== null && minutes % 60 === 0) {
    return `${minutes / 60}-hour limit`;
  }

  return minutes === null ? "Limit" : `${minutes}-minute limit`;
}

const codexWindowSchema = z
  .object({
    resetsAt: z.number().nullable(),
    usedPercent: z.number(),
    windowDurationMins: z.number().nullable(),
  })
  .nullable();

const codexSnapshotSchema = z.object({
  credits: z
    .object({
      balance: z.string().nullable(),
      hasCredits: z.boolean(),
      unlimited: z.boolean(),
    })
    .nullable()
    .optional(),
  limitId: z.string().nullable().optional(),
  limitName: z.string().nullable().optional(),
  planType: z.string().nullable().optional(),
  primary: codexWindowSchema.optional(),
  secondary: codexWindowSchema.optional(),
});

const codexAnswersSchema = z.object({
  account: z.object({
    result: z.object({
      account: z
        .object({
          email: z.string().nullable().optional(),
          planType: z.string().optional(),
          type: z.string(),
        })
        .nullable(),
    }),
  }),
  limits: z.object({
    result: z.object({
      rateLimits: codexSnapshotSchema,
      rateLimitsByLimitId: z
        .record(z.string(), codexSnapshotSchema.optional())
        .nullable()
        .optional(),
    }),
  }),
});

/**
 * Codex: `codex app-server` answers `account/read` and
 * `account/rateLimits/read`. Only a ChatGPT login has plan limits.
 */
async function readCodexPlan(cli: {
  command: string;
  env?: Record<string, string>;
}): Promise<CodingAgentPlan | null> {
  const answers = await askAgentCli(
    { ...cli, args: ["app-server"] },
    [
      {
        id: 0,
        method: "initialize",
        params: {
          capabilities: null,
          clientInfo: { name: "nakama", title: "Nakama", version: "1" },
        },
      },
      { method: "initialized" },
      { id: 1, method: "account/read", params: {} },
      { id: 2, method: "account/rateLimits/read" },
    ],
    z.object({ id: z.number() }).transform(({ id }) => id.toString()),
    ["1", "2"]
  );

  const parsed = codexAnswersSchema.safeParse({
    account: answers.get("1"),
    limits: answers.get("2"),
  });

  // Not signed in: `account` is null and the limits read is an error.
  if (!parsed.success) {
    return null;
  }

  const { account } = parsed.data.account.result;
  const { rateLimits, rateLimitsByLimitId } = parsed.data.limits.result;

  if (account?.type !== "chatgpt") {
    return null;
  }

  const snapshots = Object.values(rateLimitsByLimitId ?? {}).filter(
    (snapshot) => snapshot !== undefined
  );

  const limits = (snapshots.length > 0 ? snapshots : [rateLimits]).flatMap(
    (snapshot) => {
      // The default bucket is "codex"; others are named, such as a model.
      const prefix =
        snapshot.limitId && snapshot.limitId !== "codex"
          ? `${snapshot.limitName ?? snapshot.limitId} `
          : "";

      return [snapshot.primary, snapshot.secondary].flatMap((window) =>
        window
          ? [
              {
                label: `${prefix}${windowLabel(window.windowDurationMins)}`,
                resetsAt:
                  window.resetsAt === null
                    ? null
                    : new Date(window.resetsAt * 1000).toISOString(),
                usedPercent: window.usedPercent,
              },
            ]
          : []
      );
    }
  );

  const credits = rateLimits.credits;
  const balance = Number(credits?.balance);

  return {
    accountEmail: account.email ?? null,
    credits:
      credits?.hasCredits && !credits.unlimited && Number.isFinite(balance)
        ? balance
        : null,
    extraUsage: null,
    limits,
    planName: planLabel(account.planType ?? rateLimits.planType),
    updatedAt: new Date().toISOString(),
  };
}

const claudeWindowSchema = z
  .object({
    resets_at: z.string().nullable(),
    utilization: z.number().nullable(),
  })
  .nullable()
  .optional();

const claudeAnswersSchema = z.object({
  initialize: z.object({
    account: z
      .object({
        email: z.string().optional(),
        subscriptionType: z.string().optional(),
      })
      .optional(),
  }),
  usage: z.object({
    rate_limits: z
      .object({
        extra_usage: z
          .object({ is_enabled: z.boolean() })
          .nullable()
          .optional(),
        five_hour: claudeWindowSchema,
        model_scoped: z
          .array(
            z.object({
              display_name: z.string(),
              resets_at: z.string().nullable(),
              utilization: z.number().nullable(),
            })
          )
          .optional(),
        seven_day: claudeWindowSchema,
        seven_day_opus: claudeWindowSchema,
        seven_day_sonnet: claudeWindowSchema,
      })
      .nullable(),
    rate_limits_available: z.boolean(),
    subscription_type: z.string().nullable().optional(),
  }),
});

const claudeAnswerSchema = z.object({
  response: z.object({
    request_id: z.string(),
    response: z.unknown().optional(),
    subtype: z.literal("success"),
  }),
  type: z.literal("control_response"),
});

/**
 * Claude Code: the CLI's stream-json control requests `initialize` (the
 * account) and `get_usage` (the plan limits that `/usage` shows). Only a
 * claude.ai login has plan limits.
 */
async function readClaudePlan(cli: {
  command: string;
  env?: Record<string, string>;
}): Promise<CodingAgentPlan | null> {
  const answers = await askAgentCli(
    {
      ...cli,
      args: [
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--no-session-persistence",
        "--strict-mcp-config",
      ],
    },
    [
      {
        request: { subtype: "initialize" },
        request_id: "initialize",
        type: "control_request",
      },
      {
        request: { skip_behaviors: true, subtype: "get_usage" },
        request_id: "usage",
        type: "control_request",
      },
    ],
    claudeAnswerSchema.transform(({ response }) => response.request_id),
    ["initialize", "usage"]
  );

  const answer = (id: string) =>
    claudeAnswerSchema.safeParse(answers.get(id)).data?.response.response;

  const parsed = claudeAnswersSchema.safeParse({
    initialize: answer("initialize"),
    usage: answer("usage"),
  });

  if (!parsed.success) {
    console.warn("[code-usage] Claude Code sent an unknown usage shape", {
      issues: parsed.error.issues.slice(0, 3),
    });

    return null;
  }

  const { initialize, usage } = parsed.data;
  const rateLimits = usage.rate_limits;

  // An API key, Bedrock or Vertex login has no plan limits.
  if (!(usage.rate_limits_available && rateLimits)) {
    return null;
  }

  const windows = [
    ["5-hour limit", rateLimits.five_hour],
    ["Weekly limit", rateLimits.seven_day],
    ["Weekly Opus limit", rateLimits.seven_day_opus],
    ["Weekly Sonnet limit", rateLimits.seven_day_sonnet],
    ...(rateLimits.model_scoped ?? []).map(
      (entry) => [`Weekly ${entry.display_name} limit`, entry] as const
    ),
  ] as const;

  return {
    accountEmail: initialize.account?.email ?? null,
    credits: null,
    extraUsage: rateLimits.extra_usage?.is_enabled ?? null,
    limits: windows.flatMap(([label, window]) =>
      window && window.utilization !== null
        ? [
            {
              label,
              resetsAt: window.resets_at,
              usedPercent: window.utilization,
            },
          ]
        : []
    ),
    planName: planLabel(
      usage.subscription_type ?? initialize.account?.subscriptionType
    ),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * The agent's plan from its own CLI, cached for a short time. Two page opens
 * in that time share one read. Null when the CLI is missing, not signed in
 * to a plan, or does not answer in time.
 */
export function readCodingAgentPlan(
  agent: CodingAgentId,
  acpAgent: AcpAgentConfig
): Promise<CodingAgentPlan | null> {
  const cli = resolveCodingAgentCli(acpAgent);
  const cached = planCache.get(agent);

  if (
    cached &&
    cached.command === (cli?.command ?? null) &&
    Date.now() - cached.readAt < PLAN_CACHE_MS
  ) {
    return cached.plan;
  }

  const read =
    agent === "codex"
      ? readCodexPlan
      : agent === "claude"
        ? readClaudePlan
        : null;

  const plan =
    cli && read
      ? read(cli).catch((error: Error) => {
          console.warn("[code-usage] could not read the plan", {
            agent,
            error: error.message,
          });

          return null;
        })
      : Promise.resolve(null);

  planCache.set(agent, {
    command: cli?.command ?? null,
    plan,
    readAt: Date.now(),
  });

  return plan;
}
