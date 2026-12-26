import {
  type AgentChannel,
  type AgentQuestionAnswer,
  getSessionPlanSteps,
  type SessionPlanReview,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { Spinner } from "@nakama/ui/spinner";
import { EditorTextarea } from "@nakama/ui/textarea";
import { cn } from "@nakama/ui/utils";
import { CheckListIcon } from "hugeicons-react";
import { lazy, Suspense, useContext, useEffect, useRef, useState } from "react";
import {
  type ArtifactPreviewMode,
  ArtifactPreviewModeToggle,
} from "@/components/chat/artifact-preview-mode-toggle";
import { PanelTab } from "@/components/chat/attachment-detail-panel";
import {
  type ChatAttachmentPanelConfig,
  CodeOpenTabsContext,
} from "@/context/chat-attachment-panel-context-shared";
import { useChatAttachmentPanel } from "@/context/use-chat-attachment-panel";
import { formatError } from "@/lib/client";

const MessageResponse = lazy(async () => ({
  default: (await import("@/components/ai-elements/message")).MessageResponse,
}));

const PANEL_ID = "code-plan";

type SavePlan = (plan: string, revision?: number) => Promise<void>;

export interface CodePlanDraft {
  base: string;
  revision?: number;
  text: string;
}

interface PlanActions {
  answers?: AgentQuestionAnswer[];
  draft?: CodePlanDraft | null;
  onApprove?: (revision: number) => void;
  onDraftChange?: (draft: CodePlanDraft | null) => void;
  onReview?: (revision: number) => void;
  onSave: SavePlan;
  review?: SessionPlanReview;
}

function planPanelConfig(
  plan: string,
  actions: PlanActions,
  editRequest?: { focusEditor: true }
): Omit<ChatAttachmentPanelConfig, "id"> {
  return {
    bodyClassName: "flex min-h-0 flex-col overflow-hidden p-0",
    content: (
      <CodePlanPanel {...actions} editRequest={editRequest} plan={plan} />
    ),
    title: "Plan",
  };
}

function PlanReviewActions({
  approvalBlocked,
  onApprove,
  onEdit,
  onKeepPlanning,
  review,
  showUnavailable = false,
}: Pick<PlanActions, "onApprove" | "review"> & {
  approvalBlocked: boolean;
  onEdit: () => void;
  onKeepPlanning: () => void;
  showUnavailable?: boolean;
}) {
  if (!review) {
    return null;
  }

  const showReview =
    review.mode === "plan" && (showUnavailable || (review.ready && onApprove));

  const canResume =
    onApprove &&
    review.mode === "build" &&
    review.approvedPromptId &&
    !review.buildDispatched;

  if (!(showReview || canResume)) {
    return null;
  }

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-border border-t bg-muted/40 px-3 py-2.5">
      <Button
        disabled={
          approvalBlocked || !onApprove || (showReview && !review.ready)
        }
        onClick={() => onApprove?.(review.revision)}
        size="sm"
      >
        {canResume ? "Resume Build" : "Approve plan"}
      </Button>
      {showReview ? (
        <>
          <Button
            disabled={!onApprove}
            onClick={onEdit}
            size="sm"
            variant="outline"
          >
            Edit plan
          </Button>
          <Button onClick={onKeepPlanning} size="sm" variant="ghost">
            Keep planning
          </Button>
        </>
      ) : null}
    </div>
  );
}

function focusPlanComposer(hide: (panelId: string) => void) {
  if (window.matchMedia("(max-width: 767px)").matches) {
    hide(PANEL_ID);
  }

  document
    .querySelector<HTMLTextAreaElement>("[data-chat-composer-input]")
    ?.focus();
}

function CodePlanFooter({
  canSave,
  error,
  onCancel,
  onSave,
  replaced,
  saving,
}: {
  canSave: boolean;
  error: string | null;
  onCancel: () => void;
  onSave: () => void;
  /** The agent wrote a new plan after the edit started. */
  replaced: boolean;
  saving: boolean;
}) {
  const alert = Boolean(error) || replaced;

  return (
    <div className="flex shrink-0 items-center gap-2 border-border border-t bg-muted/40 px-5 py-3">
      <Button disabled={!canSave || saving} onClick={onSave} size="sm">
        Save plan
      </Button>
      <Button disabled={saving} onClick={onCancel} size="sm" variant="outline">
        Cancel
      </Button>
      <span
        className={cn(
          "ml-auto text-xs",
          alert ? "text-destructive" : "text-muted-foreground"
        )}
        role={alert ? "alert" : undefined}
      >
        {error ??
          (replaced
            ? "The saved plan changed. Copy your edits or cancel to reload."
            : "Unsaved changes")}
      </span>
    </div>
  );
}

/**
 * Preview or source mode of the plan panel. A new edit request opens the
 * editor and focuses it; so does a later switch to source after `onEdit`.
 */
function usePlanEditorMode(
  editRequest: { focusEditor: true } | undefined,
  startInSource: boolean
) {
  const [mode, setMode] = useState<ArtifactPreviewMode>(
    startInSource ? "source" : "preview"
  );

  const editorRef = useRef<HTMLTextAreaElement>(null);
  const focusEditorRef = useRef(Boolean(editRequest));
  const [seenRequest, setSeenRequest] = useState(editRequest);

  if (editRequest !== seenRequest) {
    setSeenRequest(editRequest);

    if (editRequest?.focusEditor) {
      setMode("source");
    }
  }

  useEffect(() => {
    if (editRequest?.focusEditor) {
      editorRef.current?.focus();
    }
  }, [editRequest]);

  useEffect(() => {
    if (mode === "source" && focusEditorRef.current) {
      focusEditorRef.current = false;
      editorRef.current?.focus();
    }
  }, [mode]);

  return { editorRef, focusEditorRef, mode, setMode };
}

function PlanAnswers({ answers }: { answers: PlanActions["answers"] }) {
  if (!answers?.length) {
    return null;
  }

  return (
    <section className="mt-5 border-border border-t pt-4">
      <h3 className="mb-2 font-medium text-sm">Your answers</h3>
      <dl className="space-y-2 text-sm">
        {answers.map(({ answer, prompt, questionId }) => (
          <div key={questionId}>
            <dt className="text-muted-foreground">{prompt}</dt>
            <dd className="whitespace-pre-wrap">{answer}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function ReviewSavedPlan({
  onReview,
  review,
}: Pick<PlanActions, "onReview" | "review">) {
  if (!(onReview && review?.mode === "plan" && !review.ready)) {
    return null;
  }

  return (
    <div className="border-border border-t px-5 py-3">
      <Button
        onClick={() => onReview(review.revision)}
        size="sm"
        variant="outline"
      >
        Review saved plan
      </Button>
    </div>
  );
}

/** The plan.md editor in the side panel of a Code chat. */
function CodePlanPanel({
  answers,
  draft: savedDraft,
  editRequest,
  onApprove,
  onDraftChange,
  onReview,
  onSave,
  plan,
  review,
}: PlanActions & { editRequest?: { focusEditor: true }; plan: string }) {
  const [localDraft, setLocalDraft] = useState<CodePlanDraft | null>(null);
  const edit = savedDraft === undefined ? localDraft : savedDraft;
  const setEdit = onDraftChange ?? setLocalDraft;

  const { editorRef, focusEditorRef, mode, setMode } = usePlanEditorMode(
    editRequest,
    Boolean(editRequest || edit || !review)
  );

  const { hide } = useChatAttachmentPanel();

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const draft = edit?.text ?? plan;
  const dirty = draft !== plan;

  // The agent wrote a new plan after the edit started.
  const replaced =
    edit !== null && (edit.base !== plan || edit.revision !== review?.revision);

  const save = async () => {
    if (!dirty || replaced || saving || !draft.trim()) {
      return;
    }

    setSaving(true);
    setError(null);

    try {
      if (edit?.revision === undefined) {
        await onSave(draft);
      } else {
        await onSave(draft, edit.revision);
      }

      setEdit(null);
    } catch (err) {
      setError(formatError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="flex h-10 shrink-0 items-center gap-2 border-border/50 border-b px-5">
        <span className="flex-1 font-mono text-muted-foreground text-xs">
          plan.md
        </span>
        <ArtifactPreviewModeToggle
          mode={mode}
          onChange={setMode}
          sourceLabel="Edit"
        />
      </div>

      {mode === "source" ? (
        <EditorTextarea
          aria-label="Plan"
          disabled={saving || review?.mode === "build"}
          onChange={(event) =>
            setEdit({
              base: edit?.base ?? plan,
              revision: edit?.revision ?? review?.revision,
              text: event.target.value,
            })
          }
          onSave={() => void save()}
          ref={editorRef}
          value={draft}
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-auto px-5 py-4">
          <Suspense fallback={<Spinner className="size-6" />}>
            <MessageResponse allowCodeRun={false} className="text-sm">
              {draft}
            </MessageResponse>
          </Suspense>
          <PlanAnswers answers={answers} />
        </div>
      )}

      {dirty || error ? (
        <CodePlanFooter
          canSave={dirty && !replaced && Boolean(draft.trim())}
          error={error}
          onCancel={() => {
            setEdit(null);
            setError(null);
          }}
          onSave={() => void save()}
          replaced={replaced}
          saving={saving}
        />
      ) : (
        <>
          <ReviewSavedPlan onReview={onReview} review={review} />
          <PlanReviewActions
            approvalBlocked={replaced || saving}
            onApprove={onApprove}
            onEdit={() => {
              if (mode === "source") {
                editorRef.current?.focus();
              } else {
                focusEditorRef.current = true;
                setMode("source");
              }
            }}
            onKeepPlanning={() => focusPlanComposer(hide)}
            review={review}
            showUnavailable
          />
        </>
      )}
    </>
  );
}

/**
 * Keeps the open Plan panel on the latest plan, and opens it when the agent
 * writes a plan. A plan loaded with the chat does not open it.
 */
export function CodePlanBridge({
  channel,
  answers,
  draft,
  onApprove,
  onDraftChange,
  onReview,
  onSave,
  plan: chatPlan,
  review,
  writes,
}: {
  channel: AgentChannel;
  plan: string | null;
  /** Counts the plans the agent wrote while this page streamed the turn. */
  writes: number;
} & PlanActions) {
  const plan = channel === "code" ? chatPlan : null;
  const { activeId, show, update } = useChatAttachmentPanel();
  const { closeTab, openTabs } = useContext(CodeOpenTabsContext);
  const open = activeId === PANEL_ID;
  const seenWritesRef = useRef(writes);

  // A retry clears the plan, so its panel has nothing left to show.
  useEffect(() => {
    if (!plan && openTabs.includes(PANEL_ID)) {
      closeTab(PANEL_ID);
    }
  }, [closeTab, openTabs, plan]);

  useEffect(() => {
    const written = writes !== seenWritesRef.current;
    seenWritesRef.current = writes;

    if (!plan) {
      return;
    }

    if (open) {
      update(
        PANEL_ID,
        planPanelConfig(plan, {
          answers,
          draft,
          onApprove,
          onDraftChange,
          onReview,
          onSave,
          review,
        })
      );
    } else if (written) {
      show({
        id: PANEL_ID,
        ...planPanelConfig(plan, {
          answers,
          draft,
          onApprove,
          onDraftChange,
          onReview,
          onSave,
          review,
        }),
      });
    }
  }, [
    answers,
    draft,
    onApprove,
    onDraftChange,
    onReview,
    onSave,
    open,
    plan,
    review,
    show,
    update,
    writes,
  ]);

  return null;
}

export function CodePlanControl({
  answers,
  draft,
  onApprove,
  onDraftChange,
  onReview,
  onSave,
  plan,
  review,
}: PlanActions & { plan: string | null }) {
  const { activeId, hide, show } = useChatAttachmentPanel();

  if (!plan) {
    return null;
  }

  const open = activeId === PANEL_ID;

  return (
    <Button
      aria-pressed={open}
      onClick={() =>
        open
          ? hide(PANEL_ID)
          : show({
              id: PANEL_ID,
              ...planPanelConfig(plan, {
                answers,
                draft,
                onApprove,
                onDraftChange,
                onReview,
                onSave,
                review,
              }),
            })
      }
      size="sm"
      variant="ghost"
    >
      Plan
    </Button>
  );
}

/** The Plan tab in the header of a Code chat panel. */
export function CodePlanTab({
  plan,
  ...actions
}: PlanActions & { plan: string | null }) {
  const { activeId, show } = useChatAttachmentPanel();
  const { closeTab, openTabs } = useContext(CodeOpenTabsContext);

  if (!(plan && openTabs.includes(PANEL_ID))) {
    return null;
  }

  const selected = activeId === PANEL_ID;

  return (
    <PanelTab
      icon={<CheckListIcon aria-hidden className="size-3.5 shrink-0" />}
      label="Plan"
      onClose={() => closeTab(PANEL_ID)}
      onSelect={() =>
        selected
          ? undefined
          : show({ id: PANEL_ID, ...planPanelConfig(plan, actions) })
      }
      selected={selected}
    />
  );
}

/** The current plan under the latest turn. Older turns have no approval action. */
export function CodePlanCard({
  channel,
  answers,
  draft,
  onApprove,
  onDraftChange,
  onReview,
  onSave,
  plan,
  review,
}: PlanActions & { channel: AgentChannel; plan: string | null }) {
  const { activeId, hide, show } = useChatAttachmentPanel();

  if (!plan || channel !== "code") {
    return null;
  }

  const open = activeId === PANEL_ID;
  const steps = getSessionPlanSteps(plan);

  const toggle = () =>
    open
      ? hide(PANEL_ID)
      : show({
          id: PANEL_ID,
          ...planPanelConfig(plan, {
            answers,
            draft,
            onApprove,
            onDraftChange,
            onReview,
            onSave,
            review,
          }),
        });

  return (
    <section aria-label="Plan" className="rounded-lg border border-border">
      <button
        aria-pressed={open}
        className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left hover:bg-muted"
        onClick={toggle}
        type="button"
      >
        <CheckListIcon aria-hidden className="size-4 shrink-0 text-primary" />
        <span className="font-medium text-sm">Plan</span>
        <span className="text-muted-foreground text-xs">
          {review?.approvedPromptId
            ? "Approved"
            : steps.length > 0
              ? `${steps.length} ${steps.length === 1 ? "step" : "steps"}`
              : null}
        </span>
      </button>
      {!open && steps.length > 0 ? (
        <ol className="list-decimal space-y-2 border-border border-t py-3 pr-4 pl-9 text-sm">
          {steps.map((step, index) => (
            <li key={`${index}-${step}`}>{step}</li>
          ))}
        </ol>
      ) : null}
      <PlanReviewActions
        approvalBlocked={Boolean(
          draft &&
          (draft.text !== plan ||
            draft.base !== plan ||
            draft.revision !== review?.revision)
        )}
        onApprove={onApprove}
        onEdit={() =>
          show({
            id: PANEL_ID,
            ...planPanelConfig(
              plan,
              {
                answers,
                draft,
                onApprove,
                onDraftChange,
                onReview,
                onSave,
                review,
              },
              { focusEditor: true }
            ),
          })
        }
        onKeepPlanning={() => focusPlanComposer(hide)}
        review={review}
      />
    </section>
  );
}
