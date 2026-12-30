import { describe, expect, test } from "bun:test";
import type { AgentTodo, StreamEvent } from "@nakama/core";
import { SessionTurnRegistry } from "./session-turn-registry";

describe("SessionTurnRegistry", () => {
  test("beginTurn starts once and rejects concurrent begin", () => {
    const registry = new SessionTurnRegistry();

    expect(registry.beginTurn("session_1")).toEqual({ started: true });
    expect(registry.beginTurn("session_1")).toEqual({ started: false });
    expect(registry.getStatus("session_1")).toEqual({
      active: true,
      startedAt: expect.any(String),
    });
  });

  test("status keeps how the last turn failed until the next one starts", () => {
    const registry = new SessionTurnRegistry();
    const failure = { error: "Chat timed out" };
    registry.beginTurn("session_1");
    registry.endTurn(
      "session_1",
      { error: failure.error, type: "error" },
      failure
    );

    expect(registry.getStatus("session_1")).toEqual({ active: false, failure });

    registry.beginTurn("session_1");
    registry.endTurn("session_1", { reply: "hi", type: "done" });

    expect(registry.getStatus("session_1")).toEqual({ active: false });
  });

  test("a late subscriber sees a provider retry only while it is unanswered", () => {
    const registry = new SessionTurnRegistry();

    const replayed = () => {
      const types: string[] = [];
      registry
        .subscribe("session_1", (event) => types.push(event.type))
        ?.unsubscribe();

      return types;
    };

    registry.beginTurn("session_1");
    registry.publish("session_1", { type: "provider_retry" });
    expect(replayed()).toEqual(["provider_retry"]);

    registry.publish("session_1", { delta: "hello", type: "chunk" });
    expect(replayed()).toEqual(["chunk"]);
  });

  test("subscribe receives replay then live events", async () => {
    const registry = new SessionTurnRegistry();
    registry.beginTurn("session_1");
    registry.publish("session_1", { delta: "hello", type: "chunk" });
    registry.publish("session_1", { delta: " world", type: "chunk" });

    const received: string[] = [];

    const handle = registry.subscribe("session_1", (event) => {
      if (event.type === "chunk") {
        received.push(event.delta);
      }
    });

    expect(handle).not.toBeNull();
    expect(received).toEqual(["hello", " world"]);

    registry.publish("session_1", { delta: "!", type: "chunk" });
    expect(received).toEqual(["hello", " world", "!"]);

    registry.endTurn("session_1", { reply: "hello world!", type: "done" });
    expect(registry.getStatus("session_1")).toEqual({ active: false });
  });

  test("replacing a todo snapshot preserves tool lifecycle order on replay", () => {
    const registry = new SessionTurnRegistry();
    registry.beginTurn("session_1");

    const live: StreamEvent[] = [];
    registry.subscribe("session_1", (event) => live.push(event));

    const todos = [
      { content: "Read files", id: "todo_1", status: "in_progress" },
    ] satisfies AgentTodo[];

    const events: StreamEvent[] = [
      { todos: [], type: "todos_updated" },
      {
        input: { todos },
        tool: "todo_write",
        toolCallId: "call_1",
        type: "tool_start",
      },
      {
        result: { todos },
        tool: "todo_write",
        toolCallId: "call_1",
        type: "tool_end",
      },
      { todos, type: "todos_updated" },
    ];

    for (const event of events) {
      registry.publish("session_1", event);
    }

    const replay: StreamEvent[] = [];
    registry.subscribe("session_1", (event) => replay.push(event));

    expect(live).toEqual(events);
    expect(replay).toEqual(events.slice(1));

    const chunk: StreamEvent = { delta: "Done", type: "chunk" };
    registry.publish("session_1", chunk);
    expect(live).toEqual([...events, chunk]);
    expect(replay).toEqual([...events.slice(1), chunk]);
  });

  test("replays the latest interleaved tool inputs in publication order", () => {
    const registry = new SessionTurnRegistry();
    registry.beginTurn("session_1");

    const first: StreamEvent = {
      accumulatedArguments: "{",
      delta: "{",
      tool: "read_file",
      toolCallId: "call_1",
      type: "tool_input_delta",
    };

    const second: StreamEvent = { ...first, toolCallId: "call_2" };
    const chunk: StreamEvent = { delta: "Reading files", type: "chunk" };

    const firstUpdated: StreamEvent = {
      ...first,
      accumulatedArguments: '{"path":"a.txt"}',
      delta: '"path":"a.txt"}',
    };

    const secondUpdated: StreamEvent = {
      ...second,
      accumulatedArguments: '{"path":',
      delta: '"path":',
    };

    const secondComplete: StreamEvent = {
      ...second,
      accumulatedArguments: '{"path":"b.txt"}',
      delta: '"b.txt"}',
    };

    for (const event of [
      first,
      second,
      chunk,
      firstUpdated,
      secondUpdated,
      secondComplete,
    ]) {
      registry.publish("session_1", event);
    }

    const replay: StreamEvent[] = [];
    registry.subscribe("session_1", (event) => replay.push(event));

    expect(replay).toEqual([chunk, firstUpdated, secondComplete]);
  });

  test("cancelTurn releases a reservation without a terminal event", () => {
    const registry = new SessionTurnRegistry();
    registry.beginTurn("session_1");

    registry.cancelTurn("session_1");

    expect(registry.subscribe("session_1", () => {})).toBeNull();
    expect(registry.beginTurn("session_1")).toEqual({ started: true });
  });

  test("retains latest accumulatedArguments per toolCallId under buffer pressure", () => {
    const registry = new SessionTurnRegistry();
    registry.beginTurn("session_1");

    for (let index = 0; index < 12_000; index += 1) {
      registry.publish("session_1", {
        accumulatedArguments: `{"path":"a.txt","content":"${index}"}`,
        delta: "x",
        tool: "write_file",
        toolCallId: "call_1",
        type: "tool_input_delta",
      });
    }

    const replay: string[] = [];
    registry.subscribe("session_1", (event) => {
      if (event.type === "tool_input_delta" && event.toolCallId === "call_1") {
        replay.push(event.accumulatedArguments ?? event.delta);
      }
    });

    expect(replay.length).toBeGreaterThan(0);
    expect(replay[replay.length - 1]).toContain("11999");
  });

  test("drains the buffer by bytes when the event count stays under the cap", () => {
    const registry = new SessionTurnRegistry();
    registry.beginTurn("session_1");

    const questionnaire: StreamEvent = {
      questionnaire: null,
      type: "questionnaire_updated",
    };

    registry.publish("session_1", questionnaire);

    for (let index = 0; index < 200; index += 1) {
      registry.publish("session_1", {
        delta: `${index}:${"é".repeat(15_000)}`,
        type: "chunk",
      });
    }

    const replay: StreamEvent[] = [];
    registry.subscribe("session_1", (event) => replay.push(event));

    const bytes = replay.reduce(
      (total, event) =>
        total + Buffer.byteLength(JSON.stringify(event), "utf8"),
      0
    );

    expect(bytes).toBeLessThanOrEqual(4 * 1024 * 1024);
    expect(replay.length).toBeLessThan(201);
    expect(replay[0]).toEqual(questionnaire);
    const last = replay.at(-1);
    expect(last?.type === "chunk" && last.delta.startsWith("199:")).toBe(true);
  });

  test("keeps snapshots and the newest event when one event exceeds the byte cap", () => {
    const registry = new SessionTurnRegistry();
    registry.beginTurn("session_1");

    const todos: StreamEvent = { todos: [], type: "todos_updated" };
    registry.publish("session_1", todos);
    registry.publish("session_1", { delta: "early", type: "chunk" });
    registry.publish("session_1", {
      delta: "x".repeat(5 * 1024 * 1024),
      type: "chunk",
    });

    const replay: StreamEvent[] = [];
    registry.subscribe("session_1", (event) => replay.push(event));

    expect(replay.map((event) => event.type)).toEqual([
      "todos_updated",
      "chunk",
    ]);
    expect(replay[0]).toEqual(todos);
  });
});
