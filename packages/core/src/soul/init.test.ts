import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initSoulDirectory, isLegacySoulPlaceholder } from "./init";
import { loadSoulStack } from "./load";

describe("isLegacySoulPlaceholder", () => {
  test("detects old scaffold markers", () => {
    expect(isLegacySoulPlaceholder("# Your Name\n\n[Belief 1]")).toBe(true);
    expect(isLegacySoulPlaceholder("")).toBe(true);
    expect(isLegacySoulPlaceholder("   ")).toBe(true);
  });
});

describe("initSoulDirectory seeding", () => {
  test("a new memory file holds no text for the model to fill in", async () => {
    const directory = await mkdtemp(join(tmpdir(), "nakama-soul-memory-"));

    try {
      await initSoulDirectory(directory);

      // Everything in this file goes into the prompt as a memory.
      const memory = await readFile(join(directory, "MEMORY.md"), "utf8");
      const facts = memory.split("\n").filter((line) => /^[^#\s-]/.test(line));

      expect(facts).toEqual([]);
      expect(memory).not.toMatch(/\[[^\]]+\]/);
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  test("upgrades legacy placeholder SOUL.md", async () => {
    const directory = await mkdtemp(join(tmpdir(), "nakama-soul-legacy-"));

    try {
      await writeFile(
        join(directory, "SOUL.md"),
        "# Your Name\n\n[Belief 1]\n",
        "utf8"
      );
      await initSoulDirectory(directory);

      const soul = await readFile(join(directory, "SOUL.md"), "utf8");
      expect(soul).not.toContain("# Your Name");
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  test("does not overwrite customized SOUL.md", async () => {
    const directory = await mkdtemp(join(tmpdir(), "nakama-soul-custom-"));

    try {
      await writeFile(
        join(directory, "SOUL.md"),
        "# My Custom Bot\n\nCustom identity.\n",
        "utf8"
      );
      await initSoulDirectory(directory);

      expect(await readFile(join(directory, "SOUL.md"), "utf8")).toBe(
        "# My Custom Bot\n\nCustom identity.\n"
      );
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  test("creates full stack for first install", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "nakama-soul-first-install-")
    );

    try {
      const result = await initSoulDirectory(directory);
      const stack = await loadSoulStack(directory);

      expect(result.created).toEqual([
        "SOUL.md",
        "STYLE.md",
        "INSTRUCTIONS.md",
        "MEMORY.md",
        "examples/good-outputs.md",
        "examples/bad-outputs.md",
      ]);
      expect(stack.files.soul?.trim().length).toBeGreaterThan(0);
      expect(stack.loaded.length).toBeGreaterThan(0);
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });
});
