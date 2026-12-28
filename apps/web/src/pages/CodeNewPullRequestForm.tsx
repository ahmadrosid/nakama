import type { CodePullRequestOptionsResponse } from "@nakama/core/contract";
import { ConfirmDialog } from "@nakama/ui/dialog";
import { useIsMutating, useQueryClient } from "@tanstack/react-query";
import { type KeyboardEvent, useRef, useState } from "react";
import { useAuth } from "@/context/use-auth";
import { formatError } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";
import { BranchBar, BranchLoading } from "@/pages/CodeBranchBar";
import {
  NewPullRequestBody,
  NewPullRequestMessage,
} from "@/pages/CodeNewPullRequestBody";
import {
  NewPullRequestHeader,
  type NewPullRequestTab,
} from "@/pages/CodeNewPullRequestHeader";
import { Frame } from "@/pages/CodePullRequestDetailPage";
import type { PeopleToggle } from "@/pages/CodePullRequestSidePanel";
import {
  applyChange,
  applyPeople,
  createParams,
  EMPTY_FORM,
  fillForm,
  type NewPullRequestForm,
  repositoryChanged,
  totalChanges,
} from "@/pages/code-new-pull-request.shared";
import {
  drafts,
  useBranchComparison,
  useConflictCheck,
  useCreatePullRequest,
  useDraft,
} from "@/pages/code-new-pull-request-hooks";
import {
  onFormKeys,
  RepositoryContext,
} from "@/pages/code-pull-request.shared";

function onFieldKeys(event: KeyboardEvent<HTMLElement>) {
  if (
    event.target instanceof HTMLElement &&
    event.target.matches(
      'input[aria-label="Title"], textarea[aria-label="Description"]'
    )
  ) {
    onFormKeys()(event);
  }
}

export function NewPullRequest({ path }: { path: string }) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const draftKey = `${user?.id}\0${path}`;
  const [form, setForm] = useState(() => drafts.get(draftKey) ?? EMPTY_FORM);

  const [picker, setPicker] = useState<"base" | "head" | null>(
    form.head ? null : "head"
  );

  const [acceptedPair, setAcceptedPair] = useState<string | null>(null);
  const [tab, setTab] = useState<NewPullRequestTab>("description");
  const formElement = useRef<HTMLFormElement>(null);

  const sending =
    useIsMutating({ mutationKey: queryKeys.codePullRequestCreate(path) }) > 0;

  const selection = useBranchComparison({
    formElement,
    head: form.head,
    path,
    picked: form.base,
    sending,
  });

  const { base, branches, branchQuery, pair, ready, repository } = selection;

  const conflictQuery = useConflictCheck(path, selection);
  const conflicts = ready !== null && conflictQuery.data?.conflicts === true;
  const shown = conflicts && acceptedPair !== pair ? null : ready;

  const create = useCreatePullRequest({
    draftKey,
    form,
    formElement,
    path,
    selection,
    sending,
  });

  const { busy, isCreating } = create;

  const { body, split, title, written } = fillForm(
    form,
    selection.comparison.data,
    branches?.template
  );

  const draft = useDraft({
    busy,
    draftKey,
    form,
    isCreating,
    sending,
    written,
  });

  const params = shown && createParams(form, { body, title }, selection, path);

  const canCreate =
    params !== null && !busy && !selection.failed && !create.rechecking;

  function submit() {
    if (canCreate && !isCreating()) {
      setAcceptedPair(pair);
      create.submit(params);
    }
  }

  function pickBranch(values: { base: string } | { head: string }) {
    if (!isCreating()) {
      create.reset();
      setForm((previous) => applyChange(previous, values));
    }
  }

  function edit(update: (previous: NewPullRequestForm) => NewPullRequestForm) {
    if (!isCreating()) {
      create.clearOffline();
      setAcceptedPair(pair);
      setForm(update);
    }
  }

  function change(values: Partial<NewPullRequestForm>) {
    edit((previous) => applyChange(previous, values));
  }

  const togglePeople: PeopleToggle = async (toggle) => {
    const options = queryClient.getQueryData<CodePullRequestOptionsResponse>(
      queryKeys.codePullRequestOptions(path)
    );

    edit((previous) => applyPeople(previous, toggle, options?.labels));
  };

  function compareAgain() {
    create.clearOffline();

    if (branchQuery.isError) {
      selection.refreshBranches();
    } else {
      void selection.comparison.refetch();
    }
  }

  return (
    <RepositoryContext value={repository}>
      <Frame
        fixed
        onBack={draft.onBack}
        title={
          repository ? `${repository} · New pull request` : "New pull request"
        }
      >
        <form
          className="flex min-h-0 flex-1 flex-col"
          onKeyDown={onFieldKeys}
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
          ref={formElement}
        >
          <div className="shrink-0 px-4 pt-5 sm:px-6">
            <div className="mx-auto max-w-3xl">
              {branchQuery.isPending ? <BranchLoading /> : null}
              {branches?.status === "ready" ? (
                <BranchBar
                  base={base}
                  branches={branches}
                  busy={busy}
                  changes={shown && totalChanges(shown)}
                  conflictQuery={conflictQuery}
                  conflicts={shown !== null && conflicts}
                  head={form.head}
                  onPick={pickBranch}
                  onPicker={setPicker}
                  path={path}
                  picker={picker}
                  valid={ready !== null}
                />
              ) : null}
              {shown ? (
                <NewPullRequestHeader
                  branchQuery={branchQuery}
                  busy={busy}
                  canCreate={canCreate}
                  compared={shown}
                  comparison={selection.comparison}
                  createError={create.error}
                  draft={form.draft}
                  onCompare={compareAgain}
                  onDraft={(draft) => change({ draft })}
                  onSubmit={submit}
                  onTab={setTab}
                  onTitle={(title) =>
                    change(split ? { body, linked: "body", title } : { title })
                  }
                  tab={tab}
                  title={title}
                />
              ) : null}
            </div>
          </div>
          <NewPullRequestBody
            body={body}
            busy={busy}
            compared={shown}
            form={form}
            onBody={(body) =>
              change(split ? { body, linked: "title", title } : { body })
            }
            onToggle={togglePeople}
            path={path}
            selection={selection}
            tab={tab}
          >
            <RepositoryError error={create.error} />
            <NewPullRequestMessage
              conflicts={conflicts}
              onChoose={setPicker}
              onContinue={() => setAcceptedPair(pair)}
              onOpen={create.openExisting}
              picking={picker !== null}
              selection={selection}
            />
          </NewPullRequestBody>
        </form>
        <DiscardDialog draft={draft} />
      </Frame>
    </RepositoryContext>
  );
}

function RepositoryError({ error }: { error: Error | null }) {
  return repositoryChanged(error) ? (
    <p className="text-destructive text-sm" role="alert">
      {formatError(error)}
    </p>
  ) : null;
}

function DiscardDialog({
  draft: { leave, setStep, step },
}: {
  draft: ReturnType<typeof useDraft>;
}) {
  return step === null ? null : (
    <ConfirmDialog
      confirmLabel="Discard"
      description="Your changes to this pull request will be lost."
      onClose={() => setStep(null)}
      onConfirm={async () => leave(step)}
      title="Discard this pull request?"
    />
  );
}
