import type {
  CodePullRequestBranchesResponse,
  CodePullRequestCompareResponse,
  CreateCodePullRequestParams,
} from "@nakama/core/contract";
import { toastError } from "@nakama/ui/toast";
import {
  onlineManager,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  type MouseEvent,
  type RefObject,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { useNavigate } from "react-router-dom";
import { client, formatError } from "@/lib/client";
import { guardHistorySteps, PAGE_PATHS } from "@/lib/navigation";
import { queryKeys } from "@/lib/query-keys";
import {
  type ExistingPullRequest,
  keepReady,
  type NewPullRequestForm,
  notifyMissing,
  offlineError,
  readyComparison,
  recoverDetails,
  repositoryChanged,
} from "@/pages/code-new-pull-request.shared";

const LIST = PAGE_PATHS["pull-requests"];

export const drafts = new Map<string, NewPullRequestForm>();

export function useBranchComparison({
  formElement,
  head,
  path,
  picked,
  sending,
}: {
  formElement: RefObject<HTMLFormElement | null>;
  head: string;
  path: string;
  picked: string | null;
  sending: boolean;
}) {
  const queryClient = useQueryClient();

  const branchQuery = useQuery({
    networkMode: "always",
    queryFn: async ({ signal, queryKey }) =>
      keepReady(
        queryClient.getQueryData<CodePullRequestBranchesResponse>(queryKey),
        await client.listCodePullRequestBranches(path, "", signal)
      ),
    queryKey: queryKeys.codePullRequestBranches(path, ""),
    refetchOnReconnect: "always",
    refetchOnWindowFocus: false,
    retry: false,
    staleTime: 30_000,
  });

  const branches = branchQuery.data;
  const base = picked ?? branches?.defaultBase ?? "";
  const repository = branches?.repository ?? null;
  const headRepository = branches?.headRepository ?? null;

  const canCompare =
    branches?.status === "ready" && branches.canCreate && !!base && !!head;

  const comparison = useQuery({
    enabled: canCompare,
    networkMode: "always",
    queryFn: async ({ signal, queryKey }) =>
      keepReady(
        queryClient.getQueryData<CodePullRequestCompareResponse>(queryKey),
        await client.compareCodePullRequest(path, base, head, signal)
      ),
    queryKey: queryKeys.codePullRequestCompare(
      path,
      base,
      head,
      repository,
      headRepository
    ),
    refetchOnMount: !sending,
    refetchOnReconnect: sending ? false : "always",
    refetchOnWindowFocus: false,
    retry: false,
  });

  const refreshOnFocus = useEffectEvent(() => {
    if (sending || !onlineManager.isOnline()) {
      return;
    }

    if (branchQuery.isStale) {
      void branchQuery.refetch({ cancelRefetch: false });
    }

    if (canCompare) {
      void comparison.refetch({ cancelRefetch: false });
    }
  });

  useEffect(() => {
    const onFocus = () => refreshOnFocus();

    window.addEventListener("focus", onFocus);

    return () => window.removeEventListener("focus", onFocus);
  }, []);

  function refreshBranches() {
    void branchQuery.refetch().then(({ data }) => {
      if (
        formElement.current &&
        data?.repository === repository &&
        data.headRepository === headRepository &&
        (picked ?? data.defaultBase) === base
      ) {
        void comparison.refetch();
      }
    });
  }

  return {
    base,
    branches,
    branchQuery,
    canCompare,
    comparison,
    failed: branchQuery.isError || comparison.isError,
    fetching: branchQuery.isFetching || comparison.isFetching,
    head,
    headRepository,
    pair: `${base}\0${head}`,
    ready: canCompare ? readyComparison(comparison.data) : null,
    refreshBranches,
    repository,
  };
}

export type BranchComparison = ReturnType<typeof useBranchComparison>;

export function useConflictCheck(
  path: string,
  { base, head, headRepository, ready, repository }: BranchComparison
) {
  return useQuery({
    enabled: ready !== null && ready.behindBy > 0,
    queryFn: ({ signal }) =>
      client.getCodePullRequestConflicts(path, base, head, signal),
    queryKey: queryKeys.codePullRequestConflicts(
      path,
      base,
      head,
      repository,
      headRepository,
      ready?.version ?? ""
    ),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function useCreatePullRequest({
  draftKey,
  form,
  formElement,
  path,
  selection,
  sending,
}: {
  draftKey: string;
  form: NewPullRequestForm;
  formElement: RefObject<HTMLFormElement | null>;
  path: string;
  selection: BranchComparison;
  sending: boolean;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const creating = useRef(false);
  const lastField = useRef<HTMLElement | null>(null);
  const { branchQuery, comparison, refreshBranches } = selection;

  function compareAfterReturn() {
    if (!formElement.current) {
      void queryClient.invalidateQueries({
        queryKey: ["codePullRequestCompare", path],
      });
    }
  }

  function clearDraft(submitted?: NewPullRequestForm) {
    if (drafts.get(draftKey) === submitted) {
      drafts.delete(draftKey);
    }
  }

  const create = useMutation({
    mutationFn: (params: CreateCodePullRequestParams) => {
      if (!onlineManager.isOnline()) {
        throw offlineError;
      }

      return client.createCodePullRequest(params);
    },
    mutationKey: queryKeys.codePullRequestCreate(path),
    networkMode: "always",
    onError: (error) => {
      compareAfterReturn();

      if (!formElement.current) {
        toastError(formatError(error));
      } else if (repositoryChanged(error)) {
        refreshBranches();
      } else if (error !== offlineError) {
        void comparison.refetch();
      }
    },
    onSuccess: ({ failed }, _, submitted) => {
      clearDraft(submitted);
      compareAfterReturn();
      void queryClient.invalidateQueries({ queryKey: ["codePullRequests"] });
      notifyMissing(failed);
    },
    onMutate: () => form,
    onSettled: () => {
      creating.current = false;
    },
  });

  const busy = sending || create.isPending || create.isSuccess;

  const readAfterSubmit =
    Math.max(branchQuery.dataUpdatedAt, comparison.dataUpdatedAt) >
    create.submittedAt;

  useEffect(() => {
    if (create.isError && !busy) {
      const field = lastField.current;
      lastField.current = null;

      if (field?.isConnected) {
        field.focus();
      }
    }
  }, [busy, create.isError]);

  function openPull(number: number) {
    void navigate(`${LIST}/${number}`, { replace: true });
  }

  function openExisting(existing: ExistingPullRequest) {
    const { base, head, headRepository, repository } = selection;

    const missing =
      create.isError && headRepository && repository
        ? recoverDetails(
            create.error,
            create.variables,
            { base, head, headRepository, repository },
            existing
          )
        : null;

    if (missing) {
      clearDraft(create.context);
      void queryClient.invalidateQueries({ queryKey: ["codePullRequests"] });
      notifyMissing(missing);
    }

    openPull(existing.number);
  }

  function submit(params: CreateCodePullRequestParams) {
    const active = document.activeElement;
    lastField.current =
      active instanceof HTMLElement &&
      formElement.current?.contains(active) &&
      active.matches("input, textarea")
        ? active
        : null;
    creating.current = true;
    void queryClient.cancelQueries({
      queryKey: ["codePullRequestCompare", path],
    });
    create.mutate(params, { onSuccess: ({ number }) => openPull(number) });
  }

  return {
    busy,
    clearOffline: () => {
      if (create.error === offlineError) {
        create.reset();
      }
    },
    error:
      create.error === offlineError && readAfterSubmit ? null : create.error,
    isCreating: () => creating.current,
    openExisting,
    rechecking: create.isError && selection.fetching,
    reset: create.reset,
    submit,
  };
}

export function useDraft({
  busy,
  draftKey,
  form,
  isCreating,
  sending,
  written,
}: {
  busy: boolean;
  draftKey: string;
  form: NewPullRequestForm;
  isCreating: () => boolean;
  sending: boolean;
  written: boolean;
}) {
  const navigate = useNavigate();
  const [step, setStep] = useState<number | null>(null);
  const kept = written || sending;

  useEffect(() => {
    if (kept) {
      drafts.set(draftKey, form);
    } else {
      drafts.delete(draftKey);
    }
  }, [draftKey, form, kept]);

  const guardStep = useEffectEvent((next: number) => {
    if (!written || busy) {
      return true;
    }

    setStep(next);

    return false;
  });

  useEffect(() => guardHistorySteps((next) => guardStep(next)), []);

  function leave(by: number) {
    drafts.delete(draftKey);

    if (by) {
      void navigate(by);
    } else {
      void navigate(LIST, { replace: true });
    }
  }

  return {
    leave,
    onBack: (event: MouseEvent) => {
      event.preventDefault();

      if (isCreating() || busy) {
        return;
      }

      if (written) {
        setStep(0);
      } else {
        leave(0);
      }
    },
    setStep,
    step,
  };
}
