import { OpenAPIHono } from "@hono/zod-openapi";
import {
  formatServerError,
  log,
  NakamaApiError,
  reportError,
} from "@nakama/core";
import { isHtmlArtifactMimeType } from "@nakama/core/artifact-mime";
import { bodyLimit } from "hono/body-limit";
import { compress } from "hono/compress";
import { requestId } from "hono/request-id";
import { closeAgentGroupDatabases } from "../services/agent-group-store";
import { sessionTurnRegistry } from "../services/session-turn-registry";
import { tryServeStaticWeb } from "../static-web";
import { isDesktopCodeMode } from "../tools/bash";
import { createAuditLogMiddleware } from "./audit-log";
import { createAuthMiddleware } from "./auth-middleware";
import type { ServerOptions } from "./context";
import { serializeHttpOpenApiSpec } from "./openapi";
import { createOrgContextMiddleware } from "./org-middleware";
import {
  createRateLimitMiddleware,
  readPositiveEnv,
} from "./rate-limit-middleware";
import { MAX_HTTP_REQUEST_BODY_LIMIT_BYTES } from "./shared";

export { MAX_HTTP_REQUEST_BODY_LIMIT_BYTES } from "./shared";

import { registerEnterpriseRoutes } from "../enterprise";
import { endAllAcpToolsWaits } from "../providers/acp/acp-mcp-tools";
import { registerAcpMcpRoutes } from "./routes/acp-mcp";
import { registerAgentGroupRoutes } from "./routes/agent-groups";
import { registerArtifactShareRoutes } from "./routes/artifact-shares";
import { registerAuditEventRoutes } from "./routes/audit-events";
import { registerAuthRoutes } from "./routes/auth";
import {
  registerAutomationWorkerSettingsRoutes,
  registerWorkerSettingsReadRoutes,
} from "./routes/automation-worker-settings";
import { registerAutomationRoutes } from "./routes/automations";
import { registerCodeBranchRoutes } from "./routes/code-branches";
import { registerCodeProjectRoutes } from "./routes/code-projects";
import { registerCodeSessionRoutes } from "./routes/code-sessions";
import { registerCodeWorktreeRoutes } from "./routes/code-worktree-manager";
import {
  registerComposioOAuthRoutes,
  registerComposioRoutes,
} from "./routes/composio";
import { registerDataPortabilityRoutes } from "./routes/data-portability";
import { registerGithubIssueRoutes } from "./routes/github-issues";
import { registerGithubPullRequestCompareRoutes } from "./routes/github-pull-request-compare";
import { registerGithubPullRequestConflictRoutes } from "./routes/github-pull-request-conflicts";
import { registerGithubPullRequestCreateRoutes } from "./routes/github-pull-request-create";
import { registerGithubPullRequestDetailRoutes } from "./routes/github-pull-request-detail";
import { registerGithubPullRequestReadingOrderRoutes } from "./routes/github-pull-request-reading-order";
import { registerGithubPullRequestRoutes } from "./routes/github-pull-requests";
import { registerGithubRepositoryRoutes } from "./routes/github-repositories";
import { registerInternalAutomationRoutes } from "./routes/internal-automations";
import { registerInternalCuratorRoutes } from "./routes/internal-curator";
import { registerComputerRoutes, registerLlmRoutes } from "./routes/llm";
import { DESKTOP_CHAT_BODY_LIMIT_BYTES } from "./routes/llm-request-safety";
import { registerMarketplaceRoutes } from "./routes/marketplace";
import { registerMcpOAuthRoutes, registerMcpRoutes } from "./routes/mcp";
import { registerModelRoutes } from "./routes/models";
import { registerNakamaCloudSignInRoutes } from "./routes/nakama-cloud";
import { registerNotificationDestinationRoutes } from "./routes/notification-destinations";
import { registerNotificationWebhookRoutes } from "./routes/notification-webhooks";
import { registerOidcAuthRoutes } from "./routes/oidc";
import { registerOrgCuratorRoutes } from "./routes/org-curator";
import { registerOrgMemberRoutes } from "./routes/org-members";
import { registerOrgMemoryRoutes } from "./routes/org-memory";
import { registerPlatformOrgRoutes } from "./routes/platform-orgs";
import { registerPluginRoutes } from "./routes/plugins";
import { registerProfilePortabilityRoutes } from "./routes/profile-portability";
import { registerProfileRoutes } from "./routes/profiles";
import { registerRegressionCaseRunRoutes } from "./routes/regression-case-runs";
import { registerRegressionCaseRoutes } from "./routes/regression-cases";
import { registerSessionRoutes } from "./routes/sessions";
import {
  assertSetupImportAllowed,
  registerSetupImportRoutes,
  SETUP_BACKUP_TOO_LARGE,
} from "./routes/setup-import";
import { registerSkillProposalRoutes } from "./routes/skill-proposals";
import { registerSkillSuggestionRoutes } from "./routes/skill-suggestions";
import { registerSkillRoutes } from "./routes/skills";
import { registerSkillsMarketplaceRoutes } from "./routes/skills-marketplace";
import {
  ARTIFACT_FRAME_CSP,
  ARTIFACT_FRAME_PATH,
  DOCS_SCRIPT_HASH,
  DOCS_SCRIPT_URL,
  registerSystemRoutes,
} from "./routes/system";
import { registerTeamsRoutes } from "./routes/teams";
import { registerToolRoutes } from "./routes/tools";
import { registerUserContextRoutes } from "./routes/user-context";
import { registerWebPushRoutes } from "./routes/web-push";
import { registerWorkerRoutes } from "./routes/workers";
import { errorResponse, isSecureRequest } from "./shared";
import type { HonoApp } from "./types";

/**
 * Hash of the theme bootstrap inlined in `apps/web/index.html`, which has to run
 * before first paint and so cannot be an external file. Editing that script
 * changes this value; `app.test.ts` recomputes it from the file and fails when
 * the two drift, which is the only thing keeping this constant honest.
 */
const THEME_BOOTSTRAP_SCRIPT_HASH =
  "sha256-ccmZA+DQW+fCYJWBEiKXptNNdt/GBPFOLMhetVtPmLA=";

// Regular JSON can carry a 5 MiB attachment after base64 expansion.
export const DEFAULT_HTTP_REQUEST_BODY_LIMIT_BYTES = 10 * 1024 * 1024;

const LARGE_BODY_ROUTES = new Set([
  // File tools validate decoded bytes; JSON escaping can exceed the normal cap.
  "/v1/tools/tool_write_file/run",
  "/v1/tools/tool_edit_file/run",
  "/v1/profiles/pack/import",
  "/v1/profiles/pack/import/preview",
]);

/**
 * Data imports spool the body to disk with their own byte counter. Hono's
 * bodyLimit buffers chunked bodies in memory, so these routes skip it.
 */
const STREAMING_BODY_ROUTES = new Set([
  "/v1/auth/setup/import/preview",
  "/v1/auth/setup/import/restore",
  "/v1/platform/data/import/preview",
  "/v1/platform/data/import/restore",
]);

// The large body routes whose 413 gets the setup wizard's own message.
const SETUP_IMPORT_ROUTES = new Set([
  "/v1/auth/setup/import/preview",
  "/v1/auth/setup/import/restore",
]);

export function createHonoApp(options: ServerOptions) {
  const app: HonoApp = new OpenAPIHono();
  let restoringData = false;
  let restorePending = false;
  let activeDataRequests = 0;
  const beforeRestore = options.onBeforeDataRestore;
  const afterRestore = options.onDataRestored;
  options = {
    ...options,
    async onBeforeDataRestore() {
      restoringData = true;
      const deadline = Date.now() + 30_000;

      while (activeDataRequests > 0 || sessionTurnRegistry.hasActiveTurns()) {
        if (Date.now() >= deadline) {
          throw new Error("Active requests must finish before restoring data.");
        }

        // In the loop, so a wait that opens late ends too.
        endAllAcpToolsWaits();
        await Bun.sleep(25);
      }

      closeAgentGroupDatabases();
      await beforeRestore?.();
    },
    onDataRestored: afterRestore
      ? async () => {
          // Drops a handle a group reply reopened mid-restore.
          closeAgentGroupDatabases();
          await afterRestore();
          restoringData = false;
        }
      : undefined,
  };
  app.use("*", async (c, next) => {
    if (restoringData) {
      return errorResponse(
        "Data restore requires a successful reload or restart.",
        503
      );
    }

    const isRestore =
      c.req.method === "POST" &&
      (c.req.path === "/v1/platform/data/import/restore" ||
        c.req.path === "/v1/auth/setup/import/restore");

    if (isRestore && restorePending) {
      return errorResponse("A data restore is already in progress.", 409);
    }

    if (isRestore) {
      restorePending = true;
    }

    if (!isRestore) {
      activeDataRequests += 1;
    }

    try {
      await next();
    } finally {
      if (isRestore) {
        restorePending = false;
      } else {
        activeDataRequests -= 1;
      }
    }
  });
  const metricsEnabled = process.env.NAKAMA_METRICS === "true";
  let requests = 0;
  let serverErrors = 0;

  app.use("*", requestId());
  app.use("*", async (c, next) => {
    const fields = { method: c.req.method, requestId: c.get("requestId") };
    const start = performance.now();
    log("debug", "http.request", fields);
    await next();
    c.header("X-Request-Id", fields.requestId);
    const status = c.res.status;

    if (metricsEnabled) {
      requests += 1;

      if (status >= 500) {
        serverErrors += 1;
      }
    }

    if (status >= 500) {
      // Never log raw URLs: paths and queries can contain share/OAuth tokens.
      log("error", "http.response", {
        ...fields,
        durationMs: Math.round(performance.now() - start),
        status,
      });
    }
  });

  app.onError((err) => {
    if (err instanceof NakamaApiError) {
      if (err.status >= 500) {
        void reportError(err, { kind: "http", source: "server" });
      }

      return errorResponse(
        err.message,
        err.status,
        err.profiles ? { profiles: err.profiles } : undefined
      );
    }

    if (err instanceof SyntaxError) {
      return errorResponse("Invalid JSON in request body.", 400);
    }

    // decodeURIComponent throws on a lone `%`. That is a bad request, not a
    // server bug, so it must not reach the error tracker.
    if (err instanceof URIError) {
      return errorResponse("Invalid URL encoding.", 400);
    }

    // A NakamaApiError is a refusal the route chose. Anything that reaches here
    // is a bug the caller only sees as a generic 500, so the tracker must see it.
    void reportError(err, { kind: "http", source: "server" });

    return errorResponse(formatServerError(err), 500);
  });

  app.use("*", async (c, next) => {
    const applySecurityHeaders = (response: Response) => {
      const headers = new Headers(response.headers);
      headers.set("X-Content-Type-Options", "nosniff");
      const isArtifactFrame = c.req.path === ARTIFACT_FRAME_PATH;

      const isArtifactDocument =
        isArtifactFrame ||
        (/^\/v1\/profiles\/[^/]+\/artifacts\/content$/.test(c.req.path) &&
          isHtmlArtifactMimeType(headers.get("Content-Type") ?? ""));

      if (!isArtifactFrame) {
        headers.set("X-Frame-Options", "DENY");
      }

      if (isArtifactDocument) {
        headers.set("Permissions-Policy", "camera=(), microphone=()");
        headers.set("Referrer-Policy", "no-referrer");
      }

      // Only set Referrer-Policy if it's not already set
      if (!headers.has("Referrer-Policy")) {
        headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
      }

      const isDocs = c.req.path === "/docs" || c.req.path === "/docs/";

      const docsScripts = isDocs
        ? ` ${DOCS_SCRIPT_URL} '${DOCS_SCRIPT_HASH}'`
        : "";

      const docsFonts = isDocs ? " https://fonts.scalar.com" : "";

      // The Code mode terminal draws with WebAssembly. This allows compiling
      // WebAssembly only; JavaScript eval stays blocked.
      const wasmScripts = isDesktopCodeMode() ? " 'wasm-unsafe-eval'" : "";

      const avatarImages = isDesktopCodeMode()
        ? " https://avatars.githubusercontent.com"
        : "";

      const docsConnections = isDocs
        ? " https://cdn.jsdelivr.net/sm/ https://api.scalar.com/vector/registry/"
        : "";

      headers.set(
        "Content-Security-Policy",
        isArtifactDocument
          ? ARTIFACT_FRAME_CSP
          : `default-src 'self'; script-src 'self' '${THEME_BOOTSTRAP_SCRIPT_HASH}'${docsScripts}${wasmScripts}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://logos.composio.dev${avatarImages}; media-src 'self' blob:; object-src blob:; worker-src 'self' blob:; frame-src 'self' blob: https://*.kernel.sh:* https://*.onkernel.com:*; font-src 'self' data:${docsFonts}; connect-src 'self'${docsConnections};`
      );

      // Also true behind a TLS terminator, which is where HSTS matters most.
      if (isSecureRequest(c.req.raw)) {
        headers.set(
          "Strict-Transport-Security",
          "max-age=31536000; includeSubDomains"
        );
      }

      return new Response(response.body, {
        headers,
        status: response.status,
        statusText: response.statusText,
      });
    };

    if (options.webDistDir) {
      const staticResponse = tryServeStaticWeb(c.req.raw, options.webDistDir);

      if (staticResponse) {
        return applySecurityHeaders(staticResponse);
      }
    }

    await next();

    // Apply security headers to the final response
    const finalResponse = c.res;
    c.res = applySecurityHeaders(finalResponse);
  });

  // JSON only. A stream (SSE, file, plain text) must reach the client as it is
  // written, and compression buffers it.
  app.use(
    "/v1/*",
    compress({ contentTypeFilter: /^application\/json(?:[;\s]|$)/i })
  );

  const rejectOversizedBody = () =>
    errorResponse("Request body is too large.", 413);

  const defaultBodyLimit = bodyLimit({
    maxSize: DEFAULT_HTTP_REQUEST_BODY_LIMIT_BYTES,
    onError: rejectOversizedBody,
  });

  const importBodyLimit = bodyLimit({
    maxSize: MAX_HTTP_REQUEST_BODY_LIMIT_BYTES,
    onError: async (c) => {
      if (!SETUP_IMPORT_ROUTES.has(c.req.path)) {
        return rejectOversizedBody();
      }

      // After the first admin, the route's own 409 is the answer, not setup advice.
      if (options.databaseAdapter) {
        await assertSetupImportAllowed(options.databaseAdapter);
      }

      return errorResponse(SETUP_BACKUP_TOO_LARGE, 413);
    },
  });

  // Base64 expands a 20 MiB knowledge document to roughly 27 MiB.
  const knowledgeBodyLimit = bodyLimit({
    maxSize: 30 * 1024 * 1024,
    onError: rejectOversizedBody,
  });

  // Nakama Desktop sends the whole chat, with images inline, on each call.
  // llm.ts also caps how many such bodies are held at once.
  const desktopChatBodyLimit = bodyLimit({
    maxSize: DESKTOP_CHAT_BODY_LIMIT_BYTES,
    onError: rejectOversizedBody,
  });

  app.use("*", (c, next) => {
    if (STREAMING_BODY_ROUTES.has(c.req.path)) {
      return next();
    }

    if (
      c.req.method === "POST" &&
      /^\/v1\/profiles\/[^/]+\/knowledge-base(?:\/import-zip)?$/.test(
        c.req.path
      )
    ) {
      return knowledgeBodyLimit(c, next);
    }

    if (c.req.method === "POST" && c.req.path === "/v1/llm/chat") {
      return desktopChatBodyLimit(c, next);
    }

    const limit = LARGE_BODY_ROUTES.has(c.req.path)
      ? importBodyLimit
      : defaultBodyLimit;

    return limit(c, next);
  });

  // Probes must work before setup/login; they reveal no tenant or config data.
  app.get("/up", (c) => c.json({ ok: true }));
  app.get("/healthz", (c) => c.json({ ok: true }));
  app.get("/readyz", async (c) => {
    c.header("Cache-Control", "no-store");

    try {
      if (!options.databaseAdapter) {
        return c.json({ ok: false }, 503);
      }

      // Startup/reopen run migrations before exposing the adapter.
      await options.databaseAdapter.checkHealth();

      return c.json({ ok: true });
    } catch {
      return c.json({ ok: false }, 503);
    }
  });
  app.get("/metrics", (c) => {
    if (!metricsEnabled) {
      return c.notFound();
    }

    c.header("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
    c.header("Cache-Control", "no-store");

    return c.body(
      [
        "# HELP nakama_http_requests_total HTTP responses served by this process.",
        "# TYPE nakama_http_requests_total counter",
        `nakama_http_requests_total ${requests}`,
        "# HELP nakama_http_server_errors_total HTTP responses with a 5xx status.",
        "# TYPE nakama_http_server_errors_total counter",
        `nakama_http_server_errors_total ${serverErrors}`,
        "",
      ].join("\n")
    );
  });

  // Ahead of auth so an unauthenticated flood is refused before it reaches
  // bcrypt or the database.
  app.use(
    "*",
    createRateLimitMiddleware({
      authMax: readPositiveEnv("NAKAMA_RATE_LIMIT_AUTH_MAX"),
      max: readPositiveEnv("NAKAMA_RATE_LIMIT_MAX"),
      trustProxy: process.env.NAKAMA_TRUST_PROXY === "true",
    })
  );

  app.use("*", createAuthMiddleware(options));

  // Every audited route below this line. The middleware only needs auth to
  // resolve the actor; it writes after the response, when org context has
  // already run, so org-scoped paths carry their org from the path or the
  // active org. Moving it ahead of the org check also records failed
  // authorization attempts, which the old order skipped.
  if (options.databaseAdapter) {
    app.use("*", createAuditLogMiddleware(options.databaseAdapter));
  }

  registerInternalAutomationRoutes(app, options);
  registerInternalCuratorRoutes(app, options);
  registerNotificationWebhookRoutes(app, options);
  registerAcpMcpRoutes(app);

  registerLlmRoutes(app, options);

  registerNakamaCloudSignInRoutes(app, options);

  registerComposioOAuthRoutes(app, options);
  registerMcpOAuthRoutes(app, options);
  registerWorkerSettingsReadRoutes(app, options);
  app.use("*", createOrgContextMiddleware(options));

  registerSystemRoutes(app, options);
  registerAuditEventRoutes(app, options);
  registerAuthRoutes(app, options);
  registerOidcAuthRoutes(app, options);
  registerSetupImportRoutes(app, options);
  registerWorkerRoutes(app, options);
  registerModelRoutes(app, options);
  registerTeamsRoutes(app, options);
  registerUserContextRoutes(app, options);
  registerComputerRoutes(app, options);
  registerSessionRoutes(app, options);
  registerProfileRoutes(app, options);
  registerProfilePortabilityRoutes(app, options);
  registerRegressionCaseRoutes(app, options);
  registerRegressionCaseRunRoutes(app, options);
  registerArtifactShareRoutes(app, options);
  registerMcpRoutes(app, options);
  registerSkillsMarketplaceRoutes(app);
  registerSkillRoutes(app, options);
  registerToolRoutes(app, options);
  registerPluginRoutes(app, options);
  registerMarketplaceRoutes(app, options);
  registerAgentGroupRoutes(app, options);
  registerAutomationRoutes(app, options);
  registerNotificationDestinationRoutes(app, options);
  registerWebPushRoutes(app);
  registerAutomationWorkerSettingsRoutes(app, options);
  registerCodeProjectRoutes(app, options);
  registerGithubRepositoryRoutes(app);
  registerCodeSessionRoutes(app, options);
  registerCodeBranchRoutes(app, options);
  registerCodeWorktreeRoutes(app, options);
  registerGithubPullRequestRoutes(app);
  registerGithubPullRequestCompareRoutes(app);
  registerGithubPullRequestConflictRoutes(app);
  registerGithubPullRequestCreateRoutes(app);
  registerGithubPullRequestDetailRoutes(app);
  registerGithubPullRequestReadingOrderRoutes(app, options);
  registerGithubIssueRoutes(app);
  registerComposioRoutes(app, options);
  registerPlatformOrgRoutes(app, options);
  registerDataPortabilityRoutes(app, options);
  registerOrgMemberRoutes(app, options);
  registerEnterpriseRoutes(app, options);
  registerOrgMemoryRoutes(app, options);
  registerOrgCuratorRoutes(app, options);
  registerSkillProposalRoutes(app, options);
  registerSkillSuggestionRoutes(app, options);

  app.get("/openapi.json", (c) => {
    const serverUrl = new URL(c.req.url).origin;

    return new Response(serializeHttpOpenApiSpec(app, serverUrl), {
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  });

  app.all("*", () => errorResponse("Not found", 404));

  return app;
}
