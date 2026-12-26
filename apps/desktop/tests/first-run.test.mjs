import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkCloudServer,
  clearDesktopConfig,
  createAskAgain,
  createLocalSignIn,
  defaultCloudUrl,
  existingChoice,
  normalizeCloudUrl,
  prepareFirstLaunch,
  readDesktopConfig,
  signWindowIn,
  startsInAgentMode,
  watchCloudSignIn,
  watchCloudSignOut,
  writeDesktopConfig,
} from "../first-run.mjs";

describe("server address", () => {
  test("keeps the origin of an HTTPS address, and allows HTTP only on this computer", () => {
    expect(normalizeCloudUrl(" https://team.example.com/chat?x=1 ")).toBe(
      "https://team.example.com"
    );
    expect(normalizeCloudUrl("http://localhost:4320/")).toBe(
      "http://localhost:4320"
    );
    expect(() => normalizeCloudUrl("http://team.example.com")).toThrow();
    expect(() => normalizeCloudUrl("https://user:pass@example.com")).toThrow();
    expect(() => normalizeCloudUrl("withnakama")).toThrow();
  });

  test("Sign in uses withnakama.com unless NAKAMA_CLOUD_URL names another server", () => {
    expect(defaultCloudUrl({})).toBe("https://withnakama.com");
    expect(
      defaultCloudUrl({ NAKAMA_CLOUD_URL: "http://localhost:4320/" })
    ).toBe("http://localhost:4320");
    expect(() =>
      defaultCloudUrl({ NAKAMA_CLOUD_URL: "http://staging.example.com" })
    ).toThrow();
  });

  test("a server must answer /health with an apiVersion", async () => {
    const answer =
      (body, status = 200) =>
      async () =>
        new Response(JSON.stringify(body), { status });

    await checkCloudServer("https://a.test", answer({ apiVersion: 1 }));
    await expect(
      checkCloudServer("https://example.com", answer({ hello: "world" }))
    ).rejects.toThrow();
    await expect(
      checkCloudServer("https://a.test", answer({ apiVersion: 1 }, 500))
    ).rejects.toThrow();
  });
});

test("a saved choice reads back; a broken file means ask again", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nakama-desktop-config-"));

  expect(await readDesktopConfig(dir)).toBeNull();

  await writeDesktopConfig(dir, { choice: "cloud" });
  expect(await readDesktopConfig(dir)).toEqual({ choice: "cloud" });

  await writeFile(join(dir, "desktop.json"), "{not json");
  expect(await readDesktopConfig(dir)).toBeNull();

  await writeDesktopConfig(dir, { choice: "cloud" });
  await clearDesktopConfig(dir);
  expect(await readDesktopConfig(dir)).toBeNull();
  await clearDesktopConfig(dir);
});

test("only a successful sign out of Nakama Cloud asks again", () => {
  let listener = null;
  let signOuts = 0;

  watchCloudSignOut(
    {
      webRequest: {
        onCompleted: (_filter, callback) => {
          listener = callback;
        },
      },
    },
    "http://127.0.0.1:5000",
    () => {
      signOuts += 1;
    }
  );

  const done = (method, url, statusCode) =>
    listener({ method, statusCode, url });

  done("GET", "http://127.0.0.1:5000/v1/nakama-cloud", 200);
  done("DELETE", "http://127.0.0.1:5000/v1/nakama-cloud", 500);
  done("DELETE", "http://127.0.0.1:5000/v1/nakama-cloud/sign-in", 204);
  done("DELETE", "https://evil.test/v1/nakama-cloud", 204);
  expect(signOuts).toBe(0);

  done("DELETE", "http://127.0.0.1:5000/v1/nakama-cloud", 204);
  expect(signOuts).toBe(1);
});

describe("local sign-in", () => {
  async function setup() {
    const dataDir = await mkdtemp(join(tmpdir(), "nakama-desktop-data-"));
    await writeFile(join(dataDir, "local-auth-token"), "token-123\n");
    const calls = [];
    let statusCalls = 0;

    const fetchImpl = async (url, init = {}) => {
      calls.push({
        authorization: init.headers?.authorization,
        method: init.method ?? "GET",
        url: String(url),
      });

      if (init.method === "DELETE") {
        return new Response(null, { status: 204 });
      }

      if (String(url).endsWith("/v1/nakama-cloud/sign-in")) {
        return Response.json({
          code: "123 456",
          connectUrl: "https://a.test/desktop/connect?state=s",
        });
      }

      statusCalls += 1;

      return Response.json({ signedIn: statusCalls >= 2 });
    };

    const signIn = createLocalSignIn({
      dataDir,
      fetchImpl,
      serverUrl: "http://127.0.0.1:5000",
    });

    return { calls, signIn };
  }

  test("starts sign-in with the local token, opens the browser, and waits until signed in", async () => {
    const { calls, signIn } = await setup();
    const opened = [];
    const codes = [];

    await signIn({
      cloudUrl: "https://a.test",
      onCode: (code) => codes.push(code),
      openExternal: async (url) => {
        opened.push(url);
      },
      wait: 1,
    });

    expect(opened).toEqual(["https://a.test/desktop/connect?state=s"]);
    // Shown before the browser opens, to compare with the Connect page.
    expect(codes).toEqual(["123 456"]);
    // An old account is signed out first, so "signed in" is this one.
    expect(calls[0]).toMatchObject({
      method: "DELETE",
      url: "http://127.0.0.1:5000/v1/nakama-cloud",
    });
    expect(calls[1]).toMatchObject({
      authorization: "Bearer token-123",
      method: "POST",
      url: "http://127.0.0.1:5000/v1/nakama-cloud/sign-in",
    });
    expect(
      calls.filter(
        (call) => call.method === "GET" && call.url.endsWith("/v1/nakama-cloud")
      )
    ).toHaveLength(2);
  });

  test("Cancel stops the wait and closes the sign-in", async () => {
    const { calls, signIn } = await setup();
    const controller = new AbortController();

    const waiting = signIn({
      cloudUrl: "https://a.test",
      openExternal: async () => controller.abort(),
      signal: controller.signal,
      wait: 1,
    });

    await expect(waiting).rejects.toThrow("first-run-cancelled");
    expect(calls.at(-1)).toMatchObject({
      method: "DELETE",
      url: "http://127.0.0.1:5000/v1/nakama-cloud",
    });
  });
});

describe("an install from before the first launch page", () => {
  async function choiceWith(status) {
    const dataDir = await mkdtemp(join(tmpdir(), "nakama-desktop-data-"));
    await writeFile(join(dataDir, "local-auth-token"), "token-123\n");
    const paths = [];

    const choice = await existingChoice({
      dataDir,
      fetchImpl: async (url) => {
        paths.push(new URL(url).pathname);

        return status;
      },
      serverUrl: "http://127.0.0.1:5000",
    });

    return { choice, paths };
  }

  const status = (fields) =>
    Response.json({
      account: null,
      cloudUrl: null,
      needsSignIn: false,
      orgName: null,
      otherProviders: 0,
      signedIn: false,
      ...fields,
    });

  test("keeps its own providers, and a new install is asked", async () => {
    expect((await choiceWith(status({ otherProviders: 2 }))).choice).toEqual({
      choice: "local",
    });
    expect((await choiceWith(status({ signedIn: true }))).choice).toEqual({
      choice: "cloud",
    });
    expect((await choiceWith(status({}))).choice).toBeNull();
    expect(
      (
        await choiceWith(
          Response.json({ error: "Authentication required" }, { status: 401 })
        )
      ).choice
    ).toBeNull();
  });

  test("asks the Cloud status, which needs no org", async () => {
    // With two or more orgs, an org route such as /v1/providers refuses the
    // local token, so an upgraded install would see the first launch page.
    expect((await choiceWith(status({ otherProviders: 1 }))).paths).toEqual([
      "/v1/nakama-cloud",
    ]);
  });
});

const session = (me, calls = []) => ({
  fetch: async (url, init = {}) => {
    calls.push(`${init.method ?? "GET"} ${new URL(url).pathname}`);

    return new Response(null, { status: init.method ? 204 : me });
  },
});

test("a Cloud sign-in signs in a window that has no session", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "nakama-desktop-data-"));
  await writeFile(join(dataDir, "local-auth-token"), "token-123\n");

  const signIn = (calls, me) =>
    createLocalSignIn({
      dataDir,
      fetchImpl: async () => Response.json({ signedIn: true }),
      serverUrl: "http://127.0.0.1:5000",
      session: session(me, calls),
    })({ cloudUrl: "https://a.test", openExternal: async () => undefined });

  const none = [];
  const has = [];

  await signIn(none, 401);
  await signIn(has, 200);

  expect(none).toEqual(["GET /v1/auth/me", "POST /v1/nakama-cloud/session"]);
  expect(has).toEqual(["GET /v1/auth/me"]);
});

test("Code mode signs the window in to this computer's own account", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "nakama-desktop-data-"));
  await writeFile(join(dataDir, "local-auth-token"), "token-123\n");

  const calls = [];

  await signWindowIn({
    dataDir,
    path: "/v1/desktop/session",
    serverUrl: "http://127.0.0.1:5000",
    session: session(401, calls),
  });

  expect(calls).toEqual(["GET /v1/auth/me", "POST /v1/desktop/session"]);
});

test("a Code mode build asks the first launch question once, then needs no wizard", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nakama-desktop-code-"));
  const runtime = join(dir, "runtime");
  await mkdir(runtime);
  await writeFile(join(runtime, "code-mode"), "");
  await writeFile(join(dir, "local-auth-token"), "token-123\n");
  const calls = [];

  const launch = () =>
    prepareFirstLaunch({
      dataDir: dir,
      fetchImpl: async () =>
        Response.json({ otherProviders: 0, signedIn: false }),
      firstRun: async () => {
        calls.push("asked");
        await writeDesktopConfig(dir, { choice: "local", codeFirst: true });
      },
      runtime,
      serverUrl: "http://127.0.0.1:5000",
      session: session(401, calls),
      userDataDir: dir,
    });

  await launch();
  await launch();

  const signIn = ["GET /v1/auth/me", "POST /v1/desktop/session"];
  expect(calls).toEqual(["asked", ...signIn, ...signIn]);
});

test("only an install from before Code mode opens in Agent mode", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nakama-desktop-mode-"));

  expect(await startsInAgentMode(dir)).toBe(false);

  await writeDesktopConfig(dir, { choice: "local" });
  expect(await startsInAgentMode(dir)).toBe(true);

  await writeDesktopConfig(dir, { choice: "local", codeFirst: true });
  expect(await startsInAgentMode(dir)).toBe(false);
});

test("a failed window sign-in is reported, not thrown", async () => {
  const reports = [];

  await signWindowIn({
    dataDir: "/missing",
    report: (message) => reports.push(message),
    serverUrl: "http://127.0.0.1:5000",
    session: session(401),
  });

  expect(reports).toHaveLength(1);
});

test("only the local server's main frame can ask for the Cloud sign-in", () => {
  let listener = null;
  const asks = [];
  const mainFrame = { url: "https://evil.test/login" };

  watchCloudSignIn(
    {
      ipc: {
        on: (_channel, callback) => {
          listener = callback;
        },
      },
      mainFrame,
      session: { webRequest: { onCompleted: () => undefined } },
    },
    "http://127.0.0.1:5000",
    (signIn) => asks.push(signIn)
  );

  listener({ senderFrame: { url: "http://127.0.0.1:5000/login" } });
  listener({ senderFrame: mainFrame });
  expect(asks).toEqual([]);

  mainFrame.url = "http://127.0.0.1:5000/login";
  listener({ senderFrame: mainFrame });
  expect(asks).toEqual([true]);
});

test("a closed page keeps the app after a sign-in request, not after a sign out", async () => {
  const ask = async (signIn) => {
    const userDataDir = await mkdtemp(join(tmpdir(), "nakama-desktop-user-"));
    await writeDesktopConfig(userDataDir, { choice: "local" });
    const events = [];

    await createAskAgain({
      chatUrl: "http://127.0.0.1:5000/chat",
      firstRun: async () => {
        throw new Error("first-run-closed");
      },
      onFail: () => events.push("fail"),
      userDataDir,
      window: {
        hide: () => undefined,
        isDestroyed: () => false,
        show: () => events.push("show"),
      },
    })(signIn);

    return { config: await readDesktopConfig(userDataDir), events };
  };

  expect(await ask(true)).toEqual({
    config: { choice: "local" },
    events: ["show"],
  });
  expect(await ask(false)).toEqual({ config: null, events: ["fail"] });
});
