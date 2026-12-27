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
  actions: PlanActions
): Omit<ChatAttachmentPanelConfig, "id"> {
  return {
    bodyClassName: "flex min-h-0 flex-col overflow-hidden p-0",
    content: <CodePlanPanel {...actions} plan={plan} />,
    title: "Plan",
  };
}

function PlanReviewActions({
  onApprove,
  onEdit,
  review,
}: Pick<PlanActions, "onApprove" | "review"> & { onEdit: () => void }) {
  const canEdit = review?.mode !== "build";

  const canResume =
    onApprove &&
    review?.mode === "build" &&
    review.approvedPromptId &&
    !review.buildDispatched;

  if (!(canEdit || canResume)) {
    return null;
  }

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-border border-t px-5 py-3">
      {review ? (
        <Button
          disabled={!onApprove || (canEdit && !review.ready)}
          onClick={() => onApprove?.(review.revision)}
          size="sm"
        >
          {canResume ? "Resume Build" : "Approve plan"}
        </Button>
      ) : null}
      {canEdit ? (
        <Button
          disabled={!onApprove}
          onClick={onEdit}
          size="sm"
          variant="outline"
        >
          Edit plan
        </Button>
      ) : null}
    </div>
  );
}

function CodePlanFooter({
  canSave,
  dirty,
  error,
  onCancel,
  onSave,
  replaced,
  saving,
}: {
  canSave: boolean;
  dirty: boolean;
  error: string | null;
  onCancel: () => void;
  onSave: () => void;
  /** The agent wrote a new plan after the edit started. */
  replaced: boolean;
  saving: boolean;
}) {
  const alert = Boolean(error) || replaced;

  return (
    <div className="flex shrink-0 items-center gap-2 border-border border-t px-5 py-3">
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
            : dirty
              ? "Unsaved changes"
              : null)}
      </span>
    </div>
  );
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

/** The plan in the side panel of a Code chat, with its editor. */
function CodePlanPanel({
  answers,
  draft: savedDraft,
  onApprove,
  onDraftChange,
  onReview,
  onSave,
  plan,
  review,
}: PlanActions & { plan: string }) {
  const [localDraft, setLocalDraft] = useState<CodePlanDraft | null>(null);
  const edit = savedDraft === undefined ? localDraft : savedDraft;
  const setEdit = onDraftChange ?? setLocalDraft;

  const [editorOpen, setEditorOpen] = useState(false);
  // An unsaved edit always shows, also after the panel was closed.
  const editing = edit !== null || (editorOpen && review?.mode !== "build");
  const editorRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (editorOpen) {
      editorRef.current?.focus();
    }
  }, [editorOpen]);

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
      setEditorOpen(false);
    } catch (err) {
      setError(formatError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      {editing ? (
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

      {editing ? (
        <CodePlanFooter
          canSave={dirty && !replaced && Boolean(draft.trim())}
          dirty={dirty}
          error={error}
          onCancel={() => {
            setEdit(null);
            setEditorOpen(false);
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
            onApprove={onApprove}
            onEdit={() => setEditorOpen(true)}
            review={review}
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

/** The row under the latest turn that opens the plan panel. */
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
    <button
      aria-pressed={open}
      className="flex w-full items-center gap-2.5 rounded-lg border border-border px-3 py-2.5 text-left hover:bg-muted"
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
  );
}
