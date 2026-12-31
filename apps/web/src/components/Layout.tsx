import { Button } from "@nakama/ui/button";
import { TooltipProvider } from "@nakama/ui/tooltip";
import { cn } from "@nakama/ui/utils";
import {
  ArrowLeft01Icon,
  ArrowLeft02Icon,
  ArrowRight01Icon,
  PanelLeftIcon,
  Search01Icon,
} from "hugeicons-react";
import { lazy, type ReactNode, Suspense, useMemo } from "react";
import {
  Link,
  Outlet,
  useLocation,
  useMatch,
  useNavigate,
} from "react-router-dom";
import { AppSidebar } from "@/components/AppSidebar";
import { CodeModeNewSession } from "@/components/CodeModeNewSession";
import { CodeModeSettings } from "@/components/CodeModeSettings";
import {
  CodeModeSidebar,
  ModeSwitch,
  useLeaveChatOnModeChange,
} from "@/components/CodeModeSidebar";
import {
  CodeModeUsage,
  CodeModeUsageRefresh,
} from "@/components/CodeModeUsage";
import { CommandPalette } from "@/components/CommandPalette";
import { MobileNavDrawer } from "@/components/MobileNavDrawer";
import { WebPushPrompt } from "@/components/notifications/web-push-prompt";
import { ProfileRail } from "@/components/ProfileRail";
import { RouteBoundary } from "@/components/RouteBoundary";
import { SwipeNavigation } from "@/components/SwipeNavigation";
import { useBtwChatStore } from "@/context/btw-chat-store";
import { useAppContext } from "@/context/use-app-context";
import { useAgentGroupQuery } from "@/hooks/use-agent-groups";
import { useOrgPlugins } from "@/hooks/use-plugins";
import { useChatSessionSummary } from "@/hooks/use-resource-mutations";
import { useSidebarCollapsed } from "@/hooks/use-sidebar-collapsed";
import { useOrgFromNotification, usePushPresence } from "@/hooks/use-web-push";
import {
  isCodeModeAvailable,
  isDesktopApp,
  isMacDesktopApp,
  useAppMode,
  useModeShortcut,
  useSettingsShortcut,
} from "@/lib/code-mode";
import {
  canStepHistory,
  enabledPluginNavEntries,
  findNavItem,
  groupRouteFromPath,
  PAGE_PATHS,
  type PageId,
  pageIdFromPath,
  pluginIdFromPath,
  profilePath,
  SIDEBAR_PAGE_IDS,
  sidebarPageId,
} from "@/lib/navigation";

const BtwChatHost = lazy(() =>
  import("@/components/chat/btw-chat").then((module) => ({
    default: module.BtwChatHost,
  }))
);

export function Layout() {
  const shell = useAppShell();
  const { mode } = useAppMode();
  useModeShortcut();
  useSettingsShortcut();
  useLeaveChatOnModeChange();
  usePushPresence();
  const switchingOrg = useOrgFromNotification();
  const btwOpen = useBtwChatStore((store) => store.chat !== null);

  const codePage = codeModePage(mode, shell.pathname);
  const CodePage = codePage ? CODE_MODE_PAGES[codePage] : null;
  const codeUsage = codePage === "usage";

  return (
    <TooltipProvider delay={0}>
      <div
        className="flex h-svh flex-col overflow-hidden bg-background"
        data-app-shell=""
      >
        <button
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:shadow"
          onClick={() => document.getElementById("main-content")?.focus()}
          type="button"
        >
          Skip to content
        </button>
        <DesktopTitleBar placement="window" />
        <div className="flex min-h-0 flex-1 overflow-hidden pl-[env(safe-area-inset-left)]">
          <SidebarColumn />
          <div
            className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden pr-[env(safe-area-inset-right)]"
            data-app-shell-content=""
          >
            <AppShellHeader
              actions={codeUsage ? <CodeModeUsageRefresh /> : null}
              hideBack={
                codePage === "settings" ||
                codeUsage ||
                shell.page === "pull-requests" ||
                shell.page === "issues"
              }
              hideDesktop={
                shell.page === "pull-requests" ||
                shell.page === "issues" ||
                shell.pathname.startsWith(`${PAGE_PATHS.profiles}/skills/`) ||
                // A group chat takes the full desktop column, like agent chat.
                groupRouteFromPath(shell.pathname) !== null
              }
              label={codeUsage ? "Coding agent usage" : shell.headerLabel}
              page={shell.page}
              parent={
                codeUsage
                  ? { label: "Settings", to: PAGE_PATHS.customize }
                  : undefined
              }
            />
            <AppShellError error={shell.error} />
            <main
              className={`${appShellMainClassName(shell.page, shell.pathname)} outline-none`}
              id="main-content"
              tabIndex={-1}
            >
              <RouteBoundary resetKey={shell.pathname}>
                {switchingOrg ? null : CodePage ? <CodePage /> : <Outlet />}
              </RouteBoundary>
            </main>
            {window.nakamaDesktop?.onScrollEnd ? <SwipeNavigation /> : null}
          </div>
        </div>
        {/* It floats over the page header, which drags the window. Electron
          applies drag regions in DOM order, so the bar's buttons come last to
          stay clickable. */}
        <DesktopTitleBar placement="header" />
      </div>
      <CommandPalette />
      <WebPushPrompt />
      {btwOpen ? (
        <Suspense fallback={null}>
          <BtwChatHost />
        </Suspense>
      ) : null}
    </TooltipProvider>
  );
}

/**
 * The rail and sidebar cost a fixed 296px, so on a phone they live in
 * MobileNavDrawer instead of the layout. On macOS the desktop title bar sits
 * on top of them while the sidebar is open. Collapsed, only the rail stays.
 */
export function SidebarColumn() {
  const { mode } = useAppMode();
  const { collapsed, toggle } = useSidebarCollapsed();

  return (
    <div className="hidden h-full flex-col sm:flex">
      <DesktopTitleBar placement="sidebar" />
      <div className="flex min-h-0 flex-1">
        {mode === "code" ? (
          <CodeModeSidebar />
        ) : (
          <>
            {/* The desktop title bar has its own expand button. */}
            <ProfileRail
              onExpand={collapsed && !isDesktopApp() ? toggle : undefined}
            />
            <AppSidebar />
          </>
        )}
      </div>
    </div>
  );
}

const CODE_MODE_PAGES = {
  "new-session": CodeModeNewSession,
  settings: CodeModeSettings,
  usage: CodeModeUsage,
} as const;

/** The Code mode page that takes the place of the route's own, if any. */
function codeModePage(
  mode: string,
  pathname: string
): keyof typeof CODE_MODE_PAGES | null {
  if (mode !== "code") {
    return null;
  }

  if (pathname === PAGE_PATHS.chat) {
    return "new-session";
  }

  // The Settings item opens the Code mode settings, and their Usage row
  // opens coding agent usage.
  if (pathname === PAGE_PATHS.customize) {
    return "settings";
  }

  return pathname === PAGE_PATHS.usage ? "usage" : null;
}

/**
 * The desktop app's window title bar. CSS shows it only under
 * `html[data-desktop]`, which the Electron preload sets.
 *
 * It spans the window, except on macOS, where it shares its row with the page
 * header: on top of the open `sidebar`, or floating at the left of the `header`
 * while the sidebar is hidden. Layout renders every place and only the one that
 * fits shows.
 */
export function DesktopTitleBar({
  placement,
}: {
  placement: "header" | "sidebar" | "window";
}) {
  const navigate = useNavigate();
  const mac = navigator.userAgent.includes("Mac");
  const { collapsed, toggle } = useSidebarCollapsed();

  const macPlacement = collapsed ? "header" : "sidebar";

  if (placement !== (isMacDesktopApp() ? macPlacement : "window")) {
    return null;
  }

  const onSidebar = placement === "sidebar";

  function step(by: -1 | 1) {
    if (canStepHistory(by)) {
      void navigate(by);
    }
  }

  return (
    <div
      className="desktop-title-bar"
      data-floating={placement === "header" || undefined}
      data-on-sidebar={onSidebar || undefined}
    >
      {/* The sidebar toggle sits by the window controls, in both modes. */}
      <Button
        aria-expanded={!collapsed}
        aria-keyshortcuts={mac ? "Meta+B" : "Control+B"}
        aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        className="text-muted-foreground hover:text-foreground"
        onClick={toggle}
        size="icon-sm"
        title={`${collapsed ? "Expand" : "Collapse"} sidebar (${mac ? "⌘B" : "Ctrl+B"})`}
        variant="ghost"
      >
        <PanelLeftIcon
          aria-hidden="true"
          className="size-4"
          strokeWidth={1.75}
        />
      </Button>
      <Button
        aria-label="Back"
        className="text-muted-foreground hover:text-foreground"
        onClick={() => step(-1)}
        size="icon-sm"
        title="Back"
        variant="ghost"
      >
        <ArrowLeft01Icon aria-hidden="true" className="size-4" />
      </Button>
      <Button
        aria-label="Forward"
        className="text-muted-foreground hover:text-foreground"
        onClick={() => step(1)}
        size="icon-sm"
        title="Forward"
        variant="ghost"
      >
        <ArrowRight01Icon aria-hidden="true" className="size-4" />
      </Button>
      {/* On the sidebar the bar holds the mode switch in place of the sidebar
        header. The collapsed sidebar hides in full, so the switch moves here
        then too. */}
      {(onSidebar || collapsed) && isCodeModeAvailable() ? (
        <ModeSwitch className={onSidebar ? "ml-auto" : undefined} />
      ) : null}
      {/* On macOS the page title takes the rest of the row. */}
      {placement === "window" ? <TitleBarSearch /> : null}
    </div>
  );
}

function TitleBarSearch() {
  return (
    <button
      className="desktop-title-bar-search"
      // CommandPalette owns its open state and listens for this shortcut.
      onClick={() =>
        window.dispatchEvent(
          new KeyboardEvent("keydown", { ctrlKey: true, key: "k" })
        )
      }
      type="button"
    >
      <Search01Icon aria-hidden="true" className="size-3.5" />
      <span className="flex-1 text-left">Search</span>
      <kbd className="font-sans text-2xs">Ctrl K</kbd>
    </button>
  );
}

function useAppShell() {
  const location = useLocation();
  const page = pageIdFromPath(location.pathname) ?? "chat";
  const { error } = useAppContext();
  const chatRoute = useMatch("/chat/:profileId/:sessionId");
  const chatProfileId = chatRoute?.params.profileId ?? "";
  const chatSessionId = chatRoute?.params.sessionId ?? null;

  const chatTitle = useChatSessionSummary(
    chatProfileId,
    chatSessionId
  )?.title?.trim();

  // On a phone the header names the group.
  const groupRoute = groupRouteFromPath(location.pathname);
  const { data: group } = useAgentGroupQuery(groupRoute?.groupId ?? "");
  const groupTitle = group?.name;

  const { data: orgPlugins = [] } = useOrgPlugins();

  const pluginNav = useMemo(
    () => enabledPluginNavEntries(orgPlugins),
    [orgPlugins]
  );

  const activePluginId = pluginIdFromPath(location.pathname);

  const activePlugin = pluginNav.find(
    (entry) => entry.pluginId === activePluginId
  );

  return {
    error,
    headerLabel:
      chatTitle ||
      groupTitle ||
      (activePlugin?.label ??
        findNavItem(sidebarPageId(page))?.label ??
        activePluginId ??
        undefined),
    page,
    pathname: location.pathname,
  };
}

function isFlushContentPage(page: PageId, pathname: string): boolean {
  return (
    page === "chat" ||
    page === "automations" ||
    page === "files" ||
    page === "plugins" ||
    page === "pull-requests" ||
    page === "issues" ||
    pathname.startsWith(`${PAGE_PATHS.groups}/`) ||
    pathname.startsWith(`${PAGE_PATHS.profiles}/skills/`) ||
    pathname.startsWith(`${PAGE_PATHS.soul}/playground/`)
  );
}

function appShellMainClassName(page: PageId, pathname: string): string {
  const flush = isFlushContentPage(page, pathname);
  const skillDetail = pathname.startsWith(`${PAGE_PATHS.profiles}/skills/`);

  return cn(
    "min-h-0 flex-1",
    // A flush page scrolls inside itself. A scrollbar gutter here would only
    // leave an empty strip on the right that full-width rules stop short of.
    flush
      ? "flex flex-col overflow-hidden"
      : "overflow-y-auto overflow-x-hidden sm:[scrollbar-gutter:stable]",
    flush || skillDetail ? null : "p-4 sm:p-6"
  );
}

function AppShellHeader({
  actions,
  hideBack,
  hideDesktop,
  label,
  page,
  parent,
}: {
  actions?: ReactNode;
  hideBack: boolean;
  hideDesktop: boolean;
  label: string | undefined;
  page: PageId;
  /** Shown before the title as a breadcrumb link. */
  parent?: { label: string; to: string };
}) {
  const { mode } = useAppMode();
  const hideTitle = page === "soul";
  // The chat page puts its agent and buttons in the header on phones.
  const chatHeader = page === "chat" && mode !== "code";

  const channelProfileId = useMatch(
    `${PAGE_PATHS.profiles}/:profileId/channels/:channel`
  )?.params.profileId;

  const showCustomizeBack =
    channelProfileId !== undefined ||
    (page !== "notifications" &&
      !SIDEBAR_PAGE_IDS.includes(sidebarPageId(page)));

  // SAFETY: PageId is a string union; the lookup falls back when the key is absent.
  const backLabel = channelProfileId
    ? "Back to agent"
    : ({
        customize: "Back to Chat",
        plugins: "Back to Plugins",
      }[page as string] ?? "Back to Settings");

  // SAFETY: PageId is a string union; the lookup falls back when the key is absent.
  const backPath = channelProfileId
    ? `${profilePath(channelProfileId)}#profile-connections`
    : ({
        customize: PAGE_PATHS.chat,
        plugins: PAGE_PATHS["plugin-management"],
      }[page as string] ?? PAGE_PATHS.customize);

  return (
    <header
      className={cn(
        "app-shell-header gap-2 bg-background px-3 sm:gap-4 sm:px-6",
        // Standalone on iOS the shell owns the status bar, so the bar grows by
        // the top inset and paints its own background under the notch.
        "h-[calc(3rem+env(safe-area-inset-top))] pt-[env(safe-area-inset-top)]",
        "max-sm:h-[calc(3.75rem+env(safe-area-inset-top))]",
        chatHeader && "max-sm:border-b-0",
        // Chat uses the full desktop column; phones still need the header
        // to reach navigation.
        (page === "chat" || hideDesktop) && "sm:hidden"
      )}
    >
      <MobileNavDrawer className="sm:hidden" />
      {!hideBack && (showCustomizeBack || page === "customize") && (
        <Button
          aria-label={backLabel}
          className="shrink-0 text-muted-foreground hover:text-foreground"
          nativeButton={false}
          render={<Link to={backPath} />}
          size="icon-sm"
          title={backLabel}
          variant="ghost"
        >
          <ArrowLeft02Icon
            aria-hidden="true"
            className="size-4"
            strokeWidth={1.75}
          />
        </Button>
      )}
      {hideTitle ? null : (
        <div
          className={
            chatHeader ? "sr-only" : "flex min-w-0 items-center gap-1.5"
          }
        >
          {parent ? (
            <>
              <Link
                className="shrink-0 font-medium text-[15px] text-muted-foreground tracking-tight hover:text-foreground"
                to={parent.to}
              >
                {parent.label}
              </Link>
              <ArrowRight01Icon
                aria-hidden
                className="size-3.5 shrink-0 text-muted-foreground"
                strokeWidth={1.75}
              />
            </>
          ) : null}
          <h1 className="min-w-0 truncate font-semibold text-[15px] text-foreground tracking-tight">
            {label}
          </h1>
        </div>
      )}
      <div
        className={cn(
          // Below sm the actions share the row with the menu button, so they
          // give way and scroll instead of pushing the header wider.
          "flex h-full min-w-0 items-stretch gap-2 sm:shrink-0",
          chatHeader ? "flex-1" : !hideTitle && "ml-auto"
        )}
        data-page-header-actions
      >
        {actions}
      </div>
    </header>
  );
}

function AppShellError({ error }: { error: string | null | undefined }) {
  if (!error) {
    return null;
  }

  return (
    <div
      className="shrink-0 border-red-200 border-b bg-red-50 px-4 py-3 text-red-800 text-sm sm:px-6 dark:border-red-900/40 dark:bg-red-950/30 dark:text-red-200"
      data-app-shell-error=""
    >
      {error}
    </div>
  );
}
