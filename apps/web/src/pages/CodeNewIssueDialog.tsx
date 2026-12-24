import { Button } from "@nakama/ui/button";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@nakama/ui/command";
import {
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@nakama/ui/dialog";
import { Input } from "@nakama/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@nakama/ui/popover";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Cancel01Icon, PlusSignIcon } from "hugeicons-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { client, formatError } from "@/lib/client";
import { PAGE_PATHS } from "@/lib/navigation";
import { queryKeys } from "@/lib/query-keys";
import { Avatar, KeyTip } from "@/pages/CodeGithubParts";
import { MarkdownEditor } from "@/pages/CodeMarkdownEditor";
import {
  onFormKeys,
  sendKeys,
  sendShortcut,
} from "@/pages/code-pull-request.shared";

const TITLE_MAX_LENGTH = 256;

const BODY_MAX_LENGTH = 65_536;

export function NewIssueDialog({
  canTriage,
  onClose,
  path,
  repository,
}: {
  canTriage: boolean;
  onClose: () => void;
  path: string;
  repository: string;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [labels, setLabels] = useState<string[]>([]);
  const [assignees, setAssignees] = useState<string[]>([]);
  const [discarding, setDiscarding] = useState(false);

  const options = useQuery({
    enabled: canTriage,
    queryFn: ({ signal }) => client.getCodePullRequestOptions(path, signal),
    queryKey: queryKeys.codePullRequestOptions(path),
    staleTime: (query) =>
      query.state.data?.status === "ready" ? 5 * 60_000 : 0,
  });

  const picked = options.data?.status === "ready" ? options.data : null;

  const create = useMutation({
    mutationFn: () =>
      client.createCodeIssue({
        assignees,
        body,
        labels,
        path,
        repository,
        title: title.trim(),
      }),
    onSuccess: (issue) => {
      void queryClient.invalidateQueries({ queryKey: ["codeIssues"] });
      navigate(`${PAGE_PATHS.issues}/${issue.number}`);
    },
  });

  const busy = create.isPending || create.isSuccess;

  const filled = Boolean(
    title.trim() || body.trim() || labels.length > 0 || assignees.length > 0
  );

  const close = () => {
    if (busy) {
      return;
    }

    if (filled) {
      setDiscarding(true);
    } else {
      onClose();
    }
  };

  const disabled = busy || !title.trim();

  return (
    <>
      <Dialog onOpenChange={(next) => !(next || busy) && close()} open>
        <DialogContent
          className="top-[10dvh] max-h-[calc(90dvh-1rem)] translate-y-0 sm:max-w-xl"
          showCloseButton={!busy}
        >
          <form
            className="grid gap-4"
            onKeyDown={onFormKeys()}
            onSubmit={(event) => {
              event.preventDefault();

              if (!disabled) {
                create.mutate();
              }
            }}
          >
            <DialogHeader>
              <DialogTitle>New issue</DialogTitle>
            </DialogHeader>
            <label className="grid gap-1.5 font-medium text-sm">
              Title
              <Input
                autoFocus
                disabled={busy}
                maxLength={TITLE_MAX_LENGTH}
                onChange={(event) => setTitle(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                  }
                }}
                value={title}
              />
            </label>
            <div className="grid gap-1.5">
              <p className="font-medium text-sm">Description</p>
              <MarkdownEditor
                className="max-h-[40dvh] min-h-32"
                disabled={busy}
                label="Description"
                maxLength={BODY_MAX_LENGTH}
                onChange={setBody}
                value={body}
              />
            </div>
            {picked ? (
              <div className="grid items-start gap-4 sm:grid-cols-2">
                <TokenPicker
                  disabled={busy}
                  kind="label"
                  onChange={setLabels}
                  options={picked.labels.map(({ color, name }) => ({
                    color,
                    name,
                  }))}
                  selected={labels}
                />
                <TokenPicker
                  disabled={busy}
                  kind="assignee"
                  onChange={setAssignees}
                  options={picked.people.map((name) => ({
                    color: null,
                    name,
                  }))}
                  selected={assignees}
                />
              </div>
            ) : null}
            {create.isError ? (
              <p className="text-destructive" role="alert">
                {formatError(create.error)}
              </p>
            ) : null}
            <DialogFooter>
              <KeyTip keys={["Esc"]}>
                <Button
                  aria-keyshortcuts="Escape"
                  disabled={busy}
                  onClick={close}
                  type="button"
                  variant="outline"
                >
                  Cancel
                </Button>
              </KeyTip>
              <KeyTip keys={sendKeys()}>
                <Button
                  aria-keyshortcuts={sendShortcut()}
                  disabled={disabled}
                  type="submit"
                >
                  Create issue
                </Button>
              </KeyTip>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {discarding ? (
        <ConfirmDialog
          confirmLabel="Discard"
          description="The title, description, labels and assignees are lost."
          onClose={() => setDiscarding(false)}
          onConfirm={async () => {
            onClose();
          }}
          title="Discard this issue?"
        />
      ) : null}
    </>
  );
}

function TokenPicker({
  disabled,
  kind,
  onChange,
  options,
  selected,
}: {
  disabled: boolean;
  kind: "assignee" | "label";
  onChange: (selected: string[]) => void;
  options: { color: string | null; name: string }[];
  selected: string[];
}) {
  const chosen = new Set(selected);

  const chosenOptions = options.filter(({ name }) => chosen.has(name));

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-center gap-1.5">
        <p className="font-medium text-sm">
          {kind === "label" ? "Labels" : "Assignees"}
        </p>
        <Popover>
          <PopoverTrigger
            render={
              <Button
                aria-label={kind === "label" ? "Add label" : "Add assignee"}
                disabled={disabled}
                size="icon-xs"
                type="button"
                variant="outline"
              >
                <PlusSignIcon aria-hidden />
              </Button>
            }
          />
          <PopoverContent align="start" className="w-64 min-w-64">
            <Command>
              <CommandInput
                aria-label={kind === "label" ? "Add label" : "Add assignee"}
                placeholder="Search"
              />
              <CommandList className="mt-2 px-1">
                <CommandEmpty>Nothing found</CommandEmpty>
                {options.map(({ color, name }) => (
                  <CommandItem
                    data-checked={chosen.has(name)}
                    disabled={disabled}
                    key={name}
                    onSelect={() =>
                      onChange(
                        chosen.has(name)
                          ? selected.filter((item) => item !== name)
                          : [...selected, name]
                      )
                    }
                    value={name}
                  >
                    {color === null ? (
                      <Avatar className="size-5" name={name} />
                    ) : (
                      <span
                        aria-hidden
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: `#${color}` }}
                      />
                    )}
                    <span className="truncate">{name}</span>
                    {chosen.has(name) ? (
                      <span className="sr-only">Selected</span>
                    ) : null}
                  </CommandItem>
                ))}
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {chosenOptions.map(({ color, name }) => (
          <span
            className="inline-flex max-w-full items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs"
            key={name}
          >
            {color === null ? (
              <Avatar className="size-4 text-[9px]" name={name} />
            ) : (
              <span
                aria-hidden
                className="size-2 shrink-0 rounded-full"
                style={{ backgroundColor: `#${color}` }}
              />
            )}
            <span className="truncate" title={name}>
              {name}
            </span>
            <button
              aria-label={`Remove ${name}`}
              className="shrink-0 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
              disabled={disabled}
              onClick={() => onChange(selected.filter((item) => item !== name))}
              type="button"
            >
              <Cancel01Icon aria-hidden className="size-3" />
            </button>
          </span>
        ))}
      </div>
    </div>
  );
}
