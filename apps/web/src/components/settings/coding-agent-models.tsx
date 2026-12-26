import type { CodingAgentModel } from "@nakama/core/contract";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { FormField } from "@nakama/ui/form-field";
import { Spinner } from "@nakama/ui/spinner";
import { cn } from "@nakama/ui/utils";
import {
  Add01Icon,
  ArrowDown01Icon,
  ArrowUp01Icon,
  Cancel01Icon,
  DragDropVerticalIcon,
  MinusSignCircleIcon,
  ReloadIcon,
  Search01Icon,
  Tick02Icon,
} from "hugeicons-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { ModelLogo } from "@/components/coding-agent-logos";

/** The models the agent picker shows, in order, and the effort each starts with. */
export interface CodingAgentModelChoice {
  enabledModelIds: string[];
  modelEfforts: Record<string, string>;
}

/** "Default (recommended)" shows as "Default" with a Recommended badge. */
/**
 * "Default (recommended)" shows as "Default" with a Recommended badge.
 * OpenCode names a model "OpenCode Go/Kimi K3": the part after the slash is
 * the name, the part before it the provider.
 */
function displayName(model: CodingAgentModel): {
  name: string;
  recommended: boolean;
} {
  const slash = model.name.lastIndexOf("/");
  const name = slash > 0 ? model.name.slice(slash + 1).trim() : model.name;
  const match = name.match(/^(.*?)\s*\(recommended\)$/i);

  return match?.[1]
    ? { name: match[1], recommended: true }
    : { name, recommended: false };
}

/** The provider shown beside the name: from the model's name, else from its `provider/model` id. */
function modelSource(model: CodingAgentModel): string | null {
  const slash = model.name.lastIndexOf("/");

  if (slash > 0) {
    return model.name.slice(0, slash).trim();
  }

  const provider = model.id.includes("/") ? model.id.split("/")[0] : "";

  return provider ? provider.charAt(0).toUpperCase() + provider.slice(1) : null;
}

/**
 * The models that are on, as rows to sort, each with its effort, and the
 * others as chips that add one. Drag a row, or press Up or Down on its handle.
 * With `onRefresh`, Refresh stays below the rows when every model is on.
 */
export function CodingAgentModelPicker({
  agentLabel,
  disabled,
  loadingEfforts = false,
  models,
  onChange,
  onRefresh,
  refreshing = false,
  value,
}: {
  agentLabel: string;
  disabled: boolean;
  /** The models came without their efforts, which come later. */
  loadingEfforts?: boolean;
  models: CodingAgentModel[];
  onChange: (value: CodingAgentModelChoice) => void;
  /** Reads the agent's models again. Without it there is no Refresh. */
  onRefresh?: () => void;
  refreshing?: boolean;
  value: CodingAgentModelChoice;
}) {
  const [dragged, setDragged] = useState<string | null>(null);

  const byId = new Map(models.map((model) => [model.id, model]));
  const enabledIds = new Set(value.enabledModelIds);

  const enabled = value.enabledModelIds.flatMap((id) => byId.get(id) ?? []);
  const off = models.filter((model) => !enabledIds.has(model.id));

  const setEnabled = (enabledModelIds: string[]) =>
    onChange({ ...value, enabledModelIds });

  const move = (id: string, to: number) => {
    const rest = value.enabledModelIds.filter((entry) => entry !== id);
    rest.splice(Math.max(0, Math.min(to, rest.length)), 0, id);
    setEnabled(rest);
  };

  const logo = (
    <ModelLogo model={{ id: "", provider: "acp", providerLabel: agentLabel }} />
  );

  const refresh = onRefresh ? (
    <button
      className="-mr-2 flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-[13px] text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:bg-muted disabled:pointer-events-none disabled:opacity-50"
      disabled={disabled}
      onClick={onRefresh}
      type="button"
    >
      <ReloadIcon
        aria-hidden
        className={cn("size-3.5", refreshing && "animate-spin")}
      />
      Refresh
    </button>
  ) : null;

  return (
    <div className="flex flex-col rounded-lg border border-border">
      <ul aria-label="Models on" className="flex flex-col px-3">
        {enabled.map((model, index) => {
          const { name, recommended } = displayName(model);
          const source = modelSource(model);

          return (
            <li
              className={cn(
                "flex h-11 items-center gap-3 border-border border-b",
                dragged === model.id && "opacity-50",
                off.length === 0 && !refresh && "last:border-b-0"
              )}
              draggable={!disabled}
              key={model.id}
              onDragEnd={() => setDragged(null)}
              onDragOver={(event) => {
                if (dragged && dragged !== model.id) {
                  event.preventDefault();
                }
              }}
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = "move";
                setDragged(model.id);
              }}
              onDrop={(event) => {
                event.preventDefault();

                if (dragged) {
                  move(dragged, index);
                }

                setDragged(null);
              }}
            >
              <button
                aria-label={`Move ${name}`}
                className="flex size-4 shrink-0 cursor-grab items-center justify-center text-muted-foreground outline-none focus-visible:text-foreground"
                disabled={disabled}
                onKeyDown={(event) => {
                  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                    event.preventDefault();
                    move(model.id, index + (event.key === "ArrowUp" ? -1 : 1));
                  }
                }}
                type="button"
              >
                <DragDropVerticalIcon aria-hidden className="size-4" />
              </button>
              {logo}
              <span className="truncate text-foreground text-sm">{name}</span>
              {source ? (
                <span className="truncate text-[13px] text-muted-foreground">
                  {source}
                </span>
              ) : null}
              {recommended ? (
                <span className="inline-flex h-5 shrink-0 items-center rounded-sm border border-border bg-muted px-1.5 text-muted-foreground text-xs">
                  Recommended
                </span>
              ) : null}
              <div className="ml-auto flex shrink-0 items-center gap-3">
                <ModelEffortMenu
                  disabled={disabled}
                  effort={value.modelEfforts[model.id]}
                  loading={loadingEfforts}
                  model={model}
                  name={name}
                  onEffortChange={(effort) =>
                    onChange({
                      ...value,
                      modelEfforts: {
                        ...value.modelEfforts,
                        [model.id]: effort,
                      },
                    })
                  }
                />
                <button
                  aria-label={`Remove ${name}`}
                  className="flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:bg-muted disabled:pointer-events-none disabled:opacity-50"
                  disabled={disabled || enabled.length === 1}
                  onClick={() =>
                    setEnabled(
                      value.enabledModelIds.filter((id) => id !== model.id)
                    )
                  }
                  title={`Remove ${name}`}
                  type="button"
                >
                  <MinusSignCircleIcon aria-hidden className="size-4" />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {off.length > 0 ? (
        <AddModelChips
          action={refresh}
          disabled={disabled}
          logo={logo}
          models={off}
          onAdd={(id) => setEnabled([...value.enabledModelIds, id])}
        />
      ) : null}
      {off.length === 0 && refresh ? (
        <div className="flex justify-end p-3">{refresh}</div>
      ) : null}
    </div>
  );
}

/** Two rows of chips at most; Show more opens the rest. */
/**
 * Two rows of chips at most; Show more opens the rest. Once the chips pass two
 * rows, a search field filters them by name, provider or id.
 */
function AddModelChips({
  action,
  disabled,
  logo,
  models,
  onAdd,
}: {
  /** A control at the end of the heading row, such as Refresh. */
  action: ReactNode;
  disabled: boolean;
  logo: ReactNode;
  models: CodingAgentModel[];
  onAdd: (id: string) => void;
}) {
  const chipsRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const [query, setQuery] = useState("");
  // Stays on once shown, so the field does not go away while a search narrows the chips.
  const [searchable, setSearchable] = useState(false);

  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);

  const matches =
    terms.length === 0
      ? models
      : models.filter((model) => {
          const text =
            `${model.name} ${model.id} ${modelSource(model) ?? ""}`.toLowerCase();

          return terms.every((term) => text.includes(term));
        });

  // The chips wrap by width, so only the layout knows when a third row starts.
  useLayoutEffect(() => {
    const chips = chipsRef.current;

    if (!chips) {
      return;
    }

    const check = () => {
      const more = chips.scrollHeight > chips.clientHeight + 1;
      setOverflows(more);

      if (more) {
        setSearchable(true);
      }
    };

    check();

    const observer = new ResizeObserver(check);
    observer.observe(chips);

    return () => observer.disconnect();
  }, [matches.length, expanded]);

  return (
    <div className="flex flex-col gap-2.5 p-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[13px] text-muted-foreground">Add models</p>
        <div className="flex items-center gap-3">
          {terms.length > 0 ? (
            <p className="text-[13px] text-muted-foreground tabular-nums">
              {matches.length} of {models.length}
            </p>
          ) : null}
          {action}
        </div>
      </div>
      {searchable ? (
        <div className="flex h-9 items-center gap-2 rounded-md border border-border bg-background px-2.5 focus-within:border-foreground">
          <Search01Icon
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground"
          />
          <input
            aria-label="Search models to add"
            className="min-w-0 flex-1 bg-transparent text-foreground text-sm outline-none placeholder:text-muted-foreground"
            disabled={disabled}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={`Search ${models.length} models…`}
            type="search"
            value={query}
          />
          {query ? (
            <button
              aria-label="Clear search"
              className="flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground"
              onClick={() => setQuery("")}
              type="button"
            >
              <Cancel01Icon aria-hidden className="size-3.5" />
            </button>
          ) : null}
        </div>
      ) : null}
      {matches.length > 0 ? (
        <div
          className={cn(
            "flex flex-wrap gap-2",
            // Two 32px rows and the 8px gap between them.
            !expanded && "max-h-[72px] overflow-hidden"
          )}
          ref={chipsRef}
        >
          {matches.map((model) => {
            const { name } = displayName(model);
            const source = modelSource(model);

            return (
              <button
                aria-label={
                  source ? `Add ${name} from ${source}` : `Add ${name}`
                }
                className="flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-2 text-[13px] text-foreground outline-none hover:bg-muted focus-visible:bg-muted disabled:pointer-events-none disabled:opacity-50"
                disabled={disabled}
                key={model.id}
                onClick={() => onAdd(model.id)}
                type="button"
              >
                {logo}
                {name}
                {source ? (
                  <span className="text-muted-foreground">{source}</span>
                ) : null}
                <Add01Icon
                  aria-hidden
                  className="size-3.5 text-muted-foreground"
                />
              </button>
            );
          })}
        </div>
      ) : (
        <p className="text-[13px] text-muted-foreground">
          No models match “{query.trim()}”.
        </p>
      )}
      {expanded || overflows ? (
        <button
          aria-expanded={expanded}
          className="-ml-2 flex h-7 w-fit items-center gap-1 rounded-md px-2 text-[13px] text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:bg-muted"
          onClick={() => setExpanded((open) => !open)}
          type="button"
        >
          {expanded ? "Show less" : "Show more"}
          {expanded ? (
            <ArrowUp01Icon aria-hidden className="size-3.5" />
          ) : (
            <ArrowDown01Icon aria-hidden className="size-3.5" />
          )}
        </button>
      ) : null}
    </div>
  );
}

function ModelEffortMenu({
  disabled,
  effort,
  loading,
  model,
  name,
  onEffortChange,
}: {
  disabled: boolean;
  effort: string | undefined;
  loading: boolean;
  model: CodingAgentModel;
  name: string;
  onEffortChange: (effort: string) => void;
}) {
  if (model.efforts.length === 0 && loading) {
    return (
      <span className="flex h-7 items-center px-2 text-muted-foreground">
        <Spinner aria-label={`Loading ${name} effort`} />
      </span>
    );
  }

  if (model.efforts.length === 0) {
    return (
      <span className="flex h-7 items-center px-2 text-[13px] text-muted-foreground">
        No effort
      </span>
    );
  }

  const label =
    model.efforts.find((entry) => entry.id === effort)?.name ?? "Default";

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`${name} effort: ${label}`}
        className="flex h-7 items-center gap-1 rounded-md px-2 text-[13px] text-muted-foreground outline-none hover:bg-muted focus-visible:bg-muted disabled:pointer-events-none disabled:opacity-50 data-popup-open:bg-muted data-popup-open:text-foreground"
        disabled={disabled}
      >
        {label}
        <ArrowDown01Icon aria-hidden className="size-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-40">
        <div
          aria-hidden
          className="flex h-7 items-center px-2 font-medium text-muted-foreground text-xs"
        >
          Effort
        </div>
        {model.efforts.map((entry) => (
          <DropdownMenuCheckboxItem
            checked={entry.id === effort}
            className="h-8 gap-2 px-2 py-0 font-medium text-[13px]"
            key={entry.id}
            onCheckedChange={() => onEffortChange(entry.id)}
          >
            <span className="flex-1">{entry.name}</span>
            {entry.id === effort ? (
              <Tick02Icon aria-hidden className="size-3.5" />
            ) : null}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The Models field of Add provider for a coding agent, while the agent starts and after. */
export function CodingAgentModelsField({
  agentLabel,
  error,
  loading,
  loadingEfforts,
  models,
  onChange,
  value,
}: {
  agentLabel: string;
  error: string | null;
  loading: boolean;
  loadingEfforts: boolean;
  models: CodingAgentModel[];
  onChange: (value: CodingAgentModelChoice) => void;
  value: CodingAgentModelChoice;
}) {
  return (
    <FormField id="coding-agent-models" label="Models">
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}
      {loading && !error ? (
        <p className="flex items-center gap-2 text-muted-foreground text-sm">
          <Spinner />
          Starting {agentLabel}…
        </p>
      ) : null}
      {loading ? null : (
        <CodingAgentModelPicker
          agentLabel={agentLabel}
          disabled={false}
          loadingEfforts={loadingEfforts}
          models={models}
          onChange={onChange}
          value={value}
        />
      )}
    </FormField>
  );
}
