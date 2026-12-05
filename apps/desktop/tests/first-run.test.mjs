import { describe, expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkCloudServer,
  clearDesktopConfig,
  createAskAgain,
  createLocalSignIn,
  defaultCloudUrl,
  ensureDesktopChoice,
  existingChoice,
  normalizeCloudUrl,
  readDesktopConfig,
  signWindowIn,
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

describe("signing the window in", () => {
  async function run({ me, session: answer }) {
    const dataDir = await mkdtemp(join(tmpdir(), "nakama-desktop-data-"));
    await writeFile(join(dataDir, "local-auth-token"), "token-123\n");
    const calls = [];

    const reports = [];

    await signWindowIn({
      dataDir,
      report: (message) => reports.push(message),
      serverUrl: "http://127.0.0.1:5000",
      session: {
        fetch: async (url, init = {}) => {
          calls.push({
            authorization: init.headers?.authorization,
            method: init.method ?? "GET",
            path: new URL(url).pathname,
          });

          return new Response(null, {
            status: init.method === "POST" ? answer : me,
          });
        },
      },
    });

    return { calls, reports };
  }

  test("asks the server with the local token when the window has no session", async () => {
    const { calls } = await run({ me: 401, session: 204 });

    expect(calls.at(-1)).toEqual({
      authorization: "Bearer token-123",
      method: "POST",
      path: "/v1/nakama-cloud/session",
    });
  });

  test("leaves a window that is signed in alone", async () => {
    const { calls } = await run({ me: 200, session: 204 });

    expect(calls.map((call) => call.method)).toEqual(["GET"]);
  });

  test("a refusal leaves the login page to ask; another failure is reported", async () => {
    expect((await run({ me: 401, session: 409 })).reports).toEqual([]);
    expect((await run({ me: 401, session: 500 })).reports).toHaveLength(1);
  });
});

test("a start with a saved choice asks nothing and makes no session", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "nakama-desktop-data-"));
  const userDataDir = await mkdtemp(join(tmpdir(), "nakama-desktop-user-"));
  await writeFile(join(dataDir, "local-auth-token"), "token-123\n");
  await writeDesktopConfig(userDataDir, { choice: "cloud" });
  let calls = 0;

  // A log out of this computer's account must hold over a restart.
  await ensureDesktopChoice({
    dataDir,
    fetchImpl: async () => {
      calls += 1;

      return new Response(null, { status: 500 });
    },
    firstRun: () => {
      throw new Error("asked");
    },
    serverUrl: "http://127.0.0.1:5000",
    userDataDir,
  });

  expect(calls).toBe(0);
});

test("a Cloud sign-in signs the app window in", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "nakama-desktop-data-"));
  await writeFile(join(dataDir, "local-auth-token"), "token-123\n");
  const paths = [];

  await createLocalSignIn({
    dataDir,
    fetchImpl: async (url, init = {}) =>
      init.method === "DELETE"
        ? new Response(null, { status: 204 })
        : Response.json({
            code: "1",
            connectUrl: "https://a.test",
            signedIn: true,
          }),
    serverUrl: "http://127.0.0.1:5000",
    session: {
      fetch: async (url, init = {}) => {
        paths.push(new URL(url).pathname);

        return new Response(null, { status: init.method ? 204 : 401 });
      },
    },
  })({ cloudUrl: "https://a.test", openExternal: async () => undefined });

  expect(paths).toEqual(["/v1/auth/me", "/v1/nakama-cloud/session"]);
});

test("only the local server's main frame can ask for the Cloud sign-in", () => {
  let listener = null;
  const asks = [];
  const mainFrame = { url: "http://127.0.0.1:5000/login" };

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
  mainFrame.url = "https://evil.test/login";
  listener({ senderFrame: mainFrame });
  expect(asks).toEqual([]);

  mainFrame.url = "http://127.0.0.1:5000/settings";
  listener({ senderFrame: mainFrame });
  expect(asks).toEqual([true]);
});

describe("asking again", () => {
  async function ask(signIn) {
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
        hide: () => events.push("hide"),
        isDestroyed: () => false,
        loadURL: async () => events.push("load"),
        show: () => events.push("show"),
      },
    })(signIn);

    return { config: await readDesktopConfig(userDataDir), events };
  }

  test("a closed page after a sign-in request keeps the choice and the app", async () => {
    expect(await ask(true)).toEqual({
      config: { choice: "local" },
      events: ["hide", "show"],
    });
  });

  test("a closed page after a sign out is a failure", async () => {
    expect(await ask(false)).toEqual({
      config: null,
      events: ["hide", "fail"],
    });
  });
});
