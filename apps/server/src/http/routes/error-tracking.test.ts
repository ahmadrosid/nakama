import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ErrorReport,
  refreshErrorTrackingEnabled,
  setErrorSink,
} from "@nakama/core";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { AgentService } from "../../services/agent-service";
import { createMinimalHonoApp } from "../test-app-helpers";
import { setupFreshInstallSession } from "../test-session-helpers";

const DSN = "https://publickey@errors.example.com/42";

async function createApp() {
  process.env.NAKAMA_CONFIG_DIR = await mkdtemp(
    join(tmpdir(), "nakama-error-tracking-route-")
  );

  const databaseAdapter = createInMemoryDatabaseAdapter();

  return createMinimalHonoApp({
    agent: new AgentService(null, null, databaseAdapter),
    databaseAdapter,
  });
}

describe("error tracking routes", () => {
  test("a platform admin saves a DSN and reads it back masked", async () => {
    const { app, databaseAdapter } = await createApp();
    const session = await setupFreshInstallSession(app, databaseAdapter);

    const saved = await app.fetch(
      new Request("http://localhost:4310/v1/settings/error-tracking", {
        body: JSON.stringify({ dsn: DSN }),
        headers: session.headers({
          "Content-Type": "application/json",
          "X-CSRF-Token": session.csrfToken,
        }),
        method: "PUT",
      })
    );

    expect(saved.status).toBe(200);

    // SAFETY: This test controls the fixture shape at this boundary.
    const body = (await saved.json()) as {
      configured: boolean;
      dashboardUrl: string | null;
      dsnMasked: string | null;
    };

    expect(body.configured).toBe(true);
    expect(body.dashboardUrl).toBe("https://errors.example.com/");
    // The whole point of the masked field: the response must not carry the key.
    expect(body.dsnMasked).not.toContain("publickey");
    expect(JSON.stringify(body)).not.toContain(DSN);
  });

  test("an empty DSN clears a saved one instead of keeping it", async () => {
    const { app, databaseAdapter } = await createApp();
    const session = await setupFreshInstallSession(app, databaseAdapter);

    const put = (dsn: string) =>
      app.fetch(
        new Request("http://localhost:4310/v1/settings/error-tracking", {
          body: JSON.stringify({ dsn }),
          headers: session.headers({
            "Content-Type": "application/json",
            "X-CSRF-Token": session.csrfToken,
          }),
          method: "PUT",
        })
      );

    await put(DSN);
    const cleared = await put("");

    expect(cleared.status).toBe(200);
    // Off has to be reachable from the same field that turned it on, or an operator
    // who wants delivery stopped has to go and edit config.ini by hand.
    expect(await cleared.json()).toMatchObject({
      configured: false,
      dashboardUrl: null,
      dsnMasked: null,
    });
  });

  test("a malformed DSN is rejected instead of being saved", async () => {
    const { app, databaseAdapter } = await createApp();
    const session = await setupFreshInstallSession(app, databaseAdapter);

    const response = await app.fetch(
      new Request("http://localhost:4310/v1/settings/error-tracking", {
        body: JSON.stringify({ dsn: "not-a-dsn" }),
        headers: session.headers({
          "Content-Type": "application/json",
          "X-CSRF-Token": session.csrfToken,
        }),
        method: "PUT",
      })
    );

    expect(response.status).toBe(400);
  });

  test("the test event is refused before a DSN is saved", async () => {
    const { app, databaseAdapter } = await createApp();
    const session = await setupFreshInstallSession(app, databaseAdapter);

    const response = await app.fetch(
      new Request("http://localhost:4310/v1/settings/error-tracking/test", {
        headers: session.headers({ "X-CSRF-Token": session.csrfToken }),
        method: "POST",
      })
    );

    expect(response.status).toBe(400);
  });
});

describe("desktop crash reports", () => {
  const names = [
    "NAKAMA_DESKTOP",
    "NAKAMA_DESKTOP_ERROR_DSN",
    "NAKAMA_DESKTOP_RELEASE",
  ] as const;

  const saved = names.map((name) => process.env[name]);

  afterEach(() => {
    setErrorSink(null);

    for (const [index, name] of names.entries()) {
      if (saved[index] === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = saved[index];
      }
    }
  });

  async function setup() {
    const { app, databaseAdapter } = await createApp();
    const session = await setupFreshInstallSession(app, databaseAdapter);

    const send = (
      method: string,
      path: string,
      body: Record<string, boolean | string>
    ) => {
      const text = JSON.stringify(body);

      return app.fetch(
        new Request(`http://localhost:4310${path}`, {
          body: text,
          headers: session.headers({
            "Content-Length": String(text.length),
            "Content-Type": "application/json",
            "X-CSRF-Token": session.csrfToken,
          }),
          method,
        })
      );
    };

    return { app, send };
  }

  test("the switch turns reports to Nakama off and on", async () => {
    process.env.NAKAMA_DESKTOP_ERROR_DSN = DSN;
    const { send } = await setup();
    const path = "/v1/settings/error-tracking";

    expect(await (await send("PUT", path, { dsn: "" })).json()).toMatchObject({
      nakamaReports: false,
    });

    const on = await send("PUT", path, { nakamaReports: true });

    expect(await on.json()).toMatchObject({ nakamaReports: true });
  });

  test("other installs cannot turn on reports to Nakama", async () => {
    const { send } = await setup();

    const response = await send("PUT", "/v1/settings/error-tracking", {
      nakamaReports: true,
    });

    expect(response.status).toBe(400);
  });

  test("a web UI crash reaches the tracker with its release", async () => {
    process.env.NAKAMA_DESKTOP = "1";
    process.env.NAKAMA_DESKTOP_ERROR_DSN = DSN;
    process.env.NAKAMA_DESKTOP_RELEASE = "0.1.10";
    const { send } = await setup();
    const reports: ErrorReport[] = [];
    setErrorSink((report) => {
      reports.push(report);

      return true;
    });
    await refreshErrorTrackingEnabled();

    const crash = { message: "x is undefined", name: "TypeError" };

    expect((await send("POST", "/v1/client-errors", crash)).status).toBe(204);
    expect(reports).toMatchObject([
      { ...crash, release: "0.1.10", source: "web" },
    ]);

    const large = { ...crash, stack: "a".repeat(40_000) };

    expect((await send("POST", "/v1/client-errors", large)).status).toBe(413);

    let last = 0;

    for (let index = 0; index < 12; index += 1) {
      last = (await send("POST", "/v1/client-errors", crash)).status;
    }

    expect(last).toBe(429);
  });

  test("a web UI crash is refused with no session, and outside desktop", async () => {
    const { app, send } = await setup();
    const crash = { message: "x", name: "Error" };

    expect((await send("POST", "/v1/client-errors", crash)).status).toBe(404);

    process.env.NAKAMA_DESKTOP = "1";

    const anonymous = await app.fetch(
      new Request("http://localhost:4310/v1/client-errors", {
        body: JSON.stringify(crash),
        method: "POST",
      })
    );

    expect(anonymous.status).toBe(401);
  });
});
