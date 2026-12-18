import { describe, expect, test } from "bun:test";
import {
  extractMarkdownHeadings,
  findActiveHeadingIndex,
} from "./markdown-toc";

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

  test("keeps headings after a line of triple-backtick inline code", () => {
    const markdown = [
      "# Setup",
      "```npm i``` installs deps",
      "## Usage",
      "```bun i``` is faster",
      "## Deploy",
    ].join("\n");

    expect(extractMarkdownHeadings(markdown).map((h) => h.text)).toEqual([
      "Setup",
      "Usage",
      "Deploy",
    ]);
  });
});

describe("findActiveHeadingIndex", () => {
  function renderHeadings(tops: number[]) {
    const root = document.createElement("div");
    root.innerHTML = "<h1>Setup</h1><h2>Usage</h2><h2>Usage</h2>";
    root.querySelectorAll("h1, h2").forEach((element, index) => {
      element.getBoundingClientRect = () =>
        new DOMRect(0, tops[index] ?? 0, 0, 0);
    });

    return root;
  }

  const headings = extractMarkdownHeadings(
    ["# Setup", "## Usage", "## Usage"].join("\n")
  );

  test("picks the last heading scrolled past the offset", () => {
    expect(
      findActiveHeadingIndex(renderHeadings([-400, 80, 600]), headings, 100)
    ).toBe(1);
  });

  test("keeps the first heading current before any reaches the offset", () => {
    expect(
      findActiveHeadingIndex(renderHeadings([300, 700, 900]), headings, 100)
    ).toBe(0);
  });

  test("tells repeated headings apart by occurrence", () => {
    expect(
      findActiveHeadingIndex(renderHeadings([-900, -500, 40]), headings, 100)
    ).toBe(2);
  });
});
