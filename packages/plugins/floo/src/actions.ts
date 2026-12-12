import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PluginExecutionContext } from "@nakama/core";

export type JsonValue =
  | boolean
  | null
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export type JsonRecord = { [key: string]: JsonValue };

type Context = PluginExecutionContext;

const FLOO_MCP_URL = "https://api.getfloo.com/mcp";
const MCP_PROTOCOL_VERSION = "2025-03-26";

function isString(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

function settingsPath(context: Context): string {
  return join(context.dataDir, "connection.json");
}

function readApiKey(context: Context): string | undefined {
  const path = settingsPath(context);

  if (existsSync(path)) {
    chmodSync(path, 0o600);
    const value: { apiKey?: JsonValue } = JSON.parse(
      readFileSync(path, "utf8")
    );

    if (isString(value.apiKey) && value.apiKey.trim()) {
      return value.apiKey.trim();
    }
  }

  const envKey = process.env.FLOO_KEY;

  return envKey?.trim() ? envKey.trim() : undefined;
}

async function flooMcp(
  context: Context,
  method: string,
  params: JsonRecord
): Promise<JsonValue> {
  const apiKey = readApiKey(context);

  if (!apiKey) {
    throw new Error(
      "Floo is not configured. An admin must save a Floo API key with save_settings first."
    );
  }

  const response = await fetch(FLOO_MCP_URL, {
    method: "POST",
    headers: {
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(30_000),
  });

  if (!response.ok) {
    throw new Error(`Floo MCP request failed with HTTP ${response.status}`);
  }

  const text = await response.text();
  // Streamable HTTP servers may answer with plain JSON or an SSE stream whose
  // data lines carry the JSON-RPC messages; take the last data line.
  const dataLines = text
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trim());
  const payload = dataLines.length > 0 ? dataLines[dataLines.length - 1] : text;
  const message: { error?: { message?: string }; result?: JsonValue } =
    JSON.parse(payload ?? "{}");

  if (message.error) {
    throw new Error(
      `Floo MCP error: ${message.error.message ?? "unknown error"}`
    );
  }

  return message.result ?? null;
}

export async function run(
  input: JsonRecord,
  context: Context
): Promise<JsonValue> {
  const action = context.actionKey;

  if (action === "get_settings") {
    if (context.actor.role !== "admin") {
      throw new Error("Admin access required");
    }

    return { configured: Boolean(readApiKey(context)), url: FLOO_MCP_URL };
  }

  if (action === "save_settings") {
    if (context.actor.role !== "admin") {
      throw new Error("Admin access required");
    }

    const apiKey = input.apiKey;

    if (!isString(apiKey) || !apiKey.trim()) {
      throw new Error("Invalid apiKey");
    }

    const path = settingsPath(context);
    writeFileSync(path, JSON.stringify({ apiKey: apiKey.trim() }), {
      mode: 0o600,
    });
    chmodSync(path, 0o600);

    return { configured: true, url: FLOO_MCP_URL };
  }

  if (action === "list_tools" || action === "check_connection") {
    const result = await flooMcp(context, "tools/list", {});
    const tools =
      result instanceof Object && !Array.isArray(result)
        ? result.tools
        : undefined;
    const count = Array.isArray(tools) ? tools.length : 0;

    return action === "check_connection"
      ? { connected: true, toolCount: count, url: FLOO_MCP_URL }
      : result;
  }

  if (action === "call_tool") {
    const name = input.name;

    if (!isString(name) || !name.trim()) {
      throw new Error("Invalid name");
    }

    const args = input.arguments;
    const toolArgs: JsonRecord =
      args instanceof Object && !Array.isArray(args) ? args : {};

    return flooMcp(context, "tools/call", {
      name: name.trim(),
      arguments: toolArgs,
    });
  }

  throw new Error(`Unknown action: ${action}`);
}
