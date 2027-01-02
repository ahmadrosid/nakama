import { afterEach, expect, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { VirtuosoMockContext } from "react-virtuoso";
import { ChatMessageList } from "@/components/chat/chat-message-list";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { ChatAttachmentPanelProvider } from "@/context/chat-attachment-panel-context";
import { ThemeProvider } from "@/context/theme-context";
import type { ChatListItem } from "@/lib/chat-history";
import { client } from "@/lib/client";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

async function waitFor<T>(find: () => T | null | undefined): Promise<T> {
  for (let attempt = 0; attempt < 400 && !find(); attempt += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }

  const found = find();
  expect(found).toBeTruthy();

  return found!;
}

test("a generated image shows in the reply instead of a file card", async () => {
  const spies = [
    spyOn(client, "hasProfileArtifact").mockResolvedValue(true),
    spyOn(client, "readProfileArtifactContent").mockResolvedValue({
      contentType: "image/png",
      data: new Uint8Array([137, 80, 78, 71]).buffer,
    }),
  ];

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();

    for (const spy of spies) {
      spy.mockRestore();
    }
  });

  await act(async () => {
    root.render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <MemoryRouter>
          <ThemeProvider>
            <AuthContext.Provider
              value={
                /* SAFETY: the list reads only the active org and user. */
                {
                  activeOrg: { role: "member" },
                  user: { id: "u", isPlatformAdmin: false },
                } as AuthContextValue
              }
            >
              <VirtuosoMockContext.Provider
                value={{ itemHeight: 100, viewportHeight: 2000 }}
              >
                <ChatMessageList
                  messages={[
                    {
                      content: "@image a red fox",
                      historyIndex: 0,
                      id: "u1",
                      role: "user",
                    },
                    {
                      content: "",
                      historyIndex: 1,
                      id: "t1",
                      role: "tool",
                      tool: "generate_image",
                      toolInput: { prompt: "a red fox", size: "1536x1024" },
                      toolResult: {
                        attachmentId: "att-1",
                        mimeType: "image/png",
                        model: "MiniMax-H3-Image",
                        path: "artifacts/fox.png",
                        size: "1536x1024",
                        sizeBytes: 4,
                      },
                      toolStatus: "done",
                    },
                    {
                      content: "Here is the fox: artifacts/fox.png",
                      historyIndex: 2,
                      id: "a1",
                      role: "assistant",
                    },
                  ]}
                  profileId="bob"
                  sessionId="s1"
                />
              </VirtuosoMockContext.Provider>
            </AuthContext.Provider>
          </ThemeProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
  });

  const image = await waitFor(() =>
    container.querySelector('[aria-label="Generated image"] img')
  );

  expect(image.getAttribute("alt")).toBe("a red fox");
  expect(container.querySelector('[aria-label="Open in: fox.png"]')).toBeNull();
});

const REPLY_NAMING_SCREENSHOT: ChatListItem[] = [
  {
    content: "Take a screenshot of example.com",
    historyIndex: 0,
    id: "u1",
    role: "user",
  },
  {
    content: "Screenshot saved as `artifacts/shot.png`.",
    historyIndex: 1,
    id: "a1",
    role: "assistant",
  },
];

async function renderReplyNamingScreenshot(
  readContent: (
    ...args: Parameters<typeof client.readProfileArtifactContent>
  ) => Promise<{ contentType: string; data: ArrayBuffer }>,
  messages: ChatListItem[] = REPLY_NAMING_SCREENSHOT
) {
  const spies = [
    spyOn(client, "hasProfileArtifact").mockResolvedValue(true),
    spyOn(client, "readProfileArtifactContent").mockImplementation(readContent),
  ];

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();

    for (const spy of spies) {
      spy.mockRestore();
    }
  });

  await act(async () => {
    root.render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <MemoryRouter>
          <ThemeProvider>
            <AuthContext.Provider
              value={
                /* SAFETY: the list reads only the active org and user. */
                {
                  activeOrg: { role: "member" },
                  user: { id: "u", isPlatformAdmin: false },
                } as AuthContextValue
              }
            >
              <VirtuosoMockContext.Provider
                value={{ itemHeight: 100, viewportHeight: 2000 }}
              >
                <ChatAttachmentPanelProvider>
                  <ChatMessageList
                    messages={messages}
                    profileId="bob"
                    sessionId="s1"
                  />
                </ChatAttachmentPanelProvider>
              </VirtuosoMockContext.Provider>
            </AuthContext.Provider>
          </ThemeProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
  });

  return {
    container,
    unmount: () => act(async () => root.unmount()),
  };
}

test("an image file in a reply shows only the image, which opens its preview", async () => {
  const { container } = await renderReplyNamingScreenshot(async () => ({
    contentType: "image/png",
    data: new Uint8Array([137, 80, 78, 71]).buffer,
  }));

  const image = await waitFor(() =>
    container.querySelector('[aria-label="View shot.png"] img')
  );

  expect(image.getAttribute("src")).toStartWith("blob:");
  expect(
    container.querySelectorAll('button[aria-label$="shot.png"]').length
  ).toBe(1);
});

test("an image card that fails to load turns back into the file chip", async () => {
  let failLoad: (error: Error) => void = () => {};

  const { container } = await renderReplyNamingScreenshot(
    () =>
      new Promise((_resolve, reject) => {
        failLoad = reject;
      })
  );

  // While it loads, the card already holds a slot for the image.
  await waitFor(() => container.querySelector('[aria-label="View shot.png"]'));

  await act(async () => {
    failLoad(new Error("gone"));
  });

  await waitFor(() =>
    container.querySelector('[aria-label="View shot.png"]') ? null : true
  );

  expect(container.querySelector("img")).toBeNull();
  expect(
    container.querySelector('[aria-label="Open shot.png"]')
  ).not.toBeNull();
});

test("a screenshot named only in bash output shows in the reply", async () => {
  const { container } = await renderReplyNamingScreenshot(
    async () => ({
      contentType: "image/png",
      data: new Uint8Array([137, 80, 78, 71]).buffer,
    }),
    [
      {
        content: "open example.com and take a screenshot",
        historyIndex: 0,
        id: "u1",
        role: "user",
      },
      {
        content: "",
        historyIndex: 1,
        id: "t1",
        role: "tool",
        tool: "bash",
        toolInput: {
          command: "agent-browser screenshot artifacts/shot.png",
        },
        toolResult: {
          exitCode: 0,
          stderr: "",
          stdout: "✓ Screenshot saved to artifacts/shot.png\n",
          timedOut: false,
        },
        toolStatus: "done",
      },
      {
        content: "Done. I saved the screenshot as shot.png.",
        historyIndex: 2,
        id: "a1",
        role: "assistant",
      },
    ]
  );

  await waitFor(() =>
    container.querySelector('[aria-label="View shot.png"] img')
  );
});

const BASH_TOOL_MESSAGE = {
  content: "",
  historyIndex: 1,
  id: "t1",
  role: "tool",
  tool: "bash",
  toolStatus: "done",
} as const;

test("files that bash output only lists get no card", async () => {
  const { container } = await renderReplyNamingScreenshot(
    async () => ({
      contentType: "image/png",
      data: new Uint8Array([137, 80, 78, 71]).buffer,
    }),
    [
      {
        content: "list my screenshots",
        historyIndex: 0,
        id: "u1",
        role: "user",
      },
      {
        ...BASH_TOOL_MESSAGE,
        toolInput: { command: "ls artifacts/*.png" },
        toolResult: {
          exitCode: 0,
          stderr: "",
          stdout: "artifacts/old.png\nartifacts/shot.png\n",
          timedOut: false,
        },
      },
      {
        content: "You have two screenshots.",
        historyIndex: 2,
        id: "a1",
        role: "assistant",
      },
    ]
  );

  for (let attempt = 0; attempt < 10; attempt += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }

  expect(container.querySelector('[aria-label="Open shot.png"]')).toBeNull();
  expect(container.querySelector('[aria-label="Open old.png"]')).toBeNull();
});

test("an image card that goes away stops its download", async () => {
  const signals: AbortSignal[] = [];

  const { unmount } = await renderReplyNamingScreenshot(
    (_profileId, _path, options) => {
      if (options?.signal) {
        signals.push(options.signal);
      }

      return new Promise(() => {});
    }
  );

  const signal = await waitFor(() => signals[0]);
  expect(signal.aborted).toBe(false);

  await unmount();

  expect(signal.aborted).toBe(true);
});
