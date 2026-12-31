import { CODING_AGENT_LABELS, type CodingAgentId } from "@nakama/core/contract";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@nakama/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@nakama/ui/popover";
import { cn } from "@nakama/ui/utils";
import { ArrowDown01Icon } from "hugeicons-react";
import { useMemo, useState } from "react";
import { ModelLogo } from "@/components/coding-agent-logos";
import {
  isProviderTypeAlreadyConfigured,
  PROVIDER_OPTIONS,
  type ProviderOption,
  providerOptionKey,
  type SelectedProvider,
} from "@/lib/models";

interface ProviderSelectProps {
  className?: string;
  /** Coding agents to offer above the LLM providers. */
  codingAgents?: Array<{ id: CodingAgentId; label: string }>;
  configuredTypes?: ReadonlySet<string>;
  disabled?: boolean;
  id?: string;
  onCodingAgentSelect?: (agent: CodingAgentId) => void;
  onValueChange: (value: SelectedProvider, option?: ProviderOption) => void;
  /** Set when a coding agent is picked: it shows instead of `value`. */
  selectedCodingAgent?: CodingAgentId | null;
  /** The chosen entry's key: its preset, or else its provider type. */
  value: string;
}

export function ProviderSelect({
  id,
  value,
  onValueChange,
  disabled = false,
  configuredTypes,
  className,
  codingAgents,
  onCodingAgentSelect,
  selectedCodingAgent = null,
}: ProviderSelectProps) {
  const [open, setOpen] = useState(false);
  const configured = configuredTypes ?? EMPTY_CONFIGURED_TYPES;

  const selectedLabel = useMemo(
    () =>
      // By id, not from the offered list: an agent leaves that list once it is saved.
      (selectedCodingAgent ? CODING_AGENT_LABELS[selectedCodingAgent] : null) ??
      PROVIDER_OPTIONS.find((option) => providerOptionKey(option) === value)
        ?.label ??
      value,
    [selectedCodingAgent, value]
  );

  const optionGroups = useMemo(() => {
    const groups = PROVIDER_OPTION_GROUPS.map((group) => {
      const options: typeof PROVIDER_OPTIONS = [];

      return { heading: group.heading, options };
    });

    const alreadyAdded: typeof PROVIDER_OPTIONS = [];

    for (const option of PROVIDER_OPTIONS) {
      if (isProviderTypeAlreadyConfigured(option.id, configured, option)) {
        alreadyAdded.push(option);

        continue;
      }

      const index = PROVIDER_OPTION_GROUPS.findIndex(
        (group) => group.keys?.has(providerOptionKey(option)) ?? true
      );

      groups[index]!.options.push(option);
    }

    groups.push({ heading: "Already added", options: alreadyAdded });

    return groups.filter((group) => group.options.length > 0);
  }, [configured]);

  const renderGroup = (group: (typeof optionGroups)[number]) => (
    <CommandGroup className="p-1" heading={group.heading} key={group.heading}>
      {group.options.map((option) => {
        const alreadyConfigured = isProviderTypeAlreadyConfigured(
          option.id,
          configured,
          option
        );

        return (
          <CommandItem
            data-checked={
              !selectedCodingAgent && value === providerOptionKey(option)
                ? true
                : undefined
            }
            disabled={alreadyConfigured}
            key={providerOptionKey(option)}
            onSelect={() => {
              if (alreadyConfigured) {
                return;
              }

              onValueChange(option.id, option);
              setOpen(false);
            }}
            // A preset stays findable by its provider type (AI Club by "netra").
            value={[option.label, option.preset, option.id]
              .filter(Boolean)
              .join(" ")}
          >
            {option.label}
          </CommandItem>
        );
      })}
    </CommandGroup>
  );

  return (
    <Popover
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
      }}
      open={open}
    >
      <PopoverTrigger
        aria-label="Select provider"
        className={cn(
          "flex h-8 w-full cursor-pointer select-none items-center justify-between gap-2 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/30 dark:hover:bg-input/50",
          className
        )}
        disabled={disabled}
        id={id}
      >
        <span className="min-w-0 flex-1 truncate text-left">
          {selectedLabel}
        </span>
        <ArrowDown01Icon
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground"
        />
      </PopoverTrigger>

      <PopoverContent
        align="start"
        className="overflow-hidden p-0"
        sideOffset={4}
      >
        <Command className="rounded-lg bg-transparent p-0">
          <div className="border-border/60 border-b p-2 [&_[data-slot=command-input-wrapper]]:p-0">
            <CommandInput placeholder="Search providers…" />
          </div>
          <CommandList className="max-h-72 p-1">
            <CommandEmpty>No provider found.</CommandEmpty>
            {optionGroups
              .filter((group) => group.heading === NAKAMA_GROUP)
              .map(renderGroup)}
            {codingAgents?.length ? (
              <CommandGroup className="p-1" heading="On your computer">
                {codingAgents.map((agent) => (
                  <CommandItem
                    data-checked={
                      selectedCodingAgent === agent.id ? true : undefined
                    }
                    key={agent.id}
                    onSelect={() => {
                      onCodingAgentSelect?.(agent.id);
                      setOpen(false);
                    }}
                    value={agent.label}
                  >
                    <ModelLogo
                      model={{
                        id: "",
                        provider: "acp",
                        providerLabel: agent.label,
                      }}
                    />
                    {agent.label}
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
            {optionGroups
              .filter((group) => group.heading !== NAKAMA_GROUP)
              .map(renderGroup)}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

const EMPTY_CONFIGURED_TYPES: ReadonlySet<string> = new Set();

const NAKAMA_GROUP = "Nakama Cloud";

// The last group has no keys: it takes every provider the others do not list.
const PROVIDER_OPTION_GROUPS: Array<{
  heading: string;
  /** Picker entry keys, see `providerOptionKey`. */
  keys?: ReadonlySet<string>;
}> = [
  { heading: NAKAMA_GROUP, keys: new Set(["nakama_cloud_tokens"]) },
  {
    heading: "Sign in with your plan",
    keys: new Set(["chatgpt", "xai_oauth"]),
  },
  {
    heading: "Local or custom",
    keys: new Set(["ollama", "openai_compatible"]),
  },
  { heading: "API key" },
];
