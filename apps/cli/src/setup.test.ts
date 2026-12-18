import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { renderFakeCursor } from "@earendil-works/pi-tui";
import {
  getLocalAuthTokenPath,
  loadLocalAuthToken,
  verifyLocalAuthToken,
} from "@nakama/core/local-auth";
import { createMinimalHonoApp } from "../../server/src/http/test-app-helpers";
import { setupFreshInstallSession } from "../../server/src/http/test-session-helpers";
import { setupTestConfigDir } from "../../server/src/test-config-dir";
import {
  createRemoteConnection,
  LoginForm,
  parseConnectionArgs,
  readPassword,
} from "./setup";

// A focused field draws its cursor between fake-cursor markers; the TUI resolves them to reverse video.
const [FAKE_CURSOR] = renderFakeCursor("|").split("|");

test("login form edits the server, switches fields, and never renders the password", async () => {
  const done = Promise.withResolvers<void>();
  let attempts = 0;

  const form = new LoginForm(
    "https://example.com",
    async (serverUrl, email, password) => {
      attempts += 1;
      expect(serverUrl).toBe("https://cloud.example.com");
      expect(email).toBe("person@example.com");
      expect(password).toBe("秘密🔑");
    },
    () => {},
    (error) => (error ? done.reject(error) : done.resolve())
  );

  expect(form.render(80)[1]).toContain("https://example.com");
  form.handleInput("\x15");
  form.handleInput("http://cloud.example.com");
  form.handleInput("\t");
  form.handleInput("person@example.com");
  expect(form.render(80)[3]).toContain(FAKE_CURSOR);
  form.handleInput("\t");
  expect(form.render(80)[3]).not.toContain(FAKE_CURSOR);
  expect(form.render(80)[4]).toContain(FAKE_CURSOR);
  form.handleInput("\x1b[Z");
  expect(form.render(80)[3]).toContain(FAKE_CURSOR);
  expect(form.render(80)[4]).not.toContain(FAKE_CURSOR);
  form.handleInput("\t");
  form.handleInput("\x1b[200~秘密🔑\x1b[201~");
  expect(form.render(80).join("\n")).not.toContain("秘密");
  expect(form.render(8).every((line) => !line.includes("秘密"))).toBe(true);
  form.handleInput("\r");
  expect(attempts).toBe(0);
  expect(form.render(80)[1]).toContain(FAKE_CURSOR);
  form.handleInput("\x15");
  form.handleInput("https://cloud.example.com/");
  form.handleInput("\x1b[Z");
  expect(form.render(80)[4]).toContain(FAKE_CURSOR);
  form.handleInput("\r");
  await done.promise;
  expect(attempts).toBe(1);
  expect(form.render(80).join("\n")).not.toContain("person@example.com");
});

class MockStdin extends EventEmitter {
  isTTY = true;
  rawModeEnabled = false;
  paused = true;
  failOnResume = false;

  setRawMode(enabled: boolean) {
    this.rawModeEnabled = enabled;

    return this;
  }

  isPaused() {
    return this.paused;
  }

  resume() {
    this.paused = false;

    if (this.failOnResume) {
      throw new Error("simulated stdin failure");
    }

    return this;
  }

  pause() {
    this.paused = true;

    return this;
  }

  setEncoding() {
    return this;
  }
}

describe("readPassword", () => {
  test("restores raw mode after Enter", async () => {
    const stdin = new MockStdin();
    const originalStdin = process.stdin;
    const originalWrite = process.stdout.write;
    process.stdout.write = () => true;
    Object.defineProperty(process, "stdin", {
      configurable: true,
      value: stdin,
    });

    try {
      const promise = readPassword("Password: ");
      stdin.emit("data", "hunter2\n");
      await expect(promise).resolves.toBe("hunter2");
      expect(stdin.rawModeEnabled).toBe(false);
    } finally {
      Object.defineProperty(process, "stdin", {
        configurable: true,
        value: originalStdin,
      });
      process.stdout.write = originalWrite;
    }
  });

  test("restores raw mode when stdin setup throws synchronously", async () => {
    const stdin = new MockStdin();
    stdin.failOnResume = true;
    const originalStdin = process.stdin;
    const originalWrite = process.stdout.write;
    process.stdout.write = () => true;
    Object.defineProperty(process, "stdin", {
      configurable: true,
      value: stdin,
    });

    try {
      await expect(readPassword("Password: ")).rejects.toThrow(
        "simulated stdin failure"
      );
      expect(stdin.rawModeEnabled).toBe(false);
      expect(stdin.listenerCount("data")).toBe(0);
    } finally {
      Object.defineProperty(process, "stdin", {
        configurable: true,
        value: originalStdin,
      });
      process.stdout.write = originalWrite;
    }
  });
});

setupTestConfigDir("nakama-cli-remote-test-");

test("login stores only tokens; restored sessions authenticate and logout revokes them", async () => {
  const { app, databaseAdapter } = createMinimalHonoApp();
  await setupFreshInstallSession(
    // SAFETY: Hono app.fetch accepts the Fetch API request used by this test.
    { fetch: app.fetch as typeof fetch },
    databaseAdapter
  );
  let saved: string | null = null;

  const options = {
    // SAFETY: This fetch stub forwards requests to the test server.
    fetch: ((input, init) => {
      expect(init?.redirect).toBe("error");

      return app.fetch(new Request(input, init));
    }) as typeof fetch,
    secretStore: {
      delete: async () => {
        saved = null;

        return true;
      },
      get: async () => saved,
      set: async ({ value }: { value: string }) => {
        saved = value;
      },
    },
  };

  const connection = await createRemoteConnection(
    "https://example.com",
    options
  );

  await expect(
    connection.login("admin@example.com", "wrong")
  ).rejects.toMatchObject({ status: 401 });
  expect(saved).toBeNull();
  const user = await connection.login("admin@example.com", "password123");
  const tokens = JSON.parse(saved!);
  expect(Object.keys(tokens).sort()).toEqual([
    "cookieNames",
    "csrf",
    "session",
  ]);
  // HTTPS servers only accept the host-bound cookie pair (#1345).
  expect(tokens.cookieNames).toEqual({
    csrf: "__Host-nakama_csrf",
    session: "__Host-nakama_session",
  });
  const restored = await createRemoteConnection("https://example.com", options);
  expect((await restored.client.getMe()).id).toBe(user.id);
  expect((await restored.client.listUserOrgs()).orgs.length).toBe(1);
  await restored.logout(); // Requires both the session cookie and CSRF header.
  expect(saved).toBeNull();
  saved = JSON.stringify(tokens);
  const expired = await createRemoteConnection("https://example.com", options);
  await expect(expired.client.getMe()).rejects.toMatchObject({ status: 401 });
  expect(saved).toBeNull();
});

test("server arguments reject insecure URLs and embedded credentials", () => {
  expect(
    parseConnectionArgs(["login", "--server", "https://example.com/"])
  ).toEqual({ command: "login", serverUrl: "https://example.com" });

  for (const url of [
    "http://example.com",
    "https://user:pass@example.com",
    "https://example.com/?token=secret",
    "https://example.com/#secret",
  ]) {
    expect(() => parseConnectionArgs(["--server", url])).toThrow();
  }

  expect(() => parseConnectionArgs(["--server"])).toThrow();
});

test("local logout rotates the persisted token through the CLI entrypoint", async () => {
  const originalToken = await loadLocalAuthToken("cli@nakama.internal");
  const configDir = process.env.NAKAMA_CONFIG_DIR;

  if (!configDir) {
    throw new Error("Expected an isolated test config directory");
  }

  const child = Bun.spawn(
    [
      process.execPath,
      "run",
      join(import.meta.dir, "index.ts"),
      "logout",
      "--server",
      "http://127.0.0.1:4310",
    ],
    {
      cwd: join(import.meta.dir, "../../.."),
      env: { ...process.env, NAKAMA_CONFIG_DIR: configDir },
      stderr: "pipe",
      stdout: "pipe",
    }
  );

  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);

  expect(code, stderr).toBe(0);
  expect(stdout).toContain("Logged out.");
  const rotatedToken = (await readFile(getLocalAuthTokenPath(), "utf8")).trim();
  expect(rotatedToken).not.toBe(originalToken);
  await expect(verifyLocalAuthToken(originalToken)).resolves.toBeNull();
});
