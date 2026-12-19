import { afterEach, expect, spyOn, test } from "bun:test";
import type { ProfileSummary } from "@nakama/core";
import type { AgentGroup, AgentGroupMessage } from "@nakama/core/agent-groups";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { ThemeProvider } from "@/context/theme-context";
import { client as apiClient } from "@/lib/client";
import { GroupThreadPanel } from "./group-thread-panel";

const container = document.createElement("div");

const root = createRoot(container);

afterEach(async () => {
  await act(async () => root.render(null));
});

const group: AgentGroup = {
  avatarVersion: null,
  brief: "",
  createdAt: "",
  handles: { bob: "bob" },
  id: "test-thread",
  lastMessage: null,
  memberIds: ["bob"],
  name: "Thread check",
};

// SAFETY: the panel reads only the id and name of a profile.
const bob = { id: "bob", name: "Bob" } as ProfileSummary;

function message(
  id: number,
  authorProfileId: string | null,
  content: string
): AgentGroupMessage {
  return {
    authorProfileId,
    content,
    createdAt: "2026-12-19T22:52:00.000Z",
    id,
    threadReplies: 0,
  };
}

test("the thread pins the prompt and the agent's message above its replies", async () => {
  const sessionMessages = [
    message(1, null, "@bob Pick a fruit code word"),
    message(2, "bob", "papaya 473"),
  ];

  spyOn(apiClient, "getAgentGroupSession").mockResolvedValue({
    group,
    messages: sessionMessages,
    run: null,
    session: {
      active: false,
      createdAt: "",
      groupId: group.id,
      id: "s1",
      pinned: false,
      title: "Thread check",
      updatedAt: "",
    },
    threadRunIds: [],
  });

  spyOn(apiClient, "getAgentGroupThread").mockResolvedValue({
    messages: [
      message(2, "bob", "papaya 473"),
      message(3, null, "What code word did you give?"),
      message(4, "bob", "papaya 473, as asked."),
    ],
    profileId: "bob",
    rootId: 2,
    run: null,
  });

  const client = new QueryClient();

  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ThemeProvider>
            <GroupThreadPanel
              group={group}
              messageId={2}
              onClose={() => {}}
              profiles={[bob]}
              sessionId="s1"
            />
          </ThemeProvider>
        </MemoryRouter>
      </QueryClientProvider>
    )
  );

  // The prompt loads only after the thread renders, so wait for it, not a fixed time.
  const deadline = Date.now() + 2000;

  while (
    !container.textContent?.includes("Pick a fruit code word") &&
    Date.now() < deadline
  ) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }

  const text = container.textContent ?? "";

  const prompt = text.indexOf("Pick a fruit code word");
  const parent = text.indexOf("papaya 473");
  const reply = text.indexOf("What code word did you give?");

  expect(text).not.toContain("@bob");
  expect(prompt).toBeGreaterThan(-1);
  expect(parent).toBeGreaterThan(prompt);
  expect(reply).toBeGreaterThan(parent);
});
