import { afterEach, describe, expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  mergeSendInput,
  parseImageLine,
  resolveAllowedImagePath,
} from "./image-input";

const tinyPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

const originalCwd = process.cwd();

const originalConfigDir = process.env.NAKAMA_CONFIG_DIR;

afterEach(() => {
  process.chdir(originalCwd);

  if (originalConfigDir === undefined) {
    delete process.env.NAKAMA_CONFIG_DIR;
  } else {
    process.env.NAKAMA_CONFIG_DIR = originalConfigDir;
  }
});

describe("resolveAllowedImagePath", () => {
  test("allows a path under NAKAMA_CONFIG_DIR", async () => {
    const configDir = await mkdtemp(join(tmpdir(), "nakama-cfg-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;
    const nested = join(configDir, "uploads");
    await mkdir(nested);
    await writeFile(join(nested, "shot.png"), tinyPng);

    expect(resolveAllowedImagePath(join(nested, "shot.png"))).toBe(
      realpathSync(join(nested, "shot.png"))
    );
  });

  test("rejects a sibling path that only shares a string prefix with cwd", async () => {
    const parent = await mkdtemp(join(tmpdir(), "nakama-cli-pfx-"));
    const cwdRoot = join(parent, "fo");
    const sibling = join(parent, "foo");
    await mkdir(cwdRoot);
    await mkdir(sibling);
    process.chdir(cwdRoot);
    process.env.NAKAMA_CONFIG_DIR = await mkdtemp(
      join(tmpdir(), "nakama-cfg-")
    );
    await writeFile(join(sibling, "shot.png"), tinyPng);

    expect(() => resolveAllowedImagePath(join(sibling, "shot.png"))).toThrow(
      /outside allowed directories/i
    );
  });
});

describe("parseImageLine", () => {
  test("parses image path with message under cwd", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nakama-cli-"));
    process.chdir(dir);
    await writeFile(join(dir, "test.png"), tinyPng);

    const result = await parseImageLine("@./test.png what is this?");

    expect(result).toEqual({
      images: [{ data: tinyPng.toString("base64"), mediaType: "image/png" }],
      message: "what is this?",
    });
  });

  test("rejects image paths outside the allowlist", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nakama-cli-"));
    process.chdir(dir);
    process.env.NAKAMA_CONFIG_DIR = await mkdtemp(
      join(tmpdir(), "nakama-cfg-")
    );

    await expect(parseImageLine("@/etc/hosts look")).rejects.toThrow(
      /outside allowed directories/i
    );
  });
});

test.each([
  "@dina can you check the build?",
  "@nakama/core fails to build",
  "@src/index.ts explain this file",
])("sends %j as text", async (line) => {
  expect(await parseImageLine(line)).toBeNull();
});

test.each(["@missing.png look", "@./missing look", "@~/missing look"])(
  "still refuses the file in %j",
  async (line) => {
    await expect(parseImageLine(line)).rejects.toThrow();
  }
);

test.each([
  "@shot.png look",
  "@shot.png, look",
  "@./shot.png: look",
  "@latest look",
])("attaches the image in %j", async (line) => {
  const dir = await mkdtemp(join(tmpdir(), "nakama-cli-"));
  process.chdir(dir);
  await writeFile(join(dir, "shot.png"), tinyPng);
  await symlink("shot.png", join(dir, "latest"));

  expect(await parseImageLine(line)).toEqual({
    images: [{ data: tinyPng.toString("base64"), mediaType: "image/png" }],
    message: "look",
  });
});

test.each(["@photo.heic look", "@diagram.svg, look"])(
  "refuses the unsupported image in %j",
  async (line) => {
    const dir = await mkdtemp(join(tmpdir(), "nakama-cli-"));
    process.chdir(dir);
    await writeFile(join(dir, "photo.heic"), "x");
    await writeFile(join(dir, "diagram.svg"), "x");

    await expect(parseImageLine(line)).rejects.toThrow();
  }
);

test("refuses a link to an image outside the allowlist", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nakama-cli-"));
  const outside = await mkdtemp(join(tmpdir(), "nakama-out-"));
  process.chdir(dir);
  process.env.NAKAMA_CONFIG_DIR = await mkdtemp(join(tmpdir(), "nakama-cfg-"));
  await writeFile(join(outside, "shot.png"), tinyPng);
  await symlink(join(outside, "shot.png"), join(dir, "latest"));

  await expect(parseImageLine("@latest look")).rejects.toThrow(
    /outside allowed directories/i
  );
});

describe("mergeSendInput", () => {
  test("prefers path-based input over clipboard images", () => {
    const fromPath = {
      images: [{ data: "abc", mediaType: "image/png" }],
      message: "from file",
    };

    expect(
      mergeSendInput("ignored", {
        fromPath,
        promptImages: [{ data: "def", mediaType: "image/jpeg" }],
      })
    ).toBe(fromPath);
  });
});
