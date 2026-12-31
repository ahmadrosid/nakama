import { NakamaApiError } from "@nakama/core/api-error";
import type {
  DeleteRetainedPluginDataRequest,
  InstallLocalPluginRequest,
  InstallPluginPackageRequest,
  OrgPluginDetail,
  PluginPackagePreviewResponse,
  PluginPackageRequest,
  PluginUsageOrg,
  ProfileDetail,
  SkillSummary,
  ToolSummary,
  UpdateOrgPluginRequest,
} from "@nakama/core/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/context/use-auth";
import { client } from "@/lib/client";
import { canAccessIntegrationsPage } from "@/lib/navigation";
import { invalidateQueries } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";

export {
  isNewerPluginVersion,
  isPluginLifecycleBusy,
  nextPluginVersions,
  pluginRowActions,
} from "./plugin-row-state";

export type PluginPageViewKind =
  | "loading"
  | "unauthorized"
  | "disabled"
  | "unavailable"
  | "failed"
  | "page";

export function isPluginOwned(resource: { pluginId?: string | null }): boolean {
  return Boolean(resource.pluginId);
}

function toolGroupKey(tool: ToolSummary): string {
  if (tool.pluginId) {
    return `plugin:${tool.pluginId}`;
  }

  return tool.handlerType === "browser" ? "browser" : `tool:${tool.id}`;
}

/**
 * Group plugin actions and the cloud browser tools for one-click profile
 * assignment, retaining their IDs. `label` names the group; `unit` counts its
 * members ("actions", "tools") and is null for a single tool.
 */
export function groupAssignableTools(tools: ToolSummary[]) {
  const groups = new Map<
    string,
    {
      label: string;
      tool: ToolSummary;
      tools: ToolSummary[];
      unit: string | null;
    }
  >();

  for (const tool of tools) {
    const key = toolGroupKey(tool);
    const group = groups.get(key);

    if (group) {
      group.tools.push(tool);
    } else if (key === "browser") {
      groups.set(key, {
        label: "Cloud browser",
        tool,
        tools: [tool],
        unit: "tools",
      });
    } else {
      groups.set(key, {
        label: tool.pluginId ?? tool.name,
        tool,
        tools: [tool],
        unit: tool.pluginId ? "actions" : null,
      });
    }
  }

  return [...groups.values()];
}

export function pluginAgentAccessState(
  profile: ProfileDetail,
  pluginId: string,
  resources: { tools: ToolSummary[]; skills: SkillSummary[] }
) {
  const tools = resources.tools.filter((tool) => tool.pluginId === pluginId);

  const skills = resources.skills.filter(
    (skill) => skill.pluginId === pluginId
  );

  const assigned =
    tools.filter((tool) => profile.tools.some((item) => item.id === tool.id))
      .length +
    skills.filter((skill) =>
      profile.skills.some((item) => item.id === skill.id)
    ).length;

  const total = tools.length + skills.length;

  return { assigned, full: total > 0 && assigned === total, total };
}

export function usePluginAgentAccess() {
  const { activeOrg, user } = useAuth();
  const orgId = activeOrg?.id ?? "";

  return useQuery({
    enabled: Boolean(orgId) && user?.isPlatformAdmin === true,
    queryFn: async () => {
      const [list, tools, skills] = await Promise.all([
        client.listProfiles(orgId),
        client.listTools(orgId),
        client.listSkills(orgId),
      ]);

      const profiles = await Promise.all(
        list.profiles.map(
          async (profile) =>
            (await client.getProfile(profile.id, orgId)).profile
        )
      );

      const resources = { skills: skills.skills, tools: tools.tools };

      const pluginIds = [
        ...new Set(
          [...resources.tools, ...resources.skills].flatMap((item) =>
            item.pluginId ? [item.pluginId] : []
          )
        ),
      ];

      const counts = Object.fromEntries(
        pluginIds.map((id) => [
          id,
          profiles.filter(
            (profile) =>
              pluginAgentAccessState(profile, id, resources).assigned > 0
          ).length,
        ])
      );

      return { profiles, ...resources, counts };
    },
    queryKey: [...queryKeys.profiles.all, "plugin-access", orgId],
  });
}

async function savePluginAgentAccess(
  orgId: string,
  pluginId: string,
  changes: Record<string, boolean>
) {
  const [plugin, tools, skills] = await Promise.all([
    client.getOrgPlugin(pluginId, orgId),
    client.listTools(orgId),
    client.listSkills(orgId),
  ]);

  if (plugin.lifecycleState !== "enabled") {
    throw new Error("Enable this plugin before changing agent access.");
  }

  const pluginTools = tools.tools.filter((item) => item.pluginId === pluginId);

  const pluginSkills = skills.skills.filter(
    (item) => item.pluginId === pluginId
  );

  const results = await Promise.allSettled(
    Object.entries(changes).map(async ([profileId, selected]) => {
      const { profile } = await client.getProfile(profileId, orgId);

      const operations = [
        ...pluginTools.flatMap((tool) => {
          if (selected === profile.tools.some((item) => item.id === tool.id)) {
            return [];
          }

          return [
            selected
              ? client.assignTool(profileId, { toolId: tool.id }, orgId)
              : client.unassignTool(profileId, tool.id, orgId),
          ];
        }),
        ...pluginSkills.flatMap((skill) => {
          if (
            selected === profile.skills.some((item) => item.id === skill.id)
          ) {
            return [];
          }

          return [
            selected
              ? client.assignSkill(profileId, { skillId: skill.id }, orgId)
              : client.unassignSkill(profileId, skill.id, orgId),
          ];
        }),
      ];

      const outcomes = await Promise.allSettled(operations);
      const failure = outcomes.find((outcome) => outcome.status === "rejected");

      if (failure?.status === "rejected") {
        throw failure.reason;
      }
    })
  );

  const failure = results.find((result) => result.status === "rejected");

  if (failure?.status === "rejected") {
    throw failure.reason;
  }
}

export function useSavePluginAgentAccess() {
  const { activeOrg } = useAuth();
  const orgId = activeOrg?.id ?? "";
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      pluginId,
      changes,
    }: {
      pluginId: string;
      changes: Record<string, boolean>;
    }) => savePluginAgentAccess(orgId, pluginId, changes),
    onSettled: () => invalidateQueries(queryClient, queryKeys.profiles.all),
  });
}

export function useOrgPlugins() {
  const { activeOrg } = useAuth();
  const orgId = activeOrg?.id ?? "";
  const allowed = canAccessIntegrationsPage(activeOrg?.role);

  return useQuery({
    enabled: Boolean(orgId) && allowed,
    queryFn: () => client.listOrgPlugins(orgId),
    queryKey: queryKeys.plugins.all(orgId),
    select: (data) => data.plugins,
  });
}

export function useOfficialPlugins() {
  return useQuery({
    queryFn: () => client.listOfficialPlugins(),
    queryKey: ["official-plugins"],
  });
}

export function useInstallOfficialPlugin() {
  return usePluginMutation(
    (pluginId: string, orgId) => client.installOfficialPlugin(pluginId, orgId),
    invalidatePluginCatalog
  );
}

export function useInstallLocalPlugin() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: InstallLocalPluginRequest) =>
      client.installLocalPlugin(input),
    onSettled: async (_data, _error, input) => {
      await invalidatePluginCatalog(queryClient, input.orgId);
    },
  });
}

export function useReinstallOfficialPlugin() {
  const queryClient = useQueryClient();
  const { activeOrg } = useAuth();
  const orgId = activeOrg?.id ?? "";

  return useMutation({
    mutationFn: (input: { pluginId: string; expectedRevision: number }) =>
      client.reinstallOfficialPlugin(
        input.pluginId,
        input.expectedRevision,
        orgId
      ),
    onMutate: () => ({ orgId }),
    onSettled: async (_data, _error, _variables, context) => {
      await invalidatePluginCatalog(queryClient, context?.orgId ?? orgId);
    },
  });
}

export function useOrgPlugin(pluginId: string | undefined) {
  const { activeOrg } = useAuth();
  const orgId = activeOrg?.id ?? "";
  const allowed = canAccessIntegrationsPage(activeOrg?.role);

  return useQuery({
    enabled: Boolean(orgId && pluginId) && allowed,
    queryFn: () => client.getOrgPlugin(pluginId ?? "", orgId),
    queryKey: queryKeys.plugins.detail(orgId, pluginId ?? ""),
  });
}

export function usePluginUpdates(enabled: boolean) {
  return useQuery({
    enabled,
    queryFn: () => client.listPluginUpdates(),
    queryKey: queryKeys.plugins.updates,
    staleTime: 5 * 60_000,
  });
}

export function usePluginReleases(enabled: boolean) {
  return useQuery({
    enabled,
    queryFn: () => client.listPluginReleases(),
    queryKey: queryKeys.plugins.releases,
  });
}

export function usePluginUsage(pluginId: string | null) {
  return useQuery({
    enabled: Boolean(pluginId),
    queryFn: () => client.getPluginUsage(pluginId ?? ""),
    queryKey: queryKeys.plugins.usage(pluginId ?? ""),
  });
}

/** Turns the plugin off in one organization, removes it, then deletes its saved data. */
export function useUnplugPlugin() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      org,
      pluginId,
    }: {
      org: PluginUsageOrg;
      pluginId: string;
    }) => {
      let current = {
        lifecycleState: org.lifecycleState,
        revision: org.revision,
      };

      if (current.lifecycleState === "enabled") {
        current = await client.disableOrgPlugin(
          pluginId,
          current.revision,
          org.orgId
        );
      }

      if (current.lifecycleState === "disabled") {
        current = await client.uninstallOrgPlugin(
          pluginId,
          current.revision,
          org.orgId
        );
      }

      await client.deleteRetainedPluginData({
        confirm: true,
        expectedRevision: current.revision,
        orgId: org.orgId,
        pluginId,
      });
    },
    onSettled: async (_data, _error, { org, pluginId }) => {
      await invalidateOrgPlugins(queryClient, org.orgId);
      await invalidateQueries(queryClient, queryKeys.plugins.usage(pluginId));
    },
  });
}

function invalidateOrgPlugins(
  queryClient: ReturnType<typeof useQueryClient>,
  orgId: string
) {
  return invalidateQueries(
    queryClient,
    queryKeys.plugins.all(orgId),
    queryKeys.tools.all,
    queryKeys.skills.all,
    queryKeys.profiles.all,
    ["organizationOverview"],
    ["organizationPublicationCatalog"]
  );
}

async function invalidatePluginCatalog(
  queryClient: ReturnType<typeof useQueryClient>,
  orgId: string
) {
  await invalidateQueries(queryClient, queryKeys.plugins.releases);

  if (orgId) {
    await invalidateOrgPlugins(queryClient, orgId);
  }
}

function usePluginMutation<TVariables, TData>(
  mutationFn: (variables: TVariables, orgId: string) => Promise<TData>,
  refresh?: (
    queryClient: ReturnType<typeof useQueryClient>,
    orgId: string
  ) => Promise<void>
) {
  const queryClient = useQueryClient();
  const { activeOrg } = useAuth();
  const orgId = activeOrg?.id ?? "";

  return useMutation({
    mutationFn: (variables: TVariables) => mutationFn(variables, orgId),
    // The active organization can change while the request is pending.
    onMutate: () => ({ orgId }),
    onSuccess: refresh
      ? (_data, _variables, context) => refresh(queryClient, context.orgId)
      : undefined,
  });
}

type PluginRevision = { expectedRevision: number; pluginId: string };

export function usePreviewPluginPackage() {
  return usePluginMutation((request: PluginPackageRequest) =>
    client.previewPluginPackage(request)
  );
}

export function useInstallPluginPackage() {
  return usePluginMutation(
    (request: InstallPluginPackageRequest) =>
      client.installPluginPackage(request),
    invalidatePluginCatalog
  );
}

export function useRemovePluginRelease() {
  return usePluginMutation(
    ({ pluginId, version }: { pluginId: string; version: string }) =>
      client.removePluginRelease(pluginId, version),
    invalidatePluginCatalog
  );
}

export function useExportPluginRelease() {
  return usePluginMutation(
    ({ pluginId, version }: { pluginId: string; version: string }) =>
      client.exportPluginRelease(pluginId, version)
  );
}

export function useInstallOrgPlugin() {
  return usePluginMutation(
    ({ pluginId, version }: { pluginId: string; version?: string }, orgId) =>
      client.installOrgPlugin(pluginId, version ? { version } : {}, orgId),
    invalidateOrgPlugins
  );
}

export function useEnableOrgPlugin() {
  return usePluginMutation(
    ({ expectedRevision, pluginId }: PluginRevision, orgId) =>
      client.enableOrgPlugin(pluginId, expectedRevision, orgId),
    invalidateOrgPlugins
  );
}

export function useDisableOrgPlugin() {
  return usePluginMutation(
    ({ expectedRevision, pluginId }: PluginRevision, orgId) =>
      client.disableOrgPlugin(pluginId, expectedRevision, orgId),
    invalidateOrgPlugins
  );
}

export function usePreviewOrgPluginUpdate() {
  return usePluginMutation(
    (
      { pluginId, targetVersion }: { pluginId: string; targetVersion: string },
      orgId
    ) => client.previewOrgPluginUpdate(pluginId, targetVersion, orgId)
  );
}

export function useUpdateOrgPlugin() {
  return usePluginMutation(
    (input: { pluginId: string; request: UpdateOrgPluginRequest }, orgId) =>
      client.updateOrgPlugin(input.pluginId, input.request, orgId),
    invalidateOrgPlugins
  );
}

export function useUninstallOrgPlugin() {
  return usePluginMutation(
    ({ expectedRevision, pluginId }: PluginRevision, orgId) =>
      client.uninstallOrgPlugin(pluginId, expectedRevision, orgId),
    invalidateOrgPlugins
  );
}

export function useDeleteRetainedPluginData() {
  return usePluginMutation(
    (request: DeleteRetainedPluginDataRequest) =>
      client.deleteRetainedPluginData(request),
    invalidateOrgPlugins
  );
}

export function pluginUiModuleUrl(
  orgId: string,
  pluginId: string,
  revision: number,
  version: string | null
): string {
  return `/v1/plugins/ui/${encodeURIComponent(orgId)}/${encodeURIComponent(pluginId)}/?revision=${revision}&version=${encodeURIComponent(version ?? "")}`;
}

export function formatPluginTrustLines(
  preview: PluginPackagePreviewResponse
): string[] {
  const { contributions, digest, manifest } = preview;

  return [
    `${manifest.name} ${manifest.version}`,
    manifest.id,
    `Author ${manifest.author}`,
    `License ${manifest.license}`,
    `Digest ${digest}`,
    contributions.hasUi ? "Includes a page" : "No page",
    contributions.hasDatabase ? "Owns a database" : "No database",
    ...(contributions.workerKeys?.length
      ? [`Workers ${contributions.workerKeys.join(", ")}`]
      : []),
    contributions.actionKeys.length > 0
      ? `Actions ${contributions.actionKeys.join(", ")}`
      : "No actions",
    contributions.skillKeys.length > 0
      ? `Skills ${contributions.skillKeys.join(", ")}`
      : "No skills",
  ];
}

export function resolvePluginPageView(input: {
  errorStatus?: number;
  orgRole: string | undefined;
  plugin?: OrgPluginDetail | null;
  queryStatus: "error" | "pending" | "success";
}): PluginPageViewKind {
  if (!canAccessIntegrationsPage(input.orgRole) || input.errorStatus === 403) {
    return "unauthorized";
  }

  if (input.queryStatus === "pending" && !input.plugin) {
    return "loading";
  }

  if (input.errorStatus === 404) {
    return "unavailable";
  }

  const plugin = input.plugin;

  if (!plugin) {
    return "unavailable";
  }

  if (
    plugin.lastLifecycleError === "package_unavailable" ||
    (plugin.lifecycleState === "enabled" && plugin.ui === null)
  ) {
    return "unavailable";
  }

  if (plugin.lifecycleState !== "enabled") {
    return "disabled";
  }

  return "page";
}

const PAGE_STATE_MESSAGES = {
  disabled: "This plugin is off",
  failed: "This plugin didn't load",
  loading: "Loading plugin",
  page: "Loading plugin",
  unauthorized: "You can't open this plugin",
  unavailable: "This plugin isn't available",
} satisfies Record<PluginPageViewKind, string>;

export function pluginPageStateMessage(kind: PluginPageViewKind): string {
  return PAGE_STATE_MESSAGES[kind];
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Error causes may come from browser or network code and are narrowed by this handler.
export function apiErrorStatus(error: unknown): number | undefined {
  if (error instanceof NakamaApiError) {
    return error.status;
  }

  return undefined;
}
