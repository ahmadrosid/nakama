import { Button } from "@nakama/ui/button";
import { cn } from "@nakama/ui/utils";
import {
  Camera01Icon,
  Home01Icon,
  RotateLeft01Icon,
  StopIcon,
  Video01Icon,
} from "hugeicons-react";
import { type RefObject, useEffect, useRef, useState } from "react";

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

/** Home, Rotate, Screenshot and Record under the phone. */
export function SimulatorDock({
  canvas,
  name = "iPhone",
  onHome,
  onRotate,
}: {
  canvas: RefObject<HTMLCanvasElement | null>;
  name?: string;
  onHome: () => void;
  onRotate: () => void;
}) {
  const recorder = useRef<MediaRecorder>(null);
  const [recording, setRecording] = useState(false);

  // Leaving the screen stops the recording, which saves what it has.
  useEffect(
    () => () => {
      if (recorder.current?.state === "recording") {
        recorder.current.stop();
      }
    },
    []
  );

  function toggleRecording() {
    if (recorder.current?.state === "recording") {
      recorder.current.stop();

      return;
    }

    if (!canvas.current) {
      return;
    }

    recorder.current = startRecording(canvas.current, name, () => {
      recorder.current = null;
      setRecording(false);
    });
    setRecording(Boolean(recorder.current));
  }

  return (
    <div className="flex items-center gap-1 rounded-2xl border bg-background p-1 shadow-sm">
      <Button
        aria-label="Home"
        onClick={onHome}
        size="icon-sm"
        title="Home"
        variant="ghost"
      >
        <Home01Icon aria-hidden className="size-4" />
      </Button>
      <Button
        aria-label="Rotate"
        onClick={onRotate}
        size="icon-sm"
        title="Rotate"
        variant="ghost"
      >
        <RotateLeft01Icon aria-hidden className="size-4" />
      </Button>
      <Button
        aria-label="Screenshot"
        onClick={() => saveScreenshot(canvas.current, name)}
        size="icon-sm"
        title="Screenshot"
        variant="ghost"
      >
        <Camera01Icon aria-hidden className="size-4" />
      </Button>
      <Button
        aria-label={recording ? "Stop recording" : "Record"}
        aria-pressed={recording}
        className={cn(recording && "text-destructive")}
        onClick={toggleRecording}
        size="icon-sm"
        title={recording ? "Stop recording" : "Record"}
        variant="ghost"
      >
        {recording ? (
          <StopIcon aria-hidden className="size-4" />
        ) : (
          <Video01Icon aria-hidden className="size-4" />
        )}
      </Button>
    </div>
  );
}
