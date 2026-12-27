import { describe, expect, test } from "bun:test";
import type { ChatMessage } from "./contract";
import {
  formatImageDescriptionText,
  replaceImagePartsWithDescriptions,
  resolveMessagesForNonVisionProvider,
  resolveUserContentForNonVisionProvider,
} from "./image-content";

const tinyPngBase64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("replaceImagePartsWithDescriptions", () => {
  test("annotates image parts with descriptions", () => {
    const result = replaceImagePartsWithDescriptions(
      [
        { text: "What is this?", type: "text" },
        { data: tinyPngBase64, mediaType: "image/png", type: "image" },
      ],
      ["A red square on white background."]
    );

    expect(result).toEqual([
      { text: "What is this?", type: "text" },
      {
        data: tinyPngBase64,
        description: "A red square on white background.",
        mediaType: "image/png",
        type: "image",
      },
    ]);
  });
});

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

  test("converts described image parts to text", () => {
    const result = resolveUserContentForNonVisionProvider([
      { text: "What is this?", type: "text" },
      {
        data: tinyPngBase64,
        description: "A red square.",
        mediaType: "image/png",
        type: "image",
      },
    ]);

    expect(result).toEqual([
      { text: "What is this?", type: "text" },
      { text: expect.stringContaining("A red square."), type: "text" },
    ]);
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
