import { afterEach, expect, spyOn, test } from "bun:test";
import {
  saveScreenshot,
  startRecording,
} from "@/components/chat/code-simulator-dock";

const spies: Array<{ mockRestore: () => void }> = [];

const originalRecorder = globalThis.MediaRecorder;

afterEach(() => {
  for (const spy of spies.splice(0)) {
    spy.mockRestore();
  }

  Reflect.set(globalThis, "MediaRecorder", originalRecorder);
});

/** A MediaRecorder that hands back one chunk on stop. */
function fakeRecorder(supported: string[]) {
  const made: Array<{ mimeType: string }> = [];

  Reflect.set(
    globalThis,
    "MediaRecorder",
    class {
      static isTypeSupported = (type: string) => supported.includes(type);
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      state = "inactive";

      constructor(_stream: MediaStream, options: { mimeType: string }) {
        made.push(options);
      }

      start() {
        this.state = "recording";
      }

      stop() {
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob(["video"]) });
        this.onstop?.();
      }
    }
  );

  return made;
}

/** Collects the file names that download links save. */
function savedFiles() {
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

  return saved;
}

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

test("Record saves an MP4 named for the iPhone and frees the stream", () => {
  const made = fakeRecorder(["video/mp4;codecs=avc1", "video/webm"]);
  const saved = savedFiles();
  const canvas = document.createElement("canvas");
  const stopped: string[] = [];
  const track = { stop: () => stopped.push("track") };

  spies.push(
    // The recorder reads only getTracks from the stream.
    spyOn(canvas, "captureStream").mockReturnValue(
      Object.assign(Object.create(null), { getTracks: () => [track] })
    )
  );

  let ended = false;

  const recorder = startRecording(canvas, "iPhone 17 Pro", () => {
    ended = true;
  });

  expect(made.map((options) => options.mimeType)).toEqual([
    "video/mp4;codecs=avc1",
  ]);

  recorder?.stop();

  expect(ended).toBe(true);
  expect(stopped).toEqual(["track"]);
  expect(saved).toHaveLength(1);
  expect(saved[0]?.startsWith("iPhone 17 Pro ")).toBe(true);
  expect(saved[0]?.endsWith(".mp4")).toBe(true);
});

test("Record does nothing when no video type is supported", () => {
  fakeRecorder([]);

  expect(
    startRecording(document.createElement("canvas"), "iPhone", () => undefined)
  ).toBeNull();
});
