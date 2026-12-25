import { describe, expect, spyOn, test } from "bun:test";
import type { SessionMessagesResponse } from "@nakama/core/contract";
import { QueryClient } from "@tanstack/react-query";
import { cacheChat, readCachedChat } from "./chat-history";
import { queryKeys } from "./query-keys";

describe("chat cache", () => {
  const key = (id: string) => queryKeys.chatMessages("u1", "org1", id);

  const stored = (content: string): SessionMessagesResponse => ({
    channel: "web",
    messageMeta: [{ createdAt: "2026-12-24T10:00:00.000Z", id: "m1", seq: 0 }],
    messages: [{ content, role: "user" }],
    model: null,
    questionnaire: null,
    todos: [],
  });

  test("keeps the ten chats opened last", () => {
    const queryClient = new QueryClient();

    for (let index = 0; index < 10; index += 1) {
      cacheChat(queryClient, key(`chat-${index}`), stored("hi"));
    }

    // Opening the oldest one again makes it the newest.
    cacheChat(queryClient, key("chat-0"), stored("hi"));
    cacheChat(queryClient, key("chat-10"), stored("hi"));

    expect(readCachedChat(queryClient, key("chat-0"))).toBeDefined();
    expect(readCachedChat(queryClient, key("chat-1"))).toBeUndefined();
    expect(readCachedChat(queryClient, key("chat-2"))).toBeDefined();
    queryClient.clear();
  });

  test("drops old chats to stay under the size cap, and skips one too big alone", () => {
    const queryClient = new QueryClient();
    const large = "x".repeat(7_000_000);

    cacheChat(queryClient, key("a"), stored(large));
    cacheChat(queryClient, key("b"), stored(large));
    cacheChat(queryClient, key("c"), stored(large));
    expect(readCachedChat(queryClient, key("a"))).toBeUndefined();
    expect(readCachedChat(queryClient, key("b"))).toBeDefined();

    cacheChat(queryClient, key("huge"), stored("x".repeat(17_000_000)));
    expect(readCachedChat(queryClient, key("huge"))).toBeUndefined();
    expect(readCachedChat(queryClient, key("c"))).toBeDefined();
    queryClient.clear();
  });

  test("expires, and stays private to its user and org", () => {
    const queryClient = new QueryClient();
    cacheChat(queryClient, key("a"), stored("hi"));

    expect(
      readCachedChat(queryClient, queryKeys.chatMessages("u2", "org1", "a"))
    ).toBeUndefined();
    expect(
      readCachedChat(queryClient, queryKeys.chatMessages("u1", "org2", "a"))
    ).toBeUndefined();

    const later = Date.now() + 5 * 60 * 1000;
    const now = spyOn(Date, "now").mockReturnValue(later);

    try {
      expect(readCachedChat(queryClient, key("a"))).toBeUndefined();
    } finally {
      now.mockRestore();
      queryClient.clear();
    }
  });

  test("returns the same object when the server sends the same chat", () => {
    const queryClient = new QueryClient();
    const first = cacheChat(queryClient, key("a"), stored("hi"));

    expect(cacheChat(queryClient, key("a"), stored("hi"))).toBe(first);
    expect(cacheChat(queryClient, key("a"), stored("new"))).not.toBe(first);
    queryClient.clear();
  });
});
