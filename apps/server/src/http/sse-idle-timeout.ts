/**
 * Bun.serve closes idle connections after `idleTimeout` seconds (max 255).
 *
 * Chat SSE can sit quiet for minutes during a tool run; `: ping` comments do
 * not reliably reset that timer. Disable idle timeout after the handler
 * returns when Content-Type is text/event-stream.
 *
 * Automation run POSTs write no bytes until the agent finishes, so disable
 * idle timeout at request start by matching those paths.
 *
 * @see https://bun.com/docs/guides/http/sse
 */
export function isSseResponse(response: Response): boolean {
  const contentType = response.headers.get("Content-Type") ?? "";

  return contentType.startsWith("text/event-stream");
}

export function disableBunIdleTimeoutForSse(
  request: Request,
  response: Response,
  server: { timeout(request: Request, seconds: number): void }
): void {
  if (isSseResponse(response)) {
    server.timeout(request, 0);
  }
}

/**
 * ACP MCP tool calls write no bytes until the tool returns, so a long bash
 * call would hit the 255 s limit. Automation run POSTs hold the socket until the agent finishes and write no
 * bytes until then. Disable idle timeout at request start, not after the
 * handler returns.
 */
export function isLongHeldAutomationRunRequest(request: Request): boolean {
  if (request.method !== "POST") {
    return false;
  }

  const pathname = new URL(request.url).pathname;

  return /\/v1\/(?:internal\/)?automations\/[^/]+\/run\/?$/.test(pathname);
}

export function disableBunIdleTimeoutForLongHeldRequest(
  request: Request,
  server: { timeout(request: Request, seconds: number): void }
): void {
  const { pathname } = new URL(request.url);

  const pluginRequest =
    request.method === "POST" &&
    /^\/v1\/plugins\/(?:[^/]+\/actions\/[^/]+|official\/[^/]+\/install)\/?$/.test(
      pathname
    );

  const acpMcpRequest =
    request.method === "POST" && /^\/v1\/acp-mcp\/[^/]+\/?$/.test(pathname);

  // A rerun answers in its POST, after the whole tool loop.
  const regressionRerunRequest =
    request.method === "POST" &&
    /^\/v1\/profiles\/[^/]+\/regression-cases\/[^/]+\/runs\/?$/.test(pathname);

  // A Telegram Agent Group message answers after every agent has replied.
  const telegramGroupRequest =
    request.method === "POST" &&
    pathname === "/v1/internal/telegram/agent-group-messages";

  // A Code mode clone answers after `git clone` ends, which can take minutes.
  const codeCloneRequest =
    request.method === "POST" &&
    /^\/v1\/code\/github\/clone\/?$/.test(pathname);

  // Git deletes a worktree's ignored files too, such as a large node_modules.
  const codeWorktreeRemoveRequest =
    request.method === "DELETE" && /^\/v1\/code\/worktrees\/?$/.test(pathname);

  if (
    isLongHeldAutomationRunRequest(request) ||
    codeCloneRequest ||
    codeWorktreeRemoveRequest ||
    telegramGroupRequest ||
    pluginRequest ||
    acpMcpRequest ||
    regressionRerunRequest
  ) {
    server.timeout(request, 0);
  }
}
