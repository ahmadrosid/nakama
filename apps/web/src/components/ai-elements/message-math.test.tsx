import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { MessageResponse } from "@/components/ai-elements/message";
import { ThemeContext } from "@/context/theme-context-shared";

const renderMath = (tex: string) =>
  renderToStaticMarkup(
    <ThemeContext.Provider
      value={{
        resolvedTheme: "light",
        setTheme: () => undefined,
        theme: "light",
        toggleTheme: () => undefined,
      }}
    >
      <MessageResponse>{`$$\n${tex}\n$$`}</MessageResponse>
    </ThemeContext.Provider>
  );

afterEach(() => {
  Reflect.deleteProperty(Object.prototype, "trust");
});

test("math ignores a trust setting inherited from Object.prototype", () => {
  // oxlint-disable-next-line no-extend-native -- the test needs a polluted prototype
  Object.defineProperty(Object.prototype, "trust", {
    configurable: true,
    value: true,
    writable: true,
  });

  const html = renderMath(String.raw`\href{https://evil.example}{x}`);

  expect(html).toContain('class="katex"');
  expect(html).not.toContain('href="https://evil.example"');
});

// The stylesheet and the renderer resolve katex separately, and class names
// changed in 0.18. Two versions at once leave math without layout.
test("the imported katex stylesheet matches the rendered math", () => {
  const css = readFileSync(
    Bun.resolveSync("katex/dist/katex.min.css", import.meta.dir),
    "utf8"
  );

  const strut = renderMath("x^2").match(/class="((?:katex-)?strut)"/)?.[1];

  expect(strut).toBeDefined();
  expect(css).toContain(`.${strut}{`);
});
