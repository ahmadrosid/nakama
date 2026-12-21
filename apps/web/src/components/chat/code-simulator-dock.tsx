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
import { saveScreenshot, startRecording } from "@/lib/simulator-capture";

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
