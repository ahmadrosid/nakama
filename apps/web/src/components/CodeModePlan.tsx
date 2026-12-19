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
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  type ArtifactPreviewMode,
  ArtifactPreviewModeToggle,
} from "@/components/chat/artifact-preview-mode-toggle";
import type { ChatAttachmentPanelConfig } from "@/context/chat-attachment-panel-context-shared";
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
  editOnOpen = false
): Omit<ChatAttachmentPanelConfig, "id"> {
  return {
    bodyClassName: "flex min-h-0 flex-col overflow-hidden p-0",
    content: <CodePlanPanel {...actions} editOnOpen={editOnOpen} plan={plan} />,
    title: "Plan",
  };
}

function ApprovePlan({ onApprove, review }: Omit<PlanActions, "onSave">) {
  const reserved =
    review?.mode === "build" &&
    review.approvedPromptId &&
    !review.buildDispatched;

  return review &&
    onApprove &&
    (reserved || (review.ready && review.mode === "plan")) ? (
    <Button onClick={() => onApprove(review.revision)} size="sm">
      {reserved ? "Resume Build" : "Approve plan"}
    </Button>
  ) : null;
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

/** The plan.md editor in the side panel of a Code chat. */
function CodePlanPanel({
  answers,
  draft: savedDraft,
  editOnOpen,
  onApprove,
  onDraftChange,
  onReview,
  onSave,
  plan,
  review,
}: PlanActions & { editOnOpen: boolean; plan: string }) {
  const [localDraft, setLocalDraft] = useState<CodePlanDraft | null>(null);
  const edit = savedDraft === undefined ? localDraft : savedDraft;
  const setEdit = onDraftChange ?? setLocalDraft;

  const [mode, setMode] = useState<ArtifactPreviewMode>(
    editOnOpen || edit || !review ? "source" : "preview"
  );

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
          value={draft}
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-auto px-5 py-4">
          <Suspense fallback={<Spinner className="size-6" />}>
            <MessageResponse allowCodeRun={false} className="text-sm">
              {draft}
            </MessageResponse>
          </Suspense>
          {answers?.length ? (
            <section className="mt-5 border-border border-t pt-4">
              <h3 className="mb-2 font-medium text-sm">Your answers</h3>
              <dl className="space-y-2 text-sm">
                {answers.map(({ answer, prompt }, index) => (
                  <div key={`${index}-${prompt}`}>
                    <dt className="text-muted-foreground">{prompt}</dt>
                    <dd className="whitespace-pre-wrap">{answer}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ) : null}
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
      ) : onApprove &&
        (review?.ready ||
          (review?.approvedPromptId && !review.buildDispatched)) ? (
        <div className="border-border border-t px-5 py-3">
          <ApprovePlan onApprove={onApprove} review={review} />
        </div>
      ) : onReview && review?.mode === "plan" && !review.ready ? (
        <div className="border-border border-t px-5 py-3">
          <Button
            onClick={() => onReview(review.revision)}
            size="sm"
            variant="outline"
          >
            Review saved plan
          </Button>
        </div>
      ) : null}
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
  const open = activeId === PANEL_ID;
  const seenWritesRef = useRef(writes);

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
      {open ? null : (
        <>
          {steps.length > 0 ? (
            <ol className="list-decimal space-y-2 border-border border-t py-3 pr-4 pl-9 text-sm">
              {steps.map((step, index) => (
                <li key={`${index}-${step}`}>{step}</li>
              ))}
            </ol>
          ) : null}
          {onApprove &&
          (review?.ready ||
            (review?.approvedPromptId && !review.buildDispatched)) ? (
            <div className="flex items-center gap-2 border-border border-t px-3 py-2">
              {draft ? null : (
                <ApprovePlan onApprove={onApprove} review={review} />
              )}
              <Button
                onClick={() =>
                  show({
                    id: PANEL_ID,
                    ...planPanelConfig(
                      plan,
                      {
                        answers,
                        draft,
                        onApprove,
                        onDraftChange,
                        onSave,
                        review,
                      },
                      true
                    ),
                  })
                }
                size="sm"
                variant="outline"
              >
                Edit plan
              </Button>
              <Button
                onClick={() =>
                  document
                    .querySelector<HTMLTextAreaElement>(
                      "[data-chat-composer-input]"
                    )
                    ?.focus()
                }
                size="sm"
                variant="ghost"
              >
                Keep planning
              </Button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
