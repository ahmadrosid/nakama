import { describe, expect, test } from "bun:test";
import { createInteractionMessenger } from "./messenger";

async function sendThroughInteraction(text: string): Promise<string[]> {
  const sent: string[] = [];

  const messenger = createInteractionMessenger(
    async (content) => {
      sent.push(content);
    },
    async (content) => {
      sent.push(content);
    }
  );

  await messenger.send(text);

  return sent;
}

describe("createInteractionMessenger send", () => {
  test("keeps an emoji whole at the 2000 character limit", async () => {
    const sent = await sendThroughInteraction(
      `${"a".repeat(1999)}😀${"b".repeat(10)}`
    );

    expect(sent.length).toBeGreaterThan(1);

    for (const chunk of sent) {
      expect(chunk.length).toBeLessThanOrEqual(2000);
      expect(chunk.isWellFormed()).toBe(true);
    }

    expect(sent.join("")).toContain("😀");
  });

  test("edit keeps an emoji whole at the 2000 character limit", async () => {
    const sent: string[] = [];

    const messenger = createInteractionMessenger(
      async () => {},
      async (content) => {
        sent.push(content);
      }
    );

    await messenger.edit("interaction", `${"a".repeat(1999)}😀`);

    expect(sent).toHaveLength(1);
    expect(sent[0]!.length).toBeLessThanOrEqual(2000);
    expect(sent[0]!.isWellFormed()).toBe(true);
  });

  test("closes and reopens a code block split across messages", async () => {
    const lines = Array.from(
      { length: 120 },
      (_, index) => `const value${index} = ${index};`
    );

    const sent = await sendThroughInteraction(
      `\`\`\`ts\n${lines.join("\n")}\n\`\`\``
    );

    expect(sent.length).toBeGreaterThan(1);

    for (const chunk of sent) {
      expect(chunk.length).toBeLessThanOrEqual(2000);
      expect(chunk.startsWith("```ts\n")).toBe(true);
      expect(chunk.endsWith("\n```")).toBe(true);
    }
  });
});
