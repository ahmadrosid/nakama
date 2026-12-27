import { Spinner } from "@nakama/ui/spinner";
import { useQuery } from "@tanstack/react-query";
import { ArrowUp02Icon } from "hugeicons-react";
import {
  type Dispatch,
  type KeyboardEvent,
  type ReactNode,
  type SetStateAction,
  useRef,
  useState,
} from "react";
import { PastedImages } from "@/components/CodeModeNewSessionImages";
import {
  addPastedImages,
  type CommandSource,
  type PastedImage,
  pastedImageFiles,
} from "@/components/CodeModeNewSessionModel";
import { ChatSkillPicker } from "@/components/chat/chat-skill-picker";
import {
  type ComposerSuggestion,
  filterReservedSlashCommands,
  findActiveSkillSlashRange,
  PLAN_SLASH_COMMAND,
  replaceSlashRangeWithReservedCommand,
} from "@/lib/chat-composer-skills";
import { client, formatError } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";

/** The slash at the start of the task, where the agent reads a command. */
function findLeadingSlashRange(value: string, cursor: number) {
  const range = findActiveSkillSlashRange(value, cursor);

  return range && !value.slice(0, range.start).trim() ? range : null;
}

/** The commands that match the typed name. */
function commandSuggestions(
  query: string,
  commands: NonNullable<Parameters<typeof filterReservedSlashCommands>[1]>,
  canPlan: boolean
): ComposerSuggestion[] {
  return filterReservedSlashCommands(
    query,
    canPlan ? [PLAN_SLASH_COMMAND, ...commands] : commands
  ).map((command) => ({ command, kind: "command" }));
}

/** `/plan` or the coding agent's slash commands, for a task that starts with `/`. */
function useCommandPicker(
  source: CommandSource | null,
  canPlan: boolean,
  value: string,
  onChange: (value: string) => void
) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [cursor, setCursor] = useState(0);
  const [closed, setClosed] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const offered = Boolean(source) || canPlan;

  const slash =
    offered && !closed ? findLeadingSlashRange(value, cursor) : null;

  // The read starts the agent, so it waits for the first slash.
  const { data, error } = useQuery({
    enabled: Boolean(slash && source),
    queryFn: () =>
      source
        ? client.readCodeAgentCommands(source.agent, source.projectPath)
        : { commands: [] },
    queryKey: queryKeys.codeAgentCommands(
      source?.agent ?? "",
      source?.projectPath ?? null
    ),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });

  const loading = Boolean(source) && !data;

  const suggestions = slash
    ? commandSuggestions(slash.query, data?.commands ?? [], canPlan)
    : [];

  const select = (suggestion: ComposerSuggestion | undefined) => {
    if (!(slash && suggestion?.kind === "command")) {
      return;
    }

    const next = replaceSlashRangeWithReservedCommand(
      value,
      slash,
      suggestion.command
    );

    onChange(next.value);
    setCursor(next.cursorIndex);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(
        next.cursorIndex,
        next.cursorIndex
      );
    });
  };

  /** True when the open list used the key. */
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!slash || event.nativeEvent.isComposing) {
      return false;
    }

    if (event.key === "Escape") {
      setClosed(true);
    } else if (suggestions.length === 0) {
      return false;
    } else if (event.key === "ArrowDown") {
      setActiveIndex((activeIndex + 1) % suggestions.length);
    } else if (event.key === "ArrowUp") {
      setActiveIndex(
        (activeIndex - 1 + suggestions.length) % suggestions.length
      );
    } else if (
      (event.key === "Enter" || event.key === "Tab") &&
      !event.shiftKey
    ) {
      select(suggestions[activeIndex]);
    } else {
      return false;
    }

    event.preventDefault();

    return true;
  };

  return {
    onKey,
    onType: (cursorIndex: number) => {
      setActiveIndex(0);
      setClosed(false);
      setCursor(cursorIndex);
    },
    picker:
      slash && (suggestions.length > 0 || loading) ? (
        <ChatSkillPicker
          activeIndex={activeIndex}
          emptyMessage={error ? formatError(error) : "Loading commands…"}
          // The box is in the middle of the page: half of it, less the page
          // header, the menu's footer and the box itself.
          listClassName="max-h-[min(22rem,calc(50dvh-11.5rem))]"
          onSelect={select}
          suggestions={suggestions}
        />
      ) : null,
    textareaRef,
  };
}

/** The box a task is typed in. Enter starts the session. */
export function TaskBox({
  attachments,
  canPlan,
  canStart,
  children,
  commands,
  onChange,
  onSubmit,
  pending = false,
  placeholder,
  value,
}: {
  /** Where pasted images go. Absent on a box that sends no files. */
  attachments?: {
    files: PastedImage[];
    onChange: Dispatch<SetStateAction<PastedImage[]>>;
  };
  /** Offers `/plan`. False on a coding agent, which has no plan mode here. */
  canPlan: boolean;
  canStart: boolean;
  /** The controls at the left of the send button. */
  children: ReactNode;
  /** Whose slash commands to offer. Null offers none. */
  commands: CommandSource | null;
  onChange: (value: string) => void;
  onSubmit: () => void;
  /** The session is starting. */
  pending?: boolean;
  placeholder: string;
  value: string;
}) {
  const picker = useCommandPicker(commands, canPlan, value, onChange);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);

  const removeImage = (id: string) => {
    attachments?.onChange((current) =>
      current.filter((file) => file.id !== id)
    );
  };

  return (
    <div className="relative flex w-full flex-col gap-2 rounded-[14px] border border-border bg-card px-3 pt-2.5 pb-2 shadow-xs">
      {picker.picker}
      {attachments ? (
        <PastedImages files={attachments.files} onRemove={removeImage} />
      ) : null}
      {attachmentError ? (
        <p className="text-destructive text-sm" role="alert">
          {attachmentError}
        </p>
      ) : null}
      <textarea
        aria-label="Task"
        className="field-sizing-content max-h-60 min-h-10 w-full resize-none bg-transparent text-foreground text-sm leading-normal outline-none placeholder:text-muted-foreground"
        onChange={(event) => {
          picker.onType(event.target.selectionStart);
          onChange(event.target.value);
        }}
        onKeyDown={(event) => {
          if (picker.onKey(event)) {
            return;
          }

          if (
            event.key === "Backspace" &&
            value === "" &&
            attachments &&
            attachments.files.length > 0
          ) {
            event.preventDefault();
            removeImage(attachments.files.at(-1)?.id ?? "");

            return;
          }

          if (
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            onSubmit();
          }
        }}
        onPaste={(event) => {
          if (!attachments) {
            return;
          }

          const images = pastedImageFiles(event);

          if (images.length === 0) {
            return;
          }

          event.preventDefault();
          void addPastedImages({
            files: attachments.files,
            images,
            onChange: attachments.onChange,
            onError: setAttachmentError,
          });
        }}
        placeholder={placeholder}
        ref={picker.textareaRef}
        value={value}
      />
      <div className="flex items-center gap-1.5">
        {children}
        <button
          aria-label="Start session"
          className="ml-auto flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground disabled:opacity-50"
          disabled={!canStart}
          onClick={onSubmit}
          title="Start session"
          type="button"
        >
          {pending ? (
            <Spinner className="size-3.5" />
          ) : (
            <ArrowUp02Icon aria-hidden className="size-3.5" />
          )}
        </button>
      </div>
    </div>
  );
}
