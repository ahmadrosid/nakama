import uFuzzy from "@leeoniya/ufuzzy";
import type {
  StoredAutomation,
  UpdateAutomationRequest,
} from "@nakama/core/contract";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useActiveChatProfile } from "@/context/use-active-chat-profile";
import { useHasOrgPermission } from "@/context/use-auth";
import { useAppNavigation } from "@/hooks/use-app-navigation";
import { useProfileQuery, useProfilesQuery } from "@/hooks/use-app-queries";
import {
  useAutomationRunsQuery,
  useAutomationsQuery,
  useDeleteAutomationMutation,
  useMarkAutomationRunsReadMutation,
  useRunAutomationMutation,
  useUpdateAutomationMutation,
} from "@/hooks/use-automations";
import { useProfileComposioToolkits } from "@/hooks/use-composio";
import { formatError } from "@/lib/client";
import { findSuperNakamaProfile } from "@/lib/profiles";
import type { AutomationToolOptions } from "@/pages/automations/automations-components";

const EMPTY_AUTOMATIONS: StoredAutomation[] = [];

const EMPTY_UNREAD_BY_AUTOMATION_ID: Record<string, number> = {};

const automationSearch = new uFuzzy({
  compare: () => 0,
  intraIns: Number.POSITIVE_INFINITY,
});

export function useAutomationsPage() {
  const { navigateToNewChat } = useAppNavigation();
  const { profileId } = useActiveChatProfile();

  const {
    data: automationsData,
    isLoading: initialLoading,
    isFetching: automationsRefreshing,
    error: automationsError,
    refetch: refetchAutomations,
  } = useAutomationsQuery(5000);

  const unreadByAutomationId =
    automationsData?.unread?.byAutomationId ?? EMPTY_UNREAD_BY_AUTOMATION_ID;

  const { data: profiles = [], isLoading: profilesLoading } =
    useProfilesQuery();

  const superNakamaProfile = findSuperNakamaProfile(profiles);

  const automations = useMemo(() => {
    const all = automationsData?.automations ?? EMPTY_AUTOMATIONS;

    return profileId && profileId === superNakamaProfile?.id
      ? all
      : all.filter((automation) => automation.profileId === profileId);
  }, [automationsData?.automations, profileId, superNakamaProfile?.id]);

  const [searchParams] = useSearchParams();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const appliedUrlId = useRef<string | null>(null);

  const {
    data: runs = [],
    dataUpdatedAt: runsUpdatedAt,
    isLoading: runsLoading,
    isSuccess: runsLoaded,
    refetch: refetchRuns,
  } = useAutomationRunsQuery(selectedId);

  const updateMutation = useUpdateAutomationMutation();
  const deleteMutation = useDeleteAutomationMutation();
  const runMutation = useRunAutomationMutation();
  const markReadMutation = useMarkAutomationRunsReadMutation();
  const markingRead = useRef(new Set<string>());
  const [searchQuery, setSearchQuery] = useState("");
  const [runningId, setRunningId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<StoredAutomation | null>(
    null
  );

  // `opened` is the automation as the dialog loaded it.
  const [edit, setEdit] = useState<{
    draft: StoredAutomation;
    opened: StoredAutomation;
  } | null>(null);

  const editDraft = edit?.draft ?? null;
  const editProfileId = editDraft?.profileId ?? null;

  const { data: editProfile } = useProfileQuery(editProfileId);

  const { data: editComposio, isPending: editComposioPending } =
    useProfileComposioToolkits(editProfileId);

  // Wait for connectors too, or a new limit starts without them.
  const toolOptions = useMemo<AutomationToolOptions | undefined>(
    () =>
      editProfile && !editComposioPending
        ? {
            composioToolkits: (editComposio?.assignments ?? []).map(
              ({ toolkitSlug }) => ({ id: toolkitSlug, label: toolkitSlug })
            ),
            mcpServerIds: editProfile.mcpServers.map(({ id, name }) => ({
              id,
              label: name,
            })),
            toolIds: editProfile.tools.map(({ id, name }) => ({
              id,
              label: name,
            })),
          }
        : undefined,
    [editProfile, editComposio, editComposioPending]
  );

  const canManage = useHasOrgPermission("automations.manage");

  const busy = updateMutation.isPending || deleteMutation.isPending;

  const trimmedSearch = searchQuery.trim();
  const isSearching = trimmedSearch.length > 0;
  const loading = initialLoading && automations.length === 0;

  const refreshing =
    automationsRefreshing || (runsLoading && Boolean(selectedId));

  const selected =
    automations.find((automation) => automation.id === selectedId) ?? null;

  const filteredAutomations = useMemo(() => {
    const query = trimmedSearch.trim().toLowerCase();

    if (!query) {
      return automations;
    }

    const [indices, info, order] = automationSearch.search(
      automations.map((automation) =>
        [automation.name, automation.description, automation.id].join(" ")
      ),
      query
    );

    const matches =
      info && order ? order.map((index) => info.idx[index]) : indices;

    return (matches ?? []).map((index) => automations[index]!);
  }, [automations, trimmedSearch]);

  const selectedRunSummary = useMemo(() => {
    const completed = runs.filter((run) => run.status === "completed").length;
    const failed = runs.filter((run) => run.status === "failed").length;
    const running = runs.filter((run) => run.status === "running").length;
    const unread = runs.filter((run) => run.read === false).length;

    return { completed, failed, running, unread };
  }, [runs]);

  useEffect(() => {
    if (automations.length === 0) {
      setSelectedId(null);

      return;
    }

    const automationFromUrl = searchParams.get("automation");

    if (
      automationFromUrl &&
      automationFromUrl !== appliedUrlId.current &&
      automations.some((automation) => automation.id === automationFromUrl)
    ) {
      appliedUrlId.current = automationFromUrl;
      setSelectedId(automationFromUrl);

      return;
    }

    if (
      !(
        selectedId &&
        automations.some((automation) => automation.id === selectedId)
      )
    ) {
      setSelectedId(automations[0]!.id);
    }
  }, [automations, selectedId, searchParams]);

  useEffect(() => {
    if (!(selectedId && runsLoaded) || markingRead.current.has(selectedId)) {
      return;
    }

    const hasUnreadRuns = runs.some((run) => run.read === false);

    if (!hasUnreadRuns) {
      return;
    }

    // Keep the guard through invalidation, while cached runs can still be unread.
    markingRead.current.add(selectedId);
    void markReadMutation.mutateAsync(selectedId).then(
      () => markingRead.current.delete(selectedId),
      () => markingRead.current.delete(selectedId)
    );
  }, [
    runs,
    runsLoaded,
    runsUpdatedAt,
    selectedId,
    markReadMutation.mutateAsync,
  ]);

  // The automation list polls fast and carries the last run, so a run that
  // starts, ends or records its delivery refetches the run list, which polls
  // slowly when idle.
  const lastRun = selected
    ? [
        selected.lastRunAt,
        selected.lastRunStatus,
        selected.lastRunDeliveryStatus,
      ].join("|")
    : null;

  const seenLastRun = useRef({ automationId: selectedId, lastRun });

  useEffect(() => {
    const seen = seenLastRun.current;
    seenLastRun.current = { automationId: selectedId, lastRun };

    if (
      seen.automationId === selectedId &&
      seen.lastRun !== null &&
      seen.lastRun !== lastRun
    ) {
      void refetchRuns();
    }
  }, [selectedId, lastRun, refetchRuns]);

  async function handleSaveEdit() {
    if (!edit || busy) {
      return;
    }

    setError(null);
    const { draft, opened } = edit;

    const changed = (key: keyof StoredAutomation) =>
      JSON.stringify(draft[key]) !== JSON.stringify(opened[key]);

    // Only what this dialog changed. The server refuses the save when the
    // automation changed after the dialog opened.
    const input: UpdateAutomationRequest = {
      ...(changed("delivery") && { delivery: draft.delivery ?? null }),
      ...(changed("description") && { description: draft.description }),
      ...(changed("enabled") && { enabled: draft.enabled }),
      ...(changed("name") && { name: draft.name }),
      ...(changed("profileId") && { profileId: draft.profileId }),
      ...(changed("prompt") && { prompt: draft.prompt }),
      // A limit holds the old agent's ids, so an agent change always sends it.
      ...((changed("toolLimit") || changed("profileId")) && {
        toolLimit: draft.toolLimit ?? null,
      }),
      ...(changed("trigger") && { trigger: draft.trigger }),
    };

    if (Object.keys(input).length === 0) {
      setEdit(null);

      return;
    }

    try {
      await updateMutation.mutateAsync({
        automationId: draft.id,
        input: { ...input, version: opened.version },
      });
      setEdit(null);
    } catch (err) {
      setError(formatError(err));
    }
  }

  async function handleToggleEnabled(
    automation: StoredAutomation,
    enabled: boolean
  ) {
    if (busy) {
      return;
    }

    setError(null);

    try {
      await updateMutation.mutateAsync({
        automationId: automation.id,
        input: { enabled },
      });
    } catch (err) {
      setError(formatError(err));
    }
  }

  async function handleDeleteConfirm() {
    if (!deleteTarget || busy) {
      return;
    }

    setError(null);

    try {
      await deleteMutation.mutateAsync(deleteTarget.id);
      setDeleteTarget(null);

      if (editDraft?.id === deleteTarget.id) {
        setEdit(null);
      }
    } catch (err) {
      setError(formatError(err));
    }
  }

  async function handleRun(automationId: string) {
    if (busy || runningId) {
      return;
    }

    setRunningId(automationId);
    setError(null);

    try {
      await runMutation.mutateAsync(automationId);
    } catch (err) {
      setError(formatError(err));
    } finally {
      setRunningId(null);
    }
  }

  function openEdit(automation: StoredAutomation) {
    setEdit({ draft: { ...automation }, opened: automation });
  }

  function updateEditDraft(patch: Partial<StoredAutomation>) {
    if (!edit) {
      return;
    }

    const editDraft = edit.draft;
    const next = { ...editDraft, ...patch };

    // A limit holds the old agent's ids, so a new agent starts with all tools.
    if (next.profileId !== editDraft.profileId) {
      delete next.toolLimit;
    }

    setEdit({ draft: next, opened: edit.opened });
  }

  async function refresh() {
    setError(null);
    await Promise.all([
      refetchAutomations(),
      selectedId ? refetchRuns() : Promise.resolve(),
    ]);
  }

  function goToCreateAutomation(draft?: string, options?: { send?: boolean }) {
    if (profileId) {
      navigateToNewChat(profileId, {
        draft,
        intent: "automation",
        send: options?.send,
      });

      return;
    }

    if (!superNakamaProfile) {
      setError("No super nakama profile exists in this organization.");

      return;
    }

    navigateToNewChat(superNakamaProfile.id, {
      draft,
      intent: "automation",
      send: options?.send,
    });
  }

  const selectedProfileName = selected
    ? (profiles.find((p) => p.id === selected.profileId)?.name ??
      selected.profileId)
    : "";

  return {
    automations,
    automationsRefreshing,
    busy,
    canManage,
    closeEdit: () => setEdit(null),
    deleteTarget,
    editDraft,
    error: error ?? (automationsError ? formatError(automationsError) : null),
    filteredAutomations,
    goToCreateAutomation,
    handleDeleteConfirm,
    handleRun,
    handleSaveEdit,
    handleToggleEnabled,
    initialLoading,
    isSearching,
    loading,
    openEdit,
    profiles,
    profilesLoading,
    refresh,
    refreshing,
    runningId,
    runs,
    runsLoading,
    searchQuery,
    selected,
    selectedId,
    selectedProfileName,
    selectedRunSummary,
    setDeleteTarget,
    setSearchQuery,
    setSelectedId,
    toolOptions,
    trimmedSearch,
    unreadByAutomationId,
    updateEditDraft,
  };
}

export type AutomationsPageState = ReturnType<typeof useAutomationsPage>;
