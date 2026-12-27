import { afterEach, beforeEach, expect, test } from "bun:test";
import { loadLocalAuthToken } from "@nakama/core";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { setupTestConfigDir } from "../../test-config-dir";
import { createMinimalHonoApp } from "../test-app-helpers";
import { seedLocalClientUser } from "../test-org-helpers";

setupTestConfigDir("nakama-desktop-session-test-");

const FLAGS = ["NAKAMA_DESKTOP", "NAKAMA_DESKTOP_CODE_MODE"] as const;

const saved = FLAGS.map((name) => process.env[name]);

beforeEach(() => {
  for (const name of FLAGS) {
    process.env[name] = "1";
  }
});

afterEach(() => {
  for (const [index, name] of FLAGS.entries()) {
    if (saved[index] === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = saved[index];
    }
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

test("a new desktop install names its organization Personal", async () => {
  const { ask, databaseAdapter, whoAmI } = await setup();

  const { orgId } = await (await whoAmI(await ask())).json();
  const organization = await databaseAdapter.getOrganizationById(orgId);

  expect(organization).toMatchObject({ name: "Personal", slug: "personal" });
});

test("the next launch signs the same person in and makes nobody new", async () => {
  const { ask, databaseAdapter, whoAmI } = await setup();

  await ask();

  const response = await ask();

  expect(response.status).toBe(204);
  expect(await databaseAdapter.countHumanUsers()).toBe(1);
  expect((await whoAmI(response)).status).toBe(200);
});

test("a person who set a password is not signed in by the token alone", async () => {
  const { ask, databaseAdapter } = await setup();

  await ask();

  const person = (await databaseAdapter.listPlatformAdminUsers()).find((user) =>
    user.email.endsWith("@this-computer.local")
  );

  if (!person) {
    throw new Error("The first launch made nobody.");
  }

  await databaseAdapter.updateUserProfile(
    person.id,
    { email: "ada@example.com", name: "Ada", phone: null },
    new Date().toISOString()
  );

  const response = await ask();

  expect(response.status).toBe(409);
  expect(response.headers.getSetCookie()).toEqual([]);
});

test("only this computer's own app on desktop can ask", async () => {
  const { ask, databaseAdapter } = await setup();

  expect((await ask({})).status).not.toBe(204);

  delete process.env.NAKAMA_DESKTOP;
  expect((await ask()).status).toBe(404);
  expect(await databaseAdapter.countHumanUsers()).toBe(0);
});

test("a desktop build without Code mode signs nobody in", async () => {
  const { ask, databaseAdapter } = await setup();

  await ask();
  delete process.env.NAKAMA_DESKTOP_CODE_MODE;

  const response = await ask();

  expect(response.status).toBe(404);
  expect(response.headers.getSetCookie()).toEqual([]);
  expect(await databaseAdapter.countHumanUsers()).toBe(1);
});
