import type {
  CodingAgentProviderSummary,
  CreateMcpServerRequest,
  CreateSkillRequest,
  ImageAttachment,
  InstallSkillRequest,
  ProfileDetail,
  ThinkingEffort,
} from "@nakama/core/contract";
import { parseDataUrl } from "@nakama/core/message-content";
import { clampThinkingEffort } from "@nakama/core/thinking-effort";
import { BASH_TOOL_ID } from "@nakama/core/tools/protected";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useActiveChatProfile } from "@/context/use-active-chat-profile";
import { useAuth } from "@/context/use-auth";
import { useAcpChatControls } from "@/hooks/use-acp-settings";
import {
  useAcpAgentPresetsQuery,
  useCodingAgentProvidersQuery,
  useMcpServersQuery,
  useModelsQuery,
  useProfileQuery,
  useProfilesQuery,
  useSkillsQuery,
  useThinkingSettings,
  useToolsQuery,
} from "@/hooks/use-app-queries";
import {
  useComposioToolkits,
  useProfileComposioToolkits,
  useUpdateProfileComposioToolkitsMutation,
} from "@/hooks/use-composio";
import {
  useAssignMcpServerMutation,
  useAssignSkillMutation,
  useAssignToolMutation,
  useCloneProfileMutation,
  useCreateMcpServerMutation,
  useCreateSkillMutation,
  useDeleteProfileAvatarMutation,
  useDeleteProfileMutation,
  useDeleteSkillMutation,
  useInstallSkillMutation,
  useUnassignMcpServerMutation,
  useUnassignSkillMutation,
  useUnassignToolMutation,
  useUpdateProfileMutation,
  useUploadProfileAvatarMutation,
} from "@/hooks/use-resource-mutations";
import { acpAgentSettingsKey, NO_ACP_AGENT_PRESETS } from "@/lib/acp-settings";
import { resolveProfilesPageProfileId } from "@/lib/chat-history";
import { client, formatError } from "@/lib/client";
import {
  CODING_AGENT_PROVIDER_PREFIX,
  codingAgentModelGroup,
  effectiveProfileModelSelection,
  extractModelId,
  findSelectedModel,
  groupModelsByProvider,
  profileModelSelectionValue,
  resolveModelThinkingSupport,
} from "@/lib/models";
import { canAdministerAgent } from "@/lib/org-roles";
import { isProfileOwner } from "@/lib/profiles";
import {
  DEFAULT_THINKING_EFFORT,
  shouldShowThinkingEffort,
  thinkingEffortOptionsFor,
} from "@/lib/thinking-settings";
import {
  type ProfileDetailTab,
  type ProfileSaveStatus,
  profileHasPendingEdits,
  profileModelSaveDelayMs,
  profileTextSaveDelayMs,
  type RemoveAssignmentTarget,
  resolveProfileDetailTab,
} from "@/pages/profiles/profiles-page.shared";
import { readFileAsDataUrl } from "../../lib/read-file-as-data-url";

function fileToImageAttachment(file: File): Promise<ImageAttachment | null> {
  return readFileAsDataUrl(file).then(parseDataUrl, () => null);
}

/** The avatar API stores raster images only, so presets upload as PNG. */
function svgToPngAttachment(svg: string): Promise<ImageAttachment> {
  const size = 256;

  return new Promise((resolve, reject) => {
    const image = new Image();

    image.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      canvas.getContext("2d")?.drawImage(image, 0, 0, size, size);
      resolve({ data: canvas.toDataURL("image/png"), mediaType: "image/png" });
    };

    image.onerror = () => reject(new Error("Could not render the avatar."));

    image.src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  });
}

function isProfilesPageBusy(flags: {
  assignMcpPending: boolean;
  assignPending: boolean;
  assignSkillPending: boolean;
  clonePending: boolean;
  createMcpPending: boolean;
  createSkillPending: boolean;
  deletePending: boolean;
  deleteSkillPending: boolean;
  installSkillPending: boolean;
  unassignMcpPending: boolean;
  unassignPending: boolean;
  unassignSkillPending: boolean;
  updateComposioPending: boolean;
  updatePending: boolean;
}): boolean {
  return (
    flags.updatePending ||
    flags.clonePending ||
    flags.deletePending ||
    flags.assignPending ||
    flags.unassignPending ||
    flags.assignMcpPending ||
    flags.unassignMcpPending ||
    flags.createMcpPending ||
    flags.createSkillPending ||
    flags.installSkillPending ||
    flags.assignSkillPending ||
    flags.unassignSkillPending ||
    flags.deleteSkillPending ||
    flags.updateComposioPending
  );
}

function syncProfileEditFieldsFromDetail({
  detail,
  syncedDetailId,
  setSyncedDetailId,
  setEditName,
  setEditPrompt,
  setEditModel,
  setSavedName,
  setSavedPrompt,
  setSavedModel,
  setSaveStatus,
}: {
  detail: ProfileDetail | null | undefined;
  syncedDetailId: string | null;
  setSyncedDetailId: (id: string | null) => void;
  setEditName: (value: string) => void;
  setEditPrompt: (value: string) => void;
  setEditModel: (value: string | null) => void;
  setSavedName: (value: string) => void;
  setSavedPrompt: (value: string) => void;
  setSavedModel: (value: string | null) => void;
  setSaveStatus: (value: ProfileSaveStatus) => void;
}): string | null {
  const detailId = detail?.id ?? null;

  if (detailId === syncedDetailId) {
    return detailId;
  }

  setSyncedDetailId(detailId);

  if (detail) {
    setEditName(detail.name);
    setEditPrompt(detail.systemPrompt);
    setEditModel(detail.model);
    setSavedName(detail.name);
    setSavedPrompt(detail.systemPrompt);
    setSavedModel(detail.model);
    setSaveStatus("idle");
  }

  return detailId;
}

/** Same agents in the list, even when a refetch returns a new array. */
function profileListKey(profiles: ReadonlyArray<{ id: string }>): string {
  return profiles.map((profile) => profile.id).join("\n");
}

function profileEditAccess(
  detail: ProfileDetail | null,
  user: ReturnType<typeof useAuth>["user"],
  activeOrg: ReturnType<typeof useAuth>["activeOrg"]
) {
  if (!detail || detail.sharedAgent) {
    return { canAssignSkills: false, canManageProfile: false };
  }

  const canManageProfile =
    user?.isPlatformAdmin === true || isProfileOwner(detail, user?.id);

  return {
    // The server also takes skill changes from people who manage shared agents.
    canAssignSkills: canManageProfile || canAdministerAgent(detail, activeOrg),
    canManageProfile,
  };
}

export function useProfilesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { profileId: liveChatProfileId } = useActiveChatProfile();
  const { activeOrg, user } = useAuth();

  const {
    data: profiles = [],
    isLoading: profilesLoading,
    isFetching: profilesRefreshing,
    error: profilesError,
  } = useProfilesQuery();

  const { data: allTools = [] } = useToolsQuery();
  const { data: allMcpServers = [] } = useMcpServersQuery();
  const { data: composioToolkitsData } = useComposioToolkits();
  const [selectedId, setSelectedIdState] = useState<string | null>(null);
  const profileInitializedRef = useRef(false);

  // A deep link to an agent the list hides stays selected, so the detail
  // request answers 403 and the page shows why. Only for the list it came with.
  const hiddenDeepLinkRef = useRef<{
    listKey: string;
    profileId: string;
  } | null>(null);

  const selectedIdRef = useRef(selectedId);
  // The router moves the URL in a transition, so a new selection can commit
  // while the URL still names the old agent. Only a URL that moved selects.
  const seenUrlProfileIdRef = useRef<string | null>(null);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);
  const { data: profileComposioData } = useProfileComposioToolkits(selectedId);

  const {
    data: allSkills = [],
    isLoading: skillsLoading,
    error: skillsError,
  } = useSkillsQuery();

  const { data: modelsResponse } = useModelsQuery();
  const { data: thinkingSettings } = useThinkingSettings();

  const {
    data: detail = null,
    isLoading: detailLoading,
    error: detailError,
    refetch: refetchDetail,
  } = useProfileQuery(selectedId);

  const { canAssignSkills, canManageProfile } = profileEditAccess(
    detail,
    user,
    activeOrg
  );

  const updateMutation = useUpdateProfileMutation();

  // ACP agents run on the server host, so only platform admins may pick one.
  const { data: acpPresetsData } = useAcpAgentPresetsQuery();

  const acpAgentPresets =
    (user?.isPlatformAdmin === true ? acpPresetsData : undefined) ??
    NO_ACP_AGENT_PRESETS;

  // Coding agents run on the server's computer, so only platform admins pick one.
  const codingAgentProviders =
    useCodingAgentProvidersQuery({ enabled: user?.isPlatformAdmin === true })
      .data?.providers ?? NO_CODING_AGENT_PROVIDERS;

  const codingAgentModelGroups = useMemo(
    () =>
      codingAgentProviders.map((provider) => ({
        ...codingAgentModelGroup(provider),
        // Only the agent that is not running yet: a running agent lists its live models.
        acpAgentKey: acpAgentSettingsKey(provider.acpAgent),
        // Older models stay off until an admin turns them on in AI providers.
        enabledModelIds: new Set(provider.enabledModelIds),
      })),
    [codingAgentProviders]
  );

  const queryClient = useQueryClient();

  const acpModelControls = useAcpChatControls({
    agentKey: acpAgentSettingsKey(detail?.acpAgent),
    enabled: Boolean(detail?.acpAgent),
    profileId: selectedId,
    sessionId: null,
  });

  const cloneProfileMutation = useCloneProfileMutation();
  const deleteMutation = useDeleteProfileMutation();
  const uploadAvatarMutation = useUploadProfileAvatarMutation();
  const deleteAvatarMutation = useDeleteProfileAvatarMutation();
  const assignMutation = useAssignToolMutation();
  const unassignMutation = useUnassignToolMutation();
  const assignMcpMutation = useAssignMcpServerMutation();
  const unassignMcpMutation = useUnassignMcpServerMutation();
  const createMcpMutation = useCreateMcpServerMutation();
  const createSkillMutation = useCreateSkillMutation();
  const installSkillMutation = useInstallSkillMutation();
  const assignSkillMutation = useAssignSkillMutation();
  const unassignSkillMutation = useUnassignSkillMutation();
  const deleteSkillMutation = useDeleteSkillMutation();
  const updateComposioMutation = useUpdateProfileComposioToolkitsMutation();
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [cloneTargetId, setCloneTargetId] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);

  const [removeConfirm, setRemoveConfirm] =
    useState<RemoveAssignmentTarget | null>(null);

  const [mcpCreateOpen, setMcpCreateOpen] = useState(false);
  const [skillCreateOpen, setSkillCreateOpen] = useState(false);
  const [skillInstallOpen, setSkillInstallOpen] = useState(false);
  const [editName, setEditName] = useState("");
  const [editPrompt, setEditPrompt] = useState("");
  const [editModel, setEditModel] = useState<string | null>(null);
  const [savedName, setSavedName] = useState("");
  const [savedPrompt, setSavedPrompt] = useState("");
  const [savedModel, setSavedModel] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<ProfileSaveStatus>("idle");
  const [syncedDetailId, setSyncedDetailId] = useState<string | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedHintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savingRef = useRef(false);
  const pendingSaveRef = useRef(false);
  const performSaveRef = useRef<() => Promise<boolean>>(async () => true);

  const editStateRef = useRef({
    detail,
    editModel,
    editName,
    editPrompt,
    savedModel,
    savedName,
    savedPrompt,
    selectedId,
  });

  const providerModelGroups = useMemo(
    () => groupModelsByProvider(modelsResponse?.models ?? []),
    [modelsResponse?.models]
  );

  const modelSelectionValue = useMemo(
    () => profileModelSelectionValue(editModel, providerModelGroups),
    [editModel, providerModelGroups]
  );

  // The model new chats start on, so the effort menu offers what it accepts.
  const effortModel = useMemo(
    () =>
      findSelectedModel(
        effectiveProfileModelSelection(
          editModel,
          providerModelGroups,
          modelsResponse?.currentProviderId
        ),
        providerModelGroups
      ),
    [editModel, modelsResponse?.currentProviderId, providerModelGroups]
  );

  const thinkingEffortOptions = useMemo(
    () => thinkingEffortOptionsFor(effortModel),
    [effortModel]
  );

  const savedThinkingEffort =
    detail?.thinkingEffort ??
    thinkingSettings?.effort ??
    DEFAULT_THINKING_EFFORT;

  // Show what the server sends: an effort above what the model takes is lowered.
  const thinkingEffortValue = effortModel
    ? clampThinkingEffort(
        savedThinkingEffort,
        effortModel.id,
        effortModel.provider
      )
    : savedThinkingEffort;

  const thinkingEffortVisible = shouldShowThinkingEffort(
    resolveModelThinkingSupport(effortModel)
  );

  const modelInCatalog = useMemo(() => {
    const resolvedModelId = extractModelId(editModel);

    if (!resolvedModelId) {
      return true;
    }

    return providerModelGroups.some((group) =>
      group.models.some((model) => model.id === resolvedModelId)
    );
  }, [editModel, providerModelGroups]);

  const busy = isProfilesPageBusy({
    assignMcpPending: assignMcpMutation.isPending,
    assignPending: assignMutation.isPending,
    assignSkillPending: assignSkillMutation.isPending,
    clonePending: cloneProfileMutation.isPending,
    createMcpPending: createMcpMutation.isPending,
    createSkillPending: createSkillMutation.isPending,
    deletePending: deleteMutation.isPending,
    deleteSkillPending: deleteSkillMutation.isPending,
    installSkillPending: installSkillMutation.isPending,
    unassignMcpPending: unassignMcpMutation.isPending,
    unassignPending: unassignMutation.isPending,
    unassignSkillPending: unassignSkillMutation.isPending,
    updateComposioPending: updateComposioMutation.isPending,
    updatePending: updateMutation.isPending,
  });

  const refreshing =
    profilesRefreshing || (detailLoading && Boolean(selectedId));

  const detailTab = resolveProfileDetailTab(searchParams.get("tab"));

  const isDirty = useMemo(() => {
    if (!detail) {
      return false;
    }

    return (
      editName.trim() !== savedName ||
      editPrompt !== savedPrompt ||
      editModel !== savedModel
    );
  }, [
    detail,
    editName,
    editPrompt,
    editModel,
    savedName,
    savedPrompt,
    savedModel,
  ]);

  const clearScheduledSave = useCallback(() => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }, []);

  const scheduleSave = useCallback(
    (delayMs = profileTextSaveDelayMs) => {
      clearScheduledSave();

      if (!canManageProfile) {
        return;
      }

      const snapshot = editStateRef.current;
      const { selectedId: profileId, detail: profileDetail } = snapshot;

      if (!(profileId && profileDetail) || profileDetail.sharedAgent) {
        return;
      }

      if (!snapshot.editName.trim()) {
        setSaveStatus("idle");

        return;
      }

      if (!profileHasPendingEdits(snapshot)) {
        setSaveStatus("idle");

        return;
      }

      setSaveStatus("pending");
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null;
        void performSaveRef.current();
      }, delayMs);
    },
    [canManageProfile, clearScheduledSave]
  );

  const performSave = useCallback(async (): Promise<boolean> => {
    if (!canManageProfile) {
      return true;
    }

    if (savingRef.current) {
      pendingSaveRef.current = true;

      return false;
    }

    const {
      editName: nameDraft,
      editPrompt: promptDraft,
      editModel: modelDraft,
      savedName: baselineName,
      savedPrompt: baselinePrompt,
      savedModel: baselineModel,
      selectedId: profileId,
      detail: profileDetail,
    } = editStateRef.current;

    if (!(profileId && profileDetail) || profileDetail.sharedAgent) {
      return true;
    }

    const name = nameDraft.trim();

    if (!name) {
      return false;
    }

    if (
      name === baselineName &&
      promptDraft === baselinePrompt &&
      modelDraft === baselineModel
    ) {
      setSaveStatus("idle");

      return true;
    }

    savingRef.current = true;
    setSaveStatus("saving");
    setError(null);

    let savedSuccessfully = false;

    try {
      await updateMutation.mutateAsync({
        input: {
          model: modelDraft,
          name,
          systemPrompt: promptDraft,
        },
        profileId,
      });
      setSavedName(name);
      setSavedPrompt(promptDraft);
      setSavedModel(modelDraft);
      editStateRef.current = {
        ...editStateRef.current,
        savedModel: modelDraft,
        savedName: name,
        savedPrompt: promptDraft,
      };
      setSaveStatus("saved");
      savedSuccessfully = true;

      if (savedHintTimerRef.current) {
        clearTimeout(savedHintTimerRef.current);
      }

      savedHintTimerRef.current = setTimeout(() => {
        setSaveStatus((current) => (current === "saved" ? "idle" : current));
      }, 2000);

      return true;
    } catch (err) {
      setSaveStatus("error");
      setError(formatError(err));

      return false;
    } finally {
      savingRef.current = false;

      const queuedDuringSave = pendingSaveRef.current;
      pendingSaveRef.current = false;
      const hasMoreEdits = profileHasPendingEdits(editStateRef.current);

      if (savedSuccessfully && (queuedDuringSave || hasMoreEdits)) {
        scheduleSave(0);
      } else if (queuedDuringSave && hasMoreEdits) {
        scheduleSave(profileTextSaveDelayMs);
      }
    }
  }, [canManageProfile, scheduleSave, updateMutation]);

  useEffect(() => {
    editStateRef.current = {
      detail,
      editModel,
      editName,
      editPrompt,
      savedModel,
      savedName,
      savedPrompt,
      selectedId,
    };
  }, [
    detail,
    editModel,
    editName,
    editPrompt,
    savedModel,
    savedName,
    savedPrompt,
    selectedId,
  ]);

  useEffect(() => {
    performSaveRef.current = performSave;
  }, [performSave]);

  const flushSave = useCallback(async (): Promise<boolean> => {
    clearScheduledSave();

    return performSave();
  }, [clearScheduledSave, performSave]);

  const handleEditNameChange = useCallback(
    (value: string) => {
      if (!canManageProfile) {
        return;
      }

      setEditName(value);
      editStateRef.current.editName = value;
      scheduleSave(profileTextSaveDelayMs);
    },
    [canManageProfile, scheduleSave]
  );

  const handleEditPromptChange = useCallback(
    (value: string) => {
      if (!canManageProfile) {
        return;
      }

      setEditPrompt(value);
      editStateRef.current.editPrompt = value;
      scheduleSave(profileTextSaveDelayMs);
    },
    [canManageProfile, scheduleSave]
  );

  const handleEditModelChange = useCallback(
    (model: string | null) => {
      if (!canManageProfile) {
        return;
      }

      setEditModel(model);
      editStateRef.current.editModel = model;
      scheduleSave(profileModelSaveDelayMs);
    },
    [canManageProfile, scheduleSave]
  );

  // Saved right away, not debounced: the effort is a choice, not text.
  const { mutateAsync: updateProfile } = updateMutation;

  /** Runs the profile's chats on a coding agent, with one of its models. */
  const handleSelectCodingAgentModel = useCallback(
    async (providerId: string, modelId: string) => {
      const provider = codingAgentProviders.find(
        (entry) =>
          `${CODING_AGENT_PROVIDER_PREFIX}${entry.agent}` === providerId
      );

      if (!(provider && selectedId && canManageProfile)) {
        return;
      }

      setError(null);

      try {
        if (
          acpAgentSettingsKey(detail?.acpAgent) !==
          acpAgentSettingsKey(provider.acpAgent)
        ) {
          await updateProfile({
            input: { acpAgent: provider.acpAgent },
            profileId: selectedId,
          });
        }

        // The agent names its model setting; it is not always "model".
        const { settings } = await client.getProfileAcpSettings(selectedId);
        const model = settings.find((setting) => setting.category === "model");

        const afterModel = model
          ? await client.setProfileAcpSetting(selectedId, model.id, modelId)
          : { settings };

        // Then the effort set for this model in AI providers, if the agent offers it.
        const effort = provider.modelEfforts[modelId];

        const effortSetting = afterModel.settings.find(
          (setting) => setting.category === "thought_level"
        );

        if (
          effort &&
          effortSetting?.options.some((option) => option.value === effort)
        ) {
          await client.setProfileAcpSetting(
            selectedId,
            effortSetting.id,
            effort
          );
        }

        await queryClient.invalidateQueries({
          queryKey: ["acpSettings", "profile", selectedId],
        });
      } catch (err) {
        setError(formatError(err));
      }
    },
    [
      canManageProfile,
      codingAgentProviders,
      detail?.acpAgent,
      queryClient,
      selectedId,
      updateProfile,
    ]
  );

  /** Moves the profile off its coding agent, onto an LLM provider's model. */
  const handleLeaveAcpAgent = useCallback(
    async (model: string) => {
      if (!(selectedId && canManageProfile)) {
        return;
      }

      setError(null);

      try {
        await updateProfile({
          input: { acpAgent: null, model },
          profileId: selectedId,
        });
        setEditModel(model);
        setSavedModel(model);
        editStateRef.current = {
          ...editStateRef.current,
          editModel: model,
          savedModel: model,
        };
      } catch (err) {
        setError(formatError(err));
      }
    },
    [canManageProfile, selectedId, updateProfile]
  );

  const handleEditThinkingEffort = useCallback(
    async (effort: ThinkingEffort) => {
      if (!(selectedId && canManageProfile)) {
        return;
      }

      setError(null);

      try {
        await updateProfile({
          input: { thinkingEffort: effort },
          profileId: selectedId,
        });
      } catch (err) {
        setError(formatError(err));
      }
    },
    [canManageProfile, selectedId, updateProfile]
  );

  const switchingProfileRef = useRef(false);

  const handleSelectProfileRef = useRef<(profileId: string) => Promise<void>>(
    async () => undefined
  );

  const setSelectedId = useCallback(
    (nextProfileId: string | null) => {
      setSelectedIdState(nextProfileId);
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);

          if (nextProfileId) {
            next.set("profile", nextProfileId);
          } else {
            next.delete("profile");
          }

          return next;
        },
        { replace: true }
      );
    },
    [setSearchParams]
  );

  const setDetailTab = useCallback(
    (nextTab: ProfileDetailTab) => {
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);

          if (nextTab === "profile") {
            next.delete("tab");
          } else {
            next.set("tab", nextTab);
          }

          return next;
        },
        { replace: true }
      );
    },
    [setSearchParams]
  );

  useEffect(() => {
    const queryError = profilesError ?? detailError;

    if (queryError) {
      setError(formatError(queryError));
    }
  }, [profilesError, detailError]);

  useEffect(() => {
    if (profiles.length === 0) {
      seenUrlProfileIdRef.current = null;

      if (selectedIdRef.current !== null) {
        setSelectedId(null);
      }

      return;
    }

    const urlProfileId = searchParams.get("profile");

    if (!profileInitializedRef.current) {
      profileInitializedRef.current = true;
      seenUrlProfileIdRef.current = urlProfileId;

      if (
        urlProfileId &&
        !profiles.some((profile) => profile.id === urlProfileId)
      ) {
        hiddenDeepLinkRef.current = {
          listKey: profileListKey(profiles),
          profileId: urlProfileId,
        };
        setSelectedId(urlProfileId);

        return;
      }

      const initialProfileId = resolveProfilesPageProfileId({
        liveChatProfileId,
        profiles,
        search: searchParams.toString(),
      });

      if (initialProfileId) {
        setSelectedId(initialProfileId);
      }

      return;
    }

    if (
      urlProfileId &&
      profiles.some((profile) => profile.id === urlProfileId) &&
      urlProfileId !== seenUrlProfileIdRef.current
    ) {
      seenUrlProfileIdRef.current = urlProfileId;

      if (urlProfileId !== selectedIdRef.current) {
        void handleSelectProfileRef.current(urlProfileId);

        return;
      }
    }

    const current = selectedIdRef.current;

    // A stale URL write can drop the new selection, so write it again.
    if (
      current &&
      urlProfileId !== current &&
      !switchingProfileRef.current &&
      profiles.some((profile) => profile.id === current)
    ) {
      setSelectedId(current);

      return;
    }

    const hiddenDeepLink = hiddenDeepLinkRef.current;

    if (
      // The selection can lag one run behind the URL, so fall back to it.
      hiddenDeepLink?.profileId === (current ?? urlProfileId) &&
      hiddenDeepLink.listKey === profileListKey(profiles)
    ) {
      return;
    }

    hiddenDeepLinkRef.current = null;

    if (current && !profiles.some((profile) => profile.id === current)) {
      setSelectedId(profiles[0]!.id);
    }
  }, [liveChatProfileId, profiles, searchParams, setSelectedId]);

  const detailId = syncProfileEditFieldsFromDetail({
    detail,
    setEditModel,
    setEditName,
    setEditPrompt,
    setSavedModel,
    setSavedName,
    setSavedPrompt,
    setSaveStatus,
    setSyncedDetailId,
    syncedDetailId,
  });

  useEffect(() => {
    if (!detailId) {
      return;
    }

    clearScheduledSave();
    pendingSaveRef.current = false;
  }, [clearScheduledSave, detailId]);

  useEffect(
    () => () => {
      clearScheduledSave();

      if (savedHintTimerRef.current) {
        clearTimeout(savedHintTimerRef.current);
      }
    },
    [clearScheduledSave]
  );

  const availableTools = allTools.filter(
    (tool) => !detail?.tools.some((assigned) => assigned.id === tool.id)
  );

  const availableMcpServers = allMcpServers.filter(
    (server) =>
      !detail?.mcpServers.some((assigned) => assigned.id === server.id)
  );

  const assignedComposioToolkits = useMemo(() => {
    if (!(profileComposioData && composioToolkitsData)) {
      return [];
    }

    const toolkitById = new Map(
      composioToolkitsData.orgToolkits.map((toolkit) => [toolkit.id, toolkit])
    );

    const userByToolkitId = new Map(
      composioToolkitsData.userConnections.map((connection) => [
        connection.toolkitId,
        connection,
      ])
    );

    const assigned: Array<{
      assignment: (typeof profileComposioData.assignments)[number];
      toolkit: NonNullable<ReturnType<typeof toolkitById.get>>;
      userConnection: ReturnType<typeof userByToolkitId.get>;
    }> = [];

    for (const assignment of profileComposioData.assignments) {
      const toolkit = toolkitById.get(assignment.toolkitId);

      if (!toolkit) {
        continue;
      }

      assigned.push({
        assignment,
        toolkit,
        userConnection: userByToolkitId.get(assignment.toolkitId),
      });
    }

    return assigned;
  }, [composioToolkitsData, profileComposioData]);

  const availableComposioToolkits = useMemo(() => {
    if (!composioToolkitsData) {
      return [];
    }

    const assignedIds = new Set(
      profileComposioData?.assignments.map(
        (assignment) => assignment.toolkitId
      ) ?? []
    );

    return composioToolkitsData.orgToolkits.filter(
      (toolkit) => toolkit.status !== "disabled" && !assignedIds.has(toolkit.id)
    );
  }, [composioToolkitsData, profileComposioData]);

  const assignedSkillIds = useMemo(
    () => new Set(detail?.skills.map((skill) => skill.id) ?? []),
    [detail?.skills]
  );

  const handleSelectProfile = useCallback(
    async (profileId: string) => {
      if (profileId === selectedIdRef.current || switchingProfileRef.current) {
        return;
      }

      clearScheduledSave();

      const {
        editName: nameDraft,
        editPrompt: promptDraft,
        editModel: modelDraft,
        savedName: baselineName,
        savedPrompt: baselinePrompt,
        savedModel: baselineModel,
      } = editStateRef.current;

      const hasPendingEdits =
        nameDraft.trim() !== baselineName ||
        promptDraft !== baselinePrompt ||
        modelDraft !== baselineModel;

      switchingProfileRef.current = true;

      try {
        if (hasPendingEdits && nameDraft.trim()) {
          const saved = await performSave();

          if (!saved) {
            const current = selectedIdRef.current;

            if (current) {
              setSelectedId(current);
            }

            return;
          }
        }

        setSelectedId(profileId);
      } finally {
        switchingProfileRef.current = false;
      }
    },
    [clearScheduledSave, performSave, setSelectedId]
  );

  useEffect(() => {
    handleSelectProfileRef.current = handleSelectProfile;
  }, [handleSelectProfile]);

  useEffect(() => {
    if (searchParams.get("create") !== "1") {
      return;
    }

    setCreateOpen(true);
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete("create");

        return next;
      },
      { replace: true }
    );
  }, [searchParams, setSearchParams]);

  function openDeleteDialog(profileId: string) {
    setDeleteTargetId(profileId);
    setDeleteOpen(true);
  }

  function openCloneDialog(profileId: string) {
    const profile = profiles.find((entry) => entry.id === profileId);

    if (!profile || profile.sharedAgent || user?.isPlatformAdmin !== true) {
      return;
    }

    setCloneTargetId(profileId);
  }

  function handleCloneOpenChange(open: boolean) {
    if (!(open || busy)) {
      setCloneTargetId(null);
    }
  }

  function handleDeleteOpenChange(open: boolean) {
    if (busy) {
      return;
    }

    setDeleteOpen(open);

    if (!open) {
      setDeleteTargetId(null);
    }
  }

  async function handleCloneConfirm() {
    const profileId = cloneTargetId;
    const profile = profiles.find((entry) => entry.id === profileId);

    if (
      !(profileId && profile) ||
      profile.sharedAgent ||
      user?.isPlatformAdmin !== true
    ) {
      return;
    }

    setError(null);

    try {
      const response = await cloneProfileMutation.mutateAsync(profileId);
      setCloneTargetId(null);
      setSelectedId(response.profile.id);
    } catch (err) {
      setError(formatError(err));
    }
  }

  function handleProfileImported(profileId: string) {
    setImportOpen(false);
    setSelectedId(profileId);
  }

  async function handleDeleteConfirm() {
    const profileId = deleteTargetId;

    const profile = profileId
      ? profiles.find((entry) => entry.id === profileId)
      : null;

    if (
      !(profileId && profile) ||
      profile.isSuper ||
      (profile.isDefault === true && profiles.length < 3)
    ) {
      return;
    }

    setError(null);

    try {
      await deleteMutation.mutateAsync(profileId);
      setDeleteOpen(false);
      setDeleteTargetId(null);

      if (selectedId === profileId) {
        setSelectedId(null);
      }
    } catch (err) {
      setError(formatError(err));
    }
  }

  async function handleAssignTool(toolId: string) {
    if (!(selectedId && canManageProfile)) {
      return;
    }

    setError(null);

    try {
      const pluginId = allTools.find((tool) => tool.id === toolId)?.pluginId;

      const ids = pluginId
        ? availableTools.flatMap((tool) =>
            tool.pluginId === pluginId ? [tool.id] : []
          )
        : [toolId];

      await assignMutation.mutateAsync({ profileId: selectedId, toolId: ids });
    } catch (err) {
      setError(formatError(err));
    }
  }

  async function handleAssignMcpServer(serverId: string) {
    if (!(selectedId && canManageProfile)) {
      return;
    }

    setError(null);

    try {
      await assignMcpMutation.mutateAsync({
        profileId: selectedId,
        serverId,
      });
      setMcpCreateOpen(false);
    } catch (err) {
      setError(formatError(err));
    }
  }

  async function handleCreateMcpServer(request: CreateMcpServerRequest) {
    if (!(selectedId && canManageProfile)) {
      return;
    }

    setError(null);

    try {
      const response = await createMcpMutation.mutateAsync({
        ...request,
        connect: true,
      });

      await assignMcpMutation.mutateAsync({
        profileId: selectedId,
        serverId: response.server.id,
      });

      if (!response.authorizationUrl) {
        setMcpCreateOpen(false);
      }

      return response;
    } catch (err) {
      const message = formatError(err);
      setError(message);
      throw new Error(message);
    }
  }

  async function handleAssignSkill(skillId: string) {
    if (!selectedId) {
      throw new Error("Select a profile first.");
    }

    if (!canAssignSkills) {
      throw new Error("Profile assignments are read-only.");
    }

    setError(null);

    try {
      await assignSkillMutation.mutateAsync({ profileId: selectedId, skillId });
    } catch (err) {
      setError(formatError(err));
      throw err;
    }
  }

  async function handleAssignBash() {
    if (!selectedId) {
      throw new Error("Select a profile first.");
    }

    if (!canManageProfile) {
      throw new Error("Profile assignments are read-only.");
    }

    await assignMutation.mutateAsync({
      profileId: selectedId,
      toolId: [BASH_TOOL_ID],
    });
  }

  async function handleDeleteSkill(skillId: string) {
    const skill = allSkills.find((entry) => entry.id === skillId);

    if (!(skill && canManageProfile)) {
      return;
    }

    setError(null);

    try {
      await deleteSkillMutation.mutateAsync(skillId);
    } catch (err) {
      setError(formatError(err));
      throw err;
    }
  }

  async function handleCreateSkill(request: CreateSkillRequest) {
    if (!(selectedId && canManageProfile)) {
      return;
    }

    setError(null);

    try {
      const response = await createSkillMutation.mutateAsync(request);
      await assignSkillMutation.mutateAsync({
        profileId: selectedId,
        skillId: response.skill.id,
      });
      setSkillCreateOpen(false);
    } catch (err) {
      const message = formatError(err);
      setError(message);
      throw new Error(message);
    }
  }

  async function handleInstallSkill(request: InstallSkillRequest) {
    if (!(selectedId && canManageProfile)) {
      return;
    }

    setError(null);

    try {
      await installSkillMutation.mutateAsync(request);
      setSkillInstallOpen(false);
    } catch (err) {
      const message = formatError(err);
      setError(message);
      throw new Error(message);
    }
  }

  async function handleAssignComposioToolkit(toolkitId: string) {
    if (!(selectedId && profileComposioData && canManageProfile)) {
      return;
    }

    setError(null);

    try {
      await updateComposioMutation.mutateAsync({
        assignments: [
          ...profileComposioData.assignments.map((assignment) => ({
            allowedActions: assignment.allowedActions,
            toolkitId: assignment.toolkitId,
          })),
          { toolkitId },
        ],
        profileId: selectedId,
      });
    } catch (err) {
      setError(formatError(err));
    }
  }

  async function handleRemoveAssignmentConfirm() {
    if (!(selectedId && removeConfirm)) {
      return;
    }

    const allowed =
      removeConfirm.kind === "skill" ? canAssignSkills : canManageProfile;

    if (!allowed) {
      return;
    }

    setError(null);

    try {
      if (removeConfirm.kind === "tool") {
        await unassignMutation.mutateAsync({
          profileId: selectedId,
          toolId: removeConfirm.ids ?? [removeConfirm.id],
        });
      } else if (removeConfirm.kind === "mcp") {
        await unassignMcpMutation.mutateAsync({
          profileId: selectedId,
          serverId: removeConfirm.id,
        });
      } else if (removeConfirm.kind === "composio") {
        if (!profileComposioData) {
          return;
        }

        const assignments = [];

        for (const assignment of profileComposioData.assignments) {
          if (assignment.toolkitId === removeConfirm.id) {
            continue;
          }

          assignments.push({
            allowedActions: assignment.allowedActions,
            toolkitId: assignment.toolkitId,
          });
        }

        await updateComposioMutation.mutateAsync({
          assignments,
          profileId: selectedId,
        });
      } else {
        await unassignSkillMutation.mutateAsync({
          profileId: selectedId,
          skillId: removeConfirm.id,
        });
      }

      setRemoveConfirm(null);
    } catch (err) {
      setError(formatError(err));
    }
  }

  async function handleAvatarSelected(
    event: React.ChangeEvent<HTMLInputElement>
  ) {
    const file = event.target.files?.[0];

    event.target.value = "";

    if (!(selectedId && file && canManageProfile)) {
      return;
    }

    setError(null);

    try {
      const attachment = await fileToImageAttachment(file);

      if (!attachment) {
        setError("Could not read the selected image.");

        return;
      }

      await uploadAvatarMutation.mutateAsync({
        attachment,
        profileId: selectedId,
      });
    } catch (err) {
      setError(formatError(err));
    }
  }

  async function handleAvatarPreset(svg: string) {
    if (!(selectedId && canManageProfile)) {
      return;
    }

    setError(null);

    try {
      await uploadAvatarMutation.mutateAsync({
        attachment: await svgToPngAttachment(svg),
        profileId: selectedId,
      });
    } catch (err) {
      setError(formatError(err));
    }
  }

  async function handleAvatarRemove() {
    if (!(selectedId && canManageProfile)) {
      return;
    }

    setError(null);

    await deleteAvatarMutation.mutateAsync(selectedId);
  }

  function handleCreateOpenChange(open: boolean) {
    setCreateOpen(open);
  }

  const deleteTarget = deleteTargetId
    ? profiles.find((entry) => entry.id === deleteTargetId)
    : null;

  const cloneTarget = cloneTargetId
    ? profiles.find((entry) => entry.id === cloneTargetId)
    : null;

  return {
    acpAgentPresets,
    activeAcpAgentKey: acpAgentSettingsKey(detail?.acpAgent),
    codingAgentModelGroups,
    handleLeaveAcpAgent,
    handleSelectCodingAgentModel,
    acpCurrentModelSelection: acpModelControls.currentModelSelection,
    acpEffortOptions: acpModelControls.effortOptions,
    acpEffortValue: acpModelControls.effortValue,
    acpIsSaving: acpModelControls.isSaving,
    acpModelGroups: acpModelControls.providerModelGroups,
    allMcpServers,
    allSkills,
    allTools,
    assignedComposioToolkits,
    assignedSkillIds,
    assignMcpMutation,
    assignSkillMutation,
    availableComposioToolkits,
    availableMcpServers,
    availableTools,
    avatarInputRef,
    busy,
    canAssignSkills,
    canManageProfile,
    cloneProfileMutation,
    cloneTarget,
    cloneTargetId,
    composioToolkitsData,
    createMcpMutation,
    createOpen,
    createSkillMutation,
    deleteAvatarMutation,
    deleteMutation,
    deleteOpen,
    deleteTarget,
    deleteTargetId,
    detail,
    detailError,
    detailLoading,
    detailTab,
    editModel,
    editName,
    editPrompt,
    error,
    flushSave,
    handleAssignBash,
    handleAssignComposioToolkit,
    handleAssignMcpServer,
    handleAssignSkill,
    handleAssignTool,
    handleAvatarPreset,
    handleAvatarRemove,
    handleAvatarSelected,
    handleCloneConfirm,
    handleCloneOpenChange,
    handleCreateMcpServer,
    handleCreateOpenChange,
    handleCreateSkill,
    handleDeleteConfirm,
    handleDeleteOpenChange,
    handleDeleteSkill,
    handleEditModelChange,
    handleEditNameChange,
    handleEditPromptChange,
    handleEditThinkingEffort,
    handleInstallSkill,
    handleProfileImported,
    handleRemoveAssignmentConfirm,
    importOpen,
    installSkillMutation,
    isDirty,
    mcpCreateOpen,
    modelInCatalog,
    modelSelectionValue,
    modelsResponse,
    openCloneDialog,
    openDeleteDialog,
    profileComposioData,
    profiles,
    profilesLoading,
    profilesRefreshing,
    providerModelGroups,
    refetchDetail,
    refreshing,
    removeConfirm,
    saveStatus,
    selectedId,
    setAcpEffort: acpModelControls.setEffort,
    setAcpModel: acpModelControls.setModel,
    setCreateOpen,
    setDeleteOpen,
    setDetailTab,
    setImportOpen,
    setMcpCreateOpen,
    setRemoveConfirm,
    setSelectedId,
    setSkillCreateOpen,
    setSkillInstallOpen,
    skillCreateOpen,
    skillInstallOpen,
    skillsError,
    skillsLoading,
    unassignMcpMutation,
    unassignMutation,
    unassignSkillMutation,
    uploadAvatarMutation,
    thinkingEffortOptions,
    thinkingEffortValue,
    thinkingEffortVisible,
  };
}

export type ProfilesPageState = ReturnType<typeof useProfilesPage>;

const NO_CODING_AGENT_PROVIDERS: CodingAgentProviderSummary[] = [];
