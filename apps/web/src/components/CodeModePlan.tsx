import type { AgentChannel } from "@nakama/core";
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

type SavePlan = (plan: string) => Promise<void>;

/** Numbered top-level lines, such as "1. Track refused versions". */
function countPlanSteps(plan: string) {
  return plan.split("\n").filter((line) => /^\d+\.\s/.test(line)).length;
}

function planPanelConfig(
  plan: string,
  onSave: SavePlan
): Omit<ChatAttachmentPanelConfig, "id"> {
  return {
    bodyClassName: "flex min-h-0 flex-col overflow-hidden p-0",
    content: <CodePlanPanel onSave={onSave} plan={plan} />,
    title: "Plan",
  };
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
            ? "The agent changed the plan. Save replaces it."
            : "Unsaved changes")}
      </span>
    </div>
  );
}

/** The plan.md editor in the side panel of a Code chat. */
function CodePlanPanel({ onSave, plan }: { onSave: SavePlan; plan: string }) {
  // Null while the user has not edited, so a new plan from the agent shows.
  // `base` is the plan the edit started from.
  const [edit, setEdit] = useState<{ base: string; text: string } | null>(null);
  const [mode, setMode] = useState<ArtifactPreviewMode>("source");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const draft = edit?.text ?? plan;
  const dirty = draft !== plan;
  // The agent wrote a new plan after the edit started.
  const replaced = edit !== null && edit.base !== plan;

  const save = async () => {
    if (!dirty || saving || !draft.trim()) {
      return;
    }

    setSaving(true);
    setError(null);

    try {
      await onSave(draft);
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
          disabled={saving}
          onChange={(event) =>
            setEdit({ base: edit?.base ?? plan, text: event.target.value })
          }
          onSave={() => void save()}
          value={draft}
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-auto px-5 py-4">
          <Suspense fallback={<Spinner className="size-6" />}>
            <MessageResponse className="text-sm">{draft}</MessageResponse>
          </Suspense>
        </div>
      )}

      {dirty || error ? (
        <CodePlanFooter
          canSave={dirty && Boolean(draft.trim())}
          error={error}
          onCancel={() => {
            setEdit(null);
            setError(null);
          }}
          onSave={() => void save()}
          replaced={replaced}
          saving={saving}
        />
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
  onSave,
  plan: chatPlan,
  writes,
}: {
  channel: AgentChannel;
  onSave: SavePlan;
  plan: string | null;
  /** Counts the plans the agent wrote while this page streamed the turn. */
  writes: number;
}) {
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
      update(PANEL_ID, planPanelConfig(plan, onSave));
    } else if (written) {
      show({ id: PANEL_ID, ...planPanelConfig(plan, onSave) });
    }
  }, [onSave, open, plan, show, update, writes]);

  return null;
}

/** The Plan row under the last reply. It opens and closes the Plan panel. */
export function CodePlanCard({
  channel,
  onSave,
  plan,
}: {
  channel: AgentChannel;
  onSave: SavePlan;
  plan: string | null;
}) {
  const { activeId, hide, show } = useChatAttachmentPanel();

  if (!plan || channel !== "code") {
    return null;
  }

  const open = activeId === PANEL_ID;
  const steps = countPlanSteps(plan);

  return (
    <button
      aria-pressed={open}
      className="flex w-full items-center gap-2.5 rounded-lg border border-primary bg-primary/5 px-3 py-2.5 text-left transition-colors hover:bg-primary/10 focus-visible:ring-2 focus-visible:ring-ring"
      onClick={() =>
        open
          ? hide(PANEL_ID)
          : show({ id: PANEL_ID, ...planPanelConfig(plan, onSave) })
      }
      type="button"
    >
      <CheckListIcon aria-hidden className="size-4 shrink-0 text-primary" />
      <span className="font-medium text-[13px] text-foreground">Plan</span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
        {[
          steps > 0 ? `${steps} ${steps === 1 ? "step" : "steps"}` : null,
          open ? "editing" : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </span>
    </button>
  );
}
