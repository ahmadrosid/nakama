import type { CodeSavedRepliesResponse } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@nakama/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@nakama/ui/popover";
import { cn } from "@nakama/ui/utils";
import { useQuery } from "@tanstack/react-query";
import { ArrowTurnBackwardIcon } from "hugeicons-react";
import { type RefObject, useMemo } from "react";
import { client, formatError } from "@/lib/client";
import { replaceText } from "@/lib/markdown-edits";
import { queryKeys } from "@/lib/query-keys";
import { KeyTip } from "@/pages/CodeGithubParts";
import {
  SUGGEST_STALE_MS,
  type Suggestion,
} from "@/pages/code-markdown-suggestions";

const SAVED_REPLIES_COMMAND = "gh auth refresh -s read:user";

function caretRect(input: HTMLTextAreaElement, index: number) {
  const box = input.getBoundingClientRect();
  const style = getComputedStyle(input);
  const mirror = document.createElement("div");
  const mark = document.createElement("span");

  for (const name of [
    "font",
    "letter-spacing",
    "line-height",
    "padding",
    "tab-size",
    "text-indent",
    "word-spacing",
  ]) {
    mirror.style.setProperty(name, style.getPropertyValue(name));
  }

  Object.assign(mirror.style, {
    boxSizing: "border-box",
    left: "0",
    overflowWrap: "break-word",
    position: "fixed",
    top: "0",
    visibility: "hidden",
    whiteSpace: "pre-wrap",
    width: `${input.clientWidth}px`,
  });

  mark.textContent = input.value.slice(index, index + 1) || ".";
  mirror.append(input.value.slice(0, index), mark);
  document.body.append(mirror);

  const { offsetHeight, offsetLeft, offsetTop } = mark;

  mirror.remove();

  return new DOMRect(
    box.left + input.clientLeft + offsetLeft,
    Math.min(
      Math.max(box.top + offsetTop - input.scrollTop, box.top),
      box.bottom - offsetHeight
    ),
    0,
    offsetHeight
  );
}

function scrollToActive(option: HTMLButtonElement | null) {
  option?.scrollIntoView({ block: "nearest" });
}

export function SuggestionList({
  active,
  id,
  input,
  items,
  message,
  onActive,
  onPick,
  start,
}: {
  active: number;
  id: string;
  input: HTMLTextAreaElement;
  items: Suggestion[];
  message: string | null;
  onActive: (index: number) => void;
  onPick: (item: Suggestion) => void;
  start: number;
}) {
  const anchor = useMemo(
    () => ({
      contextElement: input,
      getBoundingClientRect: () => caretRect(input, start),
    }),
    [input, start]
  );

  return (
    <Popover open>
      <PopoverContent
        anchor={anchor}
        className="max-h-72 w-80 min-w-0 max-w-[calc(100vw-2rem)] overflow-y-auto p-1"
        finalFocus={false}
        id={id}
        initialFocus={false}
        onMouseDown={(event) => event.preventDefault()}
        role={items.length > 0 ? "listbox" : "status"}
      >
        {items.length > 0
          ? items.map((item, index) => (
              <button
                aria-selected={index === active}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm",
                  index === active && "bg-muted"
                )}
                id={`${id}-${index}`}
                key={item.key}
                onClick={() => onPick(item)}
                onMouseMove={() => onActive(index)}
                ref={index === active ? scrollToActive : undefined}
                role="option"
                tabIndex={-1}
                type="button"
              >
                {item.icon}
                <span className="min-w-0 truncate">{item.label}</span>
                {item.detail ? (
                  <span className="ml-auto max-w-1/2 shrink-0 truncate text-muted-foreground tabular-nums">
                    {item.detail}
                  </span>
                ) : null}
              </button>
            ))
          : message && (
              <p className="px-2 py-1.5 text-muted-foreground text-sm">
                {message}
              </p>
            )}
      </PopoverContent>
    </Popover>
  );
}

function SavedReplyList({
  onPick,
  replies,
}: {
  onPick: (body: string) => void;
  replies: CodeSavedRepliesResponse["replies"];
}) {
  return (
    <Command>
      <CommandInput aria-label="Saved replies" autoFocus placeholder="Search" />
      <CommandList className="mt-2 px-1">
        <CommandEmpty>Nothing found</CommandEmpty>
        {replies.map(({ body, id, title }) => (
          <CommandItem
            key={id}
            keywords={[title, body]}
            onSelect={() => onPick(body)}
            value={id}
          >
            <span className="min-w-0">
              <span className="block truncate">{title}</span>
              <span className="block truncate text-muted-foreground text-xs">
                {body}
              </span>
            </span>
          </CommandItem>
        ))}
      </CommandList>
    </Command>
  );
}

function SavedRepliesHelp({
  error,
  missingScope,
  onRetry,
}: {
  error: Error | null;
  missingScope: boolean;
  onRetry: () => void;
}) {
  const help = missingScope
    ? "GitHub CLI needs permission to read your saved replies. Run:"
    : "Sign in to GitHub CLI. Run:";

  return (
    <>
      <p role="alert">{error ? formatError(error) : help}</p>
      {error ? null : (
        <code className="block select-all rounded-md bg-muted px-2 py-1.5 font-mono text-xs">
          {missingScope ? SAVED_REPLIES_COMMAND : "gh auth login"}
        </code>
      )}
      <Button onClick={onRetry} size="xs" type="button" variant="outline">
        Try again
      </Button>
    </>
  );
}

export function SavedReplies({
  input,
  open,
  setOpen,
}: {
  input: RefObject<HTMLTextAreaElement | null>;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const saved = useQuery({
    enabled: open,
    queryFn: ({ signal }) => client.listCodeSavedReplies(signal),
    queryKey: queryKeys.codeSavedReplies,
    staleTime: (query) =>
      query.state.data?.status === "ready" ? SUGGEST_STALE_MS : 0,
  });

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <KeyTip keys={["Saved replies"]}>
        <PopoverTrigger
          render={
            <Button
              aria-label="Saved replies"
              className="text-muted-foreground"
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <ArrowTurnBackwardIcon aria-hidden />
            </Button>
          }
        />
      </KeyTip>
      <PopoverContent
        align="end"
        className="w-80 min-w-0 max-w-[calc(100vw-2rem)]"
        finalFocus={input}
      >
        {saved.data?.status === "ready" ? (
          <SavedReplyList
            onPick={(body) => {
              setOpen(false);

              if (input.current) {
                const { selectionEnd, selectionStart } = input.current;

                replaceText(input.current, selectionStart, selectionEnd, body);
              }
            }}
            replies={saved.data.replies}
          />
        ) : (
          <div className="space-y-2 p-3 text-sm">
            {saved.isFetching ? (
              <p role="status">Loading</p>
            ) : (
              <SavedRepliesHelp
                error={saved.error}
                missingScope={saved.data?.status === "missing-scope"}
                onRetry={() => void saved.refetch()}
              />
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
