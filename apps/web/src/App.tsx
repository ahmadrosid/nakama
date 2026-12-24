import { QueryClientProvider } from "@tanstack/react-query";
import { type ComponentType, lazy, useEffect, useState } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { AuthGuard } from "@/components/AuthGuard";
import { PlatformAdminGuard } from "@/components/PlatformAdminGuard";
import { RouteBoundary } from "@/components/RouteBoundary";
import { SetupGuard } from "@/components/SetupGuard";
import { AppProvider } from "@/context/app-context";
import { AuthProvider } from "@/context/auth-context";
import { AppQueryPrefetch } from "@/hooks/use-app-queries";
import { PAGE_PATHS, settingsPathFromLegacy } from "@/lib/navigation";
import { onGlobalQueryError, queryClient } from "@/lib/query-client";

const lazyPage = <Name extends string>(
  load: () => Promise<Record<Name, ComponentType>>,
  name: Name
) => {
  let loaded: ComponentType | null = null;

  const loadPage = async () => {
    const page: ComponentType = (await load())[name];
    loaded = page;

    return { default: page };
  };

  const LazyPage = lazy(loadPage);

  function Page() {
    // lazy() shows the loading screen once, even for a page that is already
    // here. React then holds the next page for 300 ms.
    const [Ready] = useState(() => loaded);

    return Ready ? <Ready /> : <LazyPage />;
  }

  Page.preload = loadPage;

  return Page;
};

/**
 * A lazy page that can load before it renders. A page that is ready renders at
 * once: a Suspense fallback holds the next one back for 300 ms.
 */
function preloadablePage(load: () => Promise<ComponentType>) {
  const LazyPage = lazy(async () => ({ default: await load() }));
  let loaded: ComponentType | null = null;

  function Page() {
    // Kept for the life of the page, so a late load does not remount it.
    const [content] = useState(() => ({ Page: loaded ?? LazyPage }));

    return <content.Page />;
  }

  const preload = async () => {
    try {
      loaded = await load();
    } catch {
      // LazyPage loads it again and RouteBoundary shows the error.
    }
  };

  return [Page, preload] as const;
}

const [Layout, preloadLayout] = preloadablePage(
  async () => (await import("@/components/Layout")).Layout
);

const AutomationsPage = lazyPage(
  () => import("@/pages/AutomationsPage"),
  "AutomationsPage"
);

const [ChatPage, preloadChatPage] = preloadablePage(
  async () => (await import("@/pages/ChatPage")).ChatPage
);

// Most visits open here, so load both now, not after the guards' API calls.
if (/^\/(chat(\/|$)|$)/.test(window.location.pathname)) {
  void preloadLayout();
  void preloadChatPage();
}

// A reload on a chat loads the shell and the chat page together, during sign-in.
// A failed download is tried again, and reported, when the route renders.
if (window.location.pathname.startsWith(PAGE_PATHS.chat)) {
  void Promise.allSettled([Layout.preload(), ChatPage.preload()]);
}

const CodeIssueDetailPage = lazyPage(
  () => import("@/pages/CodeIssueDetailPage"),
  "CodeIssueDetailPage"
);

const CodeIssuesPage = lazyPage(
  () => import("@/pages/CodeIssuesPage"),
  "CodeIssuesPage"
);

const CodePullRequestDetailPage = lazyPage(
  () => import("@/pages/CodePullRequestDetailPage"),
  "CodePullRequestDetailPage"
);

const CodePullRequestsPage = lazyPage(
  () => import("@/pages/CodePullRequestsPage"),
  "CodePullRequestsPage"
);

const CustomizePage = lazyPage(
  () => import("@/pages/CustomizePage"),
  "CustomizePage"
);

const SkillsPage = lazyPage(
  () => import("@/pages/CustomizePage"),
  "SkillsPage"
);

const FilesPage = lazyPage(() => import("@/pages/FilesPage"), "FilesPage");

const IntegrationsPage = lazyPage(
  () => import("@/pages/IntegrationsPage"),
  "IntegrationsPage"
);

const DesktopConnectPage = lazyPage(
  () => import("@/pages/DesktopConnectPage"),
  "DesktopConnectPage"
);

const LoginPage = lazyPage(() => import("@/pages/LoginPage"), "LoginPage");

const PasswordResetPage = lazyPage(
  () => import("@/pages/PasswordResetPage"),
  "PasswordResetPage"
);

const AcceptInvitePage = lazyPage(
  () => import("@/pages/AcceptInvitePage"),
  "AcceptInvitePage"
);

const NotificationsPage = lazyPage(
  () => import("@/pages/NotificationsPage"),
  "NotificationsPage"
);

const TeamDetailPage = lazyPage(
  () => import("@/pages/TeamDetailPage"),
  "TeamDetailPage"
);

const OrganizationPage = lazyPage(
  () => import("@/pages/OrganizationPage"),
  "OrganizationPage"
);

const EventsPage = lazyPage(() => import("@/pages/EventsPage"), "EventsPage");

const ProfileChannelSettingsPage = lazyPage(
  () => import("@/pages/profiles/profile-config-tab"),
  "ProfileChannelSettingsPage"
);

const ProfilesPage = lazyPage(
  () => import("@/pages/ProfilesPage"),
  "ProfilesPage"
);

const PublicArtifactSharePage = lazyPage(
  () => import("@/pages/PublicArtifactSharePage"),
  "PublicArtifactSharePage"
);

const LlmProvidersPage = lazyPage(
  () => import("@/pages/SettingsPage"),
  "LlmProvidersPage"
);

const SettingsPage = lazyPage(
  () => import("@/pages/SettingsPage"),
  "SettingsPage"
);

const SetupWizardPage = lazyPage(
  () => import("@/pages/SetupWizardPage"),
  "SetupWizardPage"
);

const SkillDetailPage = lazyPage(
  () => import("@/pages/SkillDetailPage"),
  "SkillDetailPage"
);

const StatusPage = lazyPage(() => import("@/pages/StatusPage"), "StatusPage");

const LlmUsageTab = lazyPage(() => import("@/pages/StatusPage"), "LlmUsageTab");

const AgentGroupsPage = lazyPage(
  () => import("@/pages/AgentGroupsPage"),
  "AgentGroupsPage"
);

const AgentGroupChatPage = lazyPage(
  () => import("@/pages/AgentGroupChatPage"),
  "AgentGroupChatPage"
);

const PluginPage = lazyPage(() => import("@/pages/PluginPage"), "PluginPage");

const MarketplacePage = lazyPage(
  () => import("@/pages/MarketplacePage"),
  "MarketplacePage"
);

const MarketplaceListingPage = lazyPage(
  () => import("@/pages/marketplace/marketplace-listing-page"),
  "MarketplaceListingPage"
);

const PluginsPage = lazyPage(
  () => import("@/pages/PluginsPage"),
  "PluginsPage"
);

const ToolsPage = lazyPage(
  () => import("@/components/soul-tools/ToolsTab"),
  "ToolsTab"
);

const McpPage = lazyPage(
  () => import("@/components/soul-tools/McpTab"),
  "McpTab"
);

const SystemPage = lazyPage(() => import("@/pages/SystemPage"), "SystemPage");

const ToolPlaygroundPage = lazyPage(
  () => import("@/pages/ToolPlaygroundPage"),
  "ToolPlaygroundPage"
);

function QueryCacheListener() {
  useEffect(() => {
    const unsub = queryClient.getQueryCache().subscribe(onGlobalQueryError);

    return unsub;
  }, []);

  return null;
}

function LegacySettingsRedirect() {
  const { hash, pathname, search } = useLocation();

  return (
    <Navigate
      replace
      to={`${settingsPathFromLegacy(pathname) ?? PAGE_PATHS.customize}${search}${hash}`}
    />
  );
}

function AppShell() {
  return (
    <QueryClientProvider client={queryClient}>
      <QueryCacheListener />
      <AuthProvider>
        <AppQueryPrefetch />
        <AppProvider>
          <Routes>
            <Route
              element={
                <RouteBoundary fullScreen>
                  <AcceptInvitePage />
                </RouteBoundary>
              }
              path="/accept-invite"
            />
            <Route
              element={
                <RouteBoundary fullScreen>
                  <SetupWizardPage />
                </RouteBoundary>
              }
              path="/setup"
            />
            <Route
              element={
                <RouteBoundary fullScreen>
                  <LoginPage />
                </RouteBoundary>
              }
              path="/login"
            />
            <Route
              element={
                <RouteBoundary fullScreen>
                  <PasswordResetPage />
                </RouteBoundary>
              }
              path="/reset-password"
            />
            <Route
              element={
                <RouteBoundary fullScreen>
                  <PublicArtifactSharePage />
                </RouteBoundary>
              }
              path="/s/:token"
            />
            <Route element={<AuthGuard />}>
              <Route element={<SetupGuard />}>
                <Route
                  element={
                    <RouteBoundary fullScreen>
                      <DesktopConnectPage />
                    </RouteBoundary>
                  }
                  path="/desktop/connect"
                />
                <Route
                  element={
                    <RouteBoundary fullScreen>
                      <Layout />
                    </RouteBoundary>
                  }
                >
                  <Route element={<Navigate replace to="/chat" />} index />
                  <Route
                    element={<Navigate replace to={PAGE_PATHS.workers} />}
                    path="/status"
                  />
                  <Route element={<PlatformAdminGuard allowOrgAdmin />}>
                    <Route element={<StatusPage />} path="/workers" />
                  </Route>
                  <Route element={<ChatPage />} path="/chat" />
                  <Route
                    element={<ChatPage />}
                    path="/chat/:profileId/:sessionId"
                  />
                  <Route
                    element={<CodeIssuesPage />}
                    path={PAGE_PATHS.issues}
                  />
                  <Route
                    element={<CodeIssueDetailPage />}
                    path={`${PAGE_PATHS.issues}/:number`}
                  />
                  <Route
                    element={<CodePullRequestsPage />}
                    path={PAGE_PATHS["pull-requests"]}
                  />
                  <Route
                    element={<CodePullRequestDetailPage />}
                    path={`${PAGE_PATHS["pull-requests"]}/:number`}
                  />
                  <Route
                    element={<CustomizePage />}
                    path={PAGE_PATHS.customize}
                  />
                  <Route
                    element={<LegacySettingsRedirect />}
                    path="/customize/*"
                  />
                  <Route element={<PlatformAdminGuard />}>
                    <Route element={<SkillsPage />} path={PAGE_PATHS.skills} />
                  </Route>
                  <Route element={<PlatformAdminGuard allowOrgAdmin />}>
                    <Route element={<LlmUsageTab />} path={PAGE_PATHS.usage} />
                  </Route>
                  <Route element={<FilesPage />} path="/files" />
                  <Route
                    element={<ToolPlaygroundPage />}
                    path="/system/playground/:toolId"
                  />
                  <Route element={<SystemPage />} path="/system" />
                  <Route element={<PlatformAdminGuard allowOrgAdmin />}>
                    <Route element={<ToolsPage />} path={PAGE_PATHS.tools} />
                  </Route>
                  <Route element={<PlatformAdminGuard />}>
                    <Route element={<McpPage />} path={PAGE_PATHS.mcp} />
                  </Route>
                  <Route element={<PlatformAdminGuard allowOrgAdmin />}>
                    <Route
                      element={<PluginsPage />}
                      path="/settings/plugins/:pluginId"
                    />
                  </Route>
                  <Route element={<PlatformAdminGuard allowOrgAdmin />}>
                    <Route element={<PluginsPage />} path="/settings/plugins" />
                    <Route
                      element={<PluginsPage />}
                      path="/system/plugins/:pluginId"
                    />
                  </Route>
                  <Route
                    element={<AgentGroupsPage />}
                    path={PAGE_PATHS.groups}
                  />
                  <Route
                    element={<AgentGroupChatPage />}
                    path={`${PAGE_PATHS.groups}/:groupId`}
                  />
                  <Route
                    element={<AgentGroupChatPage />}
                    path={`${PAGE_PATHS.groups}/:groupId/:sessionId`}
                  />
                  <Route element={<PluginPage />} path="/plugins/:pluginId" />
                  <Route element={<ProfilesPage />} path="/profiles" />
                  <Route
                    element={<ProfileChannelSettingsPage />}
                    path="/profiles/:profileId/channels/:channel"
                  />
                  <Route element={<PlatformAdminGuard />}>
                    <Route
                      element={<SkillDetailPage />}
                      path="/profiles/skills/:skillId"
                    />
                  </Route>
                  <Route element={<AutomationsPage />} path="/automations" />
                  <Route
                    element={<Navigate replace to="/automations" />}
                    path="/tasks"
                  />
                  <Route element={<IntegrationsPage />} path="/integrations" />
                  <Route element={<IntegrationsPage />} path="/connectors" />
                  <Route element={<MarketplacePage />} path="/marketplace" />
                  <Route
                    element={<MarketplaceListingPage />}
                    path="/marketplace/:slug"
                  />
                  <Route
                    element={<IntegrationsPage />}
                    path="/settings/connections/:section"
                  />
                  <Route element={<OrganizationPage />} path="/organization" />
                  <Route element={<EventsPage />} path="/events" />
                  <Route
                    element={<TeamDetailPage />}
                    path="/organization/teams/:teamId"
                  />
                  <Route
                    element={<NotificationsPage />}
                    path="/notifications"
                  />
                  <Route element={<PlatformAdminGuard />}>
                    <Route
                      element={<LlmProvidersPage />}
                      path="/settings/providers"
                    />
                  </Route>
                  <Route
                    element={<SettingsPage />}
                    path={PAGE_PATHS.settings}
                  />
                  <Route element={<Navigate replace to="/chat" />} path="*" />
                </Route>
              </Route>
            </Route>
          </Routes>
        </AppProvider>
      </AuthProvider>
    </QueryClientProvider>
  );
}

export function App() {
  return <AppShell />;
}
