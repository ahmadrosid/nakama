/**
 * Not part of MCP. The bridge sends the mark of the list it last wrote to the
 * agent (`listed`) and of the last change it passed on (`told`). The answer
 * comes when the chat has another list.
 */
export const ACP_TOOLS_CHANGE_METHOD = "nakama/tools_change";

/**
 * Stdio MCP server that an ACP agent starts for Nakama's tools. ACP agents must
 * accept stdio MCP servers, so this relays each JSON-RPC line from the agent to
 * Nakama's HTTP endpoint and writes the reply back on stdout.
 *
 * It runs as `node -e` or `bun -e` with the source below, so no file has to be
 * shipped next to the server. The endpoint URL (which holds the chat's secret
 * token) comes from the environment, not from the command line.
 *
 * An agent reads its tool list once. After that first read the bridge keeps one
 * request open that Nakama answers when the list changes, and passes the news
 * on as an MCP notification, so the agent reads the list again. Each new read
 * replaces the open request, which tells Nakama that the agent has the list.
 */
export const ACP_MCP_BRIDGE_SOURCE = `
const { createInterface } = require("node:readline");
const url = process.env.NAKAMA_ACP_MCP_URL;

let closed = false;
let listed;
let told;
let wait;

const post = (body, signal) =>
  fetch(url, {
    body,
    headers: { "content-type": "application/json" },
    method: "POST",
    signal,
  });

async function watchTools() {
  while (!closed) {
    const { signal } = (wait = new AbortController());

    try {
      const response = await post(
        JSON.stringify({ id: "tools-change", jsonrpc: "2.0", method: "${ACP_TOOLS_CHANGE_METHOD}", params: { listed, told } }),
        signal,
      );

      // The chat's tools are gone for good.
      if (response.status === 404) return;

      if (response.ok) {
        const { result } = await response.json();
        if (result.changed) {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }) + "\\n");
          told = result.changed;
        }
        continue;
      }
    } catch {}

    // A new read must not wait for the retry.
    if (!signal.aborted) {
      await new Promise((resolve) => {
        const retry = setTimeout(resolve, 5000);
        signal.addEventListener("abort", () => { clearTimeout(retry); resolve(); });
      });
    }
  }
}

createInterface({ input: process.stdin }).on("close", () => { closed = true; wait?.abort(); }).on("line", async (line) => {
  if (!line.trim()) return;

  const fail = (message) => {
    const id = (() => { try { return JSON.parse(line).id ?? null; } catch { return null; } })();
    process.stdout.write(JSON.stringify({ error: { code: -32603, message }, id, jsonrpc: "2.0" }) + "\\n");
  };

  try {
    const response = await post(line);

    if (response.status === 202 || response.status === 204) return;

    const text = (await response.text()).trim();

    // A non-JSON-RPC body is dropped by the agent's MCP client, which then
    // waits out its connect timeout and reports that instead of the cause.
    if (!response.ok) return fail("Nakama MCP endpoint answered " + response.status + ": " + text);
    if (text) await new Promise((resolve) => process.stdout.write(text + "\\n", resolve));

    const mark = text && JSON.parse(text).result?._meta?.toolsMark;

    if (mark && !closed) {
      listed = mark;
      told = undefined;

      if (wait) wait.abort();
      else void watchTools();
    }
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
});
`;
