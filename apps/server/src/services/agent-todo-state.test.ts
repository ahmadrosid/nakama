import { expect, test } from "bun:test";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { AgentTodoState } from "./agent-todo-state";

async function createState() {
  const db = createInMemoryDatabaseAdapter();
  const state = new AgentTodoState(db);

  await db.upsertSession({
    agentQuestionnaire: null,
    agentTodos: [],
    channel: "web",
    createdAt: new Date().toISOString(),
    id: "session_test",
    model: null,
    profileId: "default",
    title: null,
  });

  return { db, state };
}

test("write replaces todos when merge is false", async () => {
  const { state, db } = await createState();

  const todos = await state.write("session_test", {
    merge: false,
    todos: [
      { content: "First", id: "1", status: "in_progress" },
      { content: "Second", id: "2", status: "pending" },
    ],
  });

  expect(todos).toHaveLength(2);
  expect(await db.getSessionTodos("session_test")).toEqual(todos);
});

test("write merges todos by id when merge is true", async () => {
  const { state, db } = await createState();

  await state.write("session_test", {
    merge: false,
    todos: [{ content: "First", id: "1", status: "in_progress" }],
  });

  const todos = await state.write("session_test", {
    merge: true,
    todos: [{ id: "1", status: "completed" }],
  });

  expect(todos).toEqual([]);
  expect(await db.getSessionTodos("session_test")).toEqual([]);
});

test("write keeps todos while work remains unfinished", async () => {
  const { state } = await createState();

  await state.write("session_test", {
    merge: false,
    todos: [
      { content: "First", id: "1", status: "completed" },
      { content: "Second", id: "2", status: "pending" },
    ],
  });

  const todos = await state.listActive("session_test");

  expect(todos).toEqual([
    { content: "First", id: "1", status: "completed" },
    { content: "Second", id: "2", status: "pending" },
  ]);
});

test("listActive clears completed-only plans from storage", async () => {
  const { db } = await createState();

  await db.updateSessionTodos("session_test", [
    { content: "Done", id: "1", status: "completed" },
  ]);

  const state = new AgentTodoState(db);
  expect(await state.listActive("session_test")).toEqual([]);
  expect(await db.getSessionTodos("session_test")).toEqual([]);
});

test("write demotes extra in_progress todos to pending", async () => {
  const { state } = await createState();

  const todos = await state.write("session_test", {
    merge: false,
    todos: [
      { content: "First", id: "1", status: "in_progress" },
      { content: "Second", id: "2", status: "in_progress" },
    ],
  });

  expect(todos.find((todo) => todo.id === "1")?.status).toBe("pending");
  expect(todos.find((todo) => todo.id === "2")?.status).toBe("in_progress");
});

test("merge keeps the todo the update moves to in_progress", async () => {
  const { db, state } = await createState();

  await state.write("session_test", {
    merge: false,
    todos: [
      { content: "First", id: "1", status: "pending" },
      { content: "Second", id: "2", status: "in_progress" },
    ],
  });

  await state.write("session_test", {
    merge: true,
    todos: [{ id: "1", status: "in_progress" }],
  });

  expect(await db.getSessionTodos("session_test")).toEqual([
    { content: "First", id: "1", status: "in_progress" },
    { content: "Second", id: "2", status: "pending" },
  ]);
});

test("merge keeps an in_progress todo when a later update moves the started one off it", async () => {
  const { db, state } = await createState();

  await state.write("session_test", {
    merge: false,
    todos: [
      { content: "First", id: "1", status: "pending" },
      { content: "Second", id: "2", status: "in_progress" },
    ],
  });

  await state.write("session_test", {
    merge: true,
    todos: [
      { content: "Third", id: "3", status: "in_progress" },
      { id: "1", status: "in_progress" },
      { id: "1", status: "pending" },
    ],
  });

  expect(await db.getSessionTodos("session_test")).toEqual([
    { content: "First", id: "1", status: "pending" },
    { content: "Second", id: "2", status: "pending" },
    { content: "Third", id: "3", status: "in_progress" },
  ]);
});

test("formatForPrompt renders active todos", async () => {
  const { state } = await createState();

  await state.write("session_test", {
    merge: false,
    todos: [{ content: "Ship feature", id: "a", status: "in_progress" }],
  });

  const formatted = await state.formatForPrompt("session_test");

  expect(formatted).toContain("[in progress] Ship feature");
});

test("list loads from database on cold cache", async () => {
  const { db } = await createState();

  await db.updateSessionTodos("session_test", [
    { content: "Cached", id: "x", status: "pending" },
  ]);

  const state = new AgentTodoState(db);
  expect(await state.list("session_test")).toEqual([
    { content: "Cached", id: "x", status: "pending" },
  ]);
});
