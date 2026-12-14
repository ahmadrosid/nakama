import { afterEach, beforeEach, expect, test } from "bun:test";
import { loadLocalAuthToken } from "@nakama/core";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { setupTestConfigDir } from "../../test-config-dir";
import { createMinimalHonoApp } from "../test-app-helpers";
import { seedLocalClientUser } from "../test-org-helpers";

setupTestConfigDir("nakama-desktop-session-test-");

const savedDesktop = process.env.NAKAMA_DESKTOP;

beforeEach(() => {
  process.env.NAKAMA_DESKTOP = "1";
});

afterEach(() => {
  if (savedDesktop === undefined) {
    delete process.env.NAKAMA_DESKTOP;
  } else {
    process.env.NAKAMA_DESKTOP = savedDesktop;
  }
});

async function setup() {
  const databaseAdapter = createInMemoryDatabaseAdapter();
  const { app } = createMinimalHonoApp({ databaseAdapter });

  await seedLocalClientUser(databaseAdapter);

  const headers = { Authorization: `Bearer ${await loadLocalAuthToken()}` };

  const ask = (requestHeaders: Record<string, string> = headers) =>
    app.fetch(
      new Request("http://localhost:4310/v1/desktop/session", {
        headers: requestHeaders,
        method: "POST",
      })
    );

  const whoAmI = async (response: Response) => {
    const cookie = response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");

    return app.fetch(
      new Request("http://localhost:4310/v1/auth/me", { headers: { cookie } })
    );
  };

  return { ask, databaseAdapter, whoAmI };
}

test("a new desktop install makes its first person and signs them in", async () => {
  const { ask, databaseAdapter, whoAmI } = await setup();

  const response = await ask();

  expect(response.status).toBe(204);
  expect(await databaseAdapter.countHumanUsers()).toBe(1);
  expect(await (await whoAmI(response)).json()).toMatchObject({
    email: expect.stringContaining("@this-computer.local"),
  });
});

test("the next launch signs the same person in and makes nobody new", async () => {
  const { ask, databaseAdapter, whoAmI } = await setup();

  await ask();

  const response = await ask();

  expect(response.status).toBe(204);
  expect(await databaseAdapter.countHumanUsers()).toBe(1);
  expect((await whoAmI(response)).status).toBe(200);
});

test("only this computer's own app on desktop can ask", async () => {
  const { ask, databaseAdapter } = await setup();

  expect((await ask({})).status).not.toBe(204);

  delete process.env.NAKAMA_DESKTOP;
  expect((await ask()).status).toBe(404);
  expect(await databaseAdapter.countHumanUsers()).toBe(0);
});
