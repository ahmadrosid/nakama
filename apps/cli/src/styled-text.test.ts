import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  clearMacOsThemeSessionCache,
  detectMacOsTheme,
  getCliStatePath,
  serializeStyledLine,
  styledLineFromAnsi,
} from "./styled-text";
import { renderMarkdownLines } from "./virtual-message-list";

describe("detectMacOsTheme", () => {
  let configDir = "";
  let previousConfigDir: string | undefined;

  afterEach(async () => {
    clearMacOsThemeSessionCache();

    if (previousConfigDir === undefined) {
      delete process.env.NAKAMA_CONFIG_DIR;
    } else {
      process.env.NAKAMA_CONFIG_DIR = previousConfigDir;
    }

    if (configDir) {
      await rm(configDir, { force: true, recursive: true });
      configDir = "";
    }
  });

  async function withTempConfigDir(): Promise<void> {
    configDir = await mkdtemp(join(tmpdir(), "nakama-cli-theme-"));
    previousConfigDir = process.env.NAKAMA_CONFIG_DIR;
    process.env.NAKAMA_CONFIG_DIR = configDir;
    clearMacOsThemeSessionCache();
  }

  test("reads defaults once and caches by prefs mtime", async () => {
    await withTempConfigDir();
    let reads = 0;

    const first = await detectMacOsTheme({
      prefsMtimeMs: () => 1000,
      readDefaults: () => {
        reads += 1;

        return "dark";
      },
    });

    expect(first).toBe("dark");
    expect(reads).toBe(1);

    const raw = await readFile(getCliStatePath(), "utf8");
    expect(JSON.parse(raw)).toEqual({
      macosTheme: "dark",
      macosThemePrefsMtimeMs: 1000,
    });

    clearMacOsThemeSessionCache();

    const second = await detectMacOsTheme({
      prefsMtimeMs: () => 1000,
      readDefaults: () => {
        reads += 1;

        return "light";
      },
    });

    expect(second).toBe("dark");
    expect(reads).toBe(1);
  });

  test("re-reads defaults when prefs mtime changes", async () => {
    await withTempConfigDir();
    let reads = 0;

    await detectMacOsTheme({
      prefsMtimeMs: () => 1000,
      readDefaults: () => {
        reads += 1;

        return "dark";
      },
    });

    clearMacOsThemeSessionCache();

    const next = await detectMacOsTheme({
      prefsMtimeMs: () => 2000,
      readDefaults: () => {
        reads += 1;

        return "light";
      },
    });

    expect(next).toBe("light");
    expect(reads).toBe(2);

    const raw = await readFile(getCliStatePath(), "utf8");
    expect(JSON.parse(raw)).toEqual({
      macosTheme: "light",
      macosThemePrefsMtimeMs: 2000,
    });
  });

  test("uses in-memory session cache without re-reading disk or defaults", async () => {
    await withTempConfigDir();
    let reads = 0;

    await detectMacOsTheme({
      prefsMtimeMs: () => 1000,
      readDefaults: () => {
        reads += 1;

        return "dark";
      },
    });

    const again = await detectMacOsTheme({
      prefsMtimeMs: () => {
        throw new Error("prefs should not be read again in-session");
      },
      readDefaults: () => {
        reads += 1;

        return "light";
      },
    });

    expect(again).toBe("dark");
    expect(reads).toBe(1);
  });

  test("calls defaults when prefs mtime is unavailable", async () => {
    await withTempConfigDir();
    let reads = 0;

    const theme = await detectMacOsTheme({
      prefsMtimeMs: () => null,
      readDefaults: () => {
        reads += 1;

        return "light";
      },
    });

    expect(theme).toBe("light");
    expect(reads).toBe(1);

    const raw = await readFile(getCliStatePath(), "utf8");
    expect(JSON.parse(raw)).toEqual({ macosTheme: "light" });
  });
});

test("a styled segment does not change the text after it", () => {
  const segments = [
    { style: { bold: true }, text: "Owner:" },
    { text: " Dina runs " },
    { style: { color: "yellow" as const }, text: "bun test" },
    { style: { dim: true }, text: " first" },
  ];

  // Reading the bytes back as a terminal does gives the same styles.
  expect(styledLineFromAnsi(serializeStyledLine({ segments }))).toEqual({
    segments,
  });
});

test.each([
  ["**run `bun test` first**", " first", { bold: true }],
  ["*see [docs](http://x.y) now*", " now", { italic: true }],
  ["**see [docs](http://x.y) now**", " now", { bold: true }],
  ["**run `bun test`** first", " first", undefined],
])(
  "text after a nested style keeps the outer style: %s",
  (markdown, text, style) => {
    const [line] = renderMarkdownLines(markdown, 80);
    const { segments } = styledLineFromAnsi(serializeStyledLine(line));

    const tail = segments.find((segment) => segment.text.trimEnd() === text);

    expect(tail).toBeDefined();
    expect(tail?.style).toEqual(style);
  }
);
