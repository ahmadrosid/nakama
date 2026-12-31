import { describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { withTempHome } from "./test-helpers";
import { ThreadStore } from "./thread-store";

describe("ThreadStore ownership", () => {
  test("loads legacy lookup-map values as owned thread ids", async () => {
    await withTempHome(async (homeDir) => {
      const filePath = path.join(
        homeDir,
        ".nakama",
        "discord",
        "chat-threads.json"
      );

      await mkdir(path.dirname(filePath), { recursive: true });
      await writeFile(
        filePath,
        `${JSON.stringify({ "g:guild_channel_1:u:424242424242424242": "thread_old" }, null, 2)}\n`
      );

      const store = new ThreadStore(filePath);
      await store.load();

      expect(store.hasThreadId("thread_old")).toBe(true);
    });
  });

  test("persists owned threads as a JSON array", async () => {
    await withTempHome(async (homeDir) => {
      const filePath = path.join(
        homeDir,
        ".nakama",
        "discord",
        "chat-threads.json"
      );

      const store = new ThreadStore(filePath);
      await store.load();
      store.add("thread_a");
      await store.save();

      const reloaded = new ThreadStore(filePath);
      await reloaded.load();
      expect(reloaded.hasThreadId("thread_a")).toBe(true);
      expect(JSON.parse(await Bun.file(filePath).text())).toEqual(["thread_a"]);
    });
  });
});
