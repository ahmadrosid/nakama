import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import * as os from "node:os";
import path from "node:path";
import { z } from "zod";
import { asTestFetch } from "../channel-test-helpers";
import type { JsonValue } from "../contract";
import { saveTelegramConfig } from "../telegram-config";
import { createTelegramOutboundAdapter } from "./telegram-outbound";

const owner = { orgId: "org_test", profileId: "agent_test" };

type JsonObject = Record<string, JsonValue>;

const JsonObjectSchema = z.record(z.string(), z.json());

function parseJsonObject(text: string): JsonObject {
  return JsonObjectSchema.parse(JSON.parse(text));
}

describe("createTelegramOutboundAdapter", () => {
  let tempHome = "";
  const previousConfigDir = process.env.NAKAMA_CONFIG_DIR;
  let homedirSpy: ReturnType<typeof spyOn<typeof os, "homedir">> | null = null;

  afterEach(async () => {
    if (previousConfigDir === undefined) {
      delete process.env.NAKAMA_CONFIG_DIR;
    } else {
      process.env.NAKAMA_CONFIG_DIR = previousConfigDir;
    }

    homedirSpy?.mockRestore();
    homedirSpy = null;

    if (tempHome) {
      await rm(tempHome, { force: true, recursive: true });
      tempHome = "";
    }
  });

  async function useTempHome(run: () => Promise<void>): Promise<void> {
    tempHome = await mkdtemp(path.join(os.tmpdir(), "nakama-tg-outbound-"));
    homedirSpy = spyOn(os, "homedir").mockReturnValue(tempHome);
    process.env.NAKAMA_CONFIG_DIR = path.join(tempHome, ".nakama");
    await saveTelegramConfig(owner, { botToken: "1234567890:TEST" });
    await run();
  }

  test("sends to a plain chat", async () => {
    await useTempHome(async () => {
      const calls: Array<{ url: string; body: JsonObject }> = [];

      const adapter = createTelegramOutboundAdapter({
        fetchImpl: asTestFetch(async (input, init) => {
          calls.push({
            body: parseJsonObject(String(init?.body)),
            url: String(input),
          });

          return new Response("ok", { status: 200 });
        }),
      });

      await expect(
        adapter.send({ ...owner, chatIds: [1001], text: "hello" })
      ).resolves.toEqual({
        ok: true,
      });
      expect(calls[0]?.body).toEqual({ chat_id: 1001, text: "hello" });
    });
  });

  test.each([undefined, "HTML"] as const)(
    "sends complete emoji across outbound chunks with parse mode %s",
    async (parseMode) => {
      await useTempHome(async () => {
        const sent: string[] = [];
        const text = "a".repeat(4091) + "😀" + "b".repeat(10);

        const adapter = createTelegramOutboundAdapter({
          fetchImpl: asTestFetch(async (_input, init) => {
            const body = parseJsonObject(String(init?.body));
            sent.push(z.string().parse(body.text));

            return new Response("ok", { status: 200 });
          }),
        });

        await expect(
          adapter.send({ ...owner, chatIds: [1001], parseMode, text })
        ).resolves.toEqual({ ok: true });
        expect(sent.length).toBeGreaterThan(1);
        expect(sent.every((chunk) => chunk.length <= 4096)).toBe(true);
        expect(sent.every((chunk) => chunk.isWellFormed())).toBe(true);
        expect(sent.join("")).toBe(text);
      });
    }
  );

  test("sends to a topic when topicId is provided", async () => {
    await useTempHome(async () => {
      const calls: JsonObject[] = [];

      const adapter = createTelegramOutboundAdapter({
        fetchImpl: asTestFetch(async (_input, init) => {
          calls.push(parseJsonObject(String(init?.body)));

          return new Response("ok", { status: 200 });
        }),
      });

      await expect(
        adapter.send({ ...owner, chatIds: [1001], text: "hello", topicId: 22 })
      ).resolves.toEqual({ ok: true });
      expect(calls[0]).toEqual({
        chat_id: 1001,
        message_thread_id: 22,
        text: "hello",
      });
    });
  });

  test("renders markdown as Telegram HTML when parse mode is requested", async () => {
    await useTempHome(async () => {
      const calls: JsonObject[] = [];

      const adapter = createTelegramOutboundAdapter({
        fetchImpl: asTestFetch(async (_input, init) => {
          calls.push(parseJsonObject(String(init?.body)));

          return new Response("ok", { status: 200 });
        }),
      });

      await expect(
        adapter.send({
          ...owner,
          chatIds: [1001],
          parseMode: "HTML",
          text: "✅ **New payment**\n\nCustomer: [Ahmad](https://example.com)",
        })
      ).resolves.toEqual({ ok: true });

      expect(calls[0]).toEqual({
        chat_id: 1001,
        parse_mode: "HTML",
        text: '✅ <b>New payment</b>\n\nCustomer: <a href="https://example.com">Ahmad</a>',
      });
    });
  });

  test("resends a rejected HTML chunk as plain text", async () => {
    await useTempHome(async () => {
      const calls: JsonObject[] = [];

      const adapter = createTelegramOutboundAdapter({
        fetchImpl: asTestFetch(async (_input, init) => {
          const body = parseJsonObject(String(init?.body));
          calls.push(body);

          return body.parse_mode === "HTML"
            ? new Response("Bad Request: can't parse entities", { status: 400 })
            : new Response("ok", { status: 200 });
        }),
      });

      await expect(
        adapter.send({
          ...owner,
          chatIds: [1001],
          parseMode: "HTML",
          text: "*hello*",
        })
      ).resolves.toEqual({ ok: true });

      expect(calls).toHaveLength(2);
      expect(calls[0]).toEqual({
        chat_id: 1001,
        parse_mode: "HTML",
        text: "<i>hello</i>",
      });
      expect(calls[1]).toEqual({ chat_id: 1001, text: "hello" });
    });
  });

  test("reports the failure when the plain-text resend also fails", async () => {
    await useTempHome(async () => {
      const adapter = createTelegramOutboundAdapter({
        fetchImpl: asTestFetch(
          async () =>
            new Response("Bad Request: chat not found", { status: 400 })
        ),
      });

      await expect(
        adapter.send({
          ...owner,
          chatIds: [1001],
          parseMode: "HTML",
          text: "*hello*",
        })
      ).resolves.toMatchObject({
        error: "Telegram API error (400): Bad Request: chat not found",
        ok: false,
      });
    });
  });

  test("keeps sending to the other chats after one chat fails", async () => {
    await useTempHome(async () => {
      const calls: JsonObject[] = [];

      const adapter = createTelegramOutboundAdapter({
        fetchImpl: asTestFetch(async (_input, init) => {
          const body = parseJsonObject(String(init?.body));
          calls.push(body);

          return body.chat_id === 1001
            ? new Response("Forbidden: bot was blocked by the user", {
                status: 403,
              })
            : new Response("ok", { status: 200 });
        }),
      });

      await expect(
        adapter.send({ ...owner, chatIds: [1001, 1002, 1003], text: "report" })
      ).resolves.toMatchObject({
        error:
          "Telegram API error (403): Forbidden: bot was blocked by the user",
        ok: false,
      });

      expect(calls).toContainEqual({ chat_id: 1002, text: "report" });
      expect(calls).toContainEqual({ chat_id: 1003, text: "report" });
    });
  });
});
