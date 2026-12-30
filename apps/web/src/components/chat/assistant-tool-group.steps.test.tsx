import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import type { ChatListItem } from "@/lib/chat-history";
import { AssistantTurnSegmentView } from "./assistant-tool-group";

test("Exa fetch and search calls group with the built-in ones", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);

  const call = (tool: string, id: string, input: Record<string, string>) => ({
    content: "",
    id,
    role: "tool" as const,
    tool,
    toolInput: input,
    toolResult: { output: "ok" },
    toolStatus: "done" as const,
  });

  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter>
            <AssistantTurnSegmentView
              segment={{
                active: true,
                kind: "work",
                tools: [
                  call("exa__web_search_exa", "s1", { query: "citilink" }),
                  call("web_search", "s2", { query: "citilink baggage" }),
                  call("exa__web_fetch_exa", "f1", {
                    url: "https://example.com/a",
                  }),
                  call("web_fetch", "f2", { url: "https://example.org/b" }),
                  call("exa__web_fetch_exa_2", "f3", {
                    url: "https://example.net/c",
                  }),
                ],
              }}
            />
          </MemoryRouter>
        </QueryClientProvider>
      )
    );

    const buttons = () => [...container.querySelectorAll("button")];

    // The work header, then one search row and one fetch row.
    expect(buttons()).toHaveLength(3);
    expect(container.textContent).not.toContain("example.net/c");

    await act(async () => buttons().at(-1)?.click());

    expect(container.textContent).toContain("example.com/a");
    expect(container.textContent).toContain("example.net/c");
  } finally {
    await act(async () => root.unmount());
  }
});

test("searches of one tool in a row collapse into one row", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);

  const search = (tool: string, id: string, query: string) => ({
    content: "",
    id,
    role: "tool" as const,
    tool,
    toolInput: { query },
    toolResult: { output: "ok" },
    toolStatus: "done" as const,
  });

  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter>
            <AssistantTurnSegmentView
              segment={{
                active: true,
                kind: "work",
                tools: [
                  search("web_search", "s1", "citilink check-in"),
                  search("web_search", "s2", "citilink baggage"),
                  search("search_files", "f1", "TODO"),
                  search("search_files", "f2", "FIXME"),
                  search("ripgrep", "g1", "useState"),
                  search("ripgrep", "g2", "useEffect"),
                  search("knowledge_base_search", "k1", "refund policy"),
                  search("knowledge_base_search", "k2", "baggage policy"),
                ],
              }}
            />
          </MemoryRouter>
        </QueryClientProvider>
      )
    );

    const buttons = () => [...container.querySelectorAll("button")];

    // The work header, then one row per run: web, files, ripgrep, knowledge base.
    expect(buttons()).toHaveLength(5);

    await act(async () => buttons().at(-1)?.click());

    // The opened knowledge base group shows its two searches.
    expect(buttons()).toHaveLength(7);
  } finally {
    await act(async () => root.unmount());
  }
});

test("fetches in a row collapse into one row that opens to the pages", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);

  const fetch = (id: string, url: string) => ({
    content: "",
    id,
    role: "tool" as const,
    tool: "web_fetch",
    toolInput: { url },
    toolResult: { output: "ok" },
    toolStatus: "done" as const,
  });

  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter>
            <AssistantTurnSegmentView
              segment={{
                active: true,
                kind: "work",
                tools: [
                  fetch("f1", "https://example.com/a"),
                  fetch("f2", "https://example.org/b"),
                  fetch("f3", "https://example.net/c"),
                ],
              }}
            />
          </MemoryRouter>
        </QueryClientProvider>
      )
    );

    const buttons = () =>
      [...container.querySelectorAll("button")].map((b) => b.textContent);

    expect(buttons()).toContain("Fetched 3 pages");
    expect(container.textContent).not.toContain("example.org/b");

    const group = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "Fetched 3 pages"
    );

    await act(async () => group?.click());

    expect(container.textContent).toContain("example.org/b");

    // Only the group row has an icon; a page row keeps just its chevron.
    const pages = [
      ...container.querySelectorAll('button[aria-label="Toggle results"]'),
    ];

    expect(pages).toHaveLength(3);
    expect(pages.map((page) => page.querySelectorAll("svg").length)).toEqual([
      1, 1, 1,
    ]);
  } finally {
    await act(async () => root.unmount());
  }
});

test("reads, writes or edits in a row collapse into one row that opens to the file names", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);

  const file = (tool: string, id: string, path: string) => ({
    content: "",
    id,
    role: "tool" as const,
    tool,
    toolInput: { path },
    toolResult: { output: "ok" },
    toolStatus: "done" as const,
  });

  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter>
            <AssistantTurnSegmentView
              segment={{
                active: true,
                kind: "work",
                tools: [
                  file("read_file", "r1", "plugin/ui.jsx"),
                  file("read_file", "r2", "plugin/ui.css"),
                  {
                    content: "",
                    id: "b1",
                    role: "tool",
                    tool: "bash",
                    toolInput: { command: "ls" },
                    toolResult: { output: "ok" },
                    toolStatus: "done",
                  },
                  file("read_file", "r3", "BUILD.md"),
                  file("write_file", "w1", "plugin/001.sql"),
                  file("write_file", "w2", "plugin/ui.css"),
                  file("edit_file", "e1", "plugin/ui.jsx"),
                  file("edit_file", "e2", "plugin/ui.css"),
                ],
              }}
            />
          </MemoryRouter>
        </QueryClientProvider>
      )
    );

    const buttons = () =>
      [...container.querySelectorAll("button")].map((b) => b.textContent);

    expect(buttons()).toContain("Read 2 files");
    expect(buttons()).toContain("Read BUILD.md");
    expect(buttons()).toContain("Wrote 2 files");
    expect(buttons()).toContain("Edited 2 files");
    expect(buttons()).not.toContain("ui.jsx");

    const group = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "Read 2 files"
    );

    await act(async () => group?.click());

    expect(buttons()).toContain("ui.jsx");
    expect(buttons()).toContain("ui.css");

    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter>
            <AssistantTurnSegmentView
              segment={{
                active: false,
                kind: "work",
                tools: [
                  file("write_file", "w3", "plugin/a.sql"),
                  {
                    ...file("write_file", "w4", "plugin/b.sql"),
                    toolResult: { error: "EACCES" },
                  },
                ],
              }}
            />
          </MemoryRouter>
        </QueryClientProvider>
      )
    );

    // A failed write shows in the error color while the group is closed.
    expect(container.querySelector("button .text-red-600")).not.toBeNull();
  } finally {
    act(() => root.unmount());
  }
});

test("a working group names its current step in one line, also between steps", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);

  const step = (id: string, path: string, toolStatus: "done" | "running") => ({
    content: "",
    id,
    role: "tool" as const,
    tool: "read_file",
    toolInput: { path },
    toolStatus,
  });

  const render = (tools: ReturnType<typeof step>[]) =>
    act(async () =>
      root.render(
        <AssistantTurnSegmentView
          segment={{ active: true, kind: "work", tools }}
        />
      )
    );

  const line = () => {
    const toggle = container.querySelector('[aria-label="Toggle activity"]');
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");

    return toggle?.textContent;
  };

  try {
    await render([step("r1", "src/App.swift", "running")]);
    expect(line()).toContain("App.swift");

    await render([step("r1", "src/App.swift", "done")]);
    expect(line()).toContain("App.swift");

    await render([
      step("r1", "src/App.swift", "done"),
      step("r2", "src/List.swift", "running"),
    ]);
    expect(line()).toContain("List.swift");
    expect(line()).not.toContain("App.swift");
  } finally {
    await act(async () => root.unmount());
  }
});

const finished = (
  tool: string,
  toolInput: Record<string, string>,
  toolResult: ChatListItem["toolResult"] = { exitCode: 0, stdout: "ok" }
): ChatListItem => ({
  content: "",
  id: JSON.stringify([tool, toolInput]),
  role: "tool",
  tool,
  toolInput,
  toolResult,
  toolStatus: "done",
});

const read = finished("read_file", { path: "src/a.ts" }, { output: "ok" });

const check = finished("bash", {
  command: "git status -sb | head",
  description: "Check git status",
});

const edit = finished("edit_file", { path: "src/b.ts" }, { output: "ok" });

const failedCheck = finished(
  "bash",
  { command: "bun test", description: "Run the tests" },
  { exitCode: 1, stdout: "1 fail" }
);

for (const thinking of [undefined, "Planning the work"]) {
  test.each([
    { failed: false, line: "Check git status", tools: [check] },
    { failed: false, line: "Check git status+1", tools: [read, check] },
    { failed: false, line: "Edited b.ts+2", tools: [read, check, edit] },
    // A failure must show while the group is closed.
    { failed: true, line: "Run the tests+2", tools: [failedCheck, read, edit] },
  ])(
    `finished work with reasoning ${Boolean(thinking)} reads as $line`,
    async ({ failed, line, tools }) => {
      const container = document.createElement("div");
      const root = createRoot(container);

      try {
        await act(async () =>
          root.render(
            <QueryClientProvider client={new QueryClient()}>
              <MemoryRouter>
                <AssistantTurnSegmentView
                  segment={{
                    active: false,
                    kind: "work",
                    thinking: thinking
                      ? { content: "", id: "t", role: "assistant", thinking }
                      : undefined,
                    tools: [...tools],
                  }}
                />
              </MemoryRouter>
            </QueryClientProvider>
          )
        );

        const header = container.querySelector(
          '[aria-label="Toggle activity"]'
        );

        expect(header?.textContent).toBe(line);
        expect(header?.querySelector(".text-red-600") !== null).toBe(failed);
      } finally {
        await act(async () => root.unmount());
      }
    }
  );
}

test("a running command shows the agent's description of it", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);

  try {
    await act(async () =>
      root.render(
        <AssistantTurnSegmentView
          segment={{
            active: true,
            kind: "work",
            tools: [read, { ...check, toolStatus: "running" }],
          }}
        />
      )
    );

    expect(
      container.querySelector('[aria-label="Toggle activity"]')?.textContent
    ).toBe("Check git status");
  } finally {
    await act(async () => root.unmount());
  }
});
