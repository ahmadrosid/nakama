import { describe, expect, test } from "bun:test";
import { extractMarkdownHeadings } from "./markdown-toc";

describe("extractMarkdownHeadings", () => {
  test("skips comments inside a shorter fence nested in a longer one", () => {
    const markdown = [
      "# Setup",
      "````md",
      "```bash",
      "# install deps",
      "```",
      "````",
      "## Usage",
    ].join("\n");

    expect(extractMarkdownHeadings(markdown).map((h) => h.text)).toEqual([
      "Setup",
      "Usage",
    ]);
  });
});
