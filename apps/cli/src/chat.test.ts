import { describe, expect, spyOn, test } from "bun:test";
import { once } from "node:events";
import { PassThrough } from "node:stream";
import { NakamaClient } from "@nakama/client";
import type { HealthResponse, ListUserOrgsResponse } from "@nakama/core";
import {
  createChatExitController,
  createDebouncedEscAbortHandler,
  disableRawModeIfActive,
  formatStatusLines,
  formatToolCall,
  previewToolValue,
  runChat,
  runCleanupThenExit,
  toolResultFailed,
} from "./chat";
import * as profile from "./profile";
import * as promptModule from "./prompt";
import { TerminalRenderer } from "./terminal-renderer";

describe("createChatExitController", () => {
  test("requestExit resolves wait without scheduling an interval", async () => {
    const originalSetInterval = globalThis.setInterval;
    let intervalCalls = 0;
    // SAFETY: This spy forwards every interval call to the saved implementation.
    globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
      intervalCalls += 1;

      return originalSetInterval(...args);
    }) as typeof setInterval;

    try {
      const exit = createChatExitController();
      const waited = exit.wait();
      expect(exit.exiting).toBe(false);
      exit.requestExit();
      await waited;
      expect(exit.exiting).toBe(true);
      expect(intervalCalls).toBe(0);
    } finally {
      globalThis.setInterval = originalSetInterval;
    }
  });

  test("AbortSignal resolves wait immediately", async () => {
    const controller = new AbortController();
    const exit = createChatExitController(controller.signal);
    const waited = exit.wait();
    controller.abort();
    await waited;
    expect(exit.exiting).toBe(true);
  });

  test("already-aborted signal resolves wait without waiting", async () => {
    const controller = new AbortController();
    controller.abort();
    const exit = createChatExitController(controller.signal);
    await exit.wait();
    expect(exit.exiting).toBe(true);
  });
});

describe("tool rendering", () => {
  test("shows a compact summary without raw arguments and fits the terminal", () => {
    const input = { command: "bun test\n--coverage", secret: "hidden" };
    expect(formatToolCall("bash", input, "done", 400, 80)).toBe(
      "✓ bash bun test --coverage  0.4s"
    );
    expect(
      formatToolCall(
        "read_file",
        { path: "src/chat.ts" },
        "running",
        undefined,
        80
      )
    ).toBe("⠋ read_file src/chat.ts");
    expect(
      formatToolCall("bash", input, "error", 400, 20).length
    ).toBeLessThanOrEqual(18);
    expect(
      formatToolCall("custom", { secret: "hidden" }, "done", undefined, 80)
    ).toBe("✓ custom");
  });

  test("previews tool values without flooding the terminal", () => {
    expect(previewToolValue({ query: "hello" })).toBe('{"query":"hello"}');
    expect(previewToolValue("line\none")).toBe("line one");
    expect(previewToolValue("x".repeat(200))).toHaveLength(160);
  });

  test("detects failed tool results", () => {
    expect(toolResultFailed({ isError: true })).toBe(true);
    expect(toolResultFailed({ error: "failed" })).toBe(true);
    expect(toolResultFailed({ content: "ok" })).toBe(false);
  });
});

describe("createDebouncedEscAbortHandler", () => {
  test("does not abort bare ESC when more input arrives in the window", async () => {
    let aborted = 0;

    const handler = createDebouncedEscAbortHandler(() => {
      aborted += 1;
    }, 30);

    handler.onData("\u001b");
    handler.onData("[A");
    await Bun.sleep(50);

    expect(aborted).toBe(0);
    handler.dispose();
  });

  test("aborts after a quiet window on bare ESC", async () => {
    let aborted = 0;

    const handler = createDebouncedEscAbortHandler(() => {
      aborted += 1;
    }, 20);

    handler.onData("\u001b");
    await Bun.sleep(40);

    expect(aborted).toBe(1);
    handler.dispose();
  });
});

describe("runCleanupThenExit", () => {
  test("awaits cleanup before exit", async () => {
    const order: string[] = [];

    await runCleanupThenExit(
      async () => {
        await Bun.sleep(5);
        order.push("cleanup");
      },
      () => {
        order.push("exit");
      }
    );

    expect(order).toEqual(["cleanup", "exit"]);
  });

  test("exits even when cleanup throws", async () => {
    const order: string[] = [];

    await runCleanupThenExit(
      async () => {
        order.push("cleanup");
        throw new Error("cleanup failed");
      },
      () => {
        order.push("exit");
      }
    );

    expect(order).toEqual(["cleanup", "exit"]);
  });
});

describe("disableRawModeIfActive", () => {
  test("disables raw mode when a TTY is currently raw", () => {
    const calls: boolean[] = [];
    // SAFETY: The stub implements every stream field used by this helper.
    disableRawModeIfActive({
      isRaw: true,
      isTTY: true,
      setRawMode: (mode) => {
        calls.push(mode);
      },
    } as NodeJS.ReadStream);

    expect(calls).toEqual([false]);
  });

  test("swallows setRawMode errors so cleanup can continue", () => {
    expect(() =>
      // SAFETY: The stub implements every stream field used by this helper.
      disableRawModeIfActive({
        isRaw: true,
        isTTY: true,
        setRawMode: () => {
          throw new Error("setRawMode rejected");
        },
      } as NodeJS.ReadStream)
    ).not.toThrow();
  });
});

describe("non-TTY slash commands and EOF", () => {
  // SAFETY: This fixture supplies every profile field read by runChat.
  const selected = {
    id: "test",
    model: null,
    name: "Test",
  } as ProfileSummary;

  async function runBlockingInput(
    input: string | null,
    prepare?: (client: NakamaClient) => void
  ) {
    const client = new NakamaClient();
    prepare?.(client);
    const session = client.createChatSession("test", "cli");
    const output: string[] = [];
    const clear = spyOn(session, "clear").mockResolvedValue(undefined);
    const sendStream = spyOn(session, "sendStream").mockResolvedValue("");
    let promptCount = 0;

    const spies = [
      spyOn(profile, "resolveStartupProfile").mockResolvedValue({
        profile: selected,
        profileId: selected.id,
      }),
      spyOn(client, "createSession").mockResolvedValue(session),
      spyOn(client, "listProfiles").mockResolvedValue({ profiles: [selected] }),
      spyOn(TerminalRenderer.prototype, "apply").mockReturnValue(false),
      spyOn(promptModule, "createLineReader").mockReturnValue({
        close: () => {},
        next: async () => {
          if (input === null || promptCount > 0) {
            throw new promptModule.PromptCancelledError();
          }

          promptCount += 1;

          return { text: input };
        },
      }),
      spyOn(console, "log").mockImplementation((...args) => {
        output.push(args.map(String).join(" "));
      }),
    ];

    try {
      await runChat({
        channel: "cli",
        client,
        offline: true,
      });

      return {
        clearCalls: clear.mock.calls.length,
        output,
        sendCalls: sendStream.mock.calls.length,
      };
    } finally {
      for (const currentSpy of spies) {
        currentSpy.mockRestore();
      }

      clear.mockRestore();
      sendStream.mockRestore();
    }
  }

  test("rejects interactive-only commands without sending them", async () => {
    const result = await runBlockingInput("/compact");

    expect(
      result.output.some((line) =>
        line.includes("/compact requires an interactive terminal")
      )
    ).toBe(true);
    expect(result.sendCalls).toBe(0);
  });

  // SAFETY: /status reads only ok and providerConfigured from health.
  const health = { ok: true, providerConfigured: false } as HealthResponse;

  test("/status names the organization the client talks to", async () => {
    const result = await runBlockingInput("/status", (client) => {
      client.setOrgId("org_team");
      spyOn(client, "health").mockResolvedValue(health);
      spyOn(client, "listUserOrgs").mockResolvedValue({
        // SAFETY: /status reads only id, name and slug from an organization.
        orgs: [
          { id: "org_team", name: "Team", slug: "team" },
        ] as ListUserOrgsResponse["orgs"],
      });
    });

    expect(
      result.output.some((line) => line.includes("Organization: Team (team)"))
    ).toBe(true);
  });

  test("/status keeps the organization line when the lookup fails", async () => {
    const result = await runBlockingInput("/status", (client) => {
      client.setOrgId("org_team");
      spyOn(client, "health").mockResolvedValue(health);
      spyOn(client, "listUserOrgs").mockRejectedValue(new Error("down"));
    });

    expect(
      result.output.some((line) => line.includes("Organization: unknown"))
    ).toBe(true);
    expect(result.output.some((line) => line.includes("Server: ok"))).toBe(
      true
    );
  });

  test("sends every piped line in order, then ends", async () => {
    const client = new NakamaClient();
    const session = client.createChatSession("test", "cli");
    const input = new PassThrough();
    const ended = once(input, "end");
    const sent: string[] = [];
    const { createLineReader } = promptModule;

    const spies = [
      spyOn(profile, "resolveStartupProfile").mockResolvedValue({
        profile: selected,
        profileId: selected.id,
      }),
      spyOn(client, "createSession").mockResolvedValue(session),
      spyOn(client, "listProfiles").mockResolvedValue({ profiles: [selected] }),
      spyOn(client, "getSessionJobs").mockResolvedValue({
        jobs: [],
        pending: false,
        wakeups: 0,
      }),
      spyOn(TerminalRenderer.prototype, "apply").mockReturnValue(false),
      spyOn(promptModule, "createLineReader").mockImplementation(() =>
        createLineReader(input, new PassThrough())
      ),
      spyOn(process.stdout, "write").mockReturnValue(true),
      spyOn(session, "sendStream").mockImplementation(async (message) => {
        sent.push(message instanceof Object ? message.message : message);
        // The input ends while this reply still prints.
        await ended;

        return "";
      }),
    ];

    try {
      input.end("first\nsecond\nno newline at the end");
      await runChat({ channel: "cli", client, offline: true });
      expect(sent).toEqual(["first", "second", "no newline at the end"]);
    } finally {
      for (const spy of spies) {
        spy.mockRestore();
      }
    }
  });

  test.each([
    [true, "> hello\n> "],
    [false, "> > "],
  ])(
    "shows a piped line on a terminal only (terminal: %s)",
    async (isTTY, shown) => {
      const input = new PassThrough();
      const output = Object.assign(new PassThrough(), { isTTY });
      const reader = promptModule.createLineReader(input, output);
      input.end("hello\n");

      expect(await reader.next("> ")).toEqual({ text: "hello" });
      await expect(reader.next("> ")).rejects.toBeInstanceOf(
        promptModule.PromptCancelledError
      );
      output.end();
      expect((await output.toArray()).join("")).toBe(shown);
    }
  );

  test("treats EOF as clean cancellation", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const pendingPrompt = promptModule.promptLine("> ", input, output);
    input.end();

    await expect(pendingPrompt).rejects.toBeInstanceOf(
      promptModule.PromptCancelledError
    );

    const result = await runBlockingInput(null);
    expect(result.sendCalls).toBe(0);
  });
});

describe("formatStatusLines", () => {
  // SAFETY: formatStatusLines reads only ok and providerConfigured from health.
  const offline = { ok: true, providerConfigured: false } as HealthResponse;

  test("leaves the organization line out when it is unknown", () => {
    expect(formatStatusLines(offline, null, null)).toEqual([
      "Server: ok",
      "Provider configured: no",
      "Chat runs in offline mode without an API key.",
    ]);
  });
});
