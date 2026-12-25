// Plays the simulator's Annex B H.264 stream with WebCodecs. idb sends SPS,
// PPS and an IDR every 2 s, then one slice per frame.

const START_CODE = new Uint8Array([0, 0, 0, 1]);

// A NAL unit this large means the stream is broken, not a big frame.
const MAX_PENDING = 4 * 1024 * 1024;

// Frames waiting in the decoder past this: skip to the next key frame.
const MAX_QUEUE = 8;

const NAL_IDR = 5;

const NAL_SPS = 7;

const NAL_AUD = 9;

export type H264Player = {
  /** Adds stream bytes. `reset` drops what was not decoded yet. */
  push: (bytes: Uint8Array, reset: boolean) => void;
  close: () => void;
};

export function h264Supported() {
  return typeof VideoDecoder !== "undefined";
}

function nalType(nal: Uint8Array) {
  // The low 5 bits of the first byte.
  return (nal[0] ?? 0) % 32;
}

function isSlice(nal: Uint8Array) {
  const type = nalType(nal);

  return type === 1 || type === NAL_IDR;
}

/** `avc1.PPCCLL` from the SPS: profile, constraint flags and level. */
function codecOf(sps: Uint8Array) {
  return `avc1.${[...sps.subarray(1, 4)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")}`;
}

/** Splits at 00 00 01 start codes. The last NAL may be cut, so it stays pending. */
function splitNals(bytes: Uint8Array) {
  const nals: Uint8Array[] = [];
  let start = -1;

  for (let index = 0; index + 2 < bytes.length; index++) {
    if (
      bytes[index] === 0 &&
      bytes[index + 1] === 0 &&
      bytes[index + 2] === 1
    ) {
      if (start >= 0) {
        let end = index;

        // A 4-byte start code leaves a zero on the NAL before it.
        while (end > start && bytes[end - 1] === 0) {
          end--;
        }

        nals.push(bytes.subarray(start, end));
      }

      start = index + 3;
      index += 2;
    }
  }

  return { nals, pending: start >= 0 ? bytes.subarray(start - 3) : bytes };
}

function annexB(nals: Uint8Array[]) {
  const data = new Uint8Array(
    nals.reduce((size, nal) => size + START_CODE.length + nal.length, 0)
  );

  let offset = 0;

  for (const nal of nals) {
    data.set(START_CODE, offset);
    data.set(nal, offset + START_CODE.length);
    offset += START_CODE.length + nal.length;
  }

  return data;
}

export function createH264Player(
  onFrame: (frame: VideoFrame) => void,
  onError: () => void
): H264Player {
  let pending = new Uint8Array(0);
  let unit: Uint8Array[] = [];
  let decoder: VideoDecoder | null = null;
  let codec = "";
  let waitForKey = true;
  let timestamp = 0;
  let closed = false;

  function dropDecoder() {
    if (decoder && decoder.state !== "closed") {
      decoder.close();
    }

    decoder = null;
    codec = "";
  }

  function decoderFor(next: string) {
    if (decoder && codec === next && decoder.state === "configured") {
      return decoder;
    }

    dropDecoder();
    decoder = new VideoDecoder({
      error: () => {
        // Start again at the next key frame with a new decoder.
        dropDecoder();
        waitForKey = true;
        onError();
      },
      output: (frame) => {
        if (closed) {
          frame.close();
        } else {
          onFrame(frame);
        }
      },
    });
    // No `description`: the decoder reads Annex B with in-band SPS and PPS.
    decoder.configure({ codec: next, optimizeForLatency: true });
    codec = next;

    return decoder;
  }

  function flush() {
    const nals = unit;
    unit = [];

    if (!nals.some(isSlice)) {
      return;
    }

    const key = nals.some((nal) => nalType(nal) === NAL_IDR);
    const sps = nals.find((nal) => nalType(nal) === NAL_SPS);

    if (waitForKey && !(key && sps)) {
      return;
    }

    const target = sps ? decoderFor(codecOf(sps)) : decoder;

    if (!target || target.state !== "configured") {
      waitForKey = true;

      return;
    }

    if (!key && target.decodeQueueSize > MAX_QUEUE) {
      waitForKey = true;

      return;
    }

    waitForKey = false;
    timestamp += 33_333;
    target.decode(
      new EncodedVideoChunk({
        data: annexB(nals),
        timestamp,
        type: key ? "key" : "delta",
      })
    );
  }

  return {
    close() {
      closed = true;
      unit = [];
      pending = new Uint8Array(0);
      dropDecoder();
    },
    push(bytes, reset) {
      if (closed) {
        return;
      }

      if (reset) {
        unit = [];
        pending = new Uint8Array(0);
        waitForKey = true;
      }

      const joined = new Uint8Array(pending.length + bytes.length);
      joined.set(pending);
      joined.set(bytes, pending.length);
      const split = splitNals(joined);

      // Copy: the pending tail must not keep the whole joined buffer alive.
      pending = split.pending.slice();

      if (pending.length > MAX_PENDING) {
        pending = new Uint8Array(0);
        unit = [];
        waitForKey = true;
      }

      for (const nal of split.nals) {
        const type = nalType(nal);

        // A new frame starts at an AUD, an SPS, or a slice after a slice.
        if (
          type === NAL_AUD ||
          type === NAL_SPS ||
          (isSlice(nal) && unit.some(isSlice))
        ) {
          flush();
        }

        unit.push(nal);
      }

      // One slice per frame: a slice ends its frame, so decode it now.
      if (unit.some(isSlice)) {
        flush();
      }
    },
  };
}
