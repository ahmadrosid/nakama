import { describe, expect, test } from "bun:test";
import { splitMessageChunks, truncateForChannel } from "./message-format";

describe("truncateForChannel", () => {
  test("truncates long whatsapp messages to 4096", () => {
    const text = "x".repeat(5000);
    const truncated = truncateForChannel(text, "whatsapp");

    expect(truncated.length).toBeLessThanOrEqual(4096);
    expect(truncated).toContain("truncated");
  });
});

describe("truncateForChannel", () => {
  test("keeps an emoji whole at the cut", () => {
    // The emoji sits across the raw cut position (4096 minus the suffix).
    const cut = 4096 - "\n\n… (truncated)".length;
    const text = `${"a".repeat(cut - 1)}😀${"b".repeat(1000)}`;
    const result = truncateForChannel(text, "whatsapp");

    expect(result.isWellFormed()).toBe(true);
    expect(result.length).toBeLessThanOrEqual(4096);
    expect(result.startsWith(`${"a".repeat(cut - 1)}\n`)).toBe(true);
  });
});

describe("splitMessageChunks", () => {
  test("keeps a flag emoji whole at a hard cut", () => {
    // Two code points: the raw cut falls between them.
    const text = `${"a".repeat(94)}🇮🇩${"b".repeat(10)}`;
    const chunks = splitMessageChunks(text, 100);

    expect(chunks).toEqual(["a".repeat(94), `🇮🇩${"b".repeat(10)}`]);
  });

  test("keeps chunks in the limit when a code fence line is very long", () => {
    const text = `\`\`\`${"x".repeat(300)}\n${"code ".repeat(100)}\n\`\`\``;
    const chunks = splitMessageChunks(text, 100);

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= 100)).toBe(true);
  });

  test("splits oversized messages", () => {
    const chunks = splitMessageChunks("a".repeat(5000), 1000);

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= 1000)).toBe(true);
    expect(chunks.join("")).toBe("a".repeat(5000));
  });

  test.each([2, 4096])(
    "keeps complete emoji in chunks limited to %i code units",
    (maxLength) => {
      const text = "a".repeat(Math.max(0, maxLength - 5)) + "😀".repeat(10);
      const chunks = splitMessageChunks(text, maxLength);

      expect(chunks.length).toBeGreaterThan(1);
      expect(chunks.every((chunk) => chunk.length <= maxLength)).toBe(true);
      expect(chunks.every((chunk) => chunk.isWellFormed())).toBe(true);
      expect(chunks.join("")).toBe(text);
    }
  );

  test.each([4096])(
    "keeps an emoji whole at a hard cut for limit %d",
    (limit) => {
      // The emoji sits across the raw cut position for this limit.
      const text = `${"a".repeat(limit - 5)}😀${"b".repeat(10)}`;
      const chunks = splitMessageChunks(text, limit);

      expect(chunks.length).toBe(2);
      expect(chunks.every((chunk) => chunk.isWellFormed())).toBe(true);
      expect(chunks.every((chunk) => chunk.length <= limit)).toBe(true);
      expect(chunks.join("")).toBe(text);
    }
  );

  test("keeps every emoji whole in a long emoji run", () => {
    const text = `a${"😀".repeat(3000)}`;
    const chunks = splitMessageChunks(text, 1000);

    expect(chunks.every((chunk) => chunk.isWellFormed())).toBe(true);
    expect(chunks.every((chunk) => chunk.length <= 1000)).toBe(true);
    expect(chunks.join("")).toBe(text);
  });

  test("keeps an emoji whole at a hard cut inside a code fence", () => {
    const code = `${"a".repeat(91)}😀${"b".repeat(150)}`;
    const chunks = splitMessageChunks(`\`\`\`\n${code}\n\`\`\``, 100);

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.isWellFormed())).toBe(true);
    expect(chunks.every((chunk) => chunk.length <= 100)).toBe(true);
    expect(chunks.join("").replaceAll("`", "").replaceAll("\n", "")).toBe(code);
  });

  test("does not open a fence for a one-line code span", () => {
    const prose = Array.from({ length: 20 }, (_, index) => `Line ${index}.`);
    const text = ["```npm install foo```", ...prose].join("\n");
    const chunks = splitMessageChunks(text, 60);

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.slice(1).some((chunk) => chunk.includes("```"))).toBe(false);
  });

  test("keeps an inner ``` inside a ```` fence and closes with ````", () => {
    const lines = Array.from({ length: 20 }, (_, index) => `line ${index}`);
    const text = ["````md", "```", ...lines, "```", "````"].join("\n");
    const chunks = splitMessageChunks(text, 60);

    expect(chunks.length).toBeGreaterThan(1);

    for (const chunk of chunks) {
      expect(chunk.startsWith("````md\n")).toBe(true);
      expect(chunk.endsWith("\n````")).toBe(true);
    }
  });

  test("splits at a space when a paragraph has no newline", () => {
    const words = Array.from({ length: 100 }, (_, index) => `word${index}`);
    const chunks = splitMessageChunks(words.join(" "), 60);

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= 60)).toBe(true);
    expect(chunks.join(" ").split(" ")).toEqual(words);
  });

  test("closes and reopens a code fence across chunks", () => {
    const codeLines = Array.from({ length: 30 }, (_, index) =>
      index % 2 === 0 ? `const value${index} = ${index};` : `  call(${index});`
    );

    const text = ["Intro", "```ts", ...codeLines, "```", "Outro"].join("\n");
    const chunks = splitMessageChunks(text, 120);

    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.every((chunk) => chunk.length <= 120)).toBe(true);

    for (const chunk of chunks) {
      const fenceLines = chunk
        .split("\n")
        .filter((line) => line.trim().startsWith("```"));

      expect(fenceLines.length % 2).toBe(0);
    }

    expect(chunks.slice(1).every((chunk) => chunk.startsWith("```ts\n"))).toBe(
      true
    );

    const deliveredLines = chunks.flatMap((chunk) => chunk.split("\n"));

    expect(deliveredLines.filter((line) => codeLines.includes(line))).toEqual(
      codeLines
    );
    expect(chunks.at(-1)?.endsWith("```\nOutro")).toBe(true);
  });
});
