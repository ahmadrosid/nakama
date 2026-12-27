import { describe, expect, test } from "bun:test";
import type { ChatListItem } from "@/lib/chat-history";
import {
  clearFailedChatTurn,
  readFailedChatTurn,
  storeFailedChatTurn,
} from "@/lib/chat-history";
import {
  appendFailedTurnIfNeeded,
  deriveAgentActivity,
  editedPromptText,
  findFailedRetryPrompt,
  lastFailedTurn,
  markStreamingTurnFailed,
  messagesWithoutFailedTurn,
  nextSuccessfulTurnAt,
  orgMemoryHasFacts,
  planPromptBranch,
  readSetupChecklist,
  releaseChatStream,
  type StoredSetupChecklist,
  setupChecklistRows,
  shouldShowGoalPrompt,
  writeSetupChecklist,
} from "@/pages/chat/chat-page.shared";

function user(
  content: string,
  extras: Partial<ChatListItem> = {}
): ChatListItem {
  return { content, id: `user-${content}`, role: "user", ...extras };
}

function assistant(
  content: string,
  extras: Partial<ChatListItem> = {}
): ChatListItem {
  return {
    content,
    id: `asst-${content || "empty"}`,
    role: "assistant",
    ...extras,
  };
}

describe("markStreamingTurnFailed", () => {
  test("converts a streaming assistant into a failed marker", () => {
    const messages = [
      user("hello"),
      assistant("", { id: "stream", streaming: true }),
    ];

    const next = markStreamingTurnFailed(messages, {
      error: "Rate limited",
    });

    expect(next).toHaveLength(2);
    expect(next[1]).toMatchObject({
      content: "Rate limited",
      failed: true,
      id: "stream",
      streaming: false,
    });
  });

  test("keeps the error code on the failed marker and through storage", () => {
    const next = markStreamingTurnFailed([user("hello")], {
      code: "chatgpt_sign_in_expired",
      error: "Sign-in expired",
    });

    expect(next[1]).toMatchObject({
      failed: true,
      failedCode: "chatgpt_sign_in_expired",
    });

    const restored = appendFailedTurnIfNeeded([user("hello")], {
      code: "chatgpt_sign_in_expired",
      error: "Sign-in expired",
      text: "hello",
    });

    expect(restored[1]?.failedCode).toBe("chatgpt_sign_in_expired");
  });

  test("appends a failed marker when only the user message remains", () => {
    const next = markStreamingTurnFailed([user("hello")], { error: "Boom" });

    expect(next).toHaveLength(2);
    expect(next[0]?.content).toBe("hello");
    expect(next[1]).toMatchObject({
      content: "Boom",
      failed: true,
      role: "assistant",
    });
  });

  test("appends a failed marker after a running or completed tool row", () => {
    const runningTranscript: ChatListItem[] = [
      user("check logs"),
      assistant("", { streaming: false }),
      {
        content: "read_file",
        id: "t1",
        role: "tool",
        tool: "read_file",
        toolStatus: "running",
      },
    ];

    const fromRunning = markStreamingTurnFailed(runningTranscript, {
      code: "rate_limited",
      error: "Rate limited",
    });

    expect(fromRunning[2]).toMatchObject({
      content: "read_file stopped",
      toolStatus: "done",
    });
    expect(fromRunning.at(-1)).toMatchObject({
      content: "Rate limited",
      failed: true,
      failedCode: "rate_limited",
      role: "assistant",
    });
    expect(deriveAgentActivity(false, fromRunning)).toBe("error");

    const fromDone = markStreamingTurnFailed(
      [
        user("check logs"),
        assistant("", { streaming: false }),
        {
          content: "read_file completed",
          id: "t1",
          role: "tool",
          tool: "read_file",
          toolStatus: "done",
        },
      ],
      { code: "chatgpt_sign_in_expired", error: "Sign-in expired" }
    );

    expect(fromDone.at(-1)).toMatchObject({
      content: "Sign-in expired",
      failed: true,
      failedCode: "chatgpt_sign_in_expired",
      role: "assistant",
    });
  });
});

describe("lastFailedTurn", () => {
  const failed = assistant("Boom", { failed: true });

  test("finds the failure of the last turn, tool rows after it or not", () => {
    const tool: ChatListItem = {
      content: "read_file",
      id: "t1",
      role: "tool",
      tool: "read_file",
    };

    expect(lastFailedTurn([user("hello"), failed])).toBe(failed);
    expect(lastFailedTurn([user("hello"), failed, tool])).toBe(failed);
  });

  test("a later prompt ends the failure", () => {
    expect(lastFailedTurn([])).toBeUndefined();
    expect(
      lastFailedTurn([user("hello"), failed, user("again")])
    ).toBeUndefined();
  });
});

describe("appendFailedTurnIfNeeded", () => {
  test("reuses the saved user message after a failed turn", () => {
    const saved = user("retry me", { historyIndex: 0 });

    const next = appendFailedTurnIfNeeded([saved], {
      error: "429",
      text: "retry me",
    });

    expect(next).toHaveLength(2);
    expect(next[0]).toBe(saved);
    expect(next[1]).toMatchObject({ failed: true, role: "assistant" });
  });

  test("appends stored user + failed assistant after reload", () => {
    const next = appendFailedTurnIfNeeded(
      [user("earlier", { historyIndex: 0 })],
      {
        error: "429",
        text: "retry me",
      }
    );

    expect(next.map((message) => message.role)).toEqual([
      "user",
      "user",
      "assistant",
    ]);
    expect(next[1]).toMatchObject({ content: "retry me", role: "user" });
    expect(next[2]).toMatchObject({
      content: "429",
      failed: true,
      role: "assistant",
    });
  });

  test("is a no-op when a failed marker is already present", () => {
    const messages = [user("retry me"), assistant("429", { failed: true })];

    expect(
      appendFailedTurnIfNeeded(messages, { error: "429", text: "retry me" })
    ).toBe(messages);
  });

  test("reuses a saved attachment-only user message when text is empty", () => {
    const saved = user("", {
      documents: [
        {
          attachmentId: "att_1",
          filename: "notes.txt",
          mediaType: "text/plain",
        },
      ],
      historyIndex: 0,
      promptId: "notes-prompt",
    });

    const next = appendFailedTurnIfNeeded([saved], {
      code: "chatgpt_sign_in_expired",
      error: "Sign-in expired",
      promptId: "notes-prompt",
      text: "",
    });

    expect(next).toHaveLength(2);
    expect(next[0]).toBe(saved);
    expect(next[1]).toMatchObject({
      content: "Sign-in expired",
      failed: true,
      failedCode: "chatgpt_sign_in_expired",
      role: "assistant",
    });
  });

  test("keeps the caption and failure when the attachment prompt was never saved", () => {
    const previous = user("Look at this", {
      historyIndex: 0,
      promptId: "older-prompt",
    });

    const messages = appendFailedTurnIfNeeded([previous], {
      code: "chatgpt_sign_in_expired",
      error: "Sign-in expired",
      promptId: "unsaved-prompt",
      text: "Look at this",
    });

    expect(messages).toHaveLength(3);
    expect(messages[1]).toMatchObject({
      content: "Look at this",
      promptId: "unsaved-prompt",
      role: "user",
    });
    expect(messages[2]?.failedCode).toBe("chatgpt_sign_in_expired");
  });

  test("restores an attachment prompt's failure only while its turn has no reply", () => {
    const prompt = user("", { historyIndex: 0, promptId: "notes-prompt" });

    const toolCall: ChatListItem = {
      content: "read_file",
      id: "call_1",
      role: "tool",
      tool: "read_file",
      toolCallId: "call_1",
    };

    const failed = {
      error: "Chat timed out",
      promptId: "notes-prompt",
      text: "",
    };

    const cutOff = [prompt, toolCall];
    const answered = [prompt, toolCall, assistant("Done")];
    const followedUp = [prompt, toolCall, user("next question")];

    const asked = [
      prompt,
      { ...toolCall, tool: "ask_user_question", toolStatus: "done" as const },
    ];

    expect(appendFailedTurnIfNeeded(cutOff, failed).at(-1)).toMatchObject({
      content: "Chat timed out",
      failed: true,
    });
    expect(appendFailedTurnIfNeeded(answered, failed)).toBe(answered);
    expect(appendFailedTurnIfNeeded(followedUp, failed)).toBe(followedUp);
    expect(appendFailedTurnIfNeeded(asked, failed)).toBe(asked);
  });

  test("ignores an empty-text failed turn when the attachment prompt is not in history", () => {
    const messages = [user("earlier", { historyIndex: 0 })];

    expect(
      appendFailedTurnIfNeeded(messages, {
        error: "429",
        promptId: "notes-prompt",
        text: "",
      })
    ).toBe(messages);
  });
});

describe("failed turn retry helpers", () => {
  test("finds the prompt and strips the optimistic failed turn", () => {
    const failed = assistant("429", { failed: true, id: "failed" });

    const messages = [
      user("kept", { historyIndex: 0 }),
      user("retry me"),
      failed,
    ];

    expect(findFailedRetryPrompt(messages, failed)?.content).toBe("retry me");
    expect(messagesWithoutFailedTurn(messages, failed)).toEqual([
      user("kept", { historyIndex: 0 }),
    ]);
  });

  test("strips a saved prompt too, because the retry sends it again", () => {
    const failed = assistant("429", { failed: true, id: "failed" });

    const messages = [
      user("earlier", { historyIndex: 0 }),
      assistant("reply", { historyIndex: 1 }),
      user("retry me", { historyIndex: 2 }),
      failed,
    ];

    expect(messagesWithoutFailedTurn(messages, failed)).toEqual([
      user("earlier", { historyIndex: 0 }),
      assistant("reply", { historyIndex: 1 }),
    ]);
  });

  test("strips mid-turn assistant and tool rows back to the failed prompt", () => {
    const failed = assistant("Rate limited", { failed: true, id: "failed" });

    const messages: ChatListItem[] = [
      user("earlier", { historyIndex: 0 }),
      assistant("reply", { historyIndex: 1 }),
      user("check logs"),
      assistant("", { streaming: false }),
      {
        content: "read_file completed",
        id: "t1",
        role: "tool",
        tool: "read_file",
        toolStatus: "done",
      },
      failed,
    ];

    expect(messagesWithoutFailedTurn(messages, failed)).toEqual([
      user("earlier", { historyIndex: 0 }),
      assistant("reply", { historyIndex: 1 }),
    ]);
  });

  test("drops only the failed marker when the previous turn is already persisted", () => {
    const failed = assistant("429", { failed: true, id: "failed" });

    const messages = [
      user("earlier", { historyIndex: 0 }),
      assistant("reply", { historyIndex: 1 }),
      failed,
    ];

    expect(messagesWithoutFailedTurn(messages, failed)).toEqual([
      user("earlier", { historyIndex: 0 }),
      assistant("reply", { historyIndex: 1 }),
    ]);
  });
});

function withLocalStorage<T>(run: (store: Map<string, string>) => T): T {
  const store = new Map<string, string>();
  const previousLocalStorage = globalThis.localStorage;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      removeItem: (key: string) => {
        store.delete(key);
      },
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    },
  });

  try {
    return run(store);
  } finally {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: previousLocalStorage,
    });
  }
}

describe("failed chat turn storage", () => {
  test("round-trips a failed turn and clears it", () => {
    withLocalStorage(() => {
      const sessionId = `session_failed_${Date.now()}`;
      storeFailedChatTurn(sessionId, {
        error: "Rate limit",
        text: "hello",
      });

      expect(readFailedChatTurn(sessionId)).toEqual({
        error: "Rate limit",
        text: "hello",
      });

      clearFailedChatTurn(sessionId);
      expect(readFailedChatTurn(sessionId)).toBeNull();
    });
  });

  test("rejects malformed storage payloads", () => {
    withLocalStorage((store) => {
      const sessionId = `session_bad_${Date.now()}`;
      store.set(
        `nakama:failed-chat-turn:${sessionId}`,
        JSON.stringify({ error: "x" })
      );

      expect(readFailedChatTurn(sessionId)).toBeNull();
    });
  });

  test("round-trips an attachment-only failed turn with its prompt ID", () => {
    withLocalStorage(() => {
      const sessionId = `session_att_${Date.now()}`;

      storeFailedChatTurn(sessionId, {
        code: "chatgpt_sign_in_expired",
        error: "Session expired",
        promptId: "notes-prompt",
        text: "",
      });

      expect(readFailedChatTurn(sessionId)).toEqual({
        code: "chatgpt_sign_in_expired",
        error: "Session expired",
        promptId: "notes-prompt",
        text: "",
      });
    });
  });

  test("rejects blank text without attachments", () => {
    withLocalStorage((store) => {
      const sessionId = `session_blank_${Date.now()}`;
      store.set(
        `nakama:failed-chat-turn:${sessionId}`,
        JSON.stringify({ error: "Rate limit", text: "   " })
      );

      expect(readFailedChatTurn(sessionId)).toBeNull();
    });
  });
});

describe("nextSuccessfulTurnAt", () => {
  test("uses wall clock when there is no previous stamp", () => {
    expect(nextSuccessfulTurnAt(null, 1000)).toBe(1000);
  });

  test("keeps wall clock when time advances", () => {
    expect(nextSuccessfulTurnAt(1000, 1005)).toBe(1005);
  });

  test("bumps by 1ms when two turns finish in the same millisecond", () => {
    expect(nextSuccessfulTurnAt(1000, 1000)).toBe(1001);
  });

  test("stays monotonic when wall clock moves backwards", () => {
    expect(nextSuccessfulTurnAt(1000, 999)).toBe(1001);
  });
});

describe("deriveAgentActivity", () => {
  const runningTool = (): ChatListItem => ({
    content: "",
    id: "tool-running",
    role: "tool",
    toolStatus: "running",
  });

  test("a failed turn shows error", () => {
    expect(
      deriveAgentActivity(false, [
        user("hello"),
        assistant("Rate limited", { failed: true }),
      ])
    ).toBe("error");
  });

  test("a failure stays visible when a later tool message ended the turn", () => {
    expect(
      deriveAgentActivity(false, [
        user("hello"),
        assistant("", { failed: true, streaming: false }),
        {
          content: "stopped",
          id: "tool-done",
          role: "tool",
          toolStatus: "done",
        },
      ])
    ).toBe("error");
  });

  test("an older failed turn does not mark the current turn", () => {
    expect(
      deriveAgentActivity(false, [
        user("first"),
        assistant("Failed", { failed: true }),
        user("second"),
        assistant("Done", { streaming: false }),
      ])
    ).toBe("idle");
  });

  test("a running tool outranks the reply it belongs to", () => {
    expect(
      deriveAgentActivity(true, [
        user("hello"),
        assistant("", { streaming: true }),
        runningTool(),
      ])
    ).toBe("tool");
  });

  test("reasoning tokens show thinking", () => {
    expect(
      deriveAgentActivity(true, [
        user("hello"),
        assistant("", { streaming: true, thinkingStreaming: true }),
      ])
    ).toBe("thinking");
  });

  test("streamed text shows responding", () => {
    expect(
      deriveAgentActivity(true, [
        user("hello"),
        assistant("Working on it", { streaming: true }),
      ])
    ).toBe("responding");
  });

  test("a turn waiting on the model is still thinking", () => {
    expect(deriveAgentActivity(true, [user("hello")])).toBe("thinking");
  });

  test("a successful turn celebrates until the flash ends", () => {
    expect(deriveAgentActivity(false, [user("hello")], true)).toBe("done");
  });
});

describe("the edit flow", () => {
  /** Two finished turns, so editing the second prompt has somewhere to branch. */
  function transcript(): ChatListItem[] {
    return [
      user("deploy command?", { historyIndex: 0 }),
      assistant("bun run deploy", { historyIndex: 1 }),
      user("and for staging?", { historyIndex: 2 }),
      assistant("bun run deploy:staging", { historyIndex: 3 }),
    ];
  }

  test("branches before the edited prompt and carries the turns before it", () => {
    const messages = transcript();
    const edited = messages[2]!;

    const plan = planPromptBranch(messages, edited);

    expect(plan?.messageIndex).toBe(1);
    expect(
      plan?.initialMessages.map((message) => message.historyIndex)
    ).toEqual([0, 1]);
  });

  test("sends the trimmed edit, not the original text", () => {
    const messages = transcript();
    const edited = messages[2]!;

    expect(editedPromptText(edited, "  and for production?  ")).toBe(
      "and for production?"
    );
  });

  test("stops before branching when the text did not change", () => {
    const messages = transcript();
    const edited = messages[2]!;

    expect(editedPromptText(edited, "and for staging?")).toBeNull();
    expect(editedPromptText(edited, "  and for staging?  ")).toBeNull();
    expect(editedPromptText(edited, "   ")).toBeNull();
  });

  test("starts a fresh session when the edited prompt opens the session", () => {
    const messages = transcript();

    expect(planPromptBranch(messages, messages[0]!)).toBeNull();
  });

  test("starts a fresh session for a prompt that is not in history yet", () => {
    const messages = transcript();

    expect(planPromptBranch(messages, user("not sent yet"))).toBeNull();
  });

  test("ignores rows the branch cannot replay", () => {
    const messages = [
      ...transcript(),
      user("unsent follow-up"),
      assistant("failed", { failed: true }),
    ];

    const edited = messages[2]!;

    const plan = planPromptBranch(messages, edited);

    expect(plan?.initialMessages).toHaveLength(2);
  });
});

describe("releaseChatStream", () => {
  test("detaches a send stream instead of aborting the turn behind it", () => {
    const abort = new AbortController();
    let detached = false;

    const released = releaseChatStream({
      abort,
      detach: () => {
        detached = true;
      },
    });

    expect(released).toBe("detached");
    expect(detached).toBe(true);
    // The abort is what ends the turn server-side, so switching chats must not
    // reach it: that is what made a second chat impossible to run.
    expect(abort.signal.aborted).toBe(false);
  });

  test("aborts a subscribe stream, which owns no turn", () => {
    const abort = new AbortController();

    expect(releaseChatStream({ abort, detach: null })).toBe("aborted");
    expect(abort.signal.aborted).toBe(true);
  });
});

describe("shouldShowGoalPrompt", () => {
  const empty = { orgRole: "member", sessions: [], userContext: "" };

  test("shows only to members with no web chat and no goal", () => {
    const cases: Array<
      [Partial<Parameters<typeof shouldShowGoalPrompt>[0]>, boolean]
    > = [
      [{}, true],
      [{ orgRole: "viewer" }, false],
      [{ sessions: [{ channel: "web" }] }, false],
      [
        { sessions: [{ channel: "telegram" }, { channel: "automation" }] },
        true,
      ],
      [{ userContext: "# About Me\n\n- Help with: Manage my ads\n" }, false],
      [
        {
          userContext: "# About Me\n\n- Name / nickname: Alex\n- Help with:\n",
        },
        true,
      ],
    ];

    for (const [overrides, expected] of cases) {
      expect(shouldShowGoalPrompt({ ...empty, ...overrides })).toBe(expected);
    }
  });
});

describe("setup checklist", () => {
  const stored: StoredSetupChecklist = {
    done: [],
    goal: "Manage my ads",
    items: [
      {
        kind: "connect_toolkit",
        title: "Connect Meta Ads",
        toolkitSlug: "metaads",
      },
      {
        kind: "enable_skill",
        skillId: "skill-ads",
        title: "Turn on the Ads skill",
      },
      {
        kind: "write_context",
        scope: "org",
        title: "Tell the agent about your business",
      },
    ],
    skipped: [],
  };

  const noFacts: Parameters<typeof setupChecklistRows>[1] = {
    assignedSkillIds: [],
    connectedToolkits: [],
    orgHasFacts: false,
  };

  const statuses = (value: StoredSetupChecklist, facts = noFacts) =>
    setupChecklistRows(value, facts).map((row) => row.status);

  test("marks items done from what the app already knows", () => {
    expect(
      statuses(stored, {
        assignedSkillIds: ["skill-ads"],
        connectedToolkits: ["metaads"],
        orgHasFacts: true,
      })
    ).toEqual(["done", "done", "done"]);
  });

  test("keeps skipped items, and done wins over skipped", () => {
    expect(
      statuses(
        { ...stored, skipped: ["toolkit:metaads", "skill:skill-ads"] },
        { ...noFacts, assignedSkillIds: ["skill-ads"] }
      )
    ).toEqual(["skipped", "done", "open"]);
  });

  test("counts business context done once a member saves About you", () => {
    expect(statuses({ ...stored, done: ["context:org"] })).toEqual([
      "open",
      "open",
      "done",
    ]);
  });

  test("survives a round trip through storage", () => {
    withLocalStorage(() => {
      writeSetupChecklist("org-a", "user-a", stored);

      expect(readSetupChecklist("org-a", "user-a")).toEqual(stored);
      expect(readSetupChecklist("org-b", "user-a")).toBeNull();
    });
  });

  test("reads a broken value as no checklist", () => {
    withLocalStorage((store) => {
      store.set("nakama:setup-checklist:org-c:user-c", "{not json");
      expect(readSetupChecklist("org-c", "user-c")).toBeNull();
    });
  });

  test("drops stored items it does not know", () => {
    withLocalStorage((store) => {
      store.set(
        "nakama:setup-checklist:org-d:user-d",
        JSON.stringify({
          ...stored,
          items: [...stored.items, { kind: "connect_mcp" }],
        })
      );

      expect(readSetupChecklist("org-d", "user-d")?.items).toHaveLength(3);
    });
  });

  test("org memory with only headings has no facts", () => {
    expect(orgMemoryHasFacts("# Org Memory\n\n## Pinned\n")).toBe(false);
    expect(orgMemoryHasFacts("## Pinned\n- We sell coffee beans\n")).toBe(true);
  });
});
