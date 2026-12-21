import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { asTestFetch } from "../channel-test-helpers";
import type { JsonValue } from "../contract";
import { getDiscordConfigDir, getDiscordConfigPath } from "../discord-config";
import { createDiscordOutboundAdapter } from "./discord-outbound";

const owner = { orgId: "org_test", profileId: "agent_test" };

type JsonObject = Record<string, JsonValue>;

const JsonObjectSchema = z.record(z.string(), z.json());

function parseJsonObject(text: string): JsonObject {
  return JsonObjectSchema.parse(JSON.parse(text));
}

describe("createDiscordOutboundAdapter", () => {
  const previousConfigDir = process.env.NAKAMA_CONFIG_DIR;

  afterEach(async () => {
    if (previousConfigDir === undefined) {
      delete process.env.NAKAMA_CONFIG_DIR;
    } else {
      process.env.NAKAMA_CONFIG_DIR = previousConfigDir;
    }
  });

  async function withDiscordConfig(
    ini: string,
    run: () => Promise<void>
  ): Promise<void> {
    const configDir = await mkdtemp(join(tmpdir(), "nakama-discord-outbound-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;
    await mkdir(getDiscordConfigDir(owner), { recursive: true });
    await writeFile(getDiscordConfigPath(owner), ini, "utf8");

    try {
      await run();
    } finally {
      await rm(configDir, { force: true, recursive: true });
    }
  }

  test("posts to a guild channel with bot auth and mention suppression", async () => {
    await withDiscordConfig("bot_token=test-bot-token\n", async () => {
      const calls: Array<{
        body: JsonObject;
        headers: Record<string, string>;
        url: string;
      }> = [];

      const adapter = createDiscordOutboundAdapter({
        fetchImpl: asTestFetch(async (input, init) => {
          calls.push({
            body: parseJsonObject(String(init?.body)),
            headers: Object.fromEntries(new Headers(init?.headers).entries()),
            url: String(input),
          });

          return new Response("{}", { status: 200 });
        }),
      });

      await expect(
        adapter.send({
          ...owner,
          channelId: "123456789012345678",
          text: "hello",
        })
      ).resolves.toEqual({ ok: true });

      expect(calls).toHaveLength(1);
      expect(calls[0]?.url).toBe(
        "https://discord.com/api/v10/channels/123456789012345678/messages"
      );
      expect(calls[0]?.headers.authorization).toBe("Bot test-bot-token");
      expect(calls[0]?.headers["user-agent"]).toStartWith("DiscordBot");
      expect(calls[0]?.body).toEqual({
        allowed_mentions: { parse: [] },
        content: "hello",
      });
    });
  });

  test("keeps an emoji whole when a long message is split", async () => {
    await withDiscordConfig("bot_token=test-bot-token\n", async () => {
      const calls: JsonObject[] = [];

      const adapter = createDiscordOutboundAdapter({
        fetchImpl: asTestFetch(async (_input, init) => {
          calls.push(parseJsonObject(String(init?.body)));

          return new Response("{}", { status: 200 });
        }),
      });

      const text = `${"a".repeat(1995)}😀${"b".repeat(10)}`;

      await expect(
        adapter.send({ ...owner, channelId: "123456789012345678", text })
      ).resolves.toEqual({ ok: true });

      const sent = calls.map((call) => String(call.content));

      expect(sent).toHaveLength(2);
      expect(sent.every((part) => part.isWellFormed())).toBe(true);
      expect(sent.join("")).toBe(text);
    });
  });

  test("opens a DM per paired user then posts to the returned channel", async () => {
    await withDiscordConfig(
      "bot_token=test-bot-token\npaired_user_ids=111111111111111111,222222222222222222\n",
      async () => {
        const calls: Array<{ body: JsonObject; url: string }> = [];

        const adapter = createDiscordOutboundAdapter({
          fetchImpl: asTestFetch(async (input, init) => {
            const url = String(input);

            const body = parseJsonObject(String(init?.body));

            calls.push({ body, url });

            if (url.endsWith("/users/@me/channels")) {
              const recipient = String(body.recipient_id);

              return Response.json({
                id: `dm-${recipient}`,
              });
            }

            return new Response("{}", { status: 200 });
          }),
        });

        await expect(
          adapter.send({ ...owner, text: "hello" })
        ).resolves.toEqual({
          ok: true,
        });

        expect(calls.map((call) => call.url)).toEqual([
          "https://discord.com/api/v10/users/@me/channels",
          "https://discord.com/api/v10/channels/dm-111111111111111111/messages",
          "https://discord.com/api/v10/users/@me/channels",
          "https://discord.com/api/v10/channels/dm-222222222222222222/messages",
        ]);
        expect(calls[0]?.body).toEqual({ recipient_id: "111111111111111111" });
        expect(calls[2]?.body).toEqual({ recipient_id: "222222222222222222" });
      }
    );
  });

  test("chunks text longer than 2000 into multiple posts", async () => {
    await withDiscordConfig("bot_token=test-bot-token\n", async () => {
      const contents: string[] = [];

      const adapter = createDiscordOutboundAdapter({
        fetchImpl: asTestFetch(async (_input, init) => {
          const body = z
            .object({ content: z.string() })
            .parse(parseJsonObject(String(init?.body)));

          contents.push(body.content);

          return new Response("{}", { status: 200 });
        }),
      });

      await expect(
        adapter.send({
          ...owner,
          channelId: "123456789012345678",
          text: "a".repeat(2500),
        })
      ).resolves.toEqual({ ok: true });

      expect(contents.length).toBeGreaterThan(1);
      expect(contents.every((chunk) => chunk.length <= 2000)).toBe(true);
    });
  });

  test("returns without fetch when the bot token is missing", async () => {
    await withDiscordConfig("", async () => {
      let called = false;

      const adapter = createDiscordOutboundAdapter({
        fetchImpl: asTestFetch(async () => {
          called = true;

          return new Response("{}", { status: 200 });
        }),
      });

      await expect(adapter.send({ ...owner, text: "hello" })).resolves.toEqual({
        error: "Discord bot token is not configured.",
        ok: false,
      });
      expect(called).toBe(false);
    });
  });

  test("returns without fetch when no paired users and no channelId", async () => {
    await withDiscordConfig("bot_token=test-bot-token\n", async () => {
      let called = false;

      const adapter = createDiscordOutboundAdapter({
        fetchImpl: asTestFetch(async () => {
          called = true;

          return new Response("{}", { status: 200 });
        }),
      });

      await expect(adapter.send({ ...owner, text: "hello" })).resolves.toEqual({
        error: "No Discord user is paired.",
        ok: false,
      });
      expect(called).toBe(false);
    });
  });

  test("keeps sending DMs to the other users after one fails", async () => {
    await withDiscordConfig(
      "bot_token=test-bot-token\npaired_user_ids=111111111111111111,222222222222222222,333333333333333333\n",
      async () => {
        const sentTo: string[] = [];

        const adapter = createDiscordOutboundAdapter({
          fetchImpl: asTestFetch(async (input, init) => {
            const url = String(input);

            if (url.endsWith("/users/@me/channels")) {
              const body = parseJsonObject(String(init?.body));

              return Response.json({ id: `dm-${String(body.recipient_id)}` });
            }

            if (url.includes("dm-111111111111111111")) {
              return Response.json(
                { code: 50_007, message: "Cannot send messages to this user" },
                { status: 403 }
              );
            }

            sentTo.push(url);

            return new Response("{}", { status: 200 });
          }),
        });

        const result = await adapter.send({ ...owner, text: "report" });

        expect(result.ok).toBe(false);
        expect(result.error).toContain("403");
        expect(sentTo).toEqual([
          "https://discord.com/api/v10/channels/dm-222222222222222222/messages",
          "https://discord.com/api/v10/channels/dm-333333333333333333/messages",
        ]);
      }
    );
  });

  test("rejects empty text", async () => {
    await withDiscordConfig(
      "bot_token=test-bot-token\npaired_user_ids=111111111111111111\n",
      async () => {
        const adapter = createDiscordOutboundAdapter({
          fetchImpl: asTestFetch(
            async () => new Response("{}", { status: 200 })
          ),
        });

        await expect(adapter.send({ ...owner, text: "   " })).resolves.toEqual({
          error: "Message text is empty.",
          ok: false,
        });
      }
    );
  });

  test("reads Retry-After on a 429 and resumes only the failed user", async () => {
    await withDiscordConfig(
      "bot_token=test-bot-token\npaired_user_ids=111111111111111111,222222222222222222\n",
      async () => {
        const urls: string[] = [];
        let rateLimited = false;

        const adapter = createDiscordOutboundAdapter({
          fetchImpl: asTestFetch(async (input, init) => {
            const url = String(input);
            urls.push(url);

            if (url.endsWith("/users/@me/channels")) {
              const body = parseJsonObject(String(init?.body));

              return new Response(
                JSON.stringify({ id: `dm_${String(body.recipient_id)}` }),
                { status: 200 }
              );
            }

            if (url.includes("dm_222222222222222222") && !rateLimited) {
              rateLimited = true;

              return new Response(JSON.stringify({ retry_after: 9 }), {
                headers: { "Retry-After": "1.5" },
                status: 429,
              });
            }

            return new Response("{}", { status: 200 });
          }),
        });

        const first = await adapter.send({ ...owner, text: "hello" });

        expect(first.ok).toBe(false);
        expect(first.transient).toBe(true);
        expect(first.failures).toEqual([
          expect.objectContaining({
            fromChunk: 0,
            retryAfterMs: 1500,
            target: "222222222222222222",
            transient: true,
          }),
        ]);

        urls.length = 0;

        const resumed = await adapter.send({
          ...owner,
          resume: [{ fromChunk: 0, target: "222222222222222222" }],
          text: "hello",
        });

        expect(resumed).toEqual({ ok: true });
        expect(urls.filter((url) => url.endsWith("/messages"))).toEqual([
          "https://discord.com/api/v10/channels/dm_222222222222222222/messages",
        ]);
      }
    );
  });
});
