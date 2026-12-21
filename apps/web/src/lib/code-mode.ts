import type { AgentChannel } from "@nakama/core";
import {
  CODING_AGENT_IDS,
  type ProviderModelOption,
  type SessionSummary,
  type ThinkingEffort,
} from "@nakama/core/contract";
import { clampThinkingEffort } from "@nakama/core/thinking-effort";
import { Add01Icon, Folder01Icon, GithubIcon } from "hugeicons-react";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  CODING_AGENT_PROVIDER_PREFIX,
  decodeModelSelection,
} from "@/lib/models";
import { PAGE_PATHS } from "@/lib/navigation";

type AppMode = "agent" | "code";

const APP_MODE_KEY = "nakama-app-mode";

const listeners = new Set<() => void>();

// Keeps the choice for this visit when storage is unavailable.
let chosenMode: AppMode | null = null;

/**
 * The desktop app, which has its own title bar. The Electron preload sets
 * `data-desktop` after the first render, so the user agent is the check that
 * holds from the start.
 */
export function isDesktopApp(): boolean {
  return navigator.userAgent.includes("Electron/");
}

/** Code mode is desktop only and off unless the web build sets `VITE_CODE_MODE=1`. */
export function isCodeModeAvailable(): boolean {
  return import.meta.env.VITE_CODE_MODE === "1" && isDesktopApp();
}

const PROVIDER_SETUP_KEY = "nakama-provider-setup-seen";

/**
 * Code mode starts with no setup. The model provider step runs once, when the
 * person first opens agent mode, and again only until they finish or skip it.
 */
export function needsProviderSetup(mode: AppMode, providerConfigured: boolean) {
  if (!isCodeModeAvailable() || mode !== "agent" || providerConfigured) {
    return false;
  }

  try {
    return localStorage.getItem(PROVIDER_SETUP_KEY) !== "1";
  } catch {
    return false;
  }
}

export function markProviderSetupSeen() {
  try {
    localStorage.setItem(PROVIDER_SETUP_KEY, "1");
  } catch {
    // Without storage the wizard is not forced again, so nobody is trapped.
  }
}

function readAppMode(): AppMode {
  if (!isCodeModeAvailable()) {
    return "agent";
  }

  if (chosenMode) {
    return chosenMode;
  }

  // Code mode leads until the person picks agent mode.
  try {
    return localStorage.getItem(APP_MODE_KEY) === "agent" ? "agent" : "code";
  } catch {
    return "code";
  }
}

function notify() {
  for (const listener of listeners) {
    listener();
  }
}

function setAppMode(mode: AppMode) {
  chosenMode = mode;

  try {
    localStorage.setItem(APP_MODE_KEY, mode);
  } catch {
    // Private mode or a full quota: `chosenMode` keeps it for this visit.
  }

  notify();
}

const CODE_PROJECT_KEY = "nakama-code-project";

// Keeps the pick for this visit when storage is unavailable.
let chosenProject: string | null = null;

function readCodeProject(): string | null {
  if (chosenProject) {
    return chosenProject;
  }

  try {
    return localStorage.getItem(CODE_PROJECT_KEY);
  } catch {
    return null;
  }
}

/** Remembers the Code mode project by its path, as `CodeProject.path` gives it. */
export function selectCodeProject(path: string) {
  chosenProject = path;

  try {
    localStorage.setItem(CODE_PROJECT_KEY, path);
  } catch {
    // Private mode or a full quota: `chosenProject` keeps it for this visit.
  }

  notify();
}

/** Art for the back of the Code mode new session screen, from `public/`. */
export const CODE_BACKGROUNDS = [
  { id: "rooftop", label: "Rooftop", src: "/code-backgrounds/rooftop.webp" },
  { id: "hilltop", label: "Hilltop", src: "/code-backgrounds/hilltop.webp" },
  { id: "planet", label: "Planet", src: "/code-backgrounds/planet.webp" },
] as const;

export type CodeBackgroundId = "none" | (typeof CODE_BACKGROUNDS)[number]["id"];

const CODE_BACKGROUND_KEY = "nakama-code-background";

const CODE_BACKGROUND_OPACITY_KEY = "nakama-code-background-opacity";

const DEFAULT_CODE_BACKGROUND: CodeBackgroundId = "rooftop";

const DEFAULT_CODE_BACKGROUND_OPACITY = 70;

// Keep the picks for this visit when storage is unavailable.
let chosenBackground: CodeBackgroundId | null = null;

let chosenBackgroundOpacity: number | null = null;

function isCodeBackgroundId(value: string | null): value is CodeBackgroundId {
  return (
    value === "none" ||
    CODE_BACKGROUNDS.some((background) => background.id === value)
  );
}

function readCodeBackground(): CodeBackgroundId {
  if (chosenBackground) {
    return chosenBackground;
  }

  try {
    const stored = localStorage.getItem(CODE_BACKGROUND_KEY);

    // A value from an older build that names art now gone gets the default.
    return isCodeBackgroundId(stored) ? stored : DEFAULT_CODE_BACKGROUND;
  } catch {
    return DEFAULT_CODE_BACKGROUND;
  }
}

function clampOpacity(value: number) {
  return Math.min(100, Math.max(0, Math.round(value)));
}

function readCodeBackgroundOpacity(): number {
  if (chosenBackgroundOpacity !== null) {
    return chosenBackgroundOpacity;
  }

  try {
    const stored = localStorage.getItem(CODE_BACKGROUND_OPACITY_KEY);
    const value = stored === null ? Number.NaN : Number(stored);

    return Number.isFinite(value)
      ? clampOpacity(value)
      : DEFAULT_CODE_BACKGROUND_OPACITY;
  } catch {
    return DEFAULT_CODE_BACKGROUND_OPACITY;
  }
}

function setCodeBackground(id: CodeBackgroundId) {
  chosenBackground = id;

  try {
    localStorage.setItem(CODE_BACKGROUND_KEY, id);
  } catch {
    // Private mode or a full quota: `chosenBackground` keeps it for this visit.
  }

  notify();
}

function setCodeBackgroundOpacity(value: number) {
  const opacity = clampOpacity(value);
  chosenBackgroundOpacity = opacity;

  try {
    localStorage.setItem(CODE_BACKGROUND_OPACITY_KEY, String(opacity));
  } catch {
    // Private mode or a full quota: `chosenBackgroundOpacity` keeps it.
  }

  notify();
}

export function isMacPlatform(): boolean {
  return navigator.userAgent.includes("Mac");
}

/** Option+Cmd (Ctrl+Alt off a Mac) plus an arrow picks a mode. */
export const MODE_SHORTCUT_KEYS = {
  agent: "ArrowLeft",
  code: "ArrowRight",
} as const;

/** True for the platform's primary key alone: Cmd on a Mac, Ctrl elsewhere. */
export function isPrimaryKey(event: KeyboardEvent): boolean {
  return isMacPlatform()
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
}

/**
 * The primary key plus `key` (and Shift when `shift`) toggles a panel. It
 * listens in the capture phase, so it works while the terminal has the keys.
 */
export function usePanelShortcut({
  enabled,
  key,
  shift,
  toggle,
}: {
  enabled: boolean;
  key: string;
  shift: boolean;
  toggle: () => void;
}) {
  const onShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (
      !isPrimaryKey(event) ||
      event.altKey ||
      event.shiftKey !== shift ||
      event.key.toLowerCase() !== key
    ) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    toggle();
  });

  useEffect(() => {
    if (!enabled) {
      return;
    }

    const onKeyDown = (event: KeyboardEvent) => onShortcut(event);

    window.addEventListener("keydown", onKeyDown, true);

    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [enabled]);
}

/**
 * Cmd+, (Ctrl+, off a Mac) opens Settings. From any Settings page it goes back
 * to the page open before Settings, or to chat when there was none.
 */
export function useSettingsShortcut() {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const pageBeforeSettings = useRef<string>(PAGE_PATHS.chat);

  const inSettings =
    pathname === PAGE_PATHS.customize ||
    pathname.startsWith(`${PAGE_PATHS.customize}/`);

  useEffect(() => {
    if (!inSettings) {
      pageBeforeSettings.current = `${pathname}${search}`;
    }
  }, [inSettings, pathname, search]);

  usePanelShortcut({
    enabled: true,
    key: ",",
    shift: false,
    toggle: () =>
      navigate(inSettings ? pageBeforeSettings.current : PAGE_PATHS.customize),
  });
}

export function useModeShortcut() {
  useEffect(() => {
    if (!isCodeModeAvailable()) {
      return;
    }

    const onKeyDown = (event: KeyboardEvent) => {
      // An editor or field that handles the key itself calls preventDefault.
      if (
        event.defaultPrevented ||
        !isPrimaryKey(event) ||
        !event.altKey ||
        event.shiftKey
      ) {
        return;
      }

      const mode =
        event.key === MODE_SHORTCUT_KEYS.agent
          ? "agent"
          : event.key === MODE_SHORTCUT_KEYS.code
            ? "code"
            : null;

      if (mode) {
        event.preventDefault();
        setAppMode(mode);
      }
    };

    window.addEventListener("keydown", onKeyDown);

    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function useAppMode() {
  const mode = useSyncExternalStore(subscribe, readAppMode);

  return { mode, setMode: setAppMode };
}

export function useCodeModePage() {
  const { mode, setMode } = useAppMode();

  const [isOpening, setIsOpening] = useState(
    () => mode !== "code" && isCodeModeAvailable()
  );

  useEffect(() => {
    if (isOpening) {
      setMode("code");
      setIsOpening(false);
    }
  }, [isOpening, setMode]);

  if (mode === "code") {
    return "ready";
  }

  return isOpening ? "opening" : "closed";
}

/** The path of the project picked last. It can name a project that is gone. */
export function useSelectedCodeProject() {
  return useSyncExternalStore(subscribe, readCodeProject);
}

/** The new session background and its opacity, 0 to 100. */
export function useCodeBackground() {
  const id = useSyncExternalStore(subscribe, readCodeBackground);
  const opacity = useSyncExternalStore(subscribe, readCodeBackgroundOpacity);

  return {
    background: CODE_BACKGROUNDS.find((background) => background.id === id),
    id,
    opacity,
    setBackground: setCodeBackground,
    setOpacity: setCodeBackgroundOpacity,
  };
}

// A new code chat's first task, by session id, until the chat page sends it
// or puts it back in its composer. Session storage keeps it over a reload.
const CODE_TASK_KEY_PREFIX = "nakama-code-task:";

// Keeps tasks for this visit when storage is unavailable.
const codeTasks = new Map<string, string>();

// A preview belongs to the first turn in this window. A reload drops it.
let codeBrowserPreview: { sessionId: string; url: string } | undefined;

export function queueCodeTask(
  sessionId: string,
  task: string,
  previewUrl?: string
) {
  codeBrowserPreview = previewUrl ? { sessionId, url: previewUrl } : undefined;
  codeTasks.set(sessionId, task);

  try {
    sessionStorage.setItem(`${CODE_TASK_KEY_PREFIX}${sessionId}`, task);
  } catch {
    // Private mode or a full quota: `codeTasks` keeps it for this visit.
  }
}

export function takeCodeTask(sessionId: string): string | undefined {
  let stored: string | null = null;

  try {
    stored = sessionStorage.getItem(`${CODE_TASK_KEY_PREFIX}${sessionId}`);
    sessionStorage.removeItem(`${CODE_TASK_KEY_PREFIX}${sessionId}`);
  } catch {
    // Storage is unavailable: `codeTasks` holds the task.
  }

  const task = codeTasks.get(sessionId) ?? stored ?? undefined;
  codeTasks.delete(sessionId);

  return task;
}

export function takeCodeBrowserPreview(sessionId: string): string | undefined {
  if (codeBrowserPreview?.sessionId !== sessionId) {
    return undefined;
  }

  const { url } = codeBrowserPreview;
  codeBrowserPreview = undefined;

  return url;
}

/** The composer's Plan toggle and placeholder; only a Code chat has them. */
export function planComposerProps({
  channel,
  plan,
  planMode,
  placeholder,
  readOnly,
  setPlanMode,
}: {
  channel: AgentChannel;
  plan: string | null;
  planMode: boolean;
  placeholder?: string;
  readOnly: boolean;
  setPlanMode: (on: boolean) => void;
}) {
  const canPlan = channel === "code" && !readOnly;

  return {
    onPlanModeChange: canPlan ? setPlanMode : undefined,
    placeholder:
      canPlan && planMode && plan
        ? "Give feedback on the plan..."
        : placeholder,
    planMode: canPlan && planMode,
  };
}

export function codeSessionTitle(session: SessionSummary) {
  return session.title || session.preview || "New session";
}

// GitHub clones into ~/code and local folder adds a folder as it is. Create
// new repository only holds input yet.
export const ADD_PROJECT_CHOICES = [
  { action: "new", icon: Add01Icon, label: "Create new repository" },
  { action: "github", icon: GithubIcon, label: "Start from GitHub" },
  { action: "folder", icon: Folder01Icon, label: "Start from local folder" },
] as const;

/** Cmd+Shift on a Mac, Ctrl+Shift elsewhere, plus `key`. */
export function isCycleShortcut(event: globalThis.KeyboardEvent, code: string) {
  // A key in a dialog, or one a dialog takes, is not for the page behind it.
  if (
    event.defaultPrevented ||
    document.querySelector('[role="dialog"], [role="alertdialog"]')
  ) {
    return false;
  }

  const mod = isMacPlatform() ? event.metaKey : event.ctrlKey;

  return mod && event.shiftKey && !event.altKey && event.code === code;
}

/** The next item after `current`, back to the first after the last. */
export function nextOf<T extends string>(
  items: readonly T[],
  current: string | null
) {
  const values: readonly string[] = items;

  return items[(values.indexOf(current ?? "") + 1) % items.length];
}

/** A coding agent pick, or null for a Nakama model. */
export function codingAgentChoice(selection: string | null) {
  const decoded = selection ? decodeModelSelection(selection) : null;

  const agent = CODING_AGENT_IDS.find(
    (id) => decoded?.providerId === `${CODING_AGENT_PROVIDER_PREFIX}${id}`
  );

  return agent && decoded ? { agent, modelId: decoded.modelId } : null;
}

/** The effort a model runs at: the pick, lowered to what the model takes. */
export function effortFor(
  option:
    | {
        efforts: readonly unknown[] | null;
        model: Pick<ProviderModelOption, "id" | "provider">;
      }
    | undefined,
  effort: ThinkingEffort
) {
  if (!option?.efforts) {
    return null;
  }

  return clampThinkingEffort(effort, option.model.id, option.model.provider);
}
