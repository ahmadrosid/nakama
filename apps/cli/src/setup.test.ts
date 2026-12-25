import { describe, expect, spyOn, test } from "bun:test";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { renderFakeCursor } from "@earendil-works/pi-tui";
import {
  getLocalAuthTokenPath,
  loadLocalAuthToken,
  verifyLocalAuthToken,
} from "@nakama/core/local-auth";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { createMinimalHonoApp } from "../../server/src/http/test-app-helpers";
import { setupFreshInstallSession } from "../../server/src/http/test-session-helpers";
import {
  asTestFetch,
  stubDnsLookup,
} from "../../server/src/providers/test-helpers";
import { AgentService } from "../../server/src/services/agent-service";
import {
  setupTestConfigDir,
  setupTestManagedSecrets,
  withTestEnv,
} from "../../server/src/test-config-dir";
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
      stdin.emit("data", "hünter🔑\u007f2\n");
      await expect(promise).resolves.toBe("hünter2");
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

describe("first-run setup through the CLI entrypoint", () => {
  const secrets = setupTestManagedSecrets();

  const GOOD_KEY = `sk-${"a".repeat(45)}`;
  const REFUSED_KEY = `sk-${"b".repeat(45)}`;

  const admin = {
    email: "admin@example.com",
    name: "Admin",
    password: "password123",
  };

  function startServer() {
    const databaseAdapter = createInMemoryDatabaseAdapter();

    const agent = new AgentService(
      null,
      null,
      databaseAdapter,
      undefined,
      secrets()
    );

    const { app } = createMinimalHonoApp({ agent, databaseAdapter });
    // The server asks the provider about each key before it saves it.
    const dns = stubDnsLookup();

    const providerFetch = spyOn(globalThis, "fetch").mockImplementation(
      asTestFetch(async (_input, init) =>
        new Headers(init?.headers).get("Authorization") === `Bearer ${GOOD_KEY}`
          ? Response.json({ data: [] })
          : new Response(null, { status: 401 })
      )
    );

    const server = Bun.serve({ fetch: app.fetch, port: 0 });
    const url = `http://127.0.0.1:${server.port}`;

    return {
      agent,
      app,
      databaseAdapter,
      url,
      [Symbol.asyncDispose]: async () => {
        providerFetch[Symbol.dispose]();
        dns[Symbol.dispose]();
        await server.stop(true);
      },
    };
  }

  function cliCommand(url: string) {
    return [
      process.execPath,
      join(import.meta.dir, "index.ts"),
      "--server",
      url,
      "--theme",
      "dark",
    ];
  }

  const cliEnv = () => ({
    HOME: process.env.NAKAMA_CONFIG_DIR,
    NAKAMA_CONFIG_DIR: process.env.NAKAMA_CONFIG_DIR,
    PATH: process.env.PATH,
    TERM: "xterm-256color",
  });

  function startCli(url: string) {
    const decoder = new TextDecoder();
    let output = "";
    let read = 0;

    const child = Bun.spawn(cliCommand(url), {
      cwd: process.env.NAKAMA_CONFIG_DIR,
      env: cliEnv(),
      terminal: {
        cols: 100,
        data: (_terminal: Bun.Terminal, data: Uint8Array) => {
          output += decoder.decode(data, { stream: true });
        },
        rows: 40,
      },
    });

    return {
      /** Waits for the prompt after the last one, then types the answer. */
      async answer(prompt: string, text: string) {
        const deadline = Date.now() + 15_000;

        while (output.indexOf(prompt, read) === -1) {
          if (Date.now() > deadline || child.exitCode !== null) {
            throw new Error(`No "${prompt}" in:\n${output}`);
          }

          await Bun.sleep(10);
        }

        read = output.indexOf(prompt, read) + prompt.length;
        child.terminal?.write(text);
      },
      child,
      output: () => output,
      [Symbol.asyncDispose]: async () => {
        child.kill("SIGKILL");
        await child.exited;
        child.terminal?.close();
      },
    };
  }

  type Cli = ReturnType<typeof startCli>;

  async function answerProvider(cli: Cli, apiKey = GOOD_KEY) {
    await cli.answer("Provider: ", "openai\r");
    await cli.answer("API key: ", `${apiKey}\r`);
    await cli.answer("Model (optional): ", "\r");
  }

  /** The folder question comes after the org lookup. Esc there quits. */
  async function quitAtFolderQuestion(cli: Cli) {
    await cli.answer("esc to quit", "\x1b");
    expect(await cli.child.exited, cli.output()).toBe(0);
  }

  test("a fresh install creates the admin, the organization and the provider", async () => {
    await using server = startServer();
    await using cli = startCli(server.url);
    await cli.answer("Name: ", `${admin.name}\r`);
    await cli.answer("Email: ", `${admin.email}\r`);
    await cli.answer("Password: ", "short\r");
    await cli.answer("Password: ", `${admin.password}\r`);
    await cli.answer("Confirm password: ", `${admin.password}\r`);
    await cli.answer("Organization name: ", "Acme Inc\r");
    await cli.answer("Organization slug (acme-inc): ", "\r");
    await answerProvider(cli, REFUSED_KEY);
    await answerProvider(cli);
    await quitAtFolderQuestion(cli);

    expect(server.agent.providerConfigured).toBe(true);
    expect((await server.agent.listProviders()).providers).toHaveLength(1);
    const user = await server.databaseAdapter.getUserByEmail(admin.email);
    expect(user).toMatchObject({ isPlatformAdmin: true, name: admin.name });
    const orgs = await server.databaseAdapter.listUserOrganizations(user!.id);
    expect(orgs.map(({ organization }) => organization.slug)).toEqual([
      "acme-inc",
    ]);
    expect(
      await server.databaseAdapter.listBrowserSessionsForUser(
        user!.id,
        new Date().toISOString()
      )
    ).toEqual([]);
    expect(cli.output()).not.toContain(admin.password);
  }, 30_000);

  test("a restart signs the admin in and replaces a provider that has no key", async () => {
    await using server = startServer();
    await setupFreshInstallSession(
      server.app,
      server.databaseAdapter,
      admin.email
    );
    await server.agent.createProvider({ type: "anthropic" });
    expect(server.agent.providerConfigured).toBe(false);
    const user = await server.databaseAdapter.getUserByEmail(admin.email);

    const before = await server.databaseAdapter.listBrowserSessionsForUser(
      user!.id,
      new Date().toISOString()
    );

    await using cli = startCli(server.url);
    await cli.answer("Email: ", `${admin.email}\r`);
    await cli.answer("Password: ", "wrong-password\r");
    await cli.answer("Email: ", `${admin.email}\r`);
    await cli.answer("Password: ", `${admin.password}\r`);
    await answerProvider(cli);
    await quitAtFolderQuestion(cli);

    expect(server.agent.providerConfigured).toBe(true);
    expect(
      await server.databaseAdapter.listBrowserSessionsForUser(
        user!.id,
        new Date().toISOString()
      )
    ).toEqual(before);
  }, 30_000);

  test("a provider whose key comes from the server environment is kept", async () => {
    await withTestEnv({ OPENAI_API_KEY: GOOD_KEY }, async () => {
      await using server = startServer();
      await setupFreshInstallSession(
        server.app,
        server.databaseAdapter,
        admin.email
      );
      await using cli = startCli(server.url);
      await cli.answer("Email: ", `${admin.email}\r`);
      await cli.answer("Password: ", `${admin.password}\r`);
      await answerProvider(cli);
      await quitAtFolderQuestion(cli);

      expect(server.agent.providerConfigured).toBe(true);
    });
  }, 30_000);

  test("without a terminal it exits with an error and creates nothing", async () => {
    await using server = startServer();

    const child = Bun.spawn(cliCommand(server.url), {
      cwd: process.env.NAKAMA_CONFIG_DIR,
      env: cliEnv(),
      stderr: "pipe",
      stdin: "ignore",
      stdout: "pipe",
    });

    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);

    expect(code, stderr).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toContain("first-time-setup");
    expect(await server.databaseAdapter.countHumanUsers()).toBe(0);
  }, 30_000);
});
