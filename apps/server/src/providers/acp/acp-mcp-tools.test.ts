import { afterEach, describe, expect, jest, test } from "bun:test";
import type { JsonSchema, ToolContext, ToolDefinition } from "@nakama/core";
import {
  ACP_MCP_BRIDGE_SOURCE,
  ACP_TOOLS_CHANGE_METHOD,
} from "./acp-mcp-bridge";
import {
  acpMcpRequestSchema,
  acpMcpServerFor,
  acpToolsListed,
  clearAcpToolAccess,
  handleAcpMcpRequest,
  setAcpToolAccess,
  setAcpTurn,
} from "./acp-mcp-tools";

const echoParameters: JsonSchema = {
  properties: { text: { type: "string" } },
  required: ["text"],
  type: "object",
};

const echoTool: ToolDefinition = {
  description: "Echo the text back",
  name: "echo_tool",
  parameters: echoParameters,
  run: async (input) => {
    // SAFETY: The tool's parameters schema requires a string `text` (see above).
    const { text } = input as { text: string };

    return { echoed: text };
  },
};

const context: ToolContext = {};

let keyCounter = 0;

function freshSession() {
  keyCounter += 1;
  const key = `mcp-test-${keyCounter}`;
  const entry = acpMcpServerFor(key);
  // The entry is always the stdio form, which is the only one with an env list.
  const value = "env" in entry ? (entry.env[0]?.value ?? "") : "";
  const url = new URL(value);
  const token = url.pathname.split("/").pop() ?? "";

  return { key, token, url };
}

const servers: Array<{ stop(): void }> = [];

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.stop();
  }
});

describe("ACP MCP tools", () => {
  test("hides tools the agent already has", async () => {
    const session = freshSession();
    setAcpToolAccess(
      session.key,
      [
        echoTool,
        { ...echoTool, name: "bash" },
        { ...echoTool, name: "read_file" },
      ],
      context
    );

    const list = await handleAcpMcpRequest(session.token, {
      id: 1,
      jsonrpc: "2.0",
      method: "tools/list",
    });

    // SAFETY: The tools/list reply carries { result: { tools } } once its kind is "reply".
    const names =
      list.kind === "reply" &&
      (list.body as { result: { tools: { name: string }[] } }).result.tools.map(
        (tool) => tool.name
      );

    expect(names).toEqual(["echo_tool"]);
  });

  test("asks Claude Code to load only the simulator tool up front", async () => {
    const session = freshSession();
    setAcpToolAccess(
      session.key,
      [echoTool, { ...echoTool, name: "code_simulator" }],
      context
    );

    const list = await handleAcpMcpRequest(session.token, {
      id: 1,
      jsonrpc: "2.0",
      method: "tools/list",
    });

    // SAFETY: The tools/list reply carries { result: { tools } } once its kind is "reply".
    const upFront =
      list.kind === "reply" &&
      (
        list.body as {
          result: {
            tools: { _meta?: Record<string, boolean>; name: string }[];
          };
        }
      ).result.tools.map((tool) => [
        tool.name,
        tool._meta?.["anthropic/alwaysLoad"] ?? false,
      ]);

    expect(upFront).toEqual([
      ["echo_tool", false],
      ["code_simulator", true],
    ]);
  });

  test("lists and runs the chat's tools for the token that owns them", async () => {
    const session = freshSession();
    setAcpToolAccess(session.key, [echoTool], context);

    const list = await handleAcpMcpRequest(session.token, {
      id: 1,
      jsonrpc: "2.0",
      method: "tools/list",
    });

    const call = await handleAcpMcpRequest(session.token, {
      id: 2,
      jsonrpc: "2.0",
      method: "tools/call",
      params: { arguments: { text: "hi" }, name: "echo_tool" },
    });

    expect(list).toMatchObject({
      body: {
        id: 1,
        jsonrpc: "2.0",
        result: {
          tools: [
            {
              description: "Echo the text back",
              inputSchema: echoParameters,
              name: "echo_tool",
            },
          ],
        },
      },
      kind: "reply",
    });
    expect(call).toEqual({
      body: {
        id: 2,
        jsonrpc: "2.0",
        result: {
          content: [{ text: '{"echoed":"hi"}', type: "text" }],
          isError: false,
        },
      },
      kind: "reply",
    });
  });

  test("sends a tool's pictures as MCP images, not as text", async () => {
    const session = freshSession();

    const shot = {
      content: "a screen",
      images: [{ data: "anBlZw==", mediaType: "image/jpeg" }],
    };

    setAcpToolAccess(
      session.key,
      [{ ...echoTool, run: async () => shot }],
      context
    );

    const reply = await handleAcpMcpRequest(session.token, {
      id: 1,
      jsonrpc: "2.0",
      method: "tools/call",
      params: { arguments: { text: "" }, name: "echo_tool" },
    });

    expect(reply).toMatchObject({
      body: {
        result: {
          content: [
            { text: '{"content":"a screen"}', type: "text" },
            { data: "anBlZw==", mimeType: "image/jpeg", type: "image" },
          ],
        },
      },
    });
  });

  test("a stopped turn aborts the tool call that runs in it", async () => {
    const session = freshSession();
    const turn = new AbortController();
    const running = Promise.withResolvers<void>();

    const waitTool: ToolDefinition = {
      ...echoTool,
      run: (_input, { signal }) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("stopped")));
          running.resolve();
        }),
    };

    setAcpToolAccess(session.key, [waitTool], context);
    setAcpTurn(session.key, { signal: turn.signal });

    const call = handleAcpMcpRequest(session.token, {
      id: 1,
      jsonrpc: "2.0",
      method: "tools/call",
      params: { arguments: { text: "" }, name: "echo_tool" },
    });

    await running.promise;
    turn.abort();

    expect(await call).toMatchObject({ body: { result: { isError: true } } });
  });

  test("runs no tool in a plan turn, and runs it in the next one", async () => {
    const session = freshSession();
    let runs = 0;

    const countTool: ToolDefinition = {
      ...echoTool,
      run: async () => {
        runs += 1;

        return {};
      },
    };

    setAcpToolAccess(session.key, [countTool], context);

    const call = () =>
      handleAcpMcpRequest(session.token, {
        id: 1,
        jsonrpc: "2.0",
        method: "tools/call",
        params: { arguments: { text: "" }, name: "echo_tool" },
      });

    setAcpTurn(session.key, { planMode: true });
    expect(await call()).toMatchObject({ body: { result: { isError: true } } });
    expect(runs).toBe(0);

    setAcpTurn(session.key, {});
    await call();
    expect(runs).toBe(1);
  });

  test("refuses a token that no chat owns", async () => {
    const reply = await handleAcpMcpRequest("not-a-real-token", {
      id: 1,
      jsonrpc: "2.0",
      method: "tools/list",
    });

    expect(reply).toEqual({ kind: "unknown" });
  });

  test("does not run a tool the chat was not given", async () => {
    const session = freshSession();
    setAcpToolAccess(session.key, [echoTool], context);

    const reply = await handleAcpMcpRequest(session.token, {
      id: 3,
      jsonrpc: "2.0",
      method: "tools/call",
      params: { name: "delete_everything" },
    });

    expect(reply).toEqual({
      body: {
        error: { code: -32_602, message: "Unknown tool: delete_everything" },
        id: 3,
        jsonrpc: "2.0",
      },
      kind: "reply",
    });
  });

  test("answers a notification without a reply", async () => {
    const session = freshSession();
    setAcpToolAccess(session.key, [echoTool], context);

    const reply = await handleAcpMcpRequest(session.token, {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });

    expect(reply).toEqual({ kind: "accepted" });
  });

  test("the stdio bridge relays a JSON-RPC line to the endpoint and back", async () => {
    const session = freshSession();
    setAcpToolAccess(session.key, [echoTool], context);

    const bridge = startBridge(session.url);

    bridge.stdin.write(
      `${JSON.stringify({ id: 7, jsonrpc: "2.0", method: "tools/list" })}\n`
    );
    bridge.stdin.flush();

    const line = await readFirstLine(bridge.stdout);
    bridge.kill();

    expect(JSON.parse(line)).toMatchObject({
      id: 7,
      jsonrpc: "2.0",
      result: {
        tools: [
          {
            description: "Echo the text back",
            inputSchema: echoParameters,
            name: "echo_tool",
          },
        ],
      },
    });
  });

  test("a running agent is told to read a changed tool list, and the turn waits for it", async () => {
    const session = freshSession();
    setAcpToolAccess(session.key, [echoTool], context);

    const bridge = startBridge(session.url);
    const lines = readLines(bridge.stdout);

    const listTools = async (id: number) => {
      void bridge.stdin.write(
        `${JSON.stringify({ id, jsonrpc: "2.0", method: "tools/list" })}\n`
      );
      void bridge.stdin.flush();

      const { value } = await lines.next();

      return JSON.parse(value ?? "").result.tools.map(
        (tool: { name: string }) => tool.name
      );
    };

    expect(await listTools(1)).toEqual(["echo_tool"]);

    // The same tools again, as a rebuilt chat sets them, are no news.
    setAcpToolAccess(session.key, [{ ...echoTool }], context);
    await acpToolsListed(session.key);

    setAcpToolAccess(
      session.key,
      [echoTool, { ...echoTool, name: "mobbin__search_screens" }],
      context
    );

    let listed = false;

    const turn = acpToolsListed(session.key).then(() => {
      listed = true;
    });

    const { value: news } = await lines.next();

    expect(JSON.parse(news ?? "")).toEqual({
      jsonrpc: "2.0",
      method: "notifications/tools/list_changed",
    });
    expect(listed).toBe(false);
    expect(await listTools(2)).toEqual(["echo_tool", "mobbin__search_screens"]);
    await turn;
    expect(listed).toBe(true);

    clearAcpToolAccess(session.key);
    void bridge.stdin.end();
    expect(await bridge.exited).toBe(0);
  });

  test("the turn waits until the bridge reports the new list, not only its read", async () => {
    const session = freshSession();
    setAcpToolAccess(session.key, [echoTool], context);
    await readToolsMark(session.token);
    setAcpToolAccess(session.key, [mobbinTool], context);

    let listed = false;

    const turn = acpToolsListed(session.key).then(() => {
      listed = true;
    });

    const mark = await readToolsMark(session.token);
    // Lets a turn that already has its answer go on.
    await new Promise((resolve) => setImmediate(resolve));
    expect(listed).toBe(false);

    const bridge = new AbortController();

    const wait = askToolsChange(session.token, { listed: mark }, bridge.signal);

    await turn;
    expect(listed).toBe(true);

    // A bridge that goes away leaves no wait behind.
    bridge.abort();
    expect(await wait).toBeNull();
  });

  test("a change is offered again until the bridge confirms it", async () => {
    const session = freshSession();
    setAcpToolAccess(session.key, [echoTool], context);
    const listed = await readToolsMark(session.token);
    setAcpToolAccess(session.key, [mobbinTool], context);

    const lost = await askToolsChange(session.token, { listed });
    expect(lost).toBeString();
    expect(await askToolsChange(session.token, { listed })).toBe(lost);

    const told = askToolsChange(session.token, { listed, told: lost ?? "" });
    clearAcpToolAccess(session.key);
    expect(await told).toBeNull();
  });

  test("a turn that stops waiting does not hide the change from the bridge", async () => {
    const session = freshSession();
    setAcpToolAccess(session.key, [echoTool], context);
    const listed = await readToolsMark(session.token);
    setAcpToolAccess(session.key, [mobbinTool], context);

    jest.useFakeTimers();

    try {
      const turn = acpToolsListed(session.key);
      jest.advanceTimersByTime(3000);
      await turn;

      // The next turn does not wait again: no timer runs here.
      await acpToolsListed(session.key);
    } finally {
      jest.useRealTimers();
    }

    expect(await askToolsChange(session.token, { listed })).toBe(
      await readToolsMark(session.token)
    );
  });

  test("the stdio bridge turns an endpoint error into a JSON-RPC error", async () => {
    const server = Bun.serve({
      fetch: () =>
        Response.json({ error: "Unknown ACP session." }, { status: 404 }),
      port: 0,
    });

    servers.push(server);

    const bridge = Bun.spawn([process.execPath, "-e", ACP_MCP_BRIDGE_SOURCE], {
      env: {
        ...process.env,
        NAKAMA_ACP_MCP_URL: `http://127.0.0.1:${server.port}/v1/acp-mcp/x`,
      },
      stdin: "pipe",
      stdout: "pipe",
    });

    bridge.stdin.write(
      `${JSON.stringify({ id: 3, jsonrpc: "2.0", method: "initialize" })}\n`
    );
    bridge.stdin.flush();

    const line = await readFirstLine(bridge.stdout);
    bridge.kill();

    // The agent matches replies by id, so an error it can read must carry one.
    const reply = JSON.parse(line);

    expect(reply.id).toBe(3);
    expect(reply.error.code).toBe(-32_603);
  });
});

const mobbinTool = { ...echoTool, name: "mobbin__search_screens" };

async function readToolsMark(token: string): Promise<string> {
  const reply = await handleAcpMcpRequest(token, {
    id: 1,
    jsonrpc: "2.0",
    method: "tools/list",
  });

  const result = reply.kind === "reply" ? reply.body.result : undefined;

  if (!(result && "_meta" in result)) {
    throw new Error("The tool list has no mark.");
  }

  return result._meta.toolsMark;
}

/** What the bridge asks after the agent has a list. */
async function askToolsChange(
  token: string,
  params: { listed: string; told?: string },
  signal?: AbortSignal
): Promise<string | null> {
  const reply = await handleAcpMcpRequest(
    token,
    { id: 2, jsonrpc: "2.0", method: ACP_TOOLS_CHANGE_METHOD, params },
    signal
  );

  const result = reply.kind === "reply" ? reply.body.result : undefined;

  if (!(result && "changed" in result)) {
    throw new Error("The wait has no answer.");
  }

  return result.changed;
}

/** The bridge, connected to a server with only the /v1/acp-mcp route. */
function startBridge(url: URL) {
  const server = Bun.serve({
    fetch: async (request) => {
      const token = new URL(request.url).pathname.split("/").pop() ?? "";
      const parsed = acpMcpRequestSchema.safeParse(await request.json());

      if (!parsed.success) {
        return new Response(null, { status: 400 });
      }

      const reply = await handleAcpMcpRequest(
        token,
        parsed.data,
        request.signal
      );

      if (reply.kind === "unknown") {
        return new Response("{}", { status: 404 });
      }

      if (reply.kind === "accepted") {
        return new Response(null, { status: 202 });
      }

      return Response.json(reply.body);
    },
    port: 0,
  });

  servers.push(server);

  const endpoint = new URL(url.toString());
  endpoint.host = `127.0.0.1:${server.port}`;

  return Bun.spawn([process.execPath, "-e", ACP_MCP_BRIDGE_SOURCE], {
    env: { ...process.env, NAKAMA_ACP_MCP_URL: endpoint.toString() },
    stdin: "pipe",
    stdout: "pipe",
  });
}

async function* readLines(
  stream: ReadableStream<Uint8Array>
): AsyncGenerator<string, undefined> {
  const decoder = new TextDecoder();
  let buffered = "";

  for await (const chunk of stream) {
    buffered += decoder.decode(chunk, { stream: true });
    const lines = buffered.split("\n");
    buffered = lines.pop() ?? "";
    yield* lines;
  }
}

async function readFirstLine(
  stream: ReadableStream<Uint8Array>
): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffered = "";

  while (!buffered.includes("\n")) {
    const { done, value } = await reader.read();

    if (done) {
      break;
    }

    buffered += decoder.decode(value, { stream: true });
  }

  reader.releaseLock();

  return buffered.split("\n")[0] ?? "";
}
