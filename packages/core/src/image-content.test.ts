import { describe, expect, test } from "bun:test";
import type { ChatMessage } from "./contract";
import {
  formatImageDescriptionText,
  resolveMessagesForNonVisionProvider,
  resolveUserContentForNonVisionProvider,
} from "./image-content";

const tinyPngBase64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("resolveUserContentForNonVisionProvider", () => {
  // A text-only model reads the stored label as a caption that the user typed.
  test.each([
    ["old history", formatImageDescriptionText("A red square.")],
    [
      "an image part",
      [
        {
          data: tinyPngBase64,
          description: "A red square.",
          mediaType: "image/png" as const,
          type: "image" as const,
        },
      ],
    ],
  ])("does not send the bare image label from %s", (_name, content) => {
    const result = resolveUserContentForNonVisionProvider(content);

    expect(result).toEndWith("A red square.");
    expect(result).not.toBe(formatImageDescriptionText("A red square."));
  });

  test("gives old [Image] text the same text as an image part", () => {
    const fromImage = resolveUserContentForNonVisionProvider([
      {
        data: tinyPngBase64,
        description: "A chart.",
        mediaType: "image/png",
        type: "image",
      },
    ]);

    expect(
      resolveUserContentForNonVisionProvider([
        { text: "[Image]\nA chart.", type: "text" },
      ])
    ).toEqual(fromImage);
    expect(resolveUserContentForNonVisionProvider("[Image]\nA chart.")).toEqual(
      fromImage
    );
  });

  test("keeps plain user text", () => {
    expect(resolveUserContentForNonVisionProvider("What is this?")).toBe(
      "What is this?"
    );
  });
});

describe("resolveMessagesForNonVisionProvider", () => {
  test("maps only user messages", () => {
    const messages: ChatMessage[] = [
      {
        content: [
          {
            data: tinyPngBase64,
            description: "A chart.",
            mediaType: "image/png",
            type: "image",
          },
        ],
        role: "user",
      },
      { content: "Looks like a chart.", role: "assistant" },
    ];

    expect(resolveMessagesForNonVisionProvider(messages)).toEqual([
      { content: expect.stringContaining("A chart."), role: "user" },
      { content: "Looks like a chart.", role: "assistant" },
    ]);
  });
});
