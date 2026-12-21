import { afterEach, beforeEach, expect, test } from "bun:test";
import { createH264Player } from "@/lib/h264-player";

type Decoded = { type: string; data: Uint8Array };

let configured: string[] = [];

let decoded: Decoded[] = [];

const original = {
  chunk: globalThis.EncodedVideoChunk,
  decoder: globalThis.VideoDecoder,
};

beforeEach(() => {
  configured = [];
  decoded = [];

  // The player calls only configure, decode, close, state and decodeQueueSize.
  Reflect.set(
    globalThis,
    "VideoDecoder",
    class {
      state = "unconfigured";
      decodeQueueSize = 0;

      configure(config: { codec: string }) {
        configured.push(config.codec);
        this.state = "configured";
      }

      decode(chunk: Decoded) {
        decoded.push(chunk);
      }

      close() {
        this.state = "closed";
      }
    }
  );

  // The player reads back only type and data from a chunk.
  Reflect.set(
    globalThis,
    "EncodedVideoChunk",
    class {
      type: string;
      data: Uint8Array;

      constructor(init: { type: string; data: Uint8Array }) {
        this.type = init.type;
        this.data = init.data;
      }
    }
  );
});

afterEach(() => {
  Reflect.set(globalThis, "VideoDecoder", original.decoder);
  Reflect.set(globalThis, "EncodedVideoChunk", original.chunk);
});

const nal = (...bytes: number[]) => [0, 0, 0, 1, ...bytes];

const sps = nal(0x67, 0x64, 0x00, 0x32, 0xac);

const pps = nal(0x68, 0xee);

const idr = nal(0x65, 0x88, 0x84);

const slice = nal(0x41, 0x9a);

const bytes = (...parts: number[][]) => new Uint8Array(parts.flat());

test("the player waits for a key frame, then decodes one frame per slice", () => {
  const player = createH264Player(
    () => undefined,
    () => undefined
  );

  // A P frame before any key frame cannot decode.
  player.push(bytes(slice, sps), false);
  expect(decoded).toEqual([]);

  player.push(bytes(pps, idr, slice, slice, nal(0x09)), false);

  expect(configured).toEqual(["avc1.640032"]);
  expect(decoded.map((chunk) => chunk.type)).toEqual(["key", "delta", "delta"]);
  // The key frame carries its SPS and PPS, each with a 4-byte start code.
  expect([...decoded[0].data]).toEqual([...sps, ...pps, ...idr]);
});

test("a reset drops delta frames until the next key frame", () => {
  const player = createH264Player(
    () => undefined,
    () => undefined
  );

  player.push(bytes(sps, pps, idr, slice, nal(0x09)), false);
  decoded = [];

  player.push(bytes(slice, slice, nal(0x09)), true);
  expect(decoded).toEqual([]);

  player.push(bytes(sps, pps, idr, nal(0x09)), false);
  expect(decoded.map((chunk) => chunk.type)).toEqual(["key"]);
});
