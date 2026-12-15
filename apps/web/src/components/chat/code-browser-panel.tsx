import { Button } from "@nakama/ui/button";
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

export function CodeBrowserPanel({
  openError,
  sessionId,
}: {
  openError: string;
  sessionId: string;
}) {
  const bridge = window.nakamaDesktop?.codeBrowser;
  const [frame, setFrame] = useState("");
  const [manual, setManual] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const [browserError, setBrowserError] = useState("");

  useEffect(() => {
    if (!bridge || openError) {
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
              setBrowserError(
                "The browser stopped. Start a new session to reopen it."
              );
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
  }, [bridge, openError, sessionId]);

  async function browserAction(
    action: "input" | "take" | "hand-back",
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

      if (action !== "input") {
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

  return (
    <section
      aria-label="Browser"
      className="flex w-[45%] min-w-0 flex-col gap-3 overflow-y-auto border-l p-3"
    >
      <header className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">Browser</h2>
        <Button
          disabled={transferring}
          onClick={() => void browserAction(manual ? "hand-back" : "take")}
          variant="outline"
        >
          {manual ? "Hand back to agent" : "Take control"}
        </Button>
      </header>
      {(openError || browserError) && (
        <p role="alert">{openError || browserError}</p>
      )}
      {frame && (
        <button
          aria-label="Project preview"
          className="overflow-hidden rounded-md border disabled:cursor-default"
          disabled={!manual || transferring}
          onClick={(event) => {
            const image = event.currentTarget.querySelector("img");

            if (!image || event.detail === 0) {
              return;
            }

            const rect = image.getBoundingClientRect();
            void browserAction("input", {
              x:
                ((event.clientX - rect.left) * image.naturalWidth) / rect.width,
              y:
                ((event.clientY - rect.top) * image.naturalHeight) /
                rect.height,
            });
          }}
          onKeyDown={(event) => {
            if (event.altKey || event.ctrlKey || event.metaKey) {
              return;
            }

            if (event.key.length === 1) {
              event.preventDefault();
              void browserAction("input", event.key);
            } else if (EDIT_KEYS.has(event.key)) {
              event.preventDefault();
              void browserAction("input", { key: event.key });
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
      )}
    </section>
  );
}
