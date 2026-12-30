import type { AgentChannel } from "@nakama/core";
import {
  CODING_AGENT_IDS,
  type CodeSessionPullRequestState,
  type PermissionRequest,
  type ProviderModelOption,
  type SessionSummary,
  type ThinkingEffort,
} from "@nakama/core/contract";
import {
  clampThinkingEffort,
  isThinkingEffort,
} from "@nakama/core/thinking-effort";
import {
  Add01Icon,
  Folder01Icon,
  GithubIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestIcon,
  PencilEdit02Icon,
} from "hugeicons-react";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { PermissionControl } from "@/components/CodeModeComposerMenus";
import type { FileUIPart } from "@/lib/ai-ui-types";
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

const CODE_WORKTREE_KEY = "nakama-code-worktree";

// Keeps the choice for this visit when storage is unavailable.
let chosenWorktree: boolean | null = null;

function readCodeWorktree(): boolean {
  if (chosenWorktree !== null) {
    return chosenWorktree;
  }

  try {
    return localStorage.getItem(CODE_WORKTREE_KEY) === "1";
  } catch {
    return false;
  }
}

export function setCodeWorktree(on: boolean) {
  chosenWorktree = on;

  try {
    localStorage.setItem(CODE_WORKTREE_KEY, on ? "1" : "0");
  } catch {
    // Private mode or a full quota: `chosenWorktree` keeps it for this visit.
  }

  notify();
}

/** Whether a new session gets its own Git worktree. Off until turned on. */
export function useCodeWorktree() {
  return useSyncExternalStore(subscribe, readCodeWorktree);
}

const CODE_GROUPS_KEY = "nakama-code-group-by-worktree";

let chosenGroups: boolean | null = null;

function readCodeGroups(): boolean {
  if (chosenGroups !== null) {
    return chosenGroups;
  }

  try {
    return localStorage.getItem(CODE_GROUPS_KEY) === "1";
  } catch {
    return false;
  }
}

export function setCodeGroups(on: boolean) {
  chosenGroups = on;

  try {
    localStorage.setItem(CODE_GROUPS_KEY, on ? "1" : "0");
  } catch (error) {
    console.error("[code-mode] group setting not saved", error);
  }

  notify();
}

export function useCodeGroups() {
  return useSyncExternalStore(subscribe, readCodeGroups);
}

const CODE_MODEL_KEY = "nakama-code-model";

// Keeps the pick for this visit when storage is unavailable.
let chosenModel: string | null = null;

function readCodeModel(): string | null {
  if (chosenModel) {
    return chosenModel;
  }

  try {
    return localStorage.getItem(CODE_MODEL_KEY);
  } catch {
    return null;
  }
}

/** Remembers the model picked for a new session. Null forgets it. */
export function selectCodeModel(selection: string | null) {
  chosenModel = selection;

  try {
    if (selection) {
      localStorage.setItem(CODE_MODEL_KEY, selection);
    } else {
      localStorage.removeItem(CODE_MODEL_KEY);
    }
  } catch {
    // Private mode or a full quota: `chosenModel` keeps it for this visit.
  }

  notify();
}

/** The model picked last. It can name a model that is gone. */
export function useSelectedCodeModel() {
  return useSyncExternalStore(subscribe, readCodeModel);
}

export function isMacPlatform(): boolean {
  return navigator.userAgent.includes("Mac");
}

/**
 * The desktop app on macOS. There the title bar sits on top of the open
 * sidebar and takes the place of the sidebar's own header.
 */
export function isMacDesktopApp(): boolean {
  return isDesktopApp() && isMacPlatform();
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

// A new code chat's first task, by session id, until the chat page sends it
// or puts it back in its composer. Session storage keeps it over a reload.
const CODE_TASK_KEY_PREFIX = "nakama-code-task:";

// Keeps tasks for this visit when storage is unavailable.
const codeTasks = new Map<string, string>();

// Files that go with the first task, by session id. They can be too big for
// session storage, so a reload drops them.
const codeFiles = new Map<string, FileUIPart[]>();

// A preview belongs to the first turn in this window. A reload drops it.
let codeBrowserPreview: { sessionId: string; url: string } | undefined;

export function queueCodeTask(
  sessionId: string,
  task: string,
  previewUrl?: string,
  files: FileUIPart[] = []
) {
  codeBrowserPreview = previewUrl ? { sessionId, url: previewUrl } : undefined;
  codeTasks.set(sessionId, task);

  if (files.length > 0) {
    codeFiles.set(sessionId, files);
  }

  try {
    sessionStorage.setItem(`${CODE_TASK_KEY_PREFIX}${sessionId}`, task);
  } catch {
    // Private mode or a full quota: `codeTasks` keeps it for this visit.
  }
}

const NO_FILES: FileUIPart[] = [];

/** The first task still queued for a chat, left in the queue. */
export function peekCodeTask(
  sessionId: string
): { files: FileUIPart[]; task: string } | null {
  let task = codeTasks.get(sessionId) ?? null;

  if (task === null) {
    try {
      task = sessionStorage.getItem(`${CODE_TASK_KEY_PREFIX}${sessionId}`);
    } catch {
      // Storage is unavailable: `codeTasks` is the only place to look.
    }
  }

  return task === null
    ? null
    : { files: codeFiles.get(sessionId) ?? NO_FILES, task };
}

export function takeCodeFiles(sessionId: string): FileUIPart[] {
  const files = codeFiles.get(sessionId) ?? [];
  codeFiles.delete(sessionId);

  return files;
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

/**
 * What a Code chat's composer adds: `/plan`, the Plan chip, the permission mode
 * and the placeholder.
 */
export function planComposerProps({
  channel,
  onLeavePlanMode,
  onPlan,
  permission,
  permissionRequest,
  plan,
  planMode,
  placeholder,
  readOnly,
}: {
  channel: AgentChannel;
  onLeavePlanMode: () => void;
  onPlan: (task: string, files: FileUIPart[]) => boolean;
  permission: PermissionControl;
  permissionRequest: PermissionRequest | null;
  plan: string | null;
  planMode: boolean;
  placeholder?: string;
  readOnly: boolean;
}) {
  const codeChat = channel === "code";
  const canPlan = codeChat && !readOnly;

  return {
    onLeavePlanMode,
    onPlan: canPlan ? onPlan : undefined,
    permission: codeChat ? permission : undefined,
    placeholder: permissionRequest
      ? "Or tell Nakama what to do instead..."
      : canPlan && planMode && plan
        ? "Give feedback on the plan..."
        : placeholder,
    planMode: canPlan && planMode,
  };
}

export function codeSessionTitle(session: SessionSummary) {
  return session.title || session.preview || "New session";
}

export const PULL_REQUEST_STATES = {
  closed: {
    className: "text-destructive",
    icon: GitPullRequestClosedIcon,
    label: "Pull request closed",
  },
  failing: {
    className: "text-destructive",
    icon: GitPullRequestIcon,
    label: "Pull request checks failed",
  },
  merged: {
    className: "text-violet-600 dark:text-violet-400",
    icon: GitMergeIcon,
    label: "Pull request merged",
  },
  open: {
    className: "text-emerald-600 dark:text-emerald-400",
    icon: GitPullRequestIcon,
    label: "Pull request open",
  },
} as const;

export const SESSION_STATUS_FILTERS = [
  { label: "Running", value: "running" },
  { label: "Open pull request", value: "open" },
  { label: "Merged pull request", value: "merged" },
  { label: "Closed pull request", value: "closed" },
] as const;

export const SESSION_AGENT_FILTERS = [
  { label: "Nakama", value: "nakama" },
  { label: "Claude", value: "claude" },
  { label: "Codex", value: "codex" },
  { label: "OpenCode", value: "opencode" },
] as const;

/** Picked values; an empty list does not filter. */
export interface SessionFilter {
  agents: (typeof SESSION_AGENT_FILTERS)[number]["value"][];
  statuses: (typeof SESSION_STATUS_FILTERS)[number]["value"][];
}

export const NO_SESSION_FILTER: SessionFilter = { agents: [], statuses: [] };

/** A chat matches one picked value of each list that has one. */
export function matchesFilter(
  session: SessionSummary,
  pullRequestState: CodeSessionPullRequestState | undefined,
  filter: SessionFilter
) {
  const agent = session.codingAgent ?? "nakama";

  if (
    filter.agents.length > 0 &&
    !filter.agents.some((value) => value === agent)
  ) {
    return false;
  }

  if (filter.statuses.length === 0) {
    return true;
  }

  return filter.statuses.some((status) => {
    if (status === "running") {
      return session.active;
    }

    // Failed checks leave the pull request open.
    if (status === "open") {
      return pullRequestState === "open" || pullRequestState === "failing";
    }

    return pullRequestState === status;
  });
}

// Scratch makes today's folder in ~/code, GitHub clones into ~/code and local
// folder adds a folder as it is. Create new repository only holds input yet.
export const ADD_PROJECT_CHOICES = [
  { action: "scratch", icon: PencilEdit02Icon, label: "Start from scratch" },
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

/** A code chat's session id, so its artifacts read from the project. */
export function codeChatSessionId(
  session: { id: string } | null | undefined,
  channel: string | null | undefined
): string | undefined {
  return channel === "code" ? session?.id : undefined;
}

/**
 * The effort a model runs at. A native model takes the pick, else the
 * profile's, lowered to what it takes. A coding agent takes the pick if it
 * offers it, else the effort set in AI providers.
 */
export function effortFor(
  option:
    | {
        defaultEffort: string | null;
        efforts: ReadonlyArray<{ value: string }> | null;
        model: Pick<ProviderModelOption, "id" | "provider">;
      }
    | undefined,
  picked: string | null,
  profileEffort: ThinkingEffort
): string | null {
  if (!option?.efforts) {
    return null;
  }

  if (option.model.provider === "acp") {
    return picked && option.efforts.some((entry) => entry.value === picked)
      ? picked
      : option.defaultEffort;
  }

  return clampThinkingEffort(
    isThinkingEffort(picked) ? picked : profileEffort,
    option.model.id,
    option.model.provider
  );
}
