import type { SkillSummary } from "@nakama/core/contract";
import { cn } from "@nakama/ui/utils";
import {
  ComputerTerminal01Icon,
  Image01Icon,
  Plug01Icon,
  PlusSignSquareIcon,
  PuzzleIcon,
} from "hugeicons-react";
import { useEffect, useRef } from "react";
import type { ComposerSuggestion } from "@/lib/chat-composer-skills";

interface ChatSkillPickerProps {
  activeIndex: number;
  /** Shown with no suggestions. */
  emptyMessage?: string;
  listClassName?: string;
  onSelect: (suggestion: ComposerSuggestion) => void;
  suggestions: ComposerSuggestion[];
}

function skillDescription(skill: SkillSummary): string | null {
  const trimmed = skill.description.trim();

  if (!trimmed || trimmed.toLowerCase() === skill.name.trim().toLowerCase()) {
    return null;
  }

  return trimmed;
}

function suggestionKey(suggestion: ComposerSuggestion): string {
  if (suggestion.kind === "mention") {
    return `mention:${suggestion.mention.name}`;
  }

  if (suggestion.kind === "plugin") {
    return `plugin:${suggestion.plugin.pluginId}`;
  }

  return suggestion.kind === "command"
    ? `command:${suggestion.command.name}`
    : `skill:${suggestion.skill.id}`;
}

function suggestionToken(suggestion: ComposerSuggestion): string {
  if (suggestion.kind === "mention") {
    return `@${suggestion.mention.name}`;
  }

  if (suggestion.kind === "plugin") {
    return `/open ${suggestion.plugin.pluginId}`;
  }

  return suggestion.kind === "command"
    ? `/${suggestion.command.name}`
    : `/${suggestion.skill.name}`;
}

type SuggestionSection = "add" | ComposerSuggestion["kind"];

function suggestionSection(suggestion: ComposerSuggestion): SuggestionSection {
  return suggestion.kind === "command" && suggestion.command.action
    ? "add"
    : suggestion.kind;
}

const SECTION_LABELS: Record<SuggestionSection, string> = {
  add: "Add to agent",
  command: "Commands",
  mention: "Tools",
  plugin: "Plugins",
  skill: "Skills",
};

const SECTION_ICONS: Record<SuggestionSection, typeof PuzzleIcon> = {
  add: PlusSignSquareIcon,
  command: ComputerTerminal01Icon,
  mention: Image01Icon,
  plugin: Plug01Icon,
  skill: PuzzleIcon,
};

const KEY_HINTS = [
  { key: "↑↓", label: "Navigate" },
  { key: "↵", label: "Select" },
  { key: "Tab", label: "Complete" },
  { key: "Esc", label: "Close" },
];

function suggestionDescription(suggestion: ComposerSuggestion): string | null {
  if (suggestion.kind === "mention") {
    return suggestion.mention.description;
  }

  if (suggestion.kind === "command") {
    return suggestion.command.description;
  }

  if (suggestion.kind === "plugin") {
    return suggestion.plugin.label;
  }

  return skillDescription(suggestion.skill);
}

export function ChatSkillPicker({
  suggestions,
  activeIndex,
  emptyMessage = "No matching commands",
  listClassName,
  onSelect,
}: ChatSkillPickerProps) {
  const activeOptionRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    activeOptionRef.current?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, suggestions]);

  return (
    <div className="absolute bottom-full left-0 z-30 mb-2 w-full overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-lg">
      <div
        aria-label="Available commands, skills and tools"
        className={cn(
          "max-h-[min(22rem,40dvh)] overflow-y-auto overscroll-contain p-1",
          listClassName
        )}
        role="listbox"
      >
        {suggestions.length === 0 ? (
          <div className="px-2 py-1 text-[13px] text-muted-foreground leading-5">
            {emptyMessage}
          </div>
        ) : (
          suggestions.map((suggestion, index) => {
            const active = index === activeIndex;
            const description = suggestionDescription(suggestion);
            const section = suggestionSection(suggestion);
            const Icon = SECTION_ICONS[section];

            const startsSection =
              index === 0 ||
              suggestionSection(suggestions[index - 1]) !== section;

            return (
              <div key={suggestionKey(suggestion)}>
                {startsSection ? (
                  <div
                    className={cn(
                      "px-2 pt-1 pb-0.5 font-medium text-muted-foreground text-xs",
                      index > 0 &&
                        "mx-2 mt-1 border-border border-t px-0 pt-1.5"
                    )}
                  >
                    {SECTION_LABELS[section]}
                  </div>
                ) : null}
                <button
                  aria-selected={active}
                  className={cn(
                    "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] leading-5 outline-none",
                    active ? "bg-muted text-foreground" : "hover:bg-muted/70"
                  )}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    onSelect(suggestion);
                  }}
                  ref={active ? activeOptionRef : undefined}
                  role="option"
                  type="button"
                >
                  <span className="max-w-[50%] shrink-0 truncate font-medium font-mono text-foreground">
                    {suggestionToken(suggestion)}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    {description}
                  </span>
                  {active ? (
                    <kbd className="shrink-0 rounded border border-border bg-background px-1 font-medium font-sans text-[11px] text-muted-foreground leading-4">
                      ↵
                    </kbd>
                  ) : null}
                  <Icon
                    aria-hidden
                    className="size-3.5 shrink-0 text-muted-foreground"
                  />
                </button>
              </div>
            );
          })
        )}
      </div>
      <div className="flex items-center gap-3 border-border border-t bg-muted/40 px-3 py-1 text-[11px] text-muted-foreground leading-4">
        {KEY_HINTS.map((hint) => (
          <span className="flex items-center gap-1" key={hint.label}>
            <kbd className="rounded border border-border bg-background px-1 font-medium font-sans text-foreground">
              {hint.key}
            </kbd>
            {hint.label}
          </span>
        ))}
      </div>
    </div>
  );
}
