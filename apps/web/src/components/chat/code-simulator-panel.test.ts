import { afterEach, expect, spyOn, test } from "bun:test";
import { saveScreenshot } from "@/components/chat/code-simulator-panel";

const spies: Array<{ mockRestore: () => void }> = [];

afterEach(() => {
  for (const spy of spies.splice(0)) {
    spy.mockRestore();
  }
});

function canvasWith(width: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  const types: string[] = [];

  spies.push(
    spyOn(canvas, "toBlob").mockImplementation((done, type) => {
      types.push(type ?? "");
      done(new Blob(["png"], { type }));
    })
  );

  return { canvas, types };
}

test("Screenshot saves the last frame as a PNG named for the iPhone", () => {
  const saved: string[] = [];

  const create = document.createElement.bind(document);

  spies.push(
    spyOn(document, "createElement").mockImplementation(
      (tag: string, options?: ElementCreationOptions) => {
        const element = create(tag, options);

        if (element instanceof window.HTMLAnchorElement) {
          element.click = () => saved.push(element.download);
        }

        return element;
      }
    )
  );

  const { canvas, types } = canvasWith(1206);
  saveScreenshot(canvas, "iPhone 17 Pro");

  expect(types).toEqual(["image/png"]);
  expect(saved).toHaveLength(1);
  expect(saved[0]?.startsWith("iPhone 17 Pro ")).toBe(true);
  expect(saved[0]?.endsWith(".png")).toBe(true);
});

test("Screenshot saves nothing before a frame is drawn", () => {
  const { canvas, types } = canvasWith(0);
  saveScreenshot(canvas);
  saveScreenshot(null);

  expect(types).toEqual([]);
});
