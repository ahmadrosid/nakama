import type { McpClientManager } from "./mcp-client-manager";

const composioSessionUrls = new Map<string, string>();

const composioConnects = new Map<string, Promise<void>>();

/** Parallel callers share one connect, so no client is opened twice. */
export function ensureComposioMcpConnection(
  mcpClientManager: McpClientManager,
  connectionKey: string,
  session: { url: string; headers?: Record<string, string> }
): Promise<void> {
  const pending = composioConnects.get(connectionKey);

  if (pending) {
    return pending;
  }

  const connect = connectComposioMcp(
    mcpClientManager,
    connectionKey,
    session
  ).finally(() => {
    composioConnects.delete(connectionKey);
  });

  composioConnects.set(connectionKey, connect);

  return connect;
}

async function connectComposioMcp(
  mcpClientManager: McpClientManager,
  connectionKey: string,
  session: { url: string; headers?: Record<string, string> }
): Promise<void> {
  const cachedUrl = composioSessionUrls.get(connectionKey);

  if (cachedUrl !== session.url) {
    if (cachedUrl !== undefined) {
      await mcpClientManager.disconnectHttpEndpoint(connectionKey);
    }

    await mcpClientManager.connectHttpEndpoint(
      connectionKey,
      session.url,
      session.headers
    );
    composioSessionUrls.set(connectionKey, session.url);

    return;
  }

  if (!mcpClientManager.isHttpEndpointConnected(connectionKey)) {
    await mcpClientManager.connectHttpEndpoint(
      connectionKey,
      session.url,
      session.headers
    );
    composioSessionUrls.set(connectionKey, session.url);
  }
}
