import { Button } from "@nakama/ui/button";
import { Textarea } from "@nakama/ui/textarea";
import { cn } from "@nakama/ui/utils";
import {
  AtIcon,
  CheckListIcon,
  HashtagIcon,
  HeadingIcon,
  LeftToRightListBulletIcon,
  LeftToRightListNumberIcon,
  Link01Icon,
  QuoteDownIcon,
  SourceCodeIcon,
  TextBoldIcon,
  TextItalicIcon,
} from "hugeicons-react";
import {
  type ComponentProps,
  type ComponentType,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useId,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { isMacPlatform, isPrimaryKey } from "@/lib/code-mode";
import {
  continueList,
  type Edit,
  indentLines,
  pasteText,
  prefixLines,
  replaceText,
  toggleList,
  wordStart,
  wrap,
} from "@/lib/markdown-edits";
import { KeyTip } from "@/pages/CodeGithubParts";
import { Markdown } from "@/pages/CodeMarkdown";
import { SavedReplies, SuggestionList } from "@/pages/CodeMarkdownMenus";
import {
  findTrigger,
  type Mark,
  type Suggestion,
  useCodeSuggestions,
} from "@/pages/code-markdown-suggestions";
import { PreviewContext, sendKeys } from "@/pages/code-pull-request.shared";

interface Shortcut {
  code: string;
  key: string;
  shift?: boolean;
}

const EDITS: {
  edit: Edit;
  icon: ComponentType<{ "aria-hidden"?: boolean }>;
  label: string;
  shortcut?: Shortcut;
}[][] = [
  [
    { edit: wrap({ prefix: "### " }), icon: HeadingIcon, label: "Heading" },
    {
      edit: wrap({ prefix: "**", suffix: "**", trim: true }),
      icon: TextBoldIcon,
      label: "Bold",
      shortcut: { code: "KeyB", key: "B" },
    },
    {
      edit: wrap({ prefix: "_", suffix: "_", trim: true }),
      icon: TextItalicIcon,
      label: "Italic",
      shortcut: { code: "KeyI", key: "I" },
    },
    {
      edit: prefixLines("> "),
      icon: QuoteDownIcon,
      label: "Quote",
      shortcut: { code: "Period", key: ".", shift: true },
    },
    {
      edit: wrap({ fence: true, prefix: "`", suffix: "`" }),
      icon: SourceCodeIcon,
      label: "Code",
      shortcut: { code: "KeyE", key: "E" },
    },
    {
      edit: wrap({ link: true, prefix: "[", suffix: "](url)" }),
      icon: Link01Icon,
      label: "Link",
      shortcut: { code: "KeyK", key: "K" },
    },
  ],
  [
    {
      edit: toggleList(false),
      icon: LeftToRightListBulletIcon,
      label: "Bulleted list",
      shortcut: { code: "Digit8", key: "8" },
    },
    {
      edit: toggleList(true),
      icon: LeftToRightListNumberIcon,
      label: "Numbered list",
      shortcut: { code: "Digit7", key: "7", shift: true },
    },
    {
      edit: prefixLines("- [ ] "),
      icon: CheckListIcon,
      label: "Task list",
      shortcut: { code: "KeyL", key: "L", shift: true },
    },
  ],
];

const PREVIEW_SHORTCUT: Shortcut = { code: "KeyP", key: "P", shift: true };

function isShortcut(
  event: KeyboardEvent,
  { code, key, shift = false }: Shortcut
) {
  return (
    isPrimaryKey(event.nativeEvent) &&
    !event.altKey &&
    event.shiftKey === shift &&
    (event.key.toUpperCase() === key ||
      (!/^Key/.test(code) && event.code === code))
  );
}

function shortcutKeys({ key, shift }: Shortcut) {
  const [primary] = sendKeys();

  return shift
    ? [primary, isMacPlatform() ? "⇧" : "Shift", key]
    : [primary, key];
}

function SlashIcon() {
  return (
    <svg
      aria-hidden
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeWidth={1.5}
      viewBox="0 0 24 24"
    >
      <rect height={18} rx={4} width={18} x={3} y={3} />
      <path d="m9.5 16.5 5-9" />
    </svg>
  );
}

const MARKS = [
  { icon: AtIcon, label: "Mention", mark: "@" },
  { icon: HashtagIcon, label: "Reference", mark: "#" },
  { icon: SlashIcon, label: "Slash commands", mark: "/" },
] satisfies { icon: unknown; label: string; mark: Mark }[];

function insertMark(input: HTMLTextAreaElement, mark: Mark) {
  const { selectionEnd: at, selectionStart, value: text } = input;
  const here = findTrigger(text, at);

  if (here?.mark === mark && here.query === "") {
    input.focus();

    return at;
  }

  if (mark === "/") {
    const previous = text.slice(at - 1, at);
    const line = previous && previous !== "\n" ? "\n" : "";

    replaceText(input, at, at, `${line}${mark}`);

    return input.selectionEnd;
  }

  const start = selectionStart === at ? wordStart(text, at) : selectionStart;
  const added = start > 0 && /\S/.test(text[start - 1]) ? ` ${mark}` : mark;

  replaceText(input, start, start, added);
  input.setSelectionRange(selectionStart + added.length, at + added.length);

  return selectionStart === at ? at + added.length : null;
}

function isPlainKey({
  altKey,
  ctrlKey,
  metaKey,
  nativeEvent,
}: KeyboardEvent<HTMLElement>) {
  return !(nativeEvent.isComposing || metaKey || ctrlKey || altKey);
}

function onTextKey(
  event: KeyboardEvent<HTMLElement>,
  input: HTMLTextAreaElement | null
) {
  if (!input || event.target !== input || !isPlainKey(event)) {
    return false;
  }

  const done =
    event.key === "Tab"
      ? indentLines(input, event.shiftKey)
      : event.key === "Enter" && !event.shiftKey && continueList(input);

  if (done) {
    event.preventDefault();
    event.stopPropagation();
  }

  return done;
}

function EditorTabs({
  id,
  onMove,
  onShow,
  preview,
}: {
  id: string;
  onMove: (preview: boolean) => void;
  onShow: (preview: boolean) => void;
  preview: boolean;
}) {
  return (
    <div className="flex @xl:flex-1" role="tablist">
      {[false, true].map((mode) => (
        <KeyTip
          key={String(mode)}
          keys={[mode ? "Preview" : "Write", ...shortcutKeys(PREVIEW_SHORTCUT)]}
        >
          <button
            aria-controls={`${id}-${mode ? "preview" : "write"}`}
            aria-selected={preview === mode}
            className={cn(
              "h-9 border-r border-b px-4 text-sm outline-none transition-colors focus-visible:underline",
              preview === mode
                ? "border-b-transparent font-medium text-foreground"
                : "bg-muted text-muted-foreground hover:text-foreground"
            )}
            onClick={() => onShow(mode)}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                event.preventDefault();
                onMove(!mode);

                const tab =
                  event.currentTarget[
                    mode ? "previousElementSibling" : "nextElementSibling"
                  ];

                if (tab instanceof HTMLElement) {
                  tab.focus();
                }
              }
            }}
            role="tab"
            tabIndex={preview === mode ? 0 : -1}
            type="button"
          >
            {mode ? "Preview" : "Write"}
          </button>
        </KeyTip>
      ))}
      <div className="flex-1 border-b bg-muted" />
    </div>
  );
}

function EditorToolbar({
  children,
  onEdit,
  onMark,
}: {
  children: ReactNode;
  onEdit: (edit: Edit) => void;
  onMark: (mark: Mark) => void;
}) {
  return (
    <div className="flex items-center border-b px-1.5 py-1 @xl:bg-muted">
      <div className="[clip-path:inset(-4px_-4px_-4px_0)]">
        <div className="-ml-[5px] flex flex-wrap gap-y-1">
          {EDITS.map((group) => (
            <div className={TOOL_GROUP} key={group[0]?.label}>
              {group.map(({ edit, icon, label: name, shortcut }) => (
                <ToolButton
                  icon={icon}
                  key={name}
                  keys={[name, ...(shortcut ? shortcutKeys(shortcut) : [])]}
                  onClick={() => onEdit(edit)}
                />
              ))}
            </div>
          ))}
          <div className={TOOL_GROUP}>
            {MARKS.map(({ icon, label: name, mark }) => (
              <ToolButton
                icon={icon}
                key={name}
                keys={[name, mark]}
                onClick={() => onMark(mark)}
              />
            ))}
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}

function EditorPreview({
  className,
  id,
  ref,
  text,
}: {
  className?: string;
  id: string;
  ref: RefObject<HTMLDivElement | null>;
  text: string;
}) {
  return (
    <div
      aria-label="Preview"
      className={cn(
        "overflow-y-auto px-2.5 py-2 text-sm outline-none",
        className
      )}
      id={id}
      ref={ref}
      role="tabpanel"
      tabIndex={-1}
    >
      {text.trim() ? (
        <PreviewContext value>
          <Markdown>{text}</Markdown>
        </PreviewContext>
      ) : (
        <p className="text-muted-foreground">Nothing to preview</p>
      )}
    </div>
  );
}

function openTrigger(
  value: string,
  caret: number | null,
  dismissed: number | null
) {
  const found = caret === null ? null : findTrigger(value, caret);

  return found?.start === dismissed ? null : found;
}

export function MarkdownEditor({
  className,
  disabled = false,
  label,
  onChange,
  onKeyDown,
  value,
  ...props
}: Omit<
  ComponentProps<"textarea">,
  "aria-label" | "onChange" | "onKeyDown" | "value"
> & {
  label: string;
  onChange: (text: string) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  value: string;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const listId = useId();
  const [preview, setPreview] = useState(false);
  const [caret, setCaret] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [picked, setPicked] = useState(0);
  const [menu, setMenu] = useState<Suggestion[] | null>(null);
  const [repliesOpen, setRepliesOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const plainPaste = useRef(false);

  const trigger = openTrigger(
    value,
    disabled || preview ? null : caret,
    dismissed
  );

  const suggestions = useCodeSuggestions(trigger);
  const items = menu ?? suggestions.items;
  const { message } = suggestions;
  const active = Math.max(0, Math.min(picked, items.length - 1));
  const open = trigger !== null && (items.length > 0 || message !== null);

  function show(next: boolean) {
    flushSync(() => {
      setPreview(next);
      setCaret(null);
      setMenu(null);
    });

    (next ? panel : input).current?.focus();
  }

  function run(edit: Edit) {
    if (input.current) {
      edit(input.current);
    }
  }

  function pick({ after = "", before, next, replies }: Suggestion) {
    if (!(trigger && input.current)) {
      return;
    }

    setPicked(0);

    if (next) {
      setMenu(next);

      return;
    }

    replaceText(input.current, trigger.start, trigger.end, `${before}${after}`);

    const at = trigger.start + before.length;

    input.current.setSelectionRange(at, at);
    setMenu(null);
    setCaret(null);

    if (replies) {
      setRepliesOpen(true);
    }
  }

  function onListKey(event: KeyboardEvent<HTMLElement>) {
    if (
      !(open && trigger) ||
      event.target !== input.current ||
      !isPlainKey(event) ||
      event.shiftKey
    ) {
      return false;
    }

    const item = items[active];

    if (event.key === "Escape") {
      setDismissed(trigger.start);
      setMenu(null);
    } else if (item && (event.key === "Enter" || event.key === "Tab")) {
      pick(item);
    } else if (item && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      const step = event.key === "ArrowDown" ? 1 : -1;

      setPicked((active + step + items.length) % items.length);
    } else {
      return false;
    }

    event.preventDefault();
    event.stopPropagation();

    return true;
  }

  return (
    <fieldset
      aria-label={label}
      className="@container min-w-0 overflow-hidden rounded-lg border border-input transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50"
      disabled={disabled}
      onKeyDown={(event) => {
        plainPaste.current =
          event.shiftKey &&
          isPrimaryKey(event.nativeEvent) &&
          event.code === "KeyV";

        if (
          onListKey(event) ||
          onTextKey(event, input.current) ||
          !(
            event.target instanceof Node &&
            event.currentTarget.contains(event.target)
          )
        ) {
          return;
        }

        const command = isShortcut(event, PREVIEW_SHORTCUT)
          ? () => show(!preview)
          : EDITS.flat()
              .filter(({ shortcut }) => shortcut && isShortcut(event, shortcut))
              .map(
                ({ edit }) =>
                  () =>
                    !preview && run(edit)
              )
              .at(0);

        if (command) {
          event.preventDefault();
          event.stopPropagation();
          command();
        } else {
          onKeyDown?.(event);
        }
      }}
    >
      <div className="flex flex-col @xl:flex-row">
        <EditorTabs
          id={listId}
          onMove={setPreview}
          onShow={show}
          preview={preview}
        />
        {preview ? null : (
          <EditorToolbar
            onEdit={run}
            onMark={(mark) => {
              setDismissed(null);
              setPicked(0);
              setMenu(null);

              if (input.current) {
                setCaret(insertMark(input.current, mark));
              }
            }}
          >
            <SavedReplies
              input={input}
              open={repliesOpen}
              setOpen={setRepliesOpen}
            />
          </EditorToolbar>
        )}
      </div>
      <Textarea
        {...props}
        aria-activedescendant={
          open && items.length > 0 ? `${listId}-${active}` : undefined
        }
        aria-autocomplete="list"
        aria-controls={open ? listId : undefined}
        aria-label={label}
        className={cn(
          "rounded-none border-0 focus-visible:ring-0 dark:bg-transparent",
          className,
          preview && "hidden"
        )}
        disabled={disabled}
        id={`${listId}-write`}
        onBlur={() => {
          setCaret(null);
          setMenu(null);
        }}
        onChange={(event) => {
          const { selectionStart, value: next } = event.target;

          onChange(next);
          setCaret(selectionStart);
          setPicked(0);
          setMenu(null);

          if (findTrigger(next, selectionStart)?.start !== dismissed) {
            setDismissed(null);
          }
        }}
        onPaste={(event) => {
          if (
            !plainPaste.current &&
            pasteText(event.currentTarget, event.clipboardData)
          ) {
            event.preventDefault();
          }

          plainPaste.current = false;
        }}
        onSelect={(event) => {
          const {
            selectionEnd,
            selectionStart,
            value: text,
          } = event.currentTarget;

          if (caret !== null && caret !== selectionEnd) {
            const same =
              selectionStart === selectionEnd &&
              trigger !== null &&
              findTrigger(text, selectionEnd)?.start === trigger.start;

            setCaret(same ? selectionEnd : null);
          }
        }}
        ref={input}
        value={value}
      />
      {open && input.current ? (
        <SuggestionList
          active={active}
          id={listId}
          input={input.current}
          items={items}
          message={message}
          onActive={setPicked}
          onPick={pick}
          start={trigger.start}
        />
      ) : null}
      {preview ? (
        <EditorPreview
          className={className}
          id={`${listId}-preview`}
          ref={panel}
          text={value}
        />
      ) : null}
    </fieldset>
  );
}

const TOOL_GROUP = "flex gap-0.5 border-l pr-1 pl-1 last:pr-0";

function ToolButton({
  icon: Icon,
  keys,
  onClick,
}: {
  icon: ComponentType<{ "aria-hidden"?: boolean }>;
  keys: [string, ...string[]];
  onClick: () => void;
}) {
  return (
    <KeyTip keys={keys}>
      <Button
        aria-label={keys[0]}
        className="text-muted-foreground"
        onClick={onClick}
        onMouseDown={(event) => event.preventDefault()}
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        <Icon aria-hidden />
      </Button>
    </KeyTip>
  );
}
