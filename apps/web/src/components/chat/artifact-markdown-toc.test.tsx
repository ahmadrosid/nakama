import { afterEach, expect, test } from "bun:test";
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { ArtifactMarkdownTocRail } from "@/components/chat/artifact-markdown-toc";
import { extractMarkdownHeadings } from "@/lib/markdown-toc";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

async function renderRail(markdown: string) {
  const container = document.createElement("div");
  const content = document.createElement("div");
  content.innerHTML = "<h1>Setup</h1><h2>Usage</h2>";
  document.body.append(container, content);
  const contentRef = createRef<HTMLElement>();
  contentRef.current = content;
  const root = createRoot(container);

  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
    content.remove();
  });

  await act(async () => {
    root.render(
      <ArtifactMarkdownTocRail
        contentRef={contentRef}
        headings={extractMarkdownHeadings(markdown)}
      />
    );
  });

  return { container, content };
}

test("rail lists real headings and scrolls to the one clicked", async () => {
  const { container, content } = await renderRail(
    ["# Setup", "````md", "# My project", "````", "## Usage"].join("\n")
  );

  const buttons = Array.from(
    container.querySelectorAll<HTMLButtonElement>("nav button")
  );

  expect(buttons.map((button) => button.textContent)).toEqual([
    "Setup",
    "Usage",
  ]);
  expect(buttons[0]?.getAttribute("aria-current")).toBe("location");

  const scrolledTo: Array<string | null> = [];
  const usage = content.querySelector<HTMLElement>("h2");

  if (usage) {
    usage.scrollIntoView = () => {
      scrolledTo.push(usage.textContent);
    };
  }

  await act(async () => {
    buttons[1]?.click();
  });

  expect(scrolledTo).toEqual(["Usage"]);
});

test("rail renders nothing for a single heading", async () => {
  const { container } = await renderRail("# Setup\n\nOnly a title.");

  expect(container.querySelector("nav")).toBeNull();
});
