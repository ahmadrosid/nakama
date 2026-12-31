import type { ProfileSummary } from "@nakama/core/contract";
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
  Delete02Icon,
  MoreHorizontalIcon,
  PencilEdit02Icon,
  PinIcon,
  PinOffIcon,
} from "hugeicons-react";
import {
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate } from "react-router-dom";
import { ChatProfileSwitcher } from "@/components/chat/chat-profile-switcher";
import type { AgentActivity } from "@/components/moodstone";
import { ProfileAvatar } from "@/components/ProfileAvatar";
import {
  RecentChatsDialogs,
  type SessionTarget,
} from "@/components/sidebar-recents";
import { useChatAttachmentPanel } from "@/context/use-chat-attachment-panel";
import {
  useChatSessionSummary,
  useDeleteSessionMutation,
  useHistorySessionsQuery,
  useUpdateSessionMutation,
} from "@/hooks/use-resource-mutations";
import { useAppMode } from "@/lib/code-mode";
import { navHrefForPage } from "@/lib/navigation";
import { welcomeAnimationKey } from "@/pages/chat/chat-page.shared";

/** Size of one dither pixel, in CSS pixels. */
const DITHER_CELL_PX = 4;

const DITHER_FRAME_MS = 1000 / 20;

/**
 * The canvas is drawn at a higher opacity than the idle pattern needs, so a
 * ripple can be brighter than the background. Idle pixels use a low alpha to
 * keep the old look.
 */
const DITHER_BASE_ALPHA = 32;

const RIPPLE_ALPHA = 255;

const RIPPLE_MS = 5000;

const RIPPLE_MAX = 6;

/** Clicks on these elements do their own job and do not touch the water. */
const RIPPLE_IGNORE =
  "button, a, input, textarea, select, label, [contenteditable='true'], [role='menu'], [role='listbox'], [role='dialog']";

interface Ripple {
  start: number;
  x: number;
  y: number;
}

/** Normalised 8x8 Bayer thresholds, the same ordered dither as the logo. */
function bayerThresholds(): number[] {
  let matrix = [[0]];

  while (matrix.length < 8) {
    const prev = matrix;
    const n = prev.length;
    matrix = Array.from({ length: n * 2 }, (_, y) =>
      Array.from(
        { length: n * 2 },
        (_, x) =>
          4 * prev[y % n][x % n] +
          [0, 2, 3, 1][(y >= n ? 2 : 0) + (x >= n ? 1 : 0)]
      )
    );
  }

  return matrix.flat().map((value) => (value + 0.5) / 64);
}

/** Tone at a point: three soft shapes on slow orbits, faded toward the edges. */
function ditherTone(x: number, y: number, aspect: number, t: number): number {
  let tone = 0;

  for (let k = 0; k < 3; k++) {
    const cx = 0.5 + 0.38 * Math.sin(t * 0.000_06 + k * 2.1);
    const cy = 0.5 + 0.34 * Math.cos(t * 0.000_04 + k * 1.7);
    const dx = (x - cx) * aspect;
    const dy = y - cy;
    tone += Math.exp(-(dx * dx + dy * dy) / 0.06);
  }

  const edge = Math.hypot((x - 0.5) * aspect, y - 0.5);

  return Math.min(tone, 1) * 0.55 * Math.max(0, 1 - edge * 1.1);
}

/** Signed wave height at a point: rings that spread out and fade from each click. */
function rippleWave(
  x: number,
  y: number,
  aspect: number,
  t: number,
  ripples: Ripple[]
): number {
  let wave = 0;

  for (const ripple of ripples) {
    const age = (t - ripple.start) / RIPPLE_MS;

    if (age < 0 || age >= 1) {
      continue;
    }

    const distance = Math.hypot((x - ripple.x) * aspect, y - ripple.y);
    // Ease out, so the rings slow down as they spread, like real water.
    const phase = distance - (1 - (1 - age) ** 2) * 0.55;
    const envelope = Math.exp(-(phase * phase) / 0.006);
    wave += Math.cos(phase * 60) * envelope * (1 - age) ** 2;
  }

  return wave;
}

export function ChatDitherBackground() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");

    if (!(canvas && ctx)) {
      return;
    }

    const thresholds = bayerThresholds();
    let image = ctx.createImageData(1, 1);
    let rippleImage = ctx.createImageData(1, 1);
    let ripples: Ripple[] = [];
    // The ripple is painted in a second colour, so it needs its own layer.
    const rippleLayer = document.createElement("canvas");
    const rippleCtx = rippleLayer.getContext("2d");

    const draw = (time: number) => {
      const { width, height, data } = image;
      const rippleData = rippleImage.data;
      const aspect = width / height;
      ripples = ripples.filter((ripple) => time - ripple.start < RIPPLE_MS);

      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const u = x / width;
          const v = y / height;
          const i = (y * width + x) * 4 + 3;
          const threshold = thresholds[(y % 8) * 8 + (x % 8)];

          const wave =
            ripples.length > 0 ? rippleWave(u, v, aspect, time, ripples) : 0;

          // The wave also bends the pattern under it, like light through water.
          const tone = ditherTone(
            u + wave * 0.025,
            v + wave * 0.025,
            aspect,
            time
          );

          // The ripple only moves water that is already there: where the
          // background has no shape, the rings fade out, so they follow its
          // outline instead of drawing a full circle.
          const surface = Math.min(1, tone * 3);
          const ripple = wave * surface;
          // One pattern, not two: crests raise the tone and troughs cut holes
          // in it, and lit pixels near a crest take the primary colour.
          const on = tone + ripple * 0.5 > threshold;
          const glow = Math.min(1, Math.max(0, ripple));
          const lit = on && glow > 0.15;

          data[i] = on && !lit ? DITHER_BASE_ALPHA : 0;
          rippleData[i] = lit ? RIPPLE_ALPHA * glow : 0;
        }
      }

      const style = getComputedStyle(canvas);

      ctx.globalCompositeOperation = "copy";
      ctx.putImageData(image, 0, 0);
      // Recolour the mask with the theme text colour, whatever format it is in.
      ctx.globalCompositeOperation = "source-in";
      ctx.fillStyle = style.color;
      ctx.fillRect(0, 0, width, height);

      if (!(rippleCtx && ripples.length > 0)) {
        return;
      }

      rippleCtx.globalCompositeOperation = "copy";
      rippleCtx.putImageData(rippleImage, 0, 0);
      rippleCtx.globalCompositeOperation = "source-in";
      rippleCtx.fillStyle = style.getPropertyValue("--primary").trim();
      rippleCtx.fillRect(0, 0, width, height);
      ctx.globalCompositeOperation = "source-over";
      ctx.drawImage(rippleLayer, 0, 0);
    };

    const resize = () => {
      canvas.width = Math.max(
        1,
        Math.ceil(canvas.clientWidth / DITHER_CELL_PX)
      );
      canvas.height = Math.max(
        1,
        Math.ceil(canvas.clientHeight / DITHER_CELL_PX)
      );
      rippleLayer.width = canvas.width;
      rippleLayer.height = canvas.height;
      image = ctx.createImageData(canvas.width, canvas.height);
      rippleImage = ctx.createImageData(canvas.width, canvas.height);
      draw(performance.now());
    };

    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return () => observer.disconnect();
    }

    let frame = 0;
    let last = 0;

    const tick = (time: number) => {
      // Full frame rate while a ripple moves, so the rings do not stutter.
      if (ripples.length > 0 || time - last >= DITHER_FRAME_MS) {
        last = time;
        draw(time);
      }

      frame = requestAnimationFrame(tick);
    };

    frame = requestAnimationFrame(tick);

    const surface = canvas.parentElement;

    const onPointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest(RIPPLE_IGNORE)
      ) {
        return;
      }

      const rect = canvas.getBoundingClientRect();
      ripples = [
        ...ripples.slice(-(RIPPLE_MAX - 1)),
        {
          start: performance.now(),
          x: (event.clientX - rect.left) / rect.width,
          y: (event.clientY - rect.top) / rect.height,
        },
      ];
    };

    surface?.addEventListener("pointerdown", onPointerDown);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      surface?.removeEventListener("pointerdown", onPointerDown);
    };
  }, []);

  return (
    <canvas
      aria-hidden
      className="pointer-events-none absolute inset-0 -z-10 size-full text-foreground opacity-[0.24] max-sm:hidden [image-rendering:pixelated] dark:opacity-[0.32]"
      ref={canvasRef}
    />
  );
}

export function ChatPageColumn({
  children,
  centered = false,
}: {
  children: React.ReactNode;
  centered?: boolean;
}) {
  const attachmentPanel = useChatAttachmentPanel();

  return (
    <div
      className={cn(
        // `relative` so a page-level control can pin itself to this column's
        // top-right corner, which is the top-right of the screen area.
        "relative isolate flex min-h-0 min-w-0 flex-col transition-[width,opacity,padding] duration-200 ease-out motion-reduce:transition-none",
        attachmentPanel.isFullscreen
          ? "pointer-events-none w-0 flex-none overflow-hidden px-0 opacity-0"
          : "flex-1 px-3 sm:px-6",
        // No room for two columns on a phone, so an open panel takes over.
        attachmentPanel.isOpen &&
          "max-md:pointer-events-none max-md:w-0 max-md:flex-none max-md:overflow-hidden max-md:px-0 max-md:opacity-0",
        centered && "justify-center"
      )}
    >
      {centered && <ChatDitherBackground />}
      {children}
    </div>
  );
}

function partOfDay(): string {
  const hour = new Date().getHours();

  return hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening";
}

/** The first jobs a new agent offers on a phone, which send as they are. */
const FIRST_JOBS = [
  "Plan my week with me",
  "Summarize a file for me",
  "Remind me every Monday at 9",
];

/** An agent with no chats yet says hello and offers its first jobs. */
function FirstChatHello({
  onSend,
  profile,
}: {
  onSend: (text: string) => void;
  profile: ProfileSummary;
}) {
  return (
    <div className="mt-auto flex flex-col gap-7 pb-5 sm:hidden">
      <div className="flex flex-col items-start gap-3">
        <ProfileAvatar
          active
          className="ml-1 size-21 rounded-3xl"
          profile={profile}
          size="lg"
        />
        <h2 className="rounded-[1.625rem] rounded-tl-lg bg-muted px-5 py-4 font-medium text-2xl leading-snug tracking-tight">
          Hi, I’m {profile.name}. Give me a first job.
        </h2>
      </div>
      <div className="flex flex-col items-end gap-2">
        {FIRST_JOBS.map((job) => (
          <Button
            className="h-12 rounded-full px-4.5 text-base"
            key={job}
            onClick={() => onSend(job)}
            type="button"
            variant="outline"
          >
            {job}
          </Button>
        ))}
      </div>
    </div>
  );
}

export function ChatWelcome({
  profile,
  profileId,
  profiles,
  onProfileSwitch,
  onSend,
  profileSwitchDisabled = false,
  cognito = false,
}: {
  profile: ProfileSummary | undefined;
  profileId: string;
  profiles: ProfileSummary[];
  onProfileSwitch: (profileId: string) => void;
  onSend: (text: string) => void;
  profileSwitchDisabled?: boolean;
  cognito?: boolean;
}) {
  // The sidebar's own list, so this adds no request.
  const history = useHistorySessionsQuery(profileId, undefined, true);

  const firstChat =
    profile !== undefined &&
    !(cognito || history.isLoading || history.error) &&
    history.data.length === 0;

  const time = partOfDay();

  const phoneWelcome = firstChat ? (
    <FirstChatHello onSend={onSend} profile={profile} />
  ) : (
    <div className="my-auto flex flex-col items-center gap-6 px-4 text-center sm:hidden">
      {profile ? (
        <ProfileAvatar
          active
          className="size-26 rounded-[1.875rem]"
          profile={profile}
          size="lg"
        />
      ) : null}
      <h2 className="font-medium text-[1.75rem] leading-tight tracking-tight">
        {cognito
          ? "Cognito chat"
          : `${time[0].toUpperCase()}${time.slice(1)}, how can I help?`}
      </h2>
    </div>
  );

  return (
    <>
      {phoneWelcome}
      <div className="flex flex-col gap-2 px-4 pb-2 max-sm:hidden">
        {/*
        Keyed so React remounts the heading on every switch, which replays the
        entrance animation. Both headings are one line, so nothing moves.
      */}
        <h2
          className="fade-in-0 slide-in-from-top-1 type-section-title animate-in text-2xl tracking-tight duration-300 motion-reduce:animate-none"
          key={welcomeAnimationKey(cognito)}
        >
          {cognito ? "Cognito chat" : `Hi, good ${time}!`}
        </h2>
        <div className="flex items-center gap-2 self-start">
          <span className="type-body text-muted-foreground text-sm">
            Select agent
          </span>
          <ChatProfileSwitcher
            activeProfile={profile}
            disabled={profileSwitchDisabled}
            onProfileSwitch={onProfileSwitch}
            profileId={profileId}
            profiles={profiles}
            variant="prominent"
          />
        </div>
      </div>
    </>
  );
}

const subscribeToNothing = () => () => undefined;

const readHeaderSlot = () =>
  document.querySelector("[data-page-header-actions]");

/**
 * On a phone in agent mode, the app header holds the agent and the chat's
 * buttons. The header is outside the chat page, so they render into its slot.
 */
export function ChatPhoneHeader({
  children,
  switcher,
}: {
  children?: ReactNode;
  switcher: ReactNode;
}) {
  const { mode } = useAppMode();

  // On the first load the header mounts together with this page, so the slot is
  // read again after the commit.
  const slot = useSyncExternalStore(
    subscribeToNothing,
    readHeaderSlot,
    readHeaderSlot
  );

  return slot && mode !== "code"
    ? createPortal(
        <div className="flex min-w-0 flex-1 items-center gap-2 sm:hidden">
          {switcher}
          <div className="ml-auto flex shrink-0 items-center gap-2 [&_button]:size-12">
            {children}
          </div>
        </div>,
        slot
      )
    : null;
}

/**
 * Top bar of an open chat: its title, then a menu with rename, pin and delete.
 * The bar is desktop only. On a phone the app header has the same menu.
 * Same height and rule as the attachment panel header, so the two line up.
 */
export function ChatSessionBar({
  actions,
  activity,
  cognito,
  phoneActions,
  phoneMenu,
  phoneSwitcher,
  profile,
  profileId,
  sessionId,
}: {
  actions?: ReactNode;
  activity?: AgentActivity;
  cognito: boolean;
  phoneActions?: ReactNode;
  /** Items at the top of the phone menu. */
  phoneMenu?: ReactNode;
  phoneSwitcher?: ReactNode;
  profile?: ProfileSummary;
  profileId: string;
  sessionId: string;
}) {
  const navigate = useNavigate();
  const { mode } = useAppMode();
  const summary = useChatSessionSummary(profileId, sessionId);
  const updateSession = useUpdateSessionMutation();
  const deleteSession = useDeleteSessionMutation();
  const [renameTarget, setRenameTarget] = useState<SessionTarget | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SessionTarget | null>(null);
  const title = summary?.title?.trim() || "New chat";
  const pinned = Boolean(summary?.pinned);

  const menuItems = (
    <>
      <DropdownMenuItem
        onClick={() => setRenameTarget({ id: sessionId, title })}
      >
        <PencilEdit02Icon aria-hidden="true" className="size-4" />
        Rename
      </DropdownMenuItem>
      <DropdownMenuItem
        onClick={() =>
          updateSession.mutate({
            input: { pinned: !pinned },
            profileId,
            sessionId,
          })
        }
      >
        {pinned ? (
          <PinOffIcon aria-hidden="true" className="size-4" />
        ) : (
          <PinIcon aria-hidden="true" className="size-4" />
        )}
        {pinned ? "Unpin" : "Pin"}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        className="text-destructive"
        onClick={() => setDeleteTarget({ id: sessionId, title })}
      >
        <Delete02Icon aria-hidden="true" className="size-4" />
        Delete
      </DropdownMenuItem>
    </>
  );

  return (
    <div className="app-shell-header -mx-6 gap-2 px-4 max-sm:hidden">
      <ChatPhoneHeader switcher={phoneSwitcher}>
        {phoneActions}
        <Button
          aria-label="New chat"
          className="size-12 rounded-full"
          nativeButton={false}
          render={<Link to={navHrefForPage("chat", profileId)} />}
          variant="outline"
        >
          <PencilEdit02Icon aria-hidden="true" className="size-5.5" />
        </Button>
        {cognito ? null : (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  aria-label="More chat actions"
                  className="size-12 rounded-full"
                  variant="outline"
                />
              }
            >
              <MoreHorizontalIcon aria-hidden="true" className="size-5.5" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="min-w-48 [&_[data-slot=dropdown-menu-item]]:min-h-11"
            >
              {phoneMenu}
              {menuItems}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </ChatPhoneHeader>
      <div className="flex h-7 min-w-0 flex-1 items-center gap-2">
        {profile && mode !== "code" ? (
          <ProfileAvatar
            active
            activity={activity}
            className="outline-none"
            profile={profile}
            size="sm"
          />
        ) : null}
        {cognito ? (
          <h1 className="truncate px-2.5 font-medium text-sm">Cognito chat</h1>
        ) : (
          <div className="flex min-w-0 items-center gap-1 pl-2.5">
            <h1 className="truncate font-semibold text-[15px] tracking-tight">
              {title}
            </h1>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    aria-label="More chat actions"
                    className="text-muted-foreground"
                    size="icon-xs"
                    variant="ghost"
                  />
                }
              >
                <MoreHorizontalIcon aria-hidden="true" className="size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                {menuItems}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </div>
      {actions ? (
        <div className="flex h-7 shrink-0 items-center gap-1">{actions}</div>
      ) : null}
      <RecentChatsDialogs
        deleteTarget={deleteTarget}
        onDelete={async () => {
          await deleteSession.mutateAsync(sessionId);
          setDeleteTarget(null);
          navigate(navHrefForPage("chat", profileId), { replace: true });
        }}
        onRename={async (event) => {
          event.preventDefault();
          const next = renameTarget?.title.trim();

          if (!next || updateSession.isPending) {
            return;
          }

          await updateSession.mutateAsync({
            input: { title: next },
            profileId,
            sessionId,
          });
          setRenameTarget(null);
        }}
        onRenameTitleChange={(next) =>
          setRenameTarget((current) =>
            current ? { ...current, title: next } : current
          )
        }
        renameTarget={renameTarget}
        setDeleteTarget={setDeleteTarget}
        setRenameTarget={setRenameTarget}
      />
    </div>
  );
}

/** The title row of a chat with no messages yet. */
export function NewChatTopBar({ toggle }: { toggle: ReactNode }) {
  return (
    <div className="app-shell-header bg-background px-4 max-sm:hidden">
      <h1 className="truncate px-2 font-semibold text-[15px] tracking-tight">
        New chat
      </h1>
      {toggle ? <div className="ml-auto">{toggle}</div> : null}
    </div>
  );
}
