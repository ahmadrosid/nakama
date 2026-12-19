import {
  CODING_AGENT_LABELS,
  type CodeAgentSelection,
  type CodingAgentId,
  type CodingAgentModel,
  type ProviderModelOption,
} from "@nakama/core/contract";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@nakama/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@nakama/ui/popover";
import { cn } from "@nakama/ui/utils";
import {
  AiChipIcon,
  ArrowDown01Icon,
  SlidersHorizontalIcon,
  StarIcon,
  Tick02Icon,
} from "hugeicons-react";
import {
  type KeyboardEvent,
  type ReactNode,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link } from "react-router-dom";
import { CodingAgentLogo, ModelLogo } from "@/components/coding-agent-logos";
import { ModelEffortMenu } from "@/components/settings/coding-agent-models";
import { useAuth } from "@/context/use-auth";
import { useCodingAgentProvidersQuery } from "@/hooks/use-app-queries";
import { codeAgentModels, codeModelEffort } from "@/lib/models";
import { canOpenPage, PAGE_PATHS } from "@/lib/navigation";

export interface CodeModelOption {
  agent?: {
    /** The provider default applies until the user chooses an effort. */
    defaultEffort?: string;
    id: CodingAgentId;
    model: CodingAgentModel;
  };
  model: Pick<
    ProviderModelOption,
    "id" | "name" | "provider" | "providerLabel"
  >;
  sourceId: string;
  sourceLabel: string;
  /** Provider-qualified, as `encodeModelSelection` writes it. */
  value: string;
}

export interface CodeModelChoice {
  effort?: string;
  value: string;
}

function AgentLogo({ agent }: { agent: CodingAgentId }) {
  return (
    <span
      aria-hidden
      className="flex size-4 shrink-0 items-center justify-center"
    >
      <CodingAgentLogo agent={agent} className="size-3.5" />
    </span>
  );
}

function OptionLogo({ option }: { option: CodeModelOption }) {
  return option.agent ? (
    <AgentLogo agent={option.agent.id} />
  ) : (
    <ModelLogo model={option.model} />
  );
}

function CodeModelLabel({
  effort,
  logo,
  name,
  source,
}: {
  effort?: string;
  logo?: ReactNode;
  name: string;
  source?: string;
}) {
  const detail = [source, effort].filter(Boolean).join(" · ");

  return (
    <>
      {logo}
      <span className="min-w-0 truncate" title={name}>
        {name}
      </span>
      {detail ? (
        <span className="shrink-0 font-normal text-muted-foreground">
          {detail}
        </span>
      ) : null}
    </>
  );
}

/**
 * The agent, model and effort a Code chat runs on. Names come from the
 * catalog for a platform admin; a model that left it shows its stored id.
 */
export function CodeAgentModelLabel({
  selection,
}: {
  selection: CodeAgentSelection;
}) {
  const { user } = useAuth();
  const isPlatformAdmin = user?.isPlatformAdmin === true;

  const { data } = useCodingAgentProvidersQuery({
    enabled: isPlatformAdmin,
  });

  const provider = isPlatformAdmin
    ? data?.providers.find((entry) => entry.agent === selection.agent)
    : undefined;

  const model =
    provider &&
    codeAgentModels(provider).find((entry) => entry.id === selection.modelId);

  return (
    <CodeModelLabel
      effort={
        model?.efforts.find((entry) => entry.id === selection.effort)?.name ??
        selection.effort
      }
      logo={<AgentLogo agent={selection.agent} />}
      name={model?.name ?? selection.modelId}
      source={provider?.label ?? CODING_AGENT_LABELS[selection.agent]}
    />
  );
}

const FAVORITES_KEY = "nakama:code-model-favorites";

const MAX_FAVORITES = 50;

function readFavorites(key: string | null): string[] {
  try {
    return key
      ? [
          ...new Set(
            (localStorage.getItem(key) ?? "").split("\n").slice(-MAX_FAVORITES)
          ),
        ].filter(Boolean)
      : [];
  } catch {
    return [];
  }
}

function useFavoriteModels() {
  const { activeOrg, user } = useAuth();

  const key =
    user?.id && activeOrg?.id
      ? `${FAVORITES_KEY}:${JSON.stringify([user.id, activeOrg.id])}`
      : null;

  const [saved, setSaved] = useState(() => ({
    key,
    values: readFavorites(key),
  }));

  const values = saved.key === key ? saved.values : readFavorites(key);

  const toggle =
    key === null
      ? undefined
      : (value: string) => {
          const next = values.includes(value)
            ? values.filter((entry) => entry !== value)
            : [...values, value].slice(-MAX_FAVORITES);

          try {
            localStorage.setItem(key, next.join("\n"));
          } catch {
            // Private windows can reject storage writes. Keep the star for this visit.
          }

          setSaved({ key, values: next });
        };

  return { toggle, values };
}

const ALL = "all";

const NATIVE = "native";

type SourceFilter = typeof ALL | typeof NATIVE | CodingAgentId;

function filterOf(option: CodeModelOption): SourceFilter {
  return option.agent?.id ?? NATIVE;
}

function matches(option: CodeModelOption, terms: string[]) {
  const text =
    `${option.model.name} ${option.model.id} ${option.sourceLabel} ${option.agent?.id ?? ""}`.toLowerCase();

  return terms.every((term) => text.includes(term));
}

const filterClass =
  "relative flex h-8 min-w-8 items-center justify-center rounded-md px-1.5 font-medium text-[13px] text-muted-foreground outline-hidden after:absolute after:inset-x-1.5 after:-bottom-1 after:h-0.5 after:rounded-full hover:bg-muted hover:text-foreground focus-visible:bg-muted aria-pressed:text-foreground aria-pressed:after:bg-foreground";

const keepButtonActivation = (event: KeyboardEvent<HTMLDivElement>) => {
  if (event.key === "Enter" || event.key === " ") {
    event.stopPropagation();
  }
};

const rowClass =
  "h-8 min-w-0 flex-1 gap-2.5 rounded-md bg-transparent px-2 py-0 font-medium text-[13px] data-selected:bg-transparent";

const shortcutKeyClass =
  "flex h-5 min-w-5 items-center justify-center rounded-[4px] border border-border px-1 font-mono text-[11px] text-muted-foreground leading-none tracking-normal group-has-[input:focus]/picker:hidden";

function ModelRow({
  chosen,
  effort,
  favorite,
  onEffortChange,
  onPick,
  onToggleFavorite,
  option,
  shortcut,
}: {
  chosen: boolean;
  effort: string | undefined;
  favorite: boolean;
  onEffortChange: (effort: string) => void;
  onPick: () => void;
  onToggleFavorite?: () => void;
  option: CodeModelOption;
  shortcut?: number;
}) {
  const efforts = option.agent?.model.efforts ?? [];

  return (
    <div className="group/row flex items-center gap-0.5 rounded-md pr-1 has-data-[selected=true]:bg-muted">
      <CommandItem className={rowClass} onSelect={onPick} value={option.value}>
        <OptionLogo option={option} />
        <span className="min-w-0 truncate" title={option.model.name}>
          {option.model.name}
        </span>
        {favorite ? (
          <span className="min-w-0 shrink truncate font-normal text-muted-foreground">
            {option.sourceLabel}
          </span>
        ) : null}
        <CommandShortcut className="flex size-5 shrink-0 items-center justify-center tracking-normal">
          {chosen ? (
            <Tick02Icon
              aria-hidden
              className="size-3.5 text-foreground"
              strokeWidth={2}
            />
          ) : shortcut ? (
            <kbd className={shortcutKeyClass}>{shortcut}</kbd>
          ) : null}
        </CommandShortcut>
      </CommandItem>
      <div
        className="flex shrink-0 items-center"
        onKeyDown={keepButtonActivation}
      >
        {chosen && option.agent && efforts.length > 0 ? (
          <ModelEffortMenu
            disabled={false}
            effort={codeModelEffort(option.agent, effort)?.id}
            model={option.agent.model}
            name={option.model.name}
            onEffortChange={onEffortChange}
          />
        ) : null}
        {onToggleFavorite ? (
          <button
            aria-label={`Favorite ${option.model.name} · ${option.sourceLabel}`}
            aria-pressed={favorite}
            className={cn(
              "flex size-6 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:text-foreground focus-visible:bg-background focus-visible:text-foreground",
              !favorite &&
                "opacity-0 focus-visible:opacity-100 group-hover/row:opacity-100 group-has-data-[selected=true]/row:opacity-100"
            )}
            onClick={onToggleFavorite}
            title={favorite ? "Remove from favorites" : "Add to favorites"}
            type="button"
          >
            <StarIcon
              aria-hidden
              className={cn("size-3.5", favorite && "fill-current")}
              strokeWidth={1.75}
            />
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function CodeModelPicker({
  choice,
  onChange,
  options,
}: {
  choice: CodeModelChoice | null;
  onChange: (choice: CodeModelChoice) => void;
  options: CodeModelOption[];
}) {
  const { activeOrg, user } = useAuth();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<SourceFilter>(ALL);
  const [highlight, setHighlight] = useState<string>();
  const { toggle, values: favorites } = useFavoriteModels();
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const canManageProviders = canOpenPage("providers", {
    isPlatformAdmin: user?.isPlatformAdmin === true,
    orgRole: activeOrg?.role,
  });

  const current = options.find((option) => option.value === choice?.value);

  const sources = [...new Set(options.map(filterOf))];

  const filters: Array<{ id: SourceFilter; label: string; logo: ReactNode }> = [
    { id: ALL, label: "All models", logo: "All" },
    ...sources.map((id) => {
      const option = options.find((entry) => filterOf(entry) === id);

      return {
        id,
        label: option?.agent ? option.sourceLabel : "Native",
        logo: option?.agent ? (
          <AgentLogo agent={option.agent.id} />
        ) : (
          <AiChipIcon aria-hidden className="size-4" strokeWidth={1.75} />
        ),
      };
    }),
  ];

  const activeFilter = sources.includes(filter) ? filter : ALL;

  const { starred, groups, numbered, visible, first } = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const favorite = new Set(favorites);

    const matchesFilter = options.filter(
      (option) =>
        (activeFilter === ALL || filterOf(option) === activeFilter) &&
        matches(option, terms)
    );

    const starred = matchesFilter.filter((option) =>
      favorite.has(option.value)
    );

    const rest = matchesFilter.filter((option) => !favorite.has(option.value));
    const grouped = Map.groupBy(rest, (option) => option.sourceId);

    const groups = [...grouped.values()].flatMap((rows) =>
      rows[0] ? [{ head: rows[0], rows }] : []
    );

    const ordered = [...starred, ...rest];

    return {
      starred,
      groups,
      numbered: terms.length ? [] : ordered.slice(0, 9),
      visible: new Set(ordered.map((option) => option.value)),
      first: ordered[0]?.value,
    };
  }, [activeFilter, favorites, options, query]);

  const target = highlight ?? choice?.value ?? "";
  const activeRow = visible.has(target) ? target : first;

  const multipleSources = options.some(
    (option) => option.sourceId !== current?.sourceId
  );

  const close = () => {
    setOpen(false);
    setQuery("");
    setFilter(ALL);
    setHighlight(undefined);
  };

  const pick = (value: string) => {
    onChange(value === choice?.value ? choice : { value });
    close();
  };

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      event.target === searchRef.current ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    ) {
      return;
    }

    const row = /^[1-9]$/.test(event.key)
      ? numbered[Number(event.key) - 1]
      : undefined;

    if (row) {
      event.preventDefault();
      pick(row.value);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      listRef.current?.focus();
    } else if (event.key.length === 1 && event.key !== " ") {
      searchRef.current?.focus();
    }
  };

  const row = (option: CodeModelOption, isFavorite: boolean) => {
    const index = numbered.indexOf(option);

    return (
      <ModelRow
        chosen={option.value === choice?.value}
        effort={choice?.effort}
        favorite={isFavorite}
        key={option.value}
        onEffortChange={(effort) => {
          onChange({ effort, value: option.value });
          close();
        }}
        onPick={() => pick(option.value)}
        onToggleFavorite={
          toggle
            ? () => {
                listRef.current?.focus();
                toggle(option.value);
              }
            : undefined
        }
        option={option}
        shortcut={index >= 0 ? index + 1 : undefined}
      />
    );
  };

  const label = current
    ? {
        effort: codeModelEffort(current.agent, choice?.effort)?.name,
        name: current.model.name,
        source:
          current.agent || multipleSources ? current.sourceLabel : undefined,
      }
    : { name: "Model" };

  const title = [label.name, label.source, label.effort]
    .filter(Boolean)
    .join(" · ");

  return (
    <Popover
      onOpenChange={(next) => (next ? setOpen(true) : close())}
      open={open}
    >
      <PopoverTrigger
        aria-label={`Model: ${title}`}
        className="flex h-7 min-w-0 items-center gap-1.5 rounded-full px-2 font-medium text-[13px] text-foreground transition-colors hover:bg-muted/60 disabled:opacity-50 data-popup-open:bg-muted/60"
        disabled={!canManageProviders && options.length === 0}
        title={title}
      >
        <CodeModelLabel
          {...label}
          logo={current ? <OptionLogo option={current} /> : undefined}
        />
        <ArrowDown01Icon
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground"
        />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="flex max-h-[min(30rem,var(--available-height))] w-85 min-w-0 max-w-[calc(100vw-2rem)] flex-col overflow-hidden p-0"
        initialFocus={listRef}
        side="top"
      >
        <Command
          className="group/picker min-h-0 flex-1 rounded-none! bg-transparent p-0"
          label="Search models"
          loop
          onKeyDown={onListKeyDown}
          onValueChange={setHighlight}
          shouldFilter={false}
          value={activeRow ?? ""}
        >
          <div className="p-1 [&_[data-slot=command-input-wrapper]]:p-0">
            <CommandInput
              aria-label="Search models"
              onValueChange={setQuery}
              placeholder="Search models…"
              ref={searchRef}
              value={query}
            />
          </div>
          {sources.length > 1 ? (
            <div
              aria-label="Show models from"
              className="flex items-center gap-0.5 border-border border-b px-1 pb-1"
              onKeyDown={keepButtonActivation}
              role="group"
            >
              {filters.map((entry) => (
                <button
                  aria-label={entry.label}
                  aria-pressed={activeFilter === entry.id}
                  className={filterClass}
                  key={entry.id}
                  onClick={() => setFilter(entry.id)}
                  title={entry.label}
                  type="button"
                >
                  {entry.logo}
                </button>
              ))}
            </div>
          ) : null}
          <CommandList
            className="max-h-none min-h-0 flex-1 p-1"
            ref={listRef}
            tabIndex={-1}
          >
            <CommandEmpty className="py-4 text-muted-foreground">
              {options.length === 0
                ? "No models available."
                : "No models match."}
            </CommandEmpty>
            {starred.length > 0 ? (
              <CommandGroup className="p-0" heading="Favorites">
                {starred.map((option) => row(option, true))}
              </CommandGroup>
            ) : null}
            {groups.map(({ head, rows }) => (
              <CommandGroup
                className="p-0"
                heading={
                  <span className="flex items-center gap-1.5">
                    {head.sourceLabel}
                    {head.agent ? (
                      <span className="rounded-sm border border-border px-1 font-normal text-[10px] leading-4">
                        ACP
                      </span>
                    ) : null}
                  </span>
                }
                key={head.sourceId}
              >
                {rows.map((option) => row(option, false))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
        {canManageProviders ? (
          <div className="border-border border-t p-1">
            <Link
              className="flex h-8 w-full items-center gap-2.5 rounded-md px-2 font-medium text-[13px] text-foreground outline-hidden hover:bg-muted focus-visible:bg-muted"
              onClick={close}
              to={PAGE_PATHS.providers}
            >
              <SlidersHorizontalIcon
                aria-hidden
                className="size-4 shrink-0"
                strokeWidth={1.75}
              />
              Manage providers
            </Link>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
