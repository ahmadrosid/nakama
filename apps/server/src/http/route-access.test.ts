import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { NakamaApiError } from "@nakama/core";
import {
  createInMemoryDatabaseAdapter,
  type DatabaseAdapter,
} from "@nakama/db";
import { closeAgentGroupDatabases } from "../services/agent-group-store";
import { AgentService } from "../services/agent-service";
import { ManagedSecrets } from "../services/managed-secrets";
import { SkillsService } from "../services/skills-service";
import { setupTestConfigDir } from "../test-config-dir";
import type { ServerOptions } from "./context";
import { createMinimalHonoApp } from "./test-app-helpers";
import {
  loginUserSession,
  seedOrgAdmin,
  type TestBrowserSession,
} from "./test-session-helpers";

// Before the config folder goes: Windows cannot delete an open file in it.
afterEach(closeAgentGroupDatabases);

setupTestConfigDir("nakama-route-access-test-");

// These tests call every route the app registers, so a new route is covered
// with no new test. When one fails for a new route, check its guard first.
// Add it to a list below only when that caller really may use it.

const PUBLIC_ROUTES = new Set([
  "GET /v1/composio/oauth/callback",
  "GET /v1/mcp/oauth/callback/:serverId",
  "GET /v1/mcp/oauth/client",
  "GET /v1/mcp/oauth/client/callback",
  "GET /v1/public/artifact-shares/:token",
  "POST /v1/acp-mcp/:token",
  "POST /v1/auth/accept-invite",
  "POST /v1/auth/login",
  "POST /v1/auth/passkey/login/options",
  "POST /v1/auth/password-reset/complete",
  "POST /v1/auth/password-reset/request",
  "POST /v1/auth/setup",
  "POST /v1/auth/setup/import/preview",
  "POST /v1/auth/setup/import/restore",
  "POST /v1/channels/teams/:profileId/messages",
  "POST /v1/notify/:destinationId",
]);

/** Routes a member who owns nothing may use, or that check the body first. */
const MEMBER_ROUTES = new Set([
  "DELETE /v1/agent-groups/:groupId",
  "DELETE /v1/agent-groups/:groupId/avatar",
  "DELETE /v1/agent-groups/:groupId/sessions/:sessionId",
  "DELETE /v1/auth/sessions/:sessionId",
  "DELETE /v1/automations/:automationId",
  "DELETE /v1/computers/:id",
  "DELETE /v1/profiles/:profileId/artifacts",
  "DELETE /v1/profiles/:profileId/artifacts/shares/:shareId",
  "DELETE /v1/push/subscription",
  "DELETE /v1/rail-pins/:itemId",
  "DELETE /v1/sessions/:sessionId",
  "DELETE /v1/sessions/:sessionId/browser",
  "DELETE /v1/sessions/:sessionId/jobs",
  "DELETE /v1/sessions/:sessionId/jobs/:jobId",
  "GET /v1/acp-agent-presets",
  "GET /v1/agent-groups",
  "GET /v1/agent-groups/:groupId",
  "GET /v1/agent-groups/:groupId/avatar",
  "GET /v1/agent-groups/:groupId/files",
  "GET /v1/agent-groups/:groupId/files/content",
  "GET /v1/agent-groups/:groupId/memory",
  "GET /v1/agent-groups/:groupId/sessions",
  "GET /v1/agent-groups/:groupId/sessions/:sessionId",
  "GET /v1/agent-groups/:groupId/sessions/:sessionId/threads/:messageId",
  "GET /v1/attachments/:attachmentId/content",
  "GET /v1/auth/me",
  "GET /v1/auth/orgs",
  "GET /v1/auth/sessions",
  "GET /v1/automations",
  "GET /v1/automations/:automationId",
  "GET /v1/automations/:automationId/runs",
  "GET /v1/automations/:automationId/runs/:runId",
  "GET /v1/chat/images/proxy",
  "GET /v1/code/branches",
  "GET /v1/code/branches/commits",
  "GET /v1/code/github/account",
  "GET /v1/code/github/emojis",
  "GET /v1/code/github/issues",
  "GET /v1/code/github/issues/:number",
  "GET /v1/code/github/issues/:number/timeline",
  "GET /v1/code/github/pull-request-branches",
  "GET /v1/code/github/pull-request-compare",
  "GET /v1/code/github/pull-request-conflicts",
  "GET /v1/code/github/pull-request-options",
  "GET /v1/code/github/pull-requests",
  "GET /v1/code/github/pull-requests/:number",
  "GET /v1/code/github/pull-requests/:number/conversation",
  "GET /v1/code/github/pull-requests/:number/files",
  "GET /v1/code/github/pull-requests/:number/threads",
  "GET /v1/code/github/repositories",
  "GET /v1/code/github/saved-replies",
  "GET /v1/code/github/suggestions",
  "GET /v1/code/projects",
  "GET /v1/code/session-pull-requests",
  "GET /v1/code/sessions",
  "GET /v1/code/sessions/:sessionId/artifacts/content",
  "GET /v1/code/sessions/:sessionId/changes",
  "GET /v1/code/sessions/:sessionId/changes/diff",
  "GET /v1/code/sessions/:sessionId/changes/turn",
  "GET /v1/code/sessions/:sessionId/folder",
  "GET /v1/code/worktrees",
  "GET /v1/code/worktrees/status",
  "GET /v1/composio/toolkits",
  "GET /v1/computers",
  "GET /v1/marketplace/info",
  "GET /v1/marketplace/listings",
  "GET /v1/marketplace/listings/:slug",
  "GET /v1/marketplace/listings/:slug/logo",
  "GET /v1/model-catalogs/:catalogId",
  "GET /v1/models",
  "GET /v1/orgs/:orgId/memory",
  "GET /v1/orgs/:orgId/overview",
  "GET /v1/orgs/:orgId/shared-resources",
  "GET /v1/orgs/:orgId/shared-resources/:publicationId/content",
  "GET /v1/orgs/:orgId/shared-resources/:publicationId/skill",
  "GET /v1/orgs/:orgId/shared-resources/:publicationId/skill/file",
  "GET /v1/orgs/:orgId/shared-resources/:publicationId/skill/files",
  "GET /v1/orgs/:orgId/skill-suggestions",
  "GET /v1/orgs/:orgId/usage-summary",
  "GET /v1/plugins",
  "GET /v1/plugins/:pluginId",
  "GET /v1/plugins/:pluginId/icon",
  "GET /v1/plugins/official",
  "GET /v1/plugins/ui/:orgId/:pluginId",
  "GET /v1/plugins/ui/:orgId/:pluginId/*",
  "GET /v1/profiles",
  "GET /v1/profiles/:profileId",
  "GET /v1/profiles/:profileId/acp-settings",
  "GET /v1/profiles/:profileId/artifacts",
  "GET /v1/profiles/:profileId/artifacts/content",
  "GET /v1/profiles/:profileId/artifacts/shares/status",
  "GET /v1/profiles/:profileId/avatar",
  "GET /v1/profiles/:profileId/regression-cases",
  "GET /v1/profiles/:profileId/regression-cases/:caseId",
  "GET /v1/providers",
  "GET /v1/push/public-key",
  "GET /v1/rail-pins",
  "GET /v1/rail-usage",
  "GET /v1/sessions",
  "GET /v1/sessions/:sessionId",
  "GET /v1/sessions/:sessionId/acp-commands",
  "GET /v1/sessions/:sessionId/acp-settings",
  "GET /v1/sessions/:sessionId/browser",
  "GET /v1/sessions/:sessionId/context-usage",
  "GET /v1/sessions/:sessionId/jobs",
  "GET /v1/sessions/:sessionId/jobs/:jobId",
  "GET /v1/sessions/:sessionId/messages",
  "GET /v1/sessions/:sessionId/status",
  "GET /v1/sessions/:sessionId/stream",
  "GET /v1/settings/automation-worker",
  "GET /v1/settings/composio",
  "GET /v1/settings/error-tracking",
  "GET /v1/settings/image-generation",
  "GET /v1/settings/mfa",
  "GET /v1/settings/thinking",
  "GET /v1/settings/timezone",
  "GET /v1/settings/transcription",
  "GET /v1/settings/video-generation",
  "GET /v1/settings/vision",
  "GET /v1/system/status",
  "GET /v1/timezones",
  "GET /v1/tools",
  "GET /v1/user/context",
  "GET /v1/workers/plugins",
  "PATCH /v1/agent-groups/:groupId/sessions/:sessionId",
  "PATCH /v1/auth/me",
  "PATCH /v1/profiles/:profileId/regression-cases/:caseId/runs/:runId",
  "PATCH /v1/sessions/:sessionId",
  "POST /v1/agent-groups",
  "POST /v1/agent-groups/:groupId/sessions",
  "POST /v1/agent-groups/:groupId/sessions/:sessionId/messages",
  "POST /v1/agent-groups/:groupId/sessions/:sessionId/stop",
  "POST /v1/agent-groups/:groupId/sessions/:sessionId/threads/:messageId/messages",
  "POST /v1/agent-groups/:groupId/sessions/:sessionId/threads/:messageId/stop",
  "POST /v1/audio/transcribe",
  "POST /v1/auth/active-org",
  "POST /v1/auth/change-password",
  "POST /v1/auth/mfa/disable",
  "POST /v1/auth/mfa/passkey/disable",
  "POST /v1/auth/mfa/passkey/start",
  "POST /v1/auth/mfa/passkey/verify",
  "POST /v1/auth/mfa/totp/start",
  "POST /v1/auth/mfa/totp/verify",
  "POST /v1/automations",
  "POST /v1/automations/:automationId/run",
  "POST /v1/automations/:automationId/runs/mark-read",
  "POST /v1/automations/:automationId/webhook-secret",
  "POST /v1/automations/draft",
  "POST /v1/client-errors",
  "POST /v1/code/github/pull-requests/:number/reading-order",
  "POST /v1/code/sessions/:sessionId/simulator-grant",
  "POST /v1/composio/toolkits/:toolkitSlug/connect",
  "POST /v1/composio/toolkits/:toolkitSlug/disconnect",
  "POST /v1/composio/toolkits/:toolkitSlug/sync",
  "POST /v1/computers",
  "POST /v1/desktop/session",
  "POST /v1/images/generate",
  "POST /v1/marketplace/listings/:slug/install/preview",
  "POST /v1/nakama-cloud/session",
  "POST /v1/orgs/:orgId/memory/search",
  "POST /v1/orgs/:orgId/shared-agents/:publicationId/instance",
  "POST /v1/orgs/:orgId/skill-suggestions/:suggestionId/apply",
  "POST /v1/plugins/:pluginId/actions/:actionKey",
  "POST /v1/profiles",
  "POST /v1/profiles/:profileId/regression-cases",
  "POST /v1/profiles/:profileId/regression-cases/:caseId/runs",
  "POST /v1/profiles/pack/import",
  "POST /v1/profiles/pack/import/preview",
  "POST /v1/profiles/with-super-nakama",
  "POST /v1/sessions",
  "POST /v1/sessions/:sessionId/branch",
  "POST /v1/sessions/:sessionId/browser/:control{takeover|handoff|login}",
  "POST /v1/sessions/:sessionId/compact",
  "POST /v1/sessions/:sessionId/messages",
  "POST /v1/sessions/:sessionId/permission",
  "POST /v1/sessions/:sessionId/plan",
  "POST /v1/sessions/:sessionId/stop",
  "POST /v1/user/context/init",
  "POST /v1/user/setup-checklist",
  "PUT /v1/agent-groups/:groupId",
  "PUT /v1/agent-groups/:groupId/avatar",
  "PUT /v1/agent-groups/:groupId/memory",
  "PUT /v1/automations/:automationId",
  "PUT /v1/profiles/:profileId/acp-settings/:configId",
  "PUT /v1/profiles/:profileId/artifacts/content",
  "PUT /v1/push/presence",
  "PUT /v1/push/subscription",
  "PUT /v1/rail-pins/:itemId",
  "PUT /v1/sessions/:sessionId/acp-settings/:configId",
  "PUT /v1/sessions/:sessionId/plan",
  "PUT /v1/sessions/order",
  "PUT /v1/user/context",
]);

/** Another org's id gets 400 here: "wrong organization" or "not a Code chat". */
const DENIES_WITH_400 = new Set([
  "GET /v1/plugins/ui/:orgId/:pluginId",
  "GET /v1/plugins/ui/:orgId/:pluginId/*",
  "POST /v1/sessions/:sessionId/plan",
]);

/** Ends the caller's session, or starts a program on this machine. */
const NOT_CALLED = /logout|\/warm$|\/install$|\/upgrade$|local-token/;

const BAD_BODIES = ["", "{", "null", "[]", '"x"', '{"name":null}', '{"id":1}'];

const BAD_QUERY =
  "limit=-1&page=x&offset=NaN&cursor=x&before=x&since=x&from=x&to=x&sort=x&profileId=x";

const BAD_PARAMS = ["%", "%00", "a%2Fb"];

/** Fits most bodies, so a request gets past validation to the access check. */
const VALID_BODY = {
  content: "x",
  decision: "allow",
  message: "x",
  messageIndex: 0,
  path: "a.txt",
  plan: "x",
  requestId: "x",
  skillId: "x",
  title: "x",
  toolId: "x",
  value: "x",
};

/** Bodies for routes that refuse unknown fields. */
const STRICT_BODIES = new Map<string, object>([
  ["POST /v1/sessions/:sessionId/plan", { action: "enter" }],
  ["POST /v1/profiles/:profileId/artifacts/shares", { path: "a.txt" }],
  ["PUT /v1/profiles/:profileId/artifacts/content", { content: "x" }],
  [
    "POST /v1/profiles/:profileId/regression-cases",
    {
      expectedResult: "x",
      messageIndex: 0,
      sourceId: "x",
      sourceType: "session",
    },
  ],
]);

const PASSED = 418;

/** Answers 418 for any call: the request went past the route's own checks. */
function unreachable<T extends object>(): T {
  // SAFETY: every property is a function that throws, so no shape is relied on.
  return new Proxy(
    {},
    {
      get: () => () => {
        throw new NakamaApiError("Passed the guards.", PASSED);
      },
    }
  ) as T;
}

type Service<Name extends keyof ServerOptions> = NonNullable<
  ServerOptions[Name]
>;

const realFetch = globalThis.fetch;

let app: ReturnType<typeof createMinimalHonoApp>["app"];

let member: TestBrowserSession;

let db: DatabaseAdapter;

let outsider: TestBrowserSession;

let platformAdmin: TestBrowserSession;

let routes: { key: string; method: string; path: string }[];

// A fresh app per test: the last one deletes what the others need.
beforeEach(async () => {
  globalThis.fetch = Object.assign(
    async () => {
      throw new NakamaApiError("No network in this test.", PASSED);
    },
    { preconnect: realFetch.preconnect }
  );

  db = createInMemoryDatabaseAdapter();

  const agent = new AgentService(
    null,
    null,
    db,
    undefined,
    new ManagedSecrets(db, randomBytes(32).toString("base64"))
  );

  agent.setSkillsService(new SkillsService(db));

  const created = createMinimalHonoApp({
    agent,
    automationService: unreachable(),
    codeTerminals: unreachable<Service<"codeTerminals">>(),
    composioService: unreachable<Service<"composioService">>(),
    computerAuth: unreachable<Service<"computerAuth">>(),
    databaseAdapter: db,
    mcpService: unreachable(),
    orgMemoryService: unreachable<Service<"orgMemoryService">>(),
    pluginService: unreachable<Service<"pluginService">>(),
    skillProposalService: unreachable<Service<"skillProposalService">>(),
    skillSuggestionService: unreachable<Service<"skillSuggestionService">>(),
    systemStatus: unreachable(),
    workerManager: unreachable(),
  });

  const { authService } = created;
  ({ app } = created);

  const login = async (
    userId: string,
    orgId: string,
    options: Parameters<typeof seedOrgAdmin>[1]
  ) => {
    const email = `${userId}@route.test`;

    await seedOrgAdmin(db, { authService, email, orgId, userId, ...options });

    return loginUserSession(app, email, "password123", orgId);
  };

  platformAdmin = await login("owner", "org_a", {
    isPlatformAdmin: true,
    profileId: "profile_a",
  });
  member = await login("member", "org_a", { role: "member" });
  outsider = await login("outsider", "org_b", { profileId: "profile_b" });

  const now = new Date().toISOString();

  await db.upsertSession({
    agentQuestionnaire: null,
    agentTodos: [],
    channel: "web",
    createdAt: now,
    id: "session_a",
    model: null,
    orgId: "org_a",
    profileId: "profile_a",
    title: "Private",
    userId: "owner",
  });

  routes = [
    ...new Set(
      app.routes
        .filter(
          ({ method, path }) => method !== "ALL" && path.startsWith("/v1")
        )
        .map(({ method, path }) => `${method} ${path}`)
    ),
  ]
    .filter((key) => !NOT_CALLED.test(key))
    // Deletes go last, so the other routes still find their data.
    .sort((a, b) => Number(/^DELETE/.test(a)) - Number(/^DELETE/.test(b)))
    .map((key) => {
      const [method = "", path = ""] = key.split(" ");

      return { key, method, path };
    });
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const REAL_IDS = new Map([
  ["messageId", "1"],
  ["orgId", "org_a"],
  ["profileId", "profile_a"],
  ["sessionId", "session_a"],
]);

/** Fills `:name` and `:name{a|b}` with ids of org A, or with `value`. */
function fill(path: string, value?: string): string {
  return path
    .replace(
      /:(\w+)(?:\{([^|}]+)[^}]*\})?/g,
      (_match, name, first) => value ?? REAL_IDS.get(name) ?? first ?? "x"
    )
    .replaceAll("*", "x");
}

async function statusOf(
  { key, method }: { key: string; method: string },
  url: string,
  session?: TestBrowserSession,
  body = JSON.stringify(STRICT_BODIES.get(key) ?? VALID_BODY),
  contentType = "application/json"
): Promise<number> {
  const headers = { "Content-Type": contentType };

  const response = await app.request(`http://localhost${url}`, {
    body: method === "GET" ? undefined : body,
    headers: session
      ? session.headers({ ...headers, "X-CSRF-Token": session.csrfToken })
      : headers,
    method,
  });

  await response.body?.cancel();

  return response.status;
}

test("only the listed routes answer without a login", async () => {
  const open: string[] = [];

  for (const route of routes) {
    if ((await statusOf(route, fill(route.path))) !== 401) {
      open.push(route.key);
    }
  }

  expect(open.sort()).toEqual([...PUBLIC_ROUTES].sort());
});

test("only the listed routes let a plain member past the guard", async () => {
  const open: string[] = [];

  for (const route of routes) {
    const status = await statusOf(route, fill(route.path), member);

    if (!([401, 403].includes(status) || PUBLIC_ROUTES.has(route.key))) {
      open.push(route.key);
    }
  }

  expect(open.sort()).toEqual([...MEMBER_ROUTES].sort());
});

/** Routes whose answer to `session` is not a denial. */
async function reachedBy(session: TestBrowserSession, param: RegExp) {
  const reached: string[] = [];

  for (const route of routes) {
    if (!param.test(route.path) || PUBLIC_ROUTES.has(route.key)) {
      continue;
    }

    const url = `${fill(route.path)}?path=a.txt`;
    const status = await statusOf(route, url, session);

    const denied = [401, 403, 404];

    if (DENIES_WITH_400.has(route.key)) {
      denied.push(400);
    }

    if (!denied.includes(status)) {
      reached.push(`${status} ${route.key}`);
    }
  }

  return reached;
}

test("an admin of one org cannot reach another org's data", async () => {
  expect(await reachedBy(outsider, /:(orgId|profileId|sessionId)/)).toEqual([]);
});

test("a member cannot reach another member's chat", async () => {
  expect(await reachedBy(member, /:sessionId/)).toEqual([]);
});

test("a member cannot reach another member's private agent", async () => {
  const now = new Date().toISOString();

  await db.upsertProfile({
    createdAt: now,
    id: "profile_a",
    isSuper: false,
    model: "openrouter/auto",
    name: "Private",
    orgId: "org_a",
    ownerUserId: "owner",
    sharedWithTeam: false,
    systemPrompt: "",
    updatedAt: now,
  });

  expect(await reachedBy(member, /:profileId/)).toEqual([
    // Lists only the files that the caller made.
    "200 GET /v1/profiles/:profileId/artifacts",
  ]);
});

// Another site's form can send text/plain without a preflight, and a login
// route has no CSRF token yet.
test("no login route accepts a body from another site's form", async () => {
  const accepted: string[] = [];

  for (const route of routes) {
    if (route.method === "GET" || !/^\/v1\/auth\//.test(route.path)) {
      continue;
    }

    if (!PUBLIC_ROUTES.has(route.key)) {
      continue;
    }

    const status = await statusOf(
      route,
      fill(route.path),
      undefined,
      undefined,
      "text/plain"
    );

    if (status !== 415) {
      accepted.push(`${status} ${route.key}`);
    }
  }

  expect(accepted).toEqual([]);
});

// Calls every route several times: up to 5 s on a Windows runner.
test("no route answers 500 to a malformed id, query or body", async () => {
  const broken: string[] = [];

  for (const route of routes) {
    const params = route.path.includes(":") ? BAD_PARAMS : [];

    const calls = params.map((value) => ({
      body: "{}",
      url: fill(route.path, value),
    }));

    if (route.method === "GET") {
      calls.push({ body: "", url: `${fill(route.path)}?${BAD_QUERY}` });
    } else {
      calls.push(
        ...BAD_BODIES.map((body) => ({ body, url: fill(route.path) }))
      );
    }

    for (const { body, url } of calls) {
      if ((await statusOf(route, url, platformAdmin, body)) === 500) {
        broken.push(`${route.method} ${url} ${body}`);
      }
    }
  }

  expect(broken).toEqual([]);
}, 20_000);
