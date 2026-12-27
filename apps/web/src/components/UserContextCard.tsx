import { NakamaApiError } from "@nakama/core/api-error";
import { Button } from "@nakama/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@nakama/ui/dialog";
import { Spinner } from "@nakama/ui/spinner";
import { useState } from "react";
import { UserContextForm } from "@/components/UserContextForm";
import { useAuth } from "@/context/use-auth";
import {
  useUserContextQuery,
  useWriteUserContextMutation,
} from "@/hooks/use-resource-mutations";
import {
  clearUserContextDraft,
  useUserContextEditor,
} from "@/hooks/use-user-context-editor";
import { formatError } from "@/lib/client";

function formatUserContextError(error: Error): string {
  if (error instanceof NakamaApiError && error.status === 404) {
    return "This feature needs a newer Nakama server. Restart the server and try again.";
  }

  return formatError(error);
}

interface UserContextEditorDialogProps {
  onOpenChange: (open: boolean) => void;
  /** Runs after USER.md is written, before the dialog closes. */
  onSaved?: () => void;
  open: boolean;
}

/** Controlled USER.md editor dialog, used from the account menu and settings row. */
export function UserContextEditorDialog({
  open,
  onOpenChange,
  onSaved,
}: UserContextEditorDialogProps) {
  const { activeOrg } = useAuth();

  return open ? (
    <UserContextDialogSession
      key={activeOrg?.id}
      onOpenChange={onOpenChange}
      onSaved={onSaved}
      open
    />
  ) : null;
}

function UserContextDialogSession({
  open,
  onOpenChange,
  onSaved,
}: UserContextEditorDialogProps) {
  const { activeOrg, user } = useAuth();
  const orgId = activeOrg?.id ?? null;

  const {
    data: status,
    isLoading,
    error: loadError,
    refetch,
  } = useUserContextQuery({
    includeContent: true,
    orgId,
  });

  const writeMutation = useWriteUserContextMutation();

  const { content, savedContent, setContent, setSavedContent } =
    useUserContextEditor({
      defaultName: user?.name,
      orgId,
      status,
    });

  const [hint, setHint] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const busy = writeMutation.isPending;
  const isDirty = content !== savedContent;

  function handleOpenChange(nextOpen: boolean) {
    if (!nextOpen) {
      setContent(savedContent);
      setFormError(null);
      setHint(null);
    }

    onOpenChange(nextOpen);
  }

  async function handleSave() {
    setFormError(null);
    setHint(null);

    try {
      await writeMutation.mutateAsync(content);
      setSavedContent(content);
      clearUserContextDraft(orgId);
      setHint("Saved. Start a new chat to apply.");
      onSaved?.();
      onOpenChange(false);
      await refetch();
    } catch (error) {
      setFormError(
        formatUserContextError(
          error instanceof Error ? error : new Error(formatError(error))
        )
      );
    }
  }

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogContent className="flex max-h-[min(90dvh,44rem)] w-[calc(100%-1.5rem)] flex-col sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>About you</DialogTitle>
        </DialogHeader>

        {isLoading ? (
          <div className="flex min-h-[min(50dvh,20rem)] items-center justify-center">
            <Spinner />
          </div>
        ) : (
          <div className="no-scrollbar -mx-1 min-h-0 flex-1 overflow-y-auto px-1">
            <UserContextForm
              disabled={busy}
              idPrefix="user-context-dialog"
              onChange={(next) => {
                setContent(next);
                setHint(null);

                if (formError) {
                  setFormError(null);
                }
              }}
              value={content}
            />
          </div>
        )}

        {formError ? (
          <p className="text-destructive text-sm" role="alert">
            {formError}
          </p>
        ) : hint ? (
          <p
            className="text-emerald-700 text-sm dark:text-emerald-200"
            role="status"
          >
            {hint}
          </p>
        ) : loadError ? (
          <p className="text-destructive text-sm" role="alert">
            {formatError(loadError)}
          </p>
        ) : null}

        <DialogFooter>
          <Button
            disabled={busy}
            onClick={() => handleOpenChange(false)}
            type="button"
            variant="outline"
          >
            Cancel
          </Button>
          <Button
            disabled={busy || !isDirty || !!loadError}
            onClick={() => void handleSave()}
            type="button"
          >
            {writeMutation.isPending ? (
              <>
                <Spinner className="mr-2" />
                Saving…
              </>
            ) : (
              "Save"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function UserContextStatusCopy({
  isActive,
  loadError,
}: {
  isActive: boolean;
  loadError: unknown;
}) {
  if (loadError) {
    return (
      <p className="text-destructive text-xs" role="alert">
        {formatError(loadError)}
      </p>
    );
  }

  return (
    <p className="text-muted-foreground text-xs">
      {isActive ? "Set for this org" : "Not set up"}
    </p>
  );
}

/** USER.md row for settings and the setup wizard. Render inside a parent card. */
export function UserContextSettings() {
  const { activeOrg } = useAuth();

  const {
    data: status,
    isLoading,
    error: loadError,
  } = useUserContextQuery({
    includeContent: true,
    orgId: activeOrg?.id ?? null,
  });

  const [editorOpen, setEditorOpen] = useState(false);
  const isActive = status?.active === true;

  return (
    <>
      <div className="flex min-h-14 flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="min-w-0 space-y-0.5">
          <p className="text-foreground text-sm">Personalisation</p>
          {isLoading ? null : (
            <UserContextStatusCopy isActive={isActive} loadError={loadError} />
          )}
        </div>

        {isLoading ? <Spinner /> : null}

        {isLoading || loadError ? null : (
          <Button
            onClick={() => setEditorOpen(true)}
            type="button"
            variant="outline"
          >
            {isActive ? "Edit" : "Set up"}
          </Button>
        )}
      </div>

      <UserContextEditorDialog onOpenChange={setEditorOpen} open={editorOpen} />
    </>
  );
}
