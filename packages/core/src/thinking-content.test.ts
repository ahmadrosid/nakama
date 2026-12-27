import { describe, expect, test } from "bun:test";
import { extractThinkingFromProviderContent } from "./thinking-content";

describe("extractThinkingFromProviderContent", () => {
  test("joins OpenAI reasoning summaries", () => {
    const text = extractThinkingFromProviderContent([
      {
        summary: [{ text: "Reasoning trace.", type: "summary_text" }],
        type: "reasoning",
      },
    ]);

    expect(text).toBe("Reasoning trace.");
  });
});
