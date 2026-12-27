import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { readToolSource } from "./tool-source";

describe("readToolSource", () => {
  let configDir: string;
  let toolsDir: string;
  const previousConfigDir = process.env.NAKAMA_CONFIG_DIR;

  beforeEach(async () => {
    configDir = path.join(import.meta.dir, ".test-config");
    toolsDir = path.join(configDir, "tools");
    await rm(configDir, { force: true, recursive: true });
    await mkdir(toolsDir, { recursive: true });
    process.env.NAKAMA_CONFIG_DIR = configDir;
  });

  afterEach(async () => {
    if (previousConfigDir === undefined) {
      delete process.env.NAKAMA_CONFIG_DIR;
    } else {
      process.env.NAKAMA_CONFIG_DIR = previousConfigDir;
    }

    await rm(configDir, { force: true, recursive: true });
  });

  test("reads javascript tool modules from the tools directory", async () => {
    await writeFile(
      path.join(toolsDir, "echo.js"),
      'export async function run() { return "ok"; }',
      "utf8"
    );

    const source = await readToolSource({
      createdAt: new Date().toISOString(),
      description: "Echo",
      handlerConfig: { modulePath: "echo.js" },
      handlerType: "javascript",
      id: "tool_echo",
      name: "echo",
      updatedAt: new Date().toISOString(),
    });

    expect(source.path).toBe("echo.js");
    expect(source.language).toBe("javascript");
    expect(source.content).toContain('return "ok"');
  });

  test("rejects unmapped built-in names", async () => {
    for (const name of [
      "missing_tool",
      "toString",
      "constructor",
      "__proto__",
    ]) {
      await expect(
        readToolSource({
          createdAt: new Date().toISOString(),
          description: "Unmapped tool",
          handlerConfig: {},
          handlerType: "builtin",
          id: "tool_unmapped",
          name,
          updatedAt: new Date().toISOString(),
        })
      ).rejects.toMatchObject({ status: 404 });
    }
  });
});
