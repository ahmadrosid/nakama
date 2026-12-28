import type {
  CodingAgentId,
  CreateCodingAgentProviderRequest,
  SendEmailTestRequest,
  StartTelegramPairingRequest,
  TelegramPairingStartResponse,
  TelegramPairingStatusResponse,
  ThinkingEffort,
  UpdateCodingAgentProviderRequest,
  UpdateDiscordSettingsRequest,
  UpdateEmailSettingsRequest,
  UpdateErrorTrackingSettingsRequest,
  UpdateSlackSettingsRequest,
  UpdateTeamsSettingsRequest,
  UpdateTelegramSettingsRequest,
  UpdateThinkingRequest,
  UpdateWebSearchSettingsRequest,
  UpdateWhatsAppSettingsRequest,
  WebPublicUrlSettingsResponse,
} from "@nakama/core/contract";
import {
  type QueryClient,
  type QueryKey,
  queryOptions,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect } from "react";
import { useAuth } from "@/context/use-auth";
import { prefetchTimezoneData } from "@/hooks/use-timezones";
import { client } from "@/lib/client";
import { invalidateQueries } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";

export const ChannelProfileContext = createContext<string | undefined>(
  undefined
);

export function useChannelProfileId() {
  return useContext(ChannelProfileContext);
}

const defaultStaleTime = 1000 * 30;

function createSettingsHooks<TData, TRequest>(config: {
  mutationFn: (request: TRequest) => Promise<TData>;
  onSaveError?: (queryClient: QueryClient) => void;
  onSaveSuccess?: (
    queryClient: QueryClient,
    saved: TData
  ) => void | Promise<void>;
  queryFn: () => Promise<TData>;
  queryKey: QueryKey;
}) {
  const settingsQueryOptions = queryOptions({
    queryFn: config.queryFn,
    queryKey: config.queryKey,
    staleTime: defaultStaleTime,
  });

  function useSettings() {
    return useQuery(settingsQueryOptions);
  }

  function useSave() {
    const queryClient = useQueryClient();

    return useMutation({
      mutationFn: config.mutationFn,
      onError: config.onSaveError
        ? () => {
            config.onSaveError?.(queryClient);
          }
        : undefined,
      onSuccess: async (saved) => {
        if (config.onSaveSuccess) {
          await config.onSaveSuccess(queryClient, saved);

          return;
        }

        queryClient.setQueryData(config.queryKey, saved);
      },
    });
  }

  function useSetQueryDataMutation<TVariables>(
    mutationFn: (variables: TVariables) => Promise<TData>
  ) {
    const queryClient = useQueryClient();

    return useMutation({
      mutationFn,
      onSuccess: async (saved) => {
        if (config.onSaveSuccess) {
          await config.onSaveSuccess(queryClient, saved);

          return;
        }

        queryClient.setQueryData(config.queryKey, saved);
      },
    });
  }

  return {
    queryOptions: settingsQueryOptions,
    useSave,
    useSetQueryDataMutation,
    useSettings,
  };
}

const webSearchSettings = createSettingsHooks({
  mutationFn: async (request: UpdateWebSearchSettingsRequest) => {
    const { apiKey, ...settings } = request;

    if (apiKey?.trim()) {
      const provider =
        settings.provider ?? (await client.getWebSearchSettings()).provider;

      if (!provider) {
        throw new Error("Select a web search provider.");
      }

      await client.setWebSearchSecret(provider, apiKey);
    }

    return client.setWebSearchSettings(settings);
  },
  queryFn: () => client.getWebSearchSettings(),
  queryKey: queryKeys.webSearchSettings,
});

export const useWebSearchSettings = webSearchSettings.useSettings;

export const useSaveWebSearchSettings = webSearchSettings.useSave;

const visionSettings = createSettingsHooks({
  mutationFn: (model: string | null) => client.setVisionSettings(model),
  queryFn: () => client.getVisionSettings(),
  queryKey: queryKeys.visionSettings,
});

export const useVisionSettings = visionSettings.useSettings;

export const useSaveVisionSettings = visionSettings.useSave;

const imageGenerationSettings = createSettingsHooks({
  mutationFn: (model: string | null) =>
    client.setImageGenerationSettings(model),
  queryFn: () => client.getImageGenerationSettings(),
  queryKey: queryKeys.imageGenerationSettings,
});

export const useImageGenerationSettings = imageGenerationSettings.useSettings;

export const useSaveImageGenerationSettings = imageGenerationSettings.useSave;

const videoGenerationSettings = createSettingsHooks({
  mutationFn: (model: string | null) =>
    client.setVideoGenerationSettings(model),
  queryFn: () => client.getVideoGenerationSettings(),
  queryKey: queryKeys.videoGenerationSettings,
});

export const useVideoGenerationSettings = videoGenerationSettings.useSettings;

export const useSaveVideoGenerationSettings = videoGenerationSettings.useSave;

const transcriptionSettings = createSettingsHooks({
  mutationFn: (model: string | null) => client.setTranscriptionSettings(model),
  queryFn: () => client.getTranscriptionSettings(),
  queryKey: queryKeys.transcriptionSettings,
});

export const useTranscriptionSettings = transcriptionSettings.useSettings;

export const useSaveTranscriptionSettings = transcriptionSettings.useSave;

function useTelegramSettingsHooks() {
  const profileId = useChannelProfileId();
  const { activeOrg } = useAuth();
  const api = client.forOrg(activeOrg?.id ?? null);

  return createSettingsHooks({
    mutationFn: (request: UpdateTelegramSettingsRequest) =>
      api.setTelegramSettings(
        { ...request, profileId: profileId ?? request.profileId },
        profileId ?? request.profileId
      ),
    queryFn: () => api.getTelegramSettings(profileId),
    queryKey: [...queryKeys.telegram.settings, activeOrg?.id, profileId],
  });
}

export function useTelegramSettings() {
  return useTelegramSettingsHooks().useSettings();
}

export function useSaveTelegramSettings() {
  return useTelegramSettingsHooks().useSave();
}

export function useTelegramAccessRequests() {
  const profileId = useChannelProfileId();
  const { activeOrg } = useAuth();
  const api = client.forOrg(activeOrg?.id ?? null);

  return useQuery({
    queryFn: () => api.getTelegramAccessRequests(profileId),
    queryKey: [...queryKeys.telegram.requests, activeOrg?.id, profileId],
    refetchInterval: 5000,
  });
}

export function useResolveTelegramAccessRequest() {
  const profileId = useChannelProfileId();
  const queryClient = useQueryClient();
  const { activeOrg } = useAuth();
  const api = client.forOrg(activeOrg?.id ?? null);

  return useMutation({
    mutationFn: async ({
      decision,
      userId,
    }: {
      decision: "approve" | "deny";
      userId: number;
    }) => {
      if (decision === "approve") {
        await api.approveTelegramAccessRequest(userId, profileId);

        return;
      }

      await api.denyTelegramAccessRequest(userId, profileId);
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: queryKeys.telegram.requests,
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.telegram.settings,
        }),
      ]);
    },
  });
}

export function useRegenerateTelegramHandshake() {
  const profileId = useChannelProfileId();
  const { activeOrg } = useAuth();
  const api = client.forOrg(activeOrg?.id ?? null);

  return useTelegramSettingsHooks().useSetQueryDataMutation(() =>
    api.regenerateTelegramHandshake(profileId)
  );
}

export function useStartTelegramPairing() {
  const ownerProfileId = useChannelProfileId();
  const { activeOrg } = useAuth();
  const api = client.forOrg(activeOrg?.id ?? null);

  return useMutation<
    TelegramPairingStartResponse,
    Error,
    StartTelegramPairingRequest
  >({
    mutationFn: (request) =>
      api.startTelegramPairing(
        { ...request, profileId: ownerProfileId ?? request.profileId },
        ownerProfileId
      ),
  });
}

export function useTelegramPairingStatus(pairingId: string | null) {
  const ownerProfileId = useChannelProfileId();
  const { activeOrg } = useAuth();
  const api = client.forOrg(activeOrg?.id ?? null);

  return useQuery<TelegramPairingStatusResponse>({
    enabled: pairingId !== null,
    queryFn: () => api.getTelegramPairingStatus(pairingId!, ownerProfileId),
    queryKey: ["telegram-pairing", activeOrg?.id, ownerProfileId, pairingId],
    refetchInterval: (query) =>
      query.state.data?.status === "waiting" ? 2000 : false,
  });
}

export function useCancelTelegramPairing() {
  const ownerProfileId = useChannelProfileId();
  const { activeOrg } = useAuth();
  const api = client.forOrg(activeOrg?.id ?? null);

  return useMutation({
    mutationFn: (pairingId: string) =>
      api.cancelTelegramPairing(pairingId, ownerProfileId),
  });
}

export function useApplyTelegramPairing() {
  const ownerProfileId = useChannelProfileId();
  const { activeOrg } = useAuth();
  const api = client.forOrg(activeOrg?.id ?? null);
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      pairingId,
      profileId,
    }: {
      pairingId: string;
      profileId: string;
    }) => api.applyTelegramPairing(pairingId, ownerProfileId ?? profileId),
    onSuccess: () => {
      void invalidateQueries(queryClient, queryKeys.telegram.settings);
    },
  });
}

function useDiscordSettingsHooks() {
  const profileId = useChannelProfileId();
  const { activeOrg } = useAuth();
  const api = client.forOrg(activeOrg?.id ?? null);

  return createSettingsHooks({
    mutationFn: (request: UpdateDiscordSettingsRequest) =>
      api.setDiscordSettings(
        { ...request, profileId: profileId ?? request.profileId },
        profileId ?? request.profileId
      ),
    queryFn: () => api.getDiscordSettings(profileId),
    queryKey: [...queryKeys.discord.settings, activeOrg?.id, profileId],
  });
}

export function useDiscordSettings() {
  return useDiscordSettingsHooks().useSettings();
}

export function useSaveDiscordSettings() {
  return useDiscordSettingsHooks().useSave();
}

export function useRegenerateDiscordHandshake() {
  const profileId = useChannelProfileId();
  const { activeOrg } = useAuth();
  const api = client.forOrg(activeOrg?.id ?? null);

  return useDiscordSettingsHooks().useSetQueryDataMutation(() =>
    api.regenerateDiscordHandshake(profileId)
  );
}

function useSlackSettingsHooks() {
  const profileId = useChannelProfileId();
  const { activeOrg } = useAuth();
  const api = client.forOrg(activeOrg?.id ?? null);

  return createSettingsHooks({
    mutationFn: (request: UpdateSlackSettingsRequest) =>
      api.setSlackSettings(request, profileId),
    queryFn: () => api.getSlackSettings(profileId),
    queryKey: [...queryKeys.slack.settings, activeOrg?.id, profileId],
  });
}

export function useSlackSettings() {
  return useSlackSettingsHooks().useSettings();
}

export function useSaveSlackSettings() {
  return useSlackSettingsHooks().useSave();
}

export function useRegenerateSlackHandshake() {
  const profileId = useChannelProfileId();
  const { activeOrg } = useAuth();
  const api = client.forOrg(activeOrg?.id ?? null);

  return useSlackSettingsHooks().useSetQueryDataMutation(() =>
    api.regenerateSlackHandshake(profileId)
  );
}

function useTeamsSettingsHooks() {
  const profileId = useChannelProfileId();
  const { activeOrg } = useAuth();
  const api = client.forOrg(activeOrg?.id ?? null);

  return createSettingsHooks({
    mutationFn: (request: UpdateTeamsSettingsRequest) =>
      api.setTeamsSettings(request, profileId),
    queryFn: () => api.getTeamsSettings(profileId),
    queryKey: [...queryKeys.teams.settings, activeOrg?.id, profileId],
  });
}

export function useTeamsSettings() {
  return useQuery({
    ...useTeamsSettingsHooks().queryOptions,
    refetchInterval: (query) =>
      query.state.data?.handshakeCode ? 5000 : false,
  });
}

export function useSaveTeamsSettings() {
  return useTeamsSettingsHooks().useSave();
}

export function useRegenerateTeamsHandshake() {
  const profileId = useChannelProfileId();
  const { activeOrg } = useAuth();
  const api = client.forOrg(activeOrg?.id ?? null);

  return useTeamsSettingsHooks().useSetQueryDataMutation(() =>
    api.regenerateTeamsHandshake(profileId)
  );
}

const emailSettings = createSettingsHooks({
  mutationFn: async (request: UpdateEmailSettingsRequest) => {
    const { password, ...settings } = request;
    await client.setEmailSettings(settings);

    return password?.trim()
      ? client.setEmailSecret(password)
      : client.getEmailSettings();
  },
  queryFn: () => client.getEmailSettings(),
  queryKey: queryKeys.email.settings,
});

export const emailSettingsQueryOptions = emailSettings.queryOptions;

export const useSaveEmailSettings = emailSettings.useSave;

export function useSendEmailTest() {
  return useMutation({
    mutationFn: (request: SendEmailTestRequest = {}) =>
      client.sendEmailTest(request),
  });
}

function useWhatsAppSettingsHooks() {
  const profileId = useChannelProfileId();
  const { activeOrg } = useAuth();
  const orgId = activeOrg?.id ?? null;
  const api = client.forOrg(orgId);
  const queryKey = [...queryKeys.whatsapp.settings, orgId, profileId];

  return createSettingsHooks({
    mutationFn: (request: UpdateWhatsAppSettingsRequest) =>
      api.setWhatsAppSettings(
        { ...request, profileId: profileId ?? request.profileId },
        profileId ?? request.profileId
      ),
    onSaveSuccess: async (queryClient, saved) => {
      queryClient.setQueryData(queryKey, saved);
      await invalidateQueries(queryClient, queryKeys.systemStatus);
    },
    queryFn: () => api.getWhatsAppSettings(profileId),
    queryKey,
  });
}

export function useWhatsAppSettings() {
  return useWhatsAppSettingsHooks().useSettings();
}

export function useSaveWhatsAppSettings() {
  return useWhatsAppSettingsHooks().useSave();
}

export function useRegenerateWhatsAppPairingCode() {
  const profileId = useChannelProfileId();
  const { activeOrg } = useAuth();
  const api = client.forOrg(activeOrg?.id ?? null);

  return useWhatsAppSettingsHooks().useSetQueryDataMutation(() =>
    api.regenerateWhatsAppPairingCode(profileId)
  );
}

export function useReconnectWhatsApp() {
  const profileId = useChannelProfileId();
  const { activeOrg } = useAuth();
  const api = client.forOrg(activeOrg?.id ?? null);

  return useWhatsAppSettingsHooks().useSetQueryDataMutation(() =>
    api.reconnectWhatsApp(profileId)
  );
}

const thinkingSettings = createSettingsHooks({
  mutationFn: (settings: UpdateThinkingRequest) =>
    client.setThinkingSettings(settings),
  onSaveError: (queryClient) => {
    void invalidateQueries(queryClient, queryKeys.thinkingSettings);
  },
  queryFn: () => client.getThinkingSettings(),
  queryKey: queryKeys.thinkingSettings,
});

const thinkingSettingsQueryOptions = thinkingSettings.queryOptions;

export const useThinkingSettings = thinkingSettings.useSettings;

export const useSaveThinkingSettings = thinkingSettings.useSave;

export function buildThinkingSettingsPayload(
  effort: ThinkingEffort
): UpdateThinkingRequest {
  return {
    effort,
    enabled: true,
  };
}

const webPublicUrlSettings = createSettingsHooks<
  WebPublicUrlSettingsResponse,
  string
>({
  mutationFn: async (webPublicUrl: string) => {
    const saved = await client.updateWebPublicUrl(webPublicUrl);

    return { envOverride: null, webPublicUrl: saved.webPublicUrl };
  },
  onSaveSuccess: (queryClient, saved) => {
    // Keep envOverride from the server; the save response does not carry it.
    queryClient.setQueryData<WebPublicUrlSettingsResponse>(
      queryKeys.webPublicUrl,
      (current) =>
        current ? { ...current, webPublicUrl: saved.webPublicUrl } : saved
    );
    void invalidateQueries(queryClient, queryKeys.webPublicUrl);
  },
  queryFn: () => client.getWebPublicUrl(),
  queryKey: queryKeys.webPublicUrl,
});

export const useWebPublicUrlSettings = webPublicUrlSettings.useSettings;

export const useSaveWebPublicUrl = webPublicUrlSettings.useSave;

const errorTrackingSettings = createSettingsHooks({
  mutationFn: (request: UpdateErrorTrackingSettingsRequest) =>
    client.setErrorTrackingSettings(request),
  queryFn: () => client.getErrorTrackingSettings(),
  queryKey: queryKeys.errorTracking.settings,
});

export const useErrorTrackingSettings = errorTrackingSettings.useSettings;

export const useSaveErrorTrackingSettings = errorTrackingSettings.useSave;

export function useSendErrorTrackingTest() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () => client.sendErrorTrackingTest(),
    // The server stores the result, so the settings carry it from here on.
    onSettled: () =>
      invalidateQueries(queryClient, queryKeys.errorTracking.settings),
  });
}

const healthQueryOptions = queryOptions({
  queryFn: () => client.health(),
  queryKey: queryKeys.health,
  staleTime: defaultStaleTime,
});

const modelsQueryOptions = queryOptions({
  queryFn: () => client.getModels(),
  queryKey: queryKeys.models,
  staleTime: defaultStaleTime,
});

const profilesQueryOptions = queryOptions({
  queryFn: async () => (await client.listProfiles()).profiles,
  queryKey: queryKeys.profiles.all,
  staleTime: defaultStaleTime,
});

const toolsQueryOptions = queryOptions({
  queryFn: async () => (await client.listTools()).tools,
  queryKey: queryKeys.tools.all,
  staleTime: defaultStaleTime,
});

const mcpServersQueryOptions = queryOptions({
  queryFn: async () => (await client.listMcpServers()).servers,
  queryKey: queryKeys.mcp.all,
  staleTime: defaultStaleTime,
});

const skillsQueryOptions = queryOptions({
  queryFn: async () => (await client.listSkills()).skills,
  queryKey: queryKeys.skills.all,
  staleTime: defaultStaleTime,
});

export const automationsQueryOptions = queryOptions({
  queryFn: () => client.listAutomations(),
  queryKey: queryKeys.automations.all,
  refetchInterval: 60_000,
  staleTime: defaultStaleTime,
});

function profileQueryOptions(profileId: string) {
  return queryOptions({
    enabled: Boolean(profileId),
    queryFn: async () => (await client.getProfile(profileId)).profile,
    queryKey: queryKeys.profiles.detail(profileId),
    staleTime: defaultStaleTime,
  });
}

export function prefetchAppData(
  queryClient: QueryClient,
  options?: { isPlatformAdmin?: boolean }
): void {
  prefetchTimezoneData(queryClient);
  void queryClient.prefetchQuery(thinkingSettingsQueryOptions);

  void queryClient.prefetchQuery(healthQueryOptions);
  void queryClient.prefetchQuery(modelsQueryOptions);
  void queryClient.prefetchQuery(profilesQueryOptions);
  void queryClient.prefetchQuery(automationsQueryOptions);

  if (options?.isPlatformAdmin) {
    void queryClient.prefetchQuery(toolsQueryOptions);
    void queryClient.prefetchQuery(skillsQueryOptions);
  }
}

export function AppQueryPrefetch() {
  const queryClient = useQueryClient();
  const { isAuthenticated, isLoading, user } = useAuth();

  useEffect(() => {
    if (isLoading || !isAuthenticated) {
      return;
    }

    prefetchAppData(queryClient, { isPlatformAdmin: user?.isPlatformAdmin });
  }, [queryClient, isAuthenticated, isLoading, user?.isPlatformAdmin]);

  return null;
}

export function useNakamaVersionQuery(enabled: boolean) {
  return useQuery({
    enabled,
    queryFn: () => client.getNakamaVersion(),
    queryKey: queryKeys.nakamaVersion,
    retry: false,
    staleTime: 60 * 60 * 1000,
  });
}

/** Polls while the updater runs, and keeps polling through the restart. */
export function useNakamaUpgradeQuery(enabled: boolean) {
  return useQuery({
    enabled,
    queryFn: () => client.getNakamaUpgrade(),
    queryKey: queryKeys.nakamaUpgrade,
    refetchInterval: (query) =>
      query.state.data?.available || query.state.error ? 3000 : false,
    retry: false,
  });
}

export function useStartNakamaUpgrade() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (request: { rollback?: boolean; version: string }) =>
      client.startNakamaUpgrade(request.version, request.rollback),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: queryKeys.nakamaUpgrade }),
  });
}

export function useHealthQuery() {
  return useQuery(healthQueryOptions);
}

export function useModelsQuery(options?: { enabled?: boolean }) {
  return useQuery({
    ...modelsQueryOptions,
    enabled: options?.enabled ?? true,
  });
}

export function useProfilesQuery(orgId?: string | null) {
  return useQuery({
    enabled: orgId === undefined || Boolean(orgId),
    queryFn: async () => (await client.listProfiles()).profiles,
    // One key for every caller, so the sidebar and the chat page share a
    // request. The cache is cleared when the active org changes.
    queryKey: queryKeys.profiles.all,
    staleTime: defaultStaleTime,
  });
}

export function useOrgProfilesQuery(orgId: string | null) {
  return useQuery({
    enabled: Boolean(orgId),
    queryFn: async () => (await client.listProfiles(orgId ?? "")).profiles,
    queryKey: [...queryKeys.profiles.all, "org", orgId] as const,
    staleTime: defaultStaleTime,
  });
}

export function useProfileQuery(profileId: string | null) {
  return useQuery({
    ...profileQueryOptions(profileId ?? ""),
    enabled: Boolean(profileId),
  });
}

const acpAgentPresetsQueryOptions = queryOptions({
  queryFn: async () => (await client.getAcpAgentPresets()).presets,
  queryKey: queryKeys.acpAgentPresets,
  staleTime: defaultStaleTime,
});

export function useAcpAgentPresetsQuery() {
  return useQuery(acpAgentPresetsQueryOptions);
}

export function useToolsQuery(options?: { enabled?: boolean }) {
  return useQuery({ ...toolsQueryOptions, enabled: options?.enabled ?? true });
}

export function useMcpServersQuery({
  enabled = true,
  refetchInterval,
}: {
  enabled?: boolean;
  refetchInterval?: number;
} = {}) {
  return useQuery({ ...mcpServersQueryOptions, enabled, refetchInterval });
}

export function useSkillsQuery(options?: { enabled?: boolean }) {
  return useQuery({ ...skillsQueryOptions, enabled: options?.enabled ?? true });
}

function skillQueryOptions(skillId: string) {
  return queryOptions({
    enabled: Boolean(skillId),
    queryFn: async () => (await client.getSkill(skillId)).skill,
    queryKey: queryKeys.skills.detail(skillId),
    staleTime: defaultStaleTime,
  });
}

export function useSkillQuery(skillId: string | null) {
  return useQuery({
    ...skillQueryOptions(skillId ?? ""),
    enabled: Boolean(skillId),
  });
}

export function mcpServerDetailQueryOptions(serverId: string) {
  return queryOptions({
    enabled: Boolean(serverId),
    queryFn: async () => (await client.getMcpServer(serverId)).server,
    queryKey: queryKeys.mcp.detail(serverId),
    staleTime: defaultStaleTime,
  });
}

export function useMcpServerDetailQuery(
  serverId: string | null,
  { refetchInterval }: { refetchInterval?: number } = {}
) {
  return useQuery({
    ...mcpServerDetailQueryOptions(serverId ?? ""),
    enabled: Boolean(serverId),
    refetchInterval,
  });
}

function toolQueryOptions(toolId: string) {
  return queryOptions({
    enabled: Boolean(toolId),
    queryFn: async () => (await client.getTool(toolId)).tool,
    queryKey: queryKeys.tools.detail(toolId),
    staleTime: defaultStaleTime,
  });
}

export function useToolQuery(toolId: string | null) {
  return useQuery({
    ...toolQueryOptions(toolId ?? ""),
    enabled: Boolean(toolId),
  });
}

const providersQueryOptions = queryOptions({
  queryFn: () => client.listProviders(),
  queryKey: queryKeys.providers,
  staleTime: defaultStaleTime,
});

export function useProvidersQuery(options?: { enabled?: boolean }) {
  return useQuery({
    ...providersQueryOptions,
    enabled: options?.enabled ?? true,
  });
}

async function invalidateProviderQueries(queryClient: QueryClient) {
  await invalidateQueries(
    queryClient,
    queryKeys.health,
    queryKeys.models,
    queryKeys.providers,
    ["codeSessions"],
    ["organizationOverview"],
    ["organizationPublicationCatalog"]
  );
}

export function useCreateProviderMutation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (
      request: Parameters<typeof client.createProvider>[0]
    ) => {
      const { apiKey, ...settings } = request;
      const created = await client.createProvider(settings);

      if (!apiKey?.trim()) {
        return created;
      }

      try {
        const updated = await client.setProviderSecret(
          created.provider.id,
          apiKey
        );

        return { ...created, provider: updated.provider };
      } catch (error) {
        // A keyless row can stay the default and keep chat offline, even after
        // the retry adds a working provider.
        await client.deleteProvider(created.provider.id).catch(() => undefined);
        throw error;
      }
    },
    onSuccess: async () => {
      await invalidateProviderQueries(queryClient);
    },
  });
}

export function useUpdateProviderMutation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      providerId,
      request,
    }: {
      providerId: string;
      request: Parameters<typeof client.updateProvider>[1];
    }) => {
      const { apiKey, ...settings } = request;
      const hasSettings = Object.keys(settings).length > 0;

      return hasSettings
        ? client
            .updateProvider(providerId, settings)
            .then(async (updated) =>
              apiKey?.trim()
                ? client.setProviderSecret(providerId, apiKey)
                : updated
            )
        : apiKey?.trim()
          ? client.setProviderSecret(providerId, apiKey)
          : client.updateProvider(providerId, settings);
    },
    onSuccess: async () => {
      await invalidateProviderQueries(queryClient);
    },
  });
}

export function useDeleteProviderMutation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (providerId: string) => client.deleteProvider(providerId),
    onSuccess: async () => {
      await invalidateProviderQueries(queryClient);
    },
  });
}

/** Platform admins only: the server refuses everyone else. */
export function useCodingAgentProvidersQuery(options?: { enabled?: boolean }) {
  return useQuery({
    enabled: options?.enabled ?? true,
    queryFn: () => client.listCodingAgentProviders(),
    queryKey: queryKeys.codingAgentProviders,
    // An agent just added still gets the efforts of its older models.
    refetchInterval: (query) =>
      query.state.data?.providers.some((provider) => provider.loadingModels)
        ? 2000
        : false,
    staleTime: defaultStaleTime,
  });
}

/** Lets the server read the agents' models while the user picks one. */
export function useWarmCodingAgents(enabled: boolean) {
  useQuery({
    enabled,
    queryFn: async () => {
      await client.warmCodingAgentModels();

      return true;
    },
    queryKey: queryKeys.codingAgentWarm,
    // Only a head start: a pick reads the models itself, and shows its error.
    retry: false,
    staleTime: 5 * 60_000,
  });
}

/**
 * Starts the agent on the server to list its models; nothing is saved. The
 * list comes first, with the efforts of the models that start on. The agent
 * takes seconds more to give the efforts of the others.
 */
export function useCodingAgentModels(agent: CodingAgentId | null) {
  const listed = useCodingAgentModelsQuery(agent, false);
  const full = useCodingAgentModelsQuery(agent, true);

  return {
    data: full.data ?? listed.data,
    // Both calls wait on the same agent, so this has the listing error too.
    // With a list on screen, only the efforts of the older models are missing.
    error: full.error,
    loadingEfforts: full.isLoading,
  };
}

function useCodingAgentModelsQuery(
  agent: CodingAgentId | null,
  efforts: boolean
) {
  return useQuery({
    enabled: agent !== null,
    queryFn: async () => {
      if (!agent) {
        throw new Error("No coding agent picked.");
      }

      return client.readCodingAgentModels(agent, { efforts });
    },
    queryKey: queryKeys.codingAgentModels(agent, efforts),
    // A failed start (not installed) shows its error; a retry starts it again.
    retry: false,
    staleTime: 5 * 60_000,
  });
}

/** A chat's agent lists the models turned on here, so its list is read again too. */
function invalidateCodingAgentQueries(queryClient: QueryClient) {
  return invalidateQueries(
    queryClient,
    queryKeys.codingAgentProviders,
    queryKeys.acpSettings.all
  );
}

export function useCreateCodingAgentProviderMutation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (request: CreateCodingAgentProviderRequest) =>
      client.createCodingAgentProvider(request),
    mutationKey: queryKeys.createCodingAgentProvider,
    // Awaited, so the add stays pending until the list has the new provider.
    onSuccess: async () => {
      await invalidateCodingAgentQueries(queryClient);
    },
  });
}

/** The coding agents being added now, also when another page started the add. */
export function useAddingCodingAgents(): CodingAgentId[] {
  return useMutationState({
    filters: {
      mutationKey: queryKeys.createCodingAgentProvider,
      status: "pending",
    },
    select: (mutation) =>
      // SAFETY: only useCreateCodingAgentProviderMutation has this key.
      (mutation.state.variables as CreateCodingAgentProviderRequest).agent,
  });
}

/** Each agent whose last add failed, with the reason, also after a page change. */
export function useFailedCodingAgentAdds(): Map<CodingAgentId, Error> {
  const adds = useMutationState({
    filters: { mutationKey: queryKeys.createCodingAgentProvider },
    select: ({ state }) => ({
      // SAFETY: only useCreateCodingAgentProviderMutation has this key.
      agent: (state.variables as CreateCodingAgentProviderRequest).agent,
      error: state.error,
    }),
  });

  const failed = new Map<CodingAgentId, Error>();

  // Oldest first, so a later add of the same agent replaces its error.
  for (const { agent, error } of adds) {
    if (error) {
      failed.set(agent, error);
    } else {
      failed.delete(agent);
    }
  }

  return failed;
}

export function useUpdateCodingAgentProviderMutation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      agent,
      ...request
    }: UpdateCodingAgentProviderRequest & { agent: CodingAgentId }) =>
      client.updateCodingAgentProvider(agent, request),
    onSuccess: async () => {
      await invalidateCodingAgentQueries(queryClient);
    },
  });
}

export function useRefreshCodingAgentProviderMutation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (agent: CodingAgentId) =>
      client.refreshCodingAgentProvider(agent),
    onSuccess: async () => {
      await invalidateCodingAgentQueries(queryClient);
    },
  });
}

export function useDeleteCodingAgentProviderMutation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (agent: CodingAgentId) =>
      client.deleteCodingAgentProvider(agent),
    onSuccess: async () => {
      await invalidateCodingAgentQueries(queryClient);
    },
  });
}

export function useConfigureProviderMutation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (request: Parameters<typeof client.configureProvider>[0]) =>
      client.configureProvider(request),
    onSuccess: async () => {
      await invalidateProviderQueries(queryClient);
    },
  });
}

export function usePrefetchAppData() {
  const queryClient = useQueryClient();
  const { user } = useAuth();

  return useCallback(() => {
    prefetchAppData(queryClient, { isPlatformAdmin: user?.isPlatformAdmin });
  }, [queryClient, user?.isPlatformAdmin]);
}
