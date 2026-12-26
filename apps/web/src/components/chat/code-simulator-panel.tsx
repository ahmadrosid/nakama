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
  MoreHorizontalIcon,
  SmartPhone01Icon,
} from "hugeicons-react";
import {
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
import {
  type SimulatorInput,
  SimulatorScreen,
} from "@/components/chat/code-simulator-screen";
import { useChatAttachmentPanel } from "@/context/use-chat-attachment-panel";
import { client } from "@/lib/client";
import { isCodeModeAvailable, useAppMode } from "@/lib/code-mode";
import { createH264Player, h264Supported } from "@/lib/h264-player";

const PANEL_ID = "code-simulator";

type Control = "agent" | "user" | null;

/** H.264 bytes since the last pull. `reset`: wait for the next key frame. */
type Frame = {
  bytes: Uint8Array<ArrayBuffer>;
  /** Set while the agent uses the phone, or the person took it over. */
  control: Control;
  height: number;
  reset: boolean;
  width: number;
};

type Commands = {
  agent: [undefined, boolean];
  allow: [undefined, boolean];
  challenge: [undefined, string];
  devices: [
    undefined,
    {
      /** The iPhone this chat already streams, for example for its agent. */
      attached: string | null;
      devices: SimulatorDevice[];
      /** The coding agent that the person did not let build and launch. */
      refused: string | null;
      selected: string | null;
    },
  ];
  connect: [string, boolean];
  disconnect: [undefined, boolean];
  "hand-back": [undefined, boolean];
  hide: [undefined, boolean];
  frame: [undefined, Frame];
  ready: [undefined, boolean];
  input: [SimulatorInput, boolean];
  take: [undefined, boolean];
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

export type CodeSimulatorCommand = <Action extends keyof Commands>(
  action: Action,
  sessionId: string,
  value?: Commands[Action][0]
) => Promise<Commands[Action][1] | null>;

/** Opens the Simulator panel, or null where the desktop app has no simulator. */
export function useShowSimulatorPanel(sessionId: string) {
  const { show } = useChatAttachmentPanel();
  const { mode } = useAppMode();
  const command = window.nakamaDesktop?.codeSimulator;

  if (!(command && mode === "code" && isCodeModeAvailable())) {
    return null;
  }

  return () =>
    show({
      bodyClassName: "flex min-h-0 flex-col p-0",
      content: <CodeSimulatorPanel command={command} sessionId={sessionId} />,
      id: PANEL_ID,
      title: "Simulator",
    });
}

export function CodeSimulatorButton({
  channel,
  sessionId,
}: {
  channel: AgentChannel;
  sessionId: string;
}) {
  const panel = useChatAttachmentPanel();
  const show = useShowSimulatorPanel(sessionId);
  const command = window.nakamaDesktop?.codeSimulator;
  const open = panel.activeId === PANEL_ID;
  const supported = Boolean(show && channel === "code");

  useEffect(() => {
    if (!supported && open) {
      panel.hide(PANEL_ID);
    }
  }, [open, panel, supported]);

  function showPanel() {
    if (show && !open) {
      show();
    }
  }

  const showForAgent = useEffectEvent(showPanel);

  // The agent's launch opens the panel, also when this chat opens during it.
  useEffect(() => {
    if (!(command && supported)) {
      return;
    }

    let live = true;

    const stop = window.nakamaDesktop?.onCodeSimulatorOpen?.((id) => {
      if (id === sessionId) {
        showForAgent();
      }
    });

    void command("agent", sessionId).then((running) => {
      if (live && running) {
        showForAgent();
      }
    });

    return () => {
      live = false;
      stop?.();
    };
  }, [command, sessionId, supported]);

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
          showPanel();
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

/** Plays the connected iPhone's video on the canvas. */
function useSimulatorVideo({
  command,
  connected,
  onFailed,
  onLost,
  sessionId,
}: {
  command: CodeSimulatorCommand;
  connected: boolean;
  onFailed: (status: string) => void;
  onLost: () => void;
  sessionId: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);

  // The screen in points, set once video plays.
  const [frame, setFrame] = useState<{ width: number; height: number }>();
  const [control, setControl] = useState<Control>(null);
  const failed = useEffectEvent(onFailed);
  const lost = useEffectEvent(onLost);

  useEffect(() => {
    if (!connected) {
      return;
    }

    if (!h264Supported()) {
      failed("This app cannot play the simulator video");

      return;
    }

    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let lastFrame = Date.now();

    const player = createH264Player(
      (video) => draw(canvas.current, video),
      () => failed("Simulator video failed")
    );

    async function pull() {
      const next = await command("frame", sessionId).catch(() => null);

      if (stopped) {
        return;
      }

      if (next) {
        lastFrame = Date.now();
        player.push(next.bytes, next.reset);
        setFrame((old) => sameSize(old, next));
        setControl(next.control);
      } else if (Date.now() - lastFrame > 10_000) {
        lost();

        return;
      }

      timer = setTimeout(pull, 33);
    }

    void pull();

    return () => {
      stopped = true;
      clearTimeout(timer);
      player.close();
      setFrame(undefined);
      setControl(null);
    };
  }, [command, connected, sessionId]);

  return { canvas, control, frame };
}

/** Sends the person's input one at a time, in order. */
function useSimulatorInput({
  command,
  enabled,
  inputQueue,
  lease,
  onFailed,
  sessionId,
}: {
  command: CodeSimulatorCommand;
  enabled: boolean;
  inputQueue: RefObject<SimulatorInput[]>;
  lease: RefObject<boolean>;
  onFailed: (status: string) => void;
  sessionId: string;
}) {
  const sendingInput = useRef(false);

  return async function sendInput(value: SimulatorInput) {
    if (!(enabled && lease.current) || inputQueue.current.length >= 16) {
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
          onFailed("Simulator input unavailable");
          break;
        }
      }
    } finally {
      sendingInput.current = false;
    }
  };
}

export function CodeSimulatorPanel({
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
  const [refused, setRefused] = useState<string | null>(null);

  const lease = useRef(false);
  const renewNow = useRef<() => void>(null);
  const inputQueue = useRef<SimulatorInput[]>([]);

  /** `again`: the panel is back, so an old status stays unless it can join. */
  async function refresh(again = false) {
    const list = await command("devices", sessionId);

    if (!list) {
      setStatus("Xcode or an iOS Simulator runtime is unavailable");

      return;
    }

    setInventory(list.devices);
    setRefused(list.refused);

    if (list.attached) {
      setSelected(list.attached);
      setConnected(true);
      setStatus("Connected");

      return;
    }

    setSelected((old) =>
      list.devices.some((item) => item.id === old) ? old : (list.selected ?? "")
    );

    if (!again) {
      setStatus(
        list.devices.length
          ? "Choose an iPhone"
          : "No available iPhone simulators"
      );
    }
  }

  const refreshOnOpen = useEffectEvent(refresh);

  // The agent connected an iPhone while this panel is open.
  useEffect(
    () =>
      window.nakamaDesktop?.onCodeSimulatorOpen?.((id) => {
        if (id === sessionId && lease.current) {
          void refreshOnOpen();
        }
      }),
    [sessionId]
  );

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
            const regained = !lease.current;
            lease.current = true;

            // The agent can still hold an iPhone after the window was hidden.
            if (regained) {
              await refreshOnOpen(renewed);
              renewed = true;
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

  const { canvas, control, frame } = useSimulatorVideo({
    command,
    connected,
    onFailed: setStatus,
    onLost: () => {
      setStatus("Simulator connection lost");
      setConnected(false);
      void command("hide", sessionId).then(() => renewNow.current?.());
    },
    sessionId,
  });

  async function disconnect() {
    inputQueue.current = [];
    setConnected(false);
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

  async function allowAgent() {
    if (await command("allow", sessionId).catch(() => null)) {
      setRefused(null);
    }
  }

  async function changeControl(action: "take" | "hand-back") {
    const changed = await command(action, sessionId).catch(() => null);

    if (!changed) {
      setStatus("Could not change who controls the simulator");
    }
  }

  const sendInput = useSimulatorInput({
    command,
    enabled: connected && control !== "agent",
    inputQueue,
    lease,
    onFailed: setStatus,
    sessionId,
  });

  const picker = { connected, connecting, inventory, selected };
  const onPick = (id: string) => void connect(id);

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-no-swipe="">
      <SimulatorToolbar
        {...picker}
        onCopy={() =>
          void navigator.clipboard
            .writeText(selected)
            .catch(() => setStatus("Could not copy the device ID"))
        }
        onDisconnect={() => void disconnect()}
        onPick={onPick}
        onRefresh={() => void refresh()}
        status={status}
      />
      {refused && (
        <SimulatorBar
          action="Allow"
          onAction={() => void allowAgent()}
          text={`${refused} cannot build and run this project`}
        />
      )}
      {frame && control && (
        <SimulatorBar
          action={control === "user" ? "Hand back to agent" : "Take control"}
          live={control === "agent"}
          onAction={() =>
            void changeControl(control === "user" ? "hand-back" : "take")
          }
          text={
            control === "user"
              ? "You have control"
              : "Agent is using the simulator"
          }
        />
      )}
      {frame ? (
        <SimulatorScreen
          canvas={canvas}
          frame={frame}
          name={inventory.find((item) => item.id === selected)?.name}
          onHome={() => void sendInput({ action: "home" })}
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

/** What the agent may do with the phone, and the button that changes it. */
function SimulatorBar({
  action,
  live,
  onAction,
  text,
}: {
  action: string;
  live?: boolean;
  onAction: () => void;
  text: string;
}) {
  return (
    <div className="flex h-11 shrink-0 items-center gap-2 border-y bg-sidebar px-3">
      {live && (
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full bg-primary ring-3 ring-primary/20"
        />
      )}
      <p className="min-w-0 flex-1 truncate font-medium text-sm">{text}</p>
      <Button onClick={onAction} size="sm" variant="outline">
        {action}
      </Button>
    </div>
  );
}

/** The device chip, Home and the More menu above the phone. */
function SimulatorToolbar({
  connected,
  connecting,
  inventory,
  onCopy,
  onDisconnect,
  onPick,
  onRefresh,
  selected,
  status,
}: SimulatorPicker & {
  onCopy: () => void;
  onDisconnect: () => void;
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
