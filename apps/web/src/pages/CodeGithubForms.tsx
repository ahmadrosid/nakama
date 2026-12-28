import { Button } from "@nakama/ui/button";
import { Textarea } from "@nakama/ui/textarea";
import { useMutation } from "@tanstack/react-query";
import { PencilEdit02Icon } from "hugeicons-react";
import { useState } from "react";
import { formatError } from "@/lib/client";
import { KeyTip } from "@/pages/CodeGithubParts";
import { MarkdownEditor } from "@/pages/CodeMarkdownEditor";
import {
  BODY_MAX_LENGTH,
  onFormKeys,
  preventTitleSubmit,
  sendKeys,
  sendShortcut,
  TITLE_MAX_LENGTH,
} from "@/pages/code-pull-request.shared";

export function Title({ children }: { children: string }) {
  return (
    <h1 className="min-w-0 flex-1 break-words font-semibold text-foreground text-xl tracking-tight">
      {children}
    </h1>
  );
}

export function EditableTitle({
  canEdit,
  onSave,
  title,
}: {
  canEdit: boolean;
  onSave: (title: string) => Promise<void>;
  title: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);

  // oxlint-disable-next-line react-doctor/query-mutation-missing-invalidation -- onSave() reloads the page after every write.
  const save = useMutation({
    mutationFn: onSave,
    onSuccess: () => setDraft(null),
  });

  if (draft === null) {
    return (
      <div className="flex items-start gap-3">
        <Title>{title}</Title>
        {canEdit ? (
          <Button
            aria-label="Edit title"
            className="shrink-0"
            onClick={() => {
              save.reset();
              setDraft(title);
            }}
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <PencilEdit02Icon aria-hidden />
          </Button>
        ) : null}
      </div>
    );
  }

  const text = draft.trim();
  const disabled = save.isPending || !text || text === title;

  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();

        if (!disabled) {
          save.mutate(text);
        }
      }}
    >
      <div className="flex items-start gap-1.5">
        <Textarea
          aria-label="Title"
          autoFocus
          className="-my-px -ml-[9px] min-h-7 min-w-0 flex-1 resize-none px-2 py-0 font-semibold text-xl tracking-tight md:text-xl"
          disabled={save.isPending}
          maxLength={TITLE_MAX_LENGTH}
          onChange={(event) =>
            setDraft(event.target.value.replaceAll("\n", " "))
          }
          onFocus={({ currentTarget }) => {
            currentTarget.setSelectionRange(
              currentTarget.value.length,
              currentTarget.value.length
            );
          }}
          onKeyDown={(event) => {
            preventTitleSubmit(event);
            onFormKeys(save.isPending ? undefined : () => setDraft(null))(
              event
            );
          }}
          rows={1}
          value={draft}
        />
        <KeyTip keys={["Esc"]}>
          <Button
            aria-keyshortcuts="Escape"
            disabled={save.isPending}
            onClick={() => setDraft(null)}
            size="sm"
            type="button"
            variant="ghost"
          >
            Cancel
          </Button>
        </KeyTip>
        <KeyTip keys={sendKeys()}>
          <Button
            aria-keyshortcuts={sendShortcut()}
            disabled={disabled}
            size="sm"
            type="submit"
          >
            Save
          </Button>
        </KeyTip>
      </div>
      {save.isError ? (
        <p className="text-destructive text-sm" role="alert">
          {formatError(save.error)}
        </p>
      ) : null}
    </form>
  );
}

export function CommentBox({
  draft,
  onDraftChange,
  onSend,
}: {
  draft: string;
  onDraftChange: (draft: string) => void;
  onSend: (body: string) => Promise<void>;
}) {
  // oxlint-disable-next-line react-doctor/query-mutation-missing-invalidation -- onSend() reloads the page after every write.
  const send = useMutation({
    mutationFn: () => onSend(draft),
    onSuccess: () => onDraftChange(""),
  });

  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();

        if (draft.trim() && !send.isPending) {
          send.mutate();
        }
      }}
    >
      <MarkdownEditor
        className="min-h-24"
        disabled={send.isPending}
        label="Add a comment"
        maxLength={BODY_MAX_LENGTH}
        onChange={onDraftChange}
        onKeyDown={onFormKeys()}
        placeholder="Add a comment"
        value={draft}
      />
      {send.isError ? (
        <p className="text-destructive text-sm" role="alert">
          {formatError(send.error)}
        </p>
      ) : null}
      <div className="flex justify-end">
        <KeyTip keys={sendKeys()}>
          <Button
            aria-keyshortcuts={sendShortcut()}
            disabled={!draft.trim() || send.isPending}
            size="sm"
            type="submit"
          >
            Comment
          </Button>
        </KeyTip>
      </div>
    </form>
  );
}
