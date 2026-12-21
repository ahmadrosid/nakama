import type { AgentChannel } from "@nakama/core";
import { Button } from "@nakama/ui/button";
import { cn } from "@nakama/ui/utils";
import { SmartPhone01Icon } from "hugeicons-react";
import {
  type PointerEvent,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { useChatAttachmentPanel } from "@/context/use-chat-attachment-panel";
import { client } from "@/lib/client";
import { isCodeModeAvailable, useAppMode } from "@/lib/code-mode";

const PANEL_ID = "code-simulator";

const EDITING_KEYS = new Set([
  "Backspace",
  "Delete",
  "Enter",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
]);

type Device = { id: string; name: string; runtime: string; state: string };

type Frame = { bytes: Uint8Array<ArrayBuffer>; width: number; height: number };

type Input = {
  action: "tap" | "swipe" | "text" | "key" | "home";
  payload?: number[] | string;
};

type Commands = {
  challenge: [undefined, string];
  devices: [undefined, { devices: Device[]; selected: string | null }];
  connect: [string, boolean];
  disconnect: [undefined, boolean];
  hide: [undefined, boolean];
  frame: [undefined, Frame];
  ready: [undefined, boolean];
  input: [Input, boolean];
};

export type CodeSimulatorCommand = <Action extends keyof Commands>(
  action: Action,
  sessionId: string,
  value?: Commands[Action][0]
) => Promise<Commands[Action][1] | null>;

export function CodeSimulatorButton({
  channel,
  sessionId,
}: {
  channel: AgentChannel;
  sessionId: string;
}) {
  const panel = useChatAttachmentPanel();
  const { mode } = useAppMode();
  const command = window.nakamaDesktop?.codeSimulator;
  const open = panel.activeId === PANEL_ID;

  const supported = Boolean(
    command && channel === "code" && mode === "code" && isCodeModeAvailable()
  );

  useEffect(() => {
    if (!supported && open) {
      panel.hide(PANEL_ID);
    }
  }, [open, panel, supported]);

  if (!(command && supported)) {
    return null;
  }

  return (
    <Button
      aria-label="Simulator"
      aria-pressed={open}
      className={cn(
        "text-muted-foreground",
        open && "bg-accent text-foreground"
      )}
      onClick={() => {
        if (open) {
          panel.hide(PANEL_ID);
        } else {
          panel.show({
            bodyClassName: "flex min-h-0 flex-col p-0",
            content: (
              <CodeSimulatorPanel command={command} sessionId={sessionId} />
            ),
            id: PANEL_ID,
            title: "Simulator",
          });
        }
      }}
      size="icon-sm"
      title="Simulator"
      variant="ghost"
    >
      <SmartPhone01Icon aria-hidden className="size-4" />
    </Button>
  );
}

function CodeSimulatorPanel({
  command,
  sessionId,
}: {
  command: CodeSimulatorCommand;
  sessionId: string;
}) {
  const [inventory, setInventory] = useState<Device[]>([]);
  const [selected, setSelected] = useState("");
  const [status, setStatus] = useState("Checking Xcode");
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);

  const [frame, setFrame] = useState<{
    url: string;
    width: number;
    height: number;
  }>();

  const lease = useRef(false);
  const renewNow = useRef<() => void>(null);
  const pointer = useRef<{ point: number[]; frame: string }>(null);
  const lastFrame = useRef(0);
  const lastScroll = useRef(0);
  const screen = useRef<HTMLImageElement>(null);
  const inputQueue = useRef<Input[]>([]);
  const sendingInput = useRef(false);

  async function refresh() {
    const list = await command("devices", sessionId);

    if (!list) {
      setStatus("Xcode or an iOS Simulator runtime is unavailable");

      return;
    }

    setInventory(list.devices);
    setSelected((old) =>
      list.devices.some((item) => item.id === old) ? old : (list.selected ?? "")
    );
    setStatus(
      list.devices.length
        ? "Choose an iPhone"
        : "No available iPhone simulators"
    );
  }

  const refreshOnOpen = useEffectEvent(refresh);

  useEffect(() => {
    let live = true;
    let request: ReturnType<typeof setTimeout>;
    let renewed = false;
    let running = false;
    let again = false;

    async function renew() {
      if (running) {
        again = true;

        return;
      }

      running = true;

      try {
        if (document.hidden || !live) {
          return;
        }

        const challenge = await command("challenge", sessionId);

        if (!challenge) {
          return;
        }

        await client.authorizeCodeSimulator(sessionId, challenge);

        if (!live || document.hidden) {
          return;
        }

        for (
          let attempt = 0;
          attempt < 10 && live && !document.hidden;
          attempt++
        ) {
          if (await command("ready", sessionId)) {
            lease.current = true;

            if (!renewed) {
              renewed = true;
              await refreshOnOpen();
            }

            return;
          }

          await new Promise((resolve) => setTimeout(resolve, 50));
        }

        lease.current = false;
      } catch {
        if (live) {
          setStatus("Simulator authorization expired");
        }

        lease.current = false;
        await command("hide", sessionId);
      } finally {
        running = false;

        if (live) {
          request = setTimeout(renew, again ? 0 : 3000);
        }

        again = false;
      }
    }

    renewNow.current = () => {
      lease.current = false;
      clearTimeout(request);
      void renew();
    };

    function onVisibility() {
      if (document.hidden) {
        lease.current = false;
        inputQueue.current = [];
        setConnected(false);
        setConnecting(false);
        setFrame(undefined);
        setStatus("Simulator disconnected");
        void command("hide", sessionId);
      } else {
        renewNow.current?.();
      }
    }

    void renew();
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      live = false;
      lease.current = false;
      renewNow.current = null;
      inputQueue.current = [];
      clearTimeout(request);
      document.removeEventListener("visibilitychange", onVisibility);
      void command("hide", sessionId);
    };
  }, [command, sessionId]);

  useEffect(() => {
    if (!connected) {
      return;
    }

    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    lastFrame.current = Date.now();

    async function pull() {
      const next = await command("frame", sessionId).catch(() => null);

      if (stopped) {
        return;
      }

      if (next) {
        lastFrame.current = Date.now();
        setFrame({
          height: next.height,
          url: URL.createObjectURL(
            new Blob([next.bytes], { type: "image/jpeg" })
          ),
          width: next.width,
        });
      } else if (Date.now() - lastFrame.current > 10_000) {
        setStatus("Simulator connection lost");
        setConnected(false);
        setFrame(undefined);
        void command("hide", sessionId).then(() => renewNow.current?.());

        return;
      }

      timer = setTimeout(pull, 65);
    }

    void pull();

    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [command, connected, sessionId]);

  useEffect(
    () => () => {
      if (frame) {
        URL.revokeObjectURL(frame.url);
      }
    },
    [frame]
  );

  async function connect() {
    if (!(selected && lease.current)) {
      return;
    }

    setConnecting(true);
    setStatus("Connecting");

    const result = await command("connect", sessionId, selected).catch(
      () => null
    );

    setConnecting(false);
    setConnected(result === true);
    setStatus(
      result === true ? "Connected" : "Could not connect to the simulator"
    );
  }

  async function sendInput(value: Input) {
    if (!(connected && lease.current) || inputQueue.current.length >= 16) {
      return;
    }

    inputQueue.current.push(value);

    if (sendingInput.current) {
      return;
    }

    sendingInput.current = true;

    try {
      while (lease.current && inputQueue.current.length) {
        const next = inputQueue.current.shift();

        if (!(await command("input", sessionId, next).catch(() => false))) {
          inputQueue.current = [];
          setStatus("Simulator input unavailable");
          break;
        }
      }
    } finally {
      sendingInput.current = false;
    }
  }

  function point(event: PointerEvent<HTMLButtonElement>) {
    const rect = screen.current?.getBoundingClientRect();

    if (!(rect?.width && rect.height)) {
      return null;
    }

    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;

    return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? [x, y] : null;
  }

  function isLandscape() {
    const image = screen.current;

    return Boolean(image && image.naturalWidth > image.naturalHeight);
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b p-2">
        <select
          aria-label="Simulator device"
          className="max-w-full rounded-md border bg-background px-2 py-1 text-sm"
          disabled={connected || connecting}
          onChange={(event) => setSelected(event.target.value)}
          value={selected}
        >
          <option value="">Choose an iPhone</option>
          {inventory.map((device) => (
            <option key={device.id} value={device.id}>
              {device.name} · {device.runtime} · {device.state}
            </option>
          ))}
        </select>
        {connected ? (
          <>
            <Button
              onClick={() => void sendInput({ action: "home" })}
              size="sm"
              variant="ghost"
            >
              Home
            </Button>
            <Button
              onClick={() => {
                inputQueue.current = [];
                setConnected(false);
                setFrame(undefined);
                setStatus("Simulator disconnected");
                void command("disconnect", sessionId).then(() =>
                  renewNow.current?.()
                );
              }}
              size="sm"
              variant="ghost"
            >
              Disconnect
            </Button>
          </>
        ) : (
          <>
            <Button
              disabled={!selected || connecting}
              onClick={() => void connect()}
              size="sm"
            >
              Connect
            </Button>
            <Button
              disabled={connecting}
              onClick={() => void refresh()}
              size="sm"
              variant="ghost"
            >
              Refresh
            </Button>
          </>
        )}
        {selected && (
          <Button
            onClick={() =>
              void navigator.clipboard
                .writeText(selected)
                .catch(() => setStatus("Could not copy the device ID"))
            }
            size="sm"
            variant="ghost"
          >
            Copy device ID
          </Button>
        )}
        <span className="text-muted-foreground text-xs" role="status">
          {status}
        </span>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-muted p-3">
        {frame && (
          <button
            aria-label="Simulator viewport"
            className="relative h-full min-h-0 w-full touch-none select-none rounded-md focus-visible:ring-2"
            onBlur={() => {
              pointer.current = null;
              inputQueue.current = [];
            }}
            onKeyDown={(event) => {
              if (
                event.metaKey ||
                event.ctrlKey ||
                event.altKey ||
                event.nativeEvent.isComposing
              ) {
                return;
              }

              const key = event.key;

              if (!(EDITING_KEYS.has(key) || key.length === 1)) {
                return;
              }

              event.preventDefault();
              event.stopPropagation();
              void sendInput({
                action: EDITING_KEYS.has(key) ? "key" : "text",
                payload: key,
              });
            }}
            onPointerCancel={() => {
              pointer.current = null;
            }}
            onPointerDown={(event) => {
              if (
                event.button !== 0 ||
                frame.width > frame.height ||
                isLandscape()
              ) {
                return;
              }

              const start = point(event);

              if (!start) {
                return;
              }

              event.currentTarget.focus();
              event.currentTarget.setPointerCapture(event.pointerId);
              pointer.current = {
                frame: `${frame.width}x${frame.height}`,
                point: start,
              };
            }}
            onPointerUp={(event) => {
              const start = pointer.current;
              pointer.current = null;
              const end = point(event);

              if (
                !(start &&
                end ) ||
                start.frame !== `${frame.width}x${frame.height}` ||
                isLandscape()
              ) {
                return;
              }

              const swipe =
                Math.hypot(start.point[0] - end[0], start.point[1] - end[1]) >
                0.025;

              void sendInput({
                action: swipe ? "swipe" : "tap",
                payload: swipe ? [...start.point, ...end] : end,
              });
            }}
            onWheel={(event) => {
              const view = event.currentTarget;

              if (
                view !== document.activeElement ||
                isLandscape() ||
                event.deltaY === 0 ||
                Date.now() - lastScroll.current < 300
              ) {
                return;
              }

              lastScroll.current = Date.now();
              const down = event.deltaY > 0;

              void sendInput({
                action: "swipe",
                payload: [0.5, down ? 0.7 : 0.3, 0.5, down ? 0.3 : 0.7],
              });
            }}
            type="button"
          >
            <img
              alt="Live iPhone simulator"
              className="absolute inset-0 m-auto max-h-full max-w-full rounded-md"
              draggable={false}
              ref={screen}
              src={frame.url}
            />
          </button>
        )}
      </div>
      {frame && (
        <div className="px-2 py-1 text-muted-foreground text-xs">
          {frame.width} × {frame.height} pt · Fit
        </div>
      )}
    </div>
  );
}
