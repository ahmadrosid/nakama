// A recording is kept in memory until it stops: 4 Mbps for at most
// 2 minutes is about 60 MB at its peak.
const RECORD_BITS = 4_000_000;

const RECORD_MS = 2 * 60 * 1000;

function stamp() {
  return new Date().toISOString().slice(0, 19).replaceAll(":", "-");
}

/** Saves a file through a download link, as the app saves other files. */
function save(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

/** Saves the last frame at full size. */
export function saveScreenshot(
  target: HTMLCanvasElement | null,
  name = "iPhone"
) {
  if (!target?.width) {
    return;
  }

  target.toBlob((blob) => {
    if (blob) {
      save(blob, `${name} ${stamp()}.png`);
    }
  }, "image/png");
}

function recordingType() {
  return ["video/mp4;codecs=avc1", "video/webm"].find((type) =>
    MediaRecorder.isTypeSupported(type)
  );
}

/** Records the canvas until stopped or for at most 2 minutes, then saves it. */
export function startRecording(
  target: HTMLCanvasElement,
  name: string,
  onStop: () => void
) {
  const type = recordingType();

  if (!type) {
    return null;
  }

  const stream = target.captureStream(30);

  const recorder = new MediaRecorder(stream, {
    mimeType: type,
    videoBitsPerSecond: RECORD_BITS,
  });

  const chunks: Blob[] = [];
  const limit = setTimeout(() => recorder.stop(), RECORD_MS);

  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) {
      chunks.push(event.data);
    }
  };

  recorder.onstop = () => {
    clearTimeout(limit);

    for (const track of stream.getTracks()) {
      track.stop();
    }

    if (chunks.length > 0) {
      save(
        new Blob(chunks, { type }),
        `${name} ${stamp()}.${type.startsWith("video/mp4") ? "mp4" : "webm"}`
      );
    }

    onStop();
  };

  recorder.start(1000);

  return recorder;
}
