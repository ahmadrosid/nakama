import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { McpClientManager } from "./mcp-client-manager";

interface ComposioSession {
  headers?: Record<string, string>;
  url: string;
}

const composioSessionUrls = new Map<string, string>();

const composioConnects = new Map<
  string,
  { promise: Promise<void>; url: string }
>();

/**
 * One connect at a time per key. Callers for the same URL share it. A connect
 * to another URL waits for the pending one, because each connect closes the
 * client that is open for the key.
 */
function ensureComposioMcpConnection(
  mcpClientManager: McpClientManager,
  connectionKey: string,
  session: ComposioSession
): Promise<void> {
  const pending = composioConnects.get(connectionKey);

  if (pending?.url === session.url) {
    return pending.promise;
  }

  // The pending connect reports its own failure to its own callers.
  const previous = pending
    ? pending.promise.catch(() => undefined)
    : Promise.resolve();

  const connect = previous
    .then(() => connectComposioMcp(mcpClientManager, connectionKey, session))
    .finally(() => {
      if (composioConnects.get(connectionKey)?.promise === connect) {
        composioConnects.delete(connectionKey);
      }
    });

  composioConnects.set(connectionKey, { promise: connect, url: session.url });

  return connect;
}

async function connectComposioMcp(
  mcpClientManager: McpClientManager,
  connectionKey: string,
  session: ComposioSession
): Promise<void> {
  const cachedUrl = composioSessionUrls.get(connectionKey);

  if (
    cachedUrl === session.url &&
    mcpClientManager.isHttpEndpointConnected(connectionKey)
  ) {
    return;
  }

  if (cachedUrl !== undefined && cachedUrl !== session.url) {
    await mcpClientManager.disconnectHttpEndpoint(connectionKey);
  }

  await mcpClientManager.connectHttpEndpoint(
    connectionKey,
    session.url,
    session.headers
  );
  composioSessionUrls.set(connectionKey, session.url);
}

/**
 * Holds one turn's Composio session. After a failed connect or a gone
 * session, the next connect opens a new session; parallel callers share it.
 */
export function createComposioSessionConnector(options: {
  connectionKey: string;
  mcpClientManager: McpClientManager;
  openFreshSession: () => Promise<ComposioSession | null>;
  session: ComposioSession;
}) {
  let activeSession = options.session;
  let needsFreshSession = false;
  let freshSession: Promise<ComposioSession | null> | null = null;

  return {
    /** "no-session": no connected account is left to open a session for. */
    async connect(): Promise<
      "connected" | "no-session" | "refused" | "unreachable"
    > {
      try {
        if (needsFreshSession) {
          // The cached endpoint can be dead, so open a new session.
          freshSession ??= options.openFreshSession().finally(() => {
            freshSession = null;
          });

          const fresh = await freshSession;

          if (!fresh) {
            return "no-session";
          }

          activeSession = fresh;
          needsFreshSession = false;
        }

        await ensureComposioMcpConnection(
          options.mcpClientManager,
          options.connectionKey,
          activeSession
        );

        return "connected";
      } catch (error) {
        needsFreshSession = true;
        console.error("[composio] MCP connection failed", error);

        // Composio refused the account: the user must connect it again.
        return error instanceof UnauthorizedError ||
          (error instanceof StreamableHTTPError &&
            (error.code === 401 || error.code === 403))
          ? "refused"
          : "unreachable";
      }
    },
    /** The server no longer knows the session: the next connect opens one. */
    dropSession() {
      needsFreshSession = true;
    },
  };
}
