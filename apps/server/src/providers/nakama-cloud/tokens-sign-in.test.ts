import { afterEach, expect, test } from "bun:test";
import { createPublicKey, randomBytes, verify } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadUserConfig } from "@nakama/core";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { z } from "zod";
import { AgentService } from "../../services/agent-service";
import { ManagedSecrets } from "../../services/managed-secrets";
import { NAKAMA_TOKENS_PROVIDER_ID, useNakamaCloudSignIn } from "./index";

const servers: Array<{ stop: (force?: boolean) => void }> = [];

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.stop(true);
  }

  useNakamaCloudSignIn(null);
  delete process.env.NETRA_API_KEY;
});

const exchangeSchema = z.object({ code: z.string(), signature: z.string() });

/** Stands in for withnakama.com: a code works one time, for the device that started. */
function fakeSite(onExchange?: () => Promise<Response | null>) {
  const site = {
    down: false,
    keys: new Set<string>(),
    publicKey: "",
    url: "",
  };

  const used = new Set<string>();

  const server = Bun.serve({
    fetch: async (request) => {
      if (new URL(request.url).pathname !== "/api/desktop/token-key") {
        return new Response("Not found", { status: 404 });
      }

      if (request.method === "DELETE") {
        if (site.down) {
          return new Response("down", { status: 503 });
        }

        const key = request.headers.get("authorization")?.slice(7) ?? "";

        return new Response(null, {
          status: site.keys.delete(key) ? 204 : 401,
        });
      }

      const { code, signature } = exchangeSchema.parse(await request.json());

      const publicKey = createPublicKey({
        format: "der",
        key: Buffer.concat([
          Buffer.from("302a300506032b6570032100", "hex"),
          Buffer.from(site.publicKey, "base64"),
        ]),
        type: "spki",
      });

      const signed = verify(
        null,
        Buffer.from(`nakama-desktop-tokens\n${code}`),
        publicKey,
        Buffer.from(signature, "base64")
      );

      const answer = await onExchange?.();

      if (answer) {
        return answer;
      }

      if (!signed || code !== "good-code" || used.has(code)) {
        return Response.json({ error: "No longer valid." }, { status: 400 });
      }

      used.add(code);
      const apiKey = `nk_code_${randomBytes(8).toString("hex")}`;
      site.keys.add(apiKey);

      return Response.json({ account: "ada@example.com", apiKey });
    },
    port: 0,
  });

  servers.push(server);
  site.url = `http://127.0.0.1:${server.port}`;

  return site;
}

async function setup(onExchange?: () => Promise<Response | null>) {
  const configDir = await mkdtemp(join(tmpdir(), "nakama-tokens-sign-in-"));
  process.env.NAKAMA_CONFIG_DIR = configDir;

  const db = createInMemoryDatabaseAdapter();
  const secrets = new ManagedSecrets(db, randomBytes(32).toString("base64"));
  const agent = new AgentService(null, null, db, undefined, secrets);
  const site = fakeSite(onExchange);

  /** Plays the browser up to the address it goes back to. */
  const connect = async (code = "good-code") => {
    const { connectUrl } = await agent.startNakamaCloudSignIn({
      cloudUrl: site.url,
    });

    const link = new URL(connectUrl).searchParams;
    expect(link.get("tokens")).toBe("1");
    site.publicKey = link.get("key") ?? "";
    const back = new URL(link.get("return") ?? "");
    back.searchParams.set("state", link.get("state") ?? "");
    back.searchParams.set("tokenCode", code);

    return back;
  };

  return { agent, configDir, connect, db, secrets, site };
}

test("a token pack signs this computer in, and its key is only in the secrets store", async () => {
  const { agent, configDir, connect, db, secrets, site } = await setup();
  // A Netra key on this computer is not the pack's key.
  process.env.NETRA_API_KEY = "sk_live_someone";
  const back = await connect();

  const wrongState = new URL(back);
  wrongState.searchParams.set("state", "not-the-state");
  expect((await fetch(wrongState)).status).toBe(400);
  expect(site.keys.size).toBe(0);

  expect((await fetch(back)).status).toBe(200);
  const [apiKey = ""] = site.keys;

  expect(agent.nakamaCloudStatus()).toEqual({
    account: "ada@example.com",
    cloudUrl: site.url,
    needsSignIn: false,
    orgName: null,
    otherProviders: 0,
    signedIn: true,
    tokens: true,
  });

  const { defaultProviderId, providers } = await agent.listProviders();
  expect(defaultProviderId).toBe(NAKAMA_TOKENS_PROVIDER_ID);
  expect(providers[0]).toMatchObject({
    label: "Nakama Tokens",
    secretSource: "settings",
    type: "netra",
  });

  const saved = await secrets.resolve(
    "global",
    `provider:${NAKAMA_TOKENS_PROVIDER_ID}`
  );

  expect(saved.value).toBe(apiKey);
  expect(await readFile(join(configDir, "config.ini"), "utf8")).not.toContain(
    apiKey
  );
  expect(
    (await db.listAuditEvents({ action: "provider.nakama_tokens_connect" }))
      .total
  ).toBe(1);

  // After a restart it is still signed in, from the files alone.
  const restarted = new AgentService(
    await loadUserConfig(),
    null,
    db,
    undefined,
    secrets
  );

  expect(restarted.nakamaCloudStatus()).toEqual(agent.nakamaCloudStatus());
});

test("signing out ends the key on the site and removes it here", async () => {
  const { agent, connect, secrets, site } = await setup();
  await fetch(await connect());
  expect(site.keys.size).toBe(1);

  await agent.signOutNakamaCloud();

  expect(site.keys.size).toBe(0);
  expect(agent.nakamaCloudStatus().signedIn).toBe(false);
  expect((await agent.listProviders()).defaultProviderId).toBeNull();
  expect(
    (await secrets.resolve("global", `provider:${NAKAMA_TOKENS_PROVIDER_ID}`))
      .value
  ).toBeNull();
});

test("removing the provider in Settings also ends its key", async () => {
  const { agent, connect, site } = await setup();
  await fetch(await connect());

  await agent.deleteProvider(NAKAMA_TOKENS_PROVIDER_ID);

  expect(site.keys.size).toBe(0);
  expect(agent.nakamaCloudStatus().signedIn).toBe(false);
});

test("a key the site could not end is ended on the next start", async () => {
  const { agent, connect, db, secrets, site } = await setup();
  await fetch(await connect());
  site.down = true;
  await agent.signOutNakamaCloud();
  expect(agent.nakamaCloudStatus().signedIn).toBe(false);
  expect(site.keys.size).toBe(1);

  site.down = false;

  const restarted = new AgentService(
    await loadUserConfig(),
    null,
    db,
    undefined,
    secrets
  );

  await restarted.endOldTokenKeys();
  expect(site.keys.size).toBe(0);
  // Nothing is left to try again.
  expect((await db.listManagedSecrets()).map(({ name }) => name)).not.toContain(
    "nakama-tokens-ending-keys"
  );
});

test("signing out works when the saved key cannot be read", async () => {
  const { agent, connect, db } = await setup();
  await fetch(await connect());

  await db.putManagedSecret({
    encryptedValue: "not-readable",
    name: `provider:${NAKAMA_TOKENS_PROVIDER_ID}`,
    scope: "global",
    source: "settings",
  });

  await agent.signOutNakamaCloud();
  expect(agent.nakamaCloudStatus().signedIn).toBe(false);
  expect((await fetch(await connect())).status).toBe(400);
});

test("a refused code does not sign in", async () => {
  const { agent, connect } = await setup();
  expect((await fetch(await connect("old-code"))).status).toBe(400);
  expect(agent.nakamaCloudStatus().signedIn).toBe(false);
});

test("a site that is down can be tried again with a reload", async () => {
  let down = true;

  const { agent, connect } = await setup(async () =>
    down ? new Response("down", { status: 503 }) : null
  );

  const back = await connect();
  expect((await fetch(back)).status).toBe(502);
  expect(agent.nakamaCloudStatus().signedIn).toBe(false);
  down = false;
  expect((await fetch(back)).status).toBe(200);
  expect(agent.nakamaCloudStatus().signedIn).toBe(true);
});

test("a save that fails keeps the key for a reload: the code is used up", async () => {
  const { agent, configDir, connect, site } = await setup();
  const back = await connect();
  // The config file cannot be written: a folder sits at its path.
  const configPath = join(configDir, "config.ini");
  await mkdir(configPath);

  expect((await fetch(back)).status).toBe(502);
  expect(agent.nakamaCloudStatus().signedIn).toBe(false);

  await rm(configPath, { force: true, recursive: true });
  expect((await fetch(back)).status).toBe(200);
  expect(agent.nakamaCloudStatus().signedIn).toBe(true);
  expect(site.keys.size).toBe(1);
});

test("a Cancel while the key is made ends that key", async () => {
  let cancel = () => Promise.resolve();

  const { agent, connect, site } = await setup(async () => {
    await cancel();

    return null;
  });

  cancel = () => agent.signOutNakamaCloud();

  expect((await fetch(await connect())).status).toBe(400);
  expect(site.keys.size).toBe(0);
  expect(agent.nakamaCloudStatus().signedIn).toBe(false);
});
