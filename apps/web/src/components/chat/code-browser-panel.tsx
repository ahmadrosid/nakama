import { Button } from "@nakama/ui/button";
import { Globe02Icon, StopIcon } from "hugeicons-react";
import { useEffect, useState } from "react";

const EDIT_KEYS = new Set([
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "Backspace",
  "Delete",
  "Enter",
  "Escape",
  "Tab",
]);

const STOPPED = "The browser stopped. Start a new session to reopen it.";

export function CodeBrowserPanel({
  openError,
  previewUrl,
  sessionId,
}: {
  openError: string;
  previewUrl: string;
  sessionId: string;
}) {
  const bridge = window.nakamaDesktop?.codeBrowser;
  const [frame, setFrame] = useState("");
  const [manual, setManual] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const [browserError, setBrowserError] = useState("");
  const [stopped, setStopped] = useState(false);

  useEffect(() => {
    if (!bridge || openError || stopped) {
      return;
    }

    let closed = false;
    let busy = false;

    // One frame request at a time; a slow frame skips the next ticks.
    const timer = setInterval(() => {
      if (busy) {
        return;
      }

      busy = true;
      bridge("frame", sessionId)
        .then(
          (image) => {
            if (!closed && image) {
              setFrame(image);
            }
          },
          () => {
            clearInterval(timer);

            if (!closed) {
              setStopped(true);
            }
          }
        )
        .finally(() => {
          busy = false;
        });
    }, 200);

    // The turn closes the browser; leaving this chat only stops the frames.
    return () => {
      closed = true;
      clearInterval(timer);
    };
  }, [bridge, openError, sessionId, stopped]);

  async function browserAction(
    action: "input" | "take" | "hand-back" | "close",
    input?: string | { key: string } | { x: number; y: number }
  ) {
    if (!bridge || transferring) {
      return;
    }

    setBrowserError("");

    if (action !== "input") {
      setTransferring(true);
    }

    try {
      await bridge(action, sessionId, input);

      if (action === "close") {
        setStopped(true);
      } else if (action !== "input") {
        setManual(action === "take");
      }
    } catch {
      setBrowserError("Browser action could not complete.");
    } finally {
      if (action !== "input") {
        setTransferring(false);
      }
    }
  }

  const live = !(openError || stopped);
  const message = openError || browserError || (stopped ? STOPPED : "");

  return (
    <section
      aria-label="Browser"
      className="flex w-[45%] min-w-0 flex-col border-l"
      data-no-swipe=""
    >
      <PreviewAddress url={previewUrl} />
      {live && (
        <div className="flex h-11 shrink-0 items-center gap-2 border-b bg-sidebar px-3">
          {!manual && (
            <span
              aria-hidden
              className="size-2 shrink-0 rounded-full bg-primary ring-3 ring-primary/20"
            />
          )}
          <p className="min-w-0 flex-1 truncate font-medium text-sm">
            {manual ? "You have control" : "Agent is using the browser"}
          </p>
          <Button
            disabled={transferring}
            onClick={() => void browserAction(manual ? "hand-back" : "take")}
            size="sm"
            variant="outline"
          >
            {manual ? "Hand back to agent" : "Take control"}
          </Button>
          <Button
            className="text-muted-foreground"
            disabled={transferring}
            onClick={() => void browserAction("close")}
            size="sm"
            variant="ghost"
          >
            <StopIcon aria-hidden data-icon="inline-start" />
            Stop
          </Button>
        </div>
      )}
      {message && (
        <p className="border-b px-3 py-2 text-destructive text-sm" role="alert">
          {message}
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto bg-background">
        {live && frame && (
          <LiveFrame
            disabled={!manual || transferring}
            frame={frame}
            onInput={(input) => void browserAction("input", input)}
          />
        )}
      </div>
    </section>
  );
}

function PreviewAddress({ url }: { url: string }) {
  if (!URL.canParse(url)) {
    return null;
  }

  const { host, pathname, search } = new URL(url);

  return (
    <div className="flex h-12 shrink-0 items-center border-b px-3">
      <p className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-lg bg-muted px-2.5 text-sm">
        <Globe02Icon
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground"
        />
        <span className="shrink-0">{host}</span>
        <span className="truncate text-muted-foreground">
          {pathname === "/" ? "" : pathname}
          {search}
        </span>
      </p>
    </div>
  );
}

/** Sends the user's clicks and keys to the browser while they have control. */
function LiveFrame({
  disabled,
  frame,
  onInput,
}: {
  disabled: boolean;
  frame: string;
  onInput: (input: string | { key: string } | { x: number; y: number }) => void;
}) {
  return (
    <button
      aria-label="Project preview"
      className="block w-full disabled:cursor-default"
      disabled={disabled}
      onClick={(event) => {
        const image = event.currentTarget.querySelector("img");

        if (!image || event.detail === 0) {
          return;
        }

        const rect = image.getBoundingClientRect();
        onInput({
          x: ((event.clientX - rect.left) * image.naturalWidth) / rect.width,
          y: ((event.clientY - rect.top) * image.naturalHeight) / rect.height,
        });
      }}
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey) {
          return;
        }

        if (event.key.length === 1) {
          event.preventDefault();
          onInput(event.key);
        } else if (EDIT_KEYS.has(event.key)) {
          event.preventDefault();
          onInput({ key: event.key });
        }
      }}
      type="button"
    >
      <img
        alt="Live project preview"
        className="block w-full"
        draggable={false}
        src={frame}
      />
    </button>
  );
}
