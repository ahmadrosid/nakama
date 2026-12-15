import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "@/context/theme-context";
import { MessageResponse } from "./message";

const container = document.createElement("div");

const root = createRoot(container);

afterEach(async () => {
  await act(async () => root.render(null));
});

async function render(text: string): Promise<void> {
  await act(async () => {
    root.render(
      <ThemeProvider>
        <MessageResponse>{text}</MessageResponse>
      </ThemeProvider>
    );
  });
}

/** The math plugin arrives from a dynamic import, so give it a turn to land. */
async function settle(): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    if (container.querySelector(".katex")) {
      return;
    }
  }
}

describe("MessageResponse math", () => {
  test("renders a formula once the lazy KaTeX plugin loads", async () => {
    await render("$$a^2 + b^2 = c^2$$");
    await settle();

    expect(container.querySelector(".katex")).not.toBeNull();
  });

  test("renders inline single-dollar math", async () => {
    await render("since $1^0 = 1$ by definition");
    await settle();

    expect(container.querySelector(".katex")).not.toBeNull();
  });

  test("leaves a lone dollar price alone, without a math stylesheet", async () => {
    await render("plain **bold** text with a $5 price");

    expect(container.querySelector(".katex")).toBeNull();
    expect(
      document.querySelector('link[href*="katex"], style[data-katex]')
    ).toBeNull();
  });

  test("leaves a pair of prices alone", async () => {
    await render("it costs $5 and the second one $10 today");

    expect(container.querySelector(".katex")).toBeNull();
  });
});
