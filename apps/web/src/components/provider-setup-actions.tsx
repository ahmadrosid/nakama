import { Button } from "@nakama/ui/button";
import { DialogFooter } from "@nakama/ui/dialog";
import { Spinner } from "@nakama/ui/spinner";
import { DiscardChangesConfirm } from "@/components/settings/provider-instance-dialogs";

export interface DiscardPrompt {
  onDiscard: () => void;
  onKeep: () => void;
}

// Submit stays on: a press with something missing says what, in place.
export function ProviderSetupActions({
  busy,
  discardPrompt,
  onCancel,
  primary,
  submitLabel,
  summary,
}: {
  busy: boolean;
  discardPrompt: DiscardPrompt | null;
  onCancel?: () => void;
  /** False while another step (a sign-in) must come first: no submit yet. */
  primary: boolean;
  submitLabel: string;
  /** Text at the footer's start, such as "5 of 14 models on". */
  summary?: string | null;
}) {
  const submit = primary ? (
    <Button disabled={busy} type="submit">
      {busy ? (
        <>
          <Spinner className="mr-2" />
          Saving…
        </>
      ) : (
        submitLabel
      )}
    </Button>
  ) : null;

  if (!onCancel) {
    return <div className="flex flex-wrap gap-2 pt-1">{submit}</div>;
  }

  if (discardPrompt) {
    return (
      <DialogFooter className="sticky -bottom-4 z-10 bg-muted">
        <DiscardChangesConfirm
          onDiscard={discardPrompt.onDiscard}
          onKeep={discardPrompt.onKeep}
        />
      </DialogFooter>
    );
  }

  return (
    <DialogFooter className="sticky -bottom-4 z-10 bg-muted">
      {summary ? (
        <p className="mr-auto self-center text-[13px] text-muted-foreground">
          {summary}
        </p>
      ) : null}
      <Button
        disabled={busy}
        onClick={onCancel}
        type="button"
        variant="outline"
      >
        Cancel
      </Button>
      {submit}
    </DialogFooter>
  );
}
