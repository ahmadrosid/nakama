import type { AgentChannel } from "@nakama/core";
import { Button } from "@nakama/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { cn } from "@nakama/ui/utils";
import {
  ArrowDown01Icon,
  Camera01Icon,
  Home01Icon,
  MoreHorizontalIcon,
  SmartPhone01Icon,
} from "hugeicons-react";
import {
  type PointerEvent,
  type RefObject,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import {
  type SimulatorDevice,
  SimulatorDeviceItems,
  SimulatorEmptyState,
  type SimulatorPicker,
} from "@/components/chat/code-simulator-empty";
import { useChatAttachmentPanel } from "@/context/use-chat-attachment-panel";
import { client } from "@/lib/client";
import { isCodeModeAvailable, useAppMode } from "@/lib/code-mode";
import { createH264Player, h264Supported } from "@/lib/h264-player";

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

/** H.264 bytes since the last pull. `reset`: wait for the next key frame. */
type Frame = {
  bytes: Uint8Array<ArrayBuffer>;
  height: number;
  reset: boolean;
  width: number;
};

type Input = {
  action: "tap" | "swipe" | "text" | "key" | "home";
  payload?: number[] | string;
};

type Commands = {
  challenge: [undefined, string];
  devices: [undefined, { devices: SimulatorDevice[]; selected: string | null }];
  connect: [string, boolean];
  disconnect: [undefined, boolean];
  hide: [undefined, boolean];
  frame: [undefined, Frame];
  ready: [undefined, boolean];
  input: [Input, boolean];
};

/** Draws a decoded frame at its own size; CSS fits the canvas to the panel. */
function draw(target: HTMLCanvasElement | null, video: VideoFrame) {
  if (target) {
    if (
      target.width !== video.displayWidth ||
      target.height !== video.displayHeight
    ) {
      target.width = video.displayWidth;
      target.height = video.displayHeight;
    }

    target.getContext("2d")?.drawImage(video, 0, 0);
  }

  video.close();
}

/** Keeps the old size object when nothing changed, so React skips a render. */
function sameSize(
  old: { width: number; height: number } | undefined,
  next: { width: number; height: number }
) {
  return old?.width === next.width && old.height === next.height
    ? old
    : { height: next.height, width: next.width };
}

/** Saves the last frame at full size, as the app saves other files. */
export function saveScreenshot(
  target: HTMLCanvasElement | null,
  name = "iPhone"
) {
  if (!target?.width) {
    return;
  }

  const stamp = new Date().toISOString().slice(0, 19).replaceAll(":", "-");

  target.toBlob((blob) => {
    if (!blob) {
      return;
    }

    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${name} ${stamp}.png`;
    link.click();
    URL.revokeObjectURL(url);
  }, "image/png");
}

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
  const [inventory, setInventory] = useState<SimulatorDevice[]>([]);
  const [selected, setSelected] = useState("");
  const [status, setStatus] = useState("Checking Xcode");
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);

  // The screen in points, set once video plays.
  const [frame, setFrame] = useState<{ width: number; height: number }>();
  const canvas = useRef<HTMLCanvasElement>(null);

  const lease = useRef(false);
  const renewNow = useRef<() => void>(null);
  const lastFrame = useRef(0);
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

    if (!h264Supported()) {
      setStatus("This app cannot play the simulator video");

      return;
    }

    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    lastFrame.current = Date.now();

    const player = createH264Player(
      (video) => draw(canvas.current, video),
      () => setStatus("Simulator video failed")
    );

    async function pull() {
      const next = await command("frame", sessionId).catch(() => null);

      if (stopped) {
        return;
      }

      if (next) {
        lastFrame.current = Date.now();
        player.push(next.bytes, next.reset);
        setFrame((old) => sameSize(old, next));
      } else if (Date.now() - lastFrame.current > 10_000) {
        setStatus("Simulator connection lost");
        setConnected(false);
        setFrame(undefined);
        void command("hide", sessionId).then(() => renewNow.current?.());

        return;
      }

      timer = setTimeout(pull, 33);
    }

    void pull();

    return () => {
      stopped = true;
      clearTimeout(timer);
      player.close();
    };
  }, [command, connected, sessionId]);

  async function disconnect() {
    inputQueue.current = [];
    setConnected(false);
    setFrame(undefined);
    setStatus("Simulator disconnected");
    await command("disconnect", sessionId);
    renewNow.current?.();
  }

  // Picking an iPhone connects to it, after the one in use lets go.
  async function connect(id: string) {
    if (!(id && lease.current) || connecting) {
      return;
    }

    if (connected) {
      if (id === selected) {
        return;
      }

      await disconnect();
    }

    setSelected(id);
    setConnecting(true);
    setStatus("Connecting");

    const result = await command("connect", sessionId, id).catch(() => null);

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

  const picker = { connected, connecting, inventory, selected };
  const onPick = (id: string) => void connect(id);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SimulatorToolbar
        {...picker}
        canvas={canvas}
        onCopy={() =>
          void navigator.clipboard
            .writeText(selected)
            .catch(() => setStatus("Could not copy the device ID"))
        }
        onDisconnect={() => void disconnect()}
        onHome={() => void sendInput({ action: "home" })}
        onPick={onPick}
        onRefresh={() => void refresh()}
        status={status}
      />
      {frame ? (
        <SimulatorScreen
          canvas={canvas}
          frame={frame}
          onInput={(value) => void sendInput(value)}
          onReset={() => {
            inputQueue.current = [];
          }}
        />
      ) : (
        <SimulatorEmptyState {...picker} onPick={onPick} status={status} />
      )}
    </div>
  );
}

/** The device chip, Home and the More menu above the phone. */
function SimulatorToolbar({
  canvas,
  connected,
  connecting,
  inventory,
  onCopy,
  onDisconnect,
  onHome,
  onPick,
  onRefresh,
  selected,
  status,
}: SimulatorPicker & {
  canvas: RefObject<HTMLCanvasElement | null>;
  onCopy: () => void;
  onDisconnect: () => void;
  onHome: () => void;
  onRefresh: () => void;
  status: string;
}) {
  const device = inventory.find((item) => item.id === selected);

  return (
    <div className="flex items-center gap-1 p-2">
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label="Simulator device"
              className="min-w-0 gap-2 rounded-full bg-muted px-3"
              disabled={connecting || inventory.length === 0}
              size="sm"
              variant="ghost"
            >
              <span
                aria-hidden
                className={cn(
                  "size-2 shrink-0 rounded-full",
                  connected ? "bg-emerald-500" : "bg-muted-foreground/40"
                )}
              />
              <span className="truncate font-medium">
                {device?.name ?? "Choose an iPhone"}
              </span>
              {device && (
                <span className="truncate text-muted-foreground">
                  {device.runtime}
                </span>
              )}
              <ArrowDown01Icon
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground"
              />
            </Button>
          }
        />
        <DropdownMenuContent align="start" className="min-w-64">
          <SimulatorDeviceItems
            inventory={inventory}
            onPick={onPick}
            selected={selected}
          />
        </DropdownMenuContent>
      </DropdownMenu>
      <span className="sr-only" role="status">
        {status}
      </span>
      <div className="ml-auto flex items-center gap-1">
        <Button
          aria-label="Home"
          disabled={!connected}
          onClick={onHome}
          size="icon-sm"
          title="Home"
          variant="ghost"
        >
          <Home01Icon aria-hidden className="size-4" />
        </Button>
        <Button
          aria-label="Screenshot"
          disabled={!connected}
          onClick={() => saveScreenshot(canvas.current, device?.name)}
          size="icon-sm"
          title="Screenshot"
          variant="ghost"
        >
          <Camera01Icon aria-hidden className="size-4" />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                aria-label="More simulator actions"
                size="icon-sm"
                title="More"
                variant="ghost"
              >
                <MoreHorizontalIcon aria-hidden className="size-4" />
              </Button>
            }
          />
          <DropdownMenuContent align="end" className="min-w-44">
            <DropdownMenuItem disabled={connecting} onClick={onRefresh}>
              Refresh iPhones
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!selected} onClick={onCopy}>
              Copy device ID
            </DropdownMenuItem>
            {connected && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={onDisconnect}>
                  Disconnect
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

/** The live phone: taps, swipes, scrolls and typing go to the simulator. */
function SimulatorScreen({
  canvas: screen,
  frame,
  onInput,
  onReset,
}: {
  canvas: RefObject<HTMLCanvasElement | null>;
  frame: { width: number; height: number };
  onInput: (value: Input) => void;
  onReset: () => void;
}) {
  const pointer = useRef<{ point: number[]; frame: string }>(null);
  const lastScroll = useRef(0);

  function point(event: PointerEvent<HTMLButtonElement>) {
    const rect = screen.current?.getBoundingClientRect();

    if (!(rect?.width && rect.height)) {
      return null;
    }

    // The phone frame is the canvas's border, so measure its screen only.
    const image = screen.current;
    const width = image?.clientWidth || rect.width;
    const height = image?.clientHeight || rect.height;
    const x = (event.clientX - rect.left - (image?.clientLeft ?? 0)) / width;
    const y = (event.clientY - rect.top - (image?.clientTop ?? 0)) / height;

    return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? [x, y] : null;
  }

  function isLandscape() {
    const image = screen.current;

    return Boolean(image && image.width > image.height);
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-hidden p-6">
      <button
        aria-label="Simulator viewport"
        className="relative min-h-0 w-full flex-1 touch-none select-none outline-none"
        onBlur={() => {
          pointer.current = null;
          onReset();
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
          onInput({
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
            !(start && end) ||
            start.frame !== `${frame.width}x${frame.height}` ||
            isLandscape()
          ) {
            return;
          }

          const swipe =
            Math.hypot(start.point[0] - end[0], start.point[1] - end[1]) >
            0.025;

          onInput({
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

          onInput({
            action: "swipe",
            payload: [0.5, down ? 0.7 : 0.3, 0.5, down ? 0.3 : 0.7],
          });
        }}
        type="button"
      >
        <canvas
          aria-label="Live iPhone simulator"
          className="absolute inset-0 m-auto box-border max-h-full max-w-full rounded-[3rem] border-[10px] border-neutral-900 bg-black shadow-lg"
          ref={screen}
          role="img"
        />
      </button>
      <p className="text-muted-foreground text-xs tabular-nums">
        {frame.width} × {frame.height} · Fit
      </p>
    </div>
  );
}
