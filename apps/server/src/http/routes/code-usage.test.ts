import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  type CodingAgentUsageResponse,
  type JsonValue,
  saveCodingAgentProvider,
} from "@nakama/core";
import { AuthService } from "../../services/auth-service";
import { setupTestConfigDir } from "../../test-config-dir";
import { createPlatformAdminUser } from "../test-org-helpers";
import { loginUserSession, seedOrgAdmin } from "../test-session-helpers";
import {
  BASE,
  createScenario,
  ORG_ID,
  PASSWORD,
  restore,
  tempFolder,
  useCodeModeTestEnv,
} from "./code-session-test-helpers";

setupTestConfigDir("nakama-code-usage-test-");

useCodeModeTestEnv();

describe("coding agent usage", () => {
  test("sends the month quota and null for parts with no source yet", async () => {
    const { call } = await createScenario();

    const response = await call("/v1/code/usage");

    expect(response.status).toBe(200);

    // SAFETY: the route returns CodingAgentUsageResponse.
    const body = (await response.json()) as CodingAgentUsageResponse;

    expect(body.month.month).toBe(new Date().toISOString().slice(0, 7));
    expect(body.month.tokens).toBe(0);
    expect(body.activity).toBeNull();
    expect(body.byAgent).toBeNull();
    expect(body.monthSpend).toBeNull();
  });

  test("is not served outside desktop Code mode", async () => {
    const { call } = await createScenario();
    process.env.NAKAMA_DESKTOP_CODE_MODE = "0";

    expect((await call("/v1/code/usage")).status).toBe(404);
  });

  test("an org member gets no usage", async () => {
    const { app, databaseAdapter } = await createScenario();

    await seedOrgAdmin(databaseAdapter, {
      email: "member@example.com",
      orgId: ORG_ID,
      password: PASSWORD,
      role: "member",
      userId: "user_member",
    });

    const member = await loginUserSession(
      app,
      "member@example.com",
      PASSWORD,
      ORG_ID
    );

    const response = await app.fetch(
      new Request(`${BASE}/v1/code/usage`, { headers: member.headers() })
    );

    expect(response.status).toBe(403);
  });
});

/** A JSON answer a fake agent CLI sends back. */
type CliAnswer = Record<string, JsonValue>;

describe("coding agent plans", () => {
  const savedEnv = {
    CLAUDE_CODE_EXECUTABLE: process.env.CLAUDE_CODE_EXECUTABLE,
    CODEX_PATH: process.env.CODEX_PATH,
  };

  afterEach(async () => {
    restore("CLAUDE_CODE_EXECUTABLE", savedEnv.CLAUDE_CODE_EXECUTABLE);
    restore("CODEX_PATH", savedEnv.CODEX_PATH);
    await saveCodingAgentProvider("claude", null);
    await saveCodingAgentProvider("codex", null);
  });

  /**
   * A fake agent CLI: it logs each start to `starts`, skips a warning line,
   * and answers each request line with `answer(request)`. Null: no answer.
   */
  const fakeCli = (answerSource: string) => {
    const folder = tempFolder();
    const starts = path.join(folder, "starts");
    const script = path.join(folder, "cli.js");

    writeFileSync(
      script,
      `#!/usr/bin/env bun
require("node:fs").appendFileSync(${JSON.stringify(starts)}, "start\\n");
console.log("WARNING: not a protocol line");
const answer = ${answerSource};
for await (const line of console) {
  const reply = answer(JSON.parse(line));
  if (reply === "exit") process.exit(1);
  if (reply) console.log(JSON.stringify(reply));
}
`
    );
    chmodSync(script, 0o755);

    // Windows runs no shebang: a `.cmd` shim, like an npm-installed CLI.
    const shim = path.join(folder, "cli.cmd");

    writeFileSync(shim, `@"${process.execPath}" "${script}" %*\r\n`);

    return {
      path: process.platform === "win32" ? shim : script,
      starts: () =>
        existsSync(starts)
          ? readFileSync(starts, "utf8").trim().split("\n").length
          : 0,
    };
  };

  const codexCli = (account: CliAnswer | null, limits: CliAnswer | null) =>
    fakeCli(`(request) => {
      if (request.id === undefined) return null;
      if (request.method === "account/read")
        return { id: request.id, result: { account: ${JSON.stringify(account)}, requiresOpenaiAuth: true } };
      if (request.method === "account/rateLimits/read")
        return ${limits === null ? `{ id: request.id, error: { code: -32600, message: "codex account authentication required to read rate limits" } }` : `{ id: request.id, result: ${JSON.stringify(limits)} }`};
      return { id: request.id, result: {} };
    }`);

  const claudeCli = (account: CliAnswer, usage: CliAnswer) =>
    fakeCli(`(request) => ({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: request.request_id,
        response: request.request.subtype === "initialize"
          ? { account: ${JSON.stringify(account)}, commands: [], models: [] }
          : ${JSON.stringify(usage)},
      },
    })`);

  const SIGNED_IN_CODEX = {
    account: { email: "dev@example.com", planType: "plus", type: "chatgpt" },
    limits: {
      rateLimits: {
        credits: { balance: "12.5", hasCredits: true, unlimited: false },
        limitId: "codex",
        limitName: null,
        planType: "plus",
        primary: {
          resetsAt: 1_800_000_000,
          usedPercent: 42,
          windowDurationMins: 300,
        },
        secondary: {
          resetsAt: 1_800_500_000,
          usedPercent: 7,
          windowDurationMins: 10_080,
        },
      },
      rateLimitsByLimitId: null,
    },
  };

  const SIGNED_IN_CLAUDE = {
    account: { email: "dev@example.com", subscriptionType: "max" },
    usage: {
      rate_limits: {
        extra_usage: {
          is_enabled: true,
          monthly_limit: 50,
          used_credits: 3,
          utilization: 6,
        },
        five_hour: { resets_at: "2027-01-01T05:00:00.000Z", utilization: 61 },
        seven_day: { resets_at: "2027-01-07T00:00:00.000Z", utilization: 18 },
        seven_day_opus: null,
      },
      rate_limits_available: true,
      subscription_type: "max",
    },
  };

  /** A platform admin in the Code mode org, and both agents added. */
  const platformAdminScenario = async (clis: {
    claude: string;
    codex: string;
  }) => {
    const scenario = await createScenario();
    const { app, databaseAdapter } = scenario;

    await createPlatformAdminUser(
      databaseAdapter,
      new AuthService(),
      "platform@example.com",
      PASSWORD
    );
    await databaseAdapter.upsertOrgMember({
      createdAt: new Date().toISOString(),
      orgId: ORG_ID,
      role: "admin",
      userId: "user_platform_example_com",
    });

    for (const agent of ["claude", "codex"] as const) {
      await saveCodingAgentProvider(agent, {
        agent,
        createdAt: new Date().toISOString(),
        enabledModelIds: ["m"],
        modelEfforts: {},
        models: [{ efforts: [], id: "m", name: "M" }],
      });
    }

    process.env.CLAUDE_CODE_EXECUTABLE = clis.claude;
    process.env.CODEX_PATH = clis.codex;

    const admin = await loginUserSession(
      app,
      "platform@example.com",
      PASSWORD,
      ORG_ID
    );

    const usage = async () => {
      const response = await app.fetch(
        new Request(`${BASE}/v1/code/usage`, { headers: admin.headers() })
      );

      expect(response.status).toBe(200);

      // SAFETY: the route returns CodingAgentUsageResponse.
      const body = (await response.json()) as CodingAgentUsageResponse;

      return Object.fromEntries(
        body.accounts.map((account) => [account.agent, account.plan])
      );
    };

    return { ...scenario, usage };
  };

  test("returns each signed-in agent's plan and limits", async () => {
    const codex = codexCli(SIGNED_IN_CODEX.account, SIGNED_IN_CODEX.limits);
    const claude = claudeCli(SIGNED_IN_CLAUDE.account, SIGNED_IN_CLAUDE.usage);

    const { usage } = await platformAdminScenario({
      claude: claude.path,
      codex: codex.path,
    });

    const plans = await usage();

    expect(plans.codex).toMatchObject({
      accountEmail: "dev@example.com",
      credits: 12.5,
      extraUsage: null,
      limits: [
        {
          label: "5-hour limit",
          resetsAt: new Date(1_800_000_000_000).toISOString(),
          usedPercent: 42,
        },
        {
          label: "Weekly limit",
          resetsAt: new Date(1_800_500_000_000).toISOString(),
          usedPercent: 7,
        },
      ],
      planName: "Plus",
    });

    expect(plans.claude).toMatchObject({
      accountEmail: "dev@example.com",
      credits: null,
      extraUsage: true,
      limits: [
        {
          label: "5-hour limit",
          resetsAt: "2027-01-01T05:00:00.000Z",
          usedPercent: 61,
        },
        {
          label: "Weekly limit",
          resetsAt: "2027-01-07T00:00:00.000Z",
          usedPercent: 18,
        },
      ],
      planName: "Max",
    });
  });

  test("an agent with no plan login or no answer gets null, and the page still loads", async () => {
    const codex = codexCli(null, null);
    const claude = fakeCli(`() => "exit"`);

    const { usage } = await platformAdminScenario({
      claude: claude.path,
      codex: codex.path,
    });

    expect(await usage()).toEqual({ claude: null, codex: null });
  });

  test("a Claude API key login has no plan", async () => {
    const claude = claudeCli(
      { apiKeySource: "ANTHROPIC_API_KEY" },
      {
        rate_limits: null,
        rate_limits_available: false,
        subscription_type: null,
      }
    );

    const codex = codexCli({ type: "apiKey" }, SIGNED_IN_CODEX.limits);

    const { usage } = await platformAdminScenario({
      claude: claude.path,
      codex: codex.path,
    });

    expect(await usage()).toEqual({ claude: null, codex: null });
  });

  test("a second open while the cache is fresh starts no second read", async () => {
    const codex = codexCli(SIGNED_IN_CODEX.account, SIGNED_IN_CODEX.limits);
    const claude = claudeCli(SIGNED_IN_CLAUDE.account, SIGNED_IN_CLAUDE.usage);

    const { usage } = await platformAdminScenario({
      claude: claude.path,
      codex: codex.path,
    });

    const [first, second] = await Promise.all([usage(), usage()]);
    const third = await usage();

    expect(second).toEqual(first);
    expect(third).toEqual(first);
    expect(codex.starts()).toBe(1);
    expect(claude.starts()).toBe(1);
  });

  test("an org admin who is not a platform admin gets no accounts", async () => {
    const codex = codexCli(SIGNED_IN_CODEX.account, SIGNED_IN_CODEX.limits);

    const { call } = await platformAdminScenario({
      claude: codex.path,
      codex: codex.path,
    });

    const response = await call("/v1/code/usage");

    // SAFETY: the route returns CodingAgentUsageResponse.
    const body = (await response.json()) as CodingAgentUsageResponse;

    expect(response.status).toBe(200);
    expect(body.accounts).toEqual([]);
    expect(codex.starts()).toBe(0);
  });
});
