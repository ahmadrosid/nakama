import {
  CODING_AGENT_IDS,
  type ProviderModelOption,
  type ThinkingEffort,
} from "@nakama/core/contract";
import { clampThinkingEffort } from "@nakama/core/thinking-effort";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { cn } from "@nakama/ui/utils";
import {
  ArrowDown01Icon,
  DashboardSpeed01Icon,
  SlidersHorizontalIcon,
  Tick02Icon,
} from "hugeicons-react";
import { Fragment, type KeyboardEvent, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { PICKER_CLASS } from "@/components/CodeModeComposerMenus";
import { ModelLogo } from "@/components/coding-agent-logos";
import { useAppContext } from "@/context/use-app-context";
import { useAuth } from "@/context/use-auth";
import {
  useCodingAgentProvidersQuery,
  useProfilesQuery,
  useThinkingSettings,
} from "@/hooks/use-app-queries";
import { isMacPlatform } from "@/lib/code-mode";
import {
  CODING_AGENT_PROVIDER_PREFIX,
  codingAgentModelGroup,
  decodeModelSelection,
  effectiveProfileModelSelection,
  encodeModelSelection,
  groupModelsByProvider,
  resolveModelThinkingSupport,
} from "@/lib/models";
import { canOpenPage, PAGE_PATHS } from "@/lib/navigation";
import { findDefaultProfile } from "@/lib/profiles";
import {
  DEFAULT_THINKING_EFFORT,
  thinkingEffortOptionsFor,
} from "@/lib/thinking-settings";

const SHORTCUT_KEY_CLASS =
  "flex h-5 min-w-5 items-center justify-center rounded-[4px] border border-border px-1 font-mono text-[11px] text-muted-foreground leading-none";

/** Cmd+Shift on a Mac, Ctrl+Shift elsewhere, plus `key`. */
export function isCycleShortcut(event: globalThis.KeyboardEvent, code: string) {
  const mod = isMacPlatform() ? event.metaKey : event.ctrlKey;

  return mod && event.shiftKey && !event.altKey && event.code === code;
}

function CycleHint({ keyLabel, label }: { keyLabel: string; label: string }) {
  const mac = isMacPlatform();

  return (
    <span className="flex items-center gap-1.5 font-normal">
      <span className="flex items-center gap-0.5">
        <kbd className={SHORTCUT_KEY_CLASS}>{mac ? "⌘" : "Ctrl"}</kbd>
        <kbd className={SHORTCUT_KEY_CLASS}>{mac ? "⇧" : "Shift"}</kbd>
        <kbd className={SHORTCUT_KEY_CLASS}>{keyLabel}</kbd>
      </span>
      {label}
    </span>
  );
}

/** The next item after `current`, back to the first after the last. */
export function nextOf<T extends string>(
  items: readonly T[],
  current: string | null
) {
  const values: readonly string[] = items;

  return items[(values.indexOf(current ?? "") + 1) % items.length];
}

type EffortOption = { label: string; value: ThinkingEffort };

type ModelOption = {
  /** Null when the model takes no thinking effort, as coding agents do here. */
  efforts: EffortOption[] | null;
  label: string;
  model: Pick<
    ProviderModelOption,
    "id" | "name" | "provider" | "providerLabel"
  >;
  providerLabel: string;
  value: string;
};

/**
 * The configured models, and the one a session runs on with no pick: the
 * default profile's model. The provider is named only when there are several.
 * A platform admin also gets the coding agents added in AI providers.
 */
export function useModelOptions(): {
  options: ModelOption[];
  profileEffort: ThinkingEffort;
  profileModel: string | null;
} {
  const { models } = useAppContext();
  const { user } = useAuth();
  const { data: profiles = [] } = useProfilesQuery();
  const { data: thinkingSettings } = useThinkingSettings();
  const profile = findDefaultProfile(profiles);
  const profileModel = profile?.model ?? null;
  const isPlatformAdmin = user?.isPlatformAdmin === true;

  const { data: codingAgents } = useCodingAgentProvidersQuery({
    enabled: isPlatformAdmin,
  });

  // With thinking off for the install and no profile effort, a chat runs
  // with no thinking, so no effort shows or is sent.
  const thinkingOff =
    !profile?.thinkingEffort && thinkingSettings?.enabled === false;

  return useMemo(() => {
    const nativeGroups = groupModelsByProvider(models?.models ?? []);

    const native = nativeGroups.map((group) => ({
      ...group,
      models: group.models.map((model) => ({
        efforts:
          !thinkingOff && resolveModelThinkingSupport(model)
            ? thinkingEffortOptionsFor(model)
            : null,
        model,
      })),
    }));

    const agents = (isPlatformAdmin ? (codingAgents?.providers ?? []) : [])
      .map(codingAgentModelGroup)
      .map((group) => ({
        ...group,
        models: group.models.map((model) => ({ efforts: null, model })),
      }));

    const groups = [...native, ...agents];

    const options = groups.flatMap((group) =>
      group.models.map(({ efforts, model }) => ({
        efforts,
        label:
          groups.length > 1
            ? `${model.name} · ${group.providerLabel}`
            : model.name,
        model,
        providerLabel: group.providerLabel,
        value: encodeModelSelection(
          model.providerId ?? group.providerId,
          model.id
        ),
      }))
    );

    return {
      options,
      // The agent's effort, else the install effort, as an agent chat starts.
      profileEffort:
        profile?.thinkingEffort ??
        thinkingSettings?.effort ??
        DEFAULT_THINKING_EFFORT,
      profileModel: effectiveProfileModelSelection(
        profileModel,
        nativeGroups,
        models?.currentProviderId
      ),
    };
  }, [
    codingAgents,
    isPlatformAdmin,
    models,
    profile?.thinkingEffort,
    profileModel,
    thinkingOff,
    thinkingSettings?.effort,
  ]);
}

/** A coding agent pick, or null for a Nakama model. */
export function codingAgentChoice(selection: string | null) {
  const decoded = selection ? decodeModelSelection(selection) : null;

  const agent = CODING_AGENT_IDS.find(
    (id) => decoded?.providerId === `${CODING_AGENT_PROVIDER_PREFIX}${id}`
  );

  return agent && decoded ? { agent, modelId: decoded.modelId } : null;
}

/** The effort a model runs at: the pick, lowered to what the model takes. */
export function effortFor(
  option: ModelOption | undefined,
  effort: ThinkingEffort
) {
  if (!option?.efforts) {
    return null;
  }

  return clampThinkingEffort(effort, option.model.id, option.model.provider);
}

/** Picks the new session's model and thinking effort. */
export function ModelPicker({
  effort,
  onChange,
  onEffortChange,
  options,
  value,
}: {
  effort: ThinkingEffort | null;
  onChange: (value: string) => void;
  onEffortChange: (effort: ThinkingEffort) => void;
  options: ModelOption[];
  value: string | null;
}) {
  const navigate = useNavigate();
  const { activeOrg, user } = useAuth();
  const [open, setOpen] = useState(false);
  const current = options.find((option) => option.value === value);
  const efforts = current?.efforts ?? null;

  const effortLabel = efforts?.find((option) => option.value === effort)?.label;

  const pick = (next: string) => {
    onChange(next);
    setOpen(false);
  };

  // Keys 1-9 pick the first nine models, in the order the list shows them.
  // Not from the effort submenu, which renders in its own layer.
  const selectByNumberKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const option = /^[1-9]$/.test(event.key)
      ? options[Number(event.key) - 1]
      : undefined;

    if (
      option &&
      event.target instanceof Node &&
      event.currentTarget.contains(event.target) &&
      !(event.altKey || event.ctrlKey || event.metaKey)
    ) {
      event.preventDefault();
      pick(option.value);
    }
  };

  const canManageProviders = canOpenPage("providers", {
    isPlatformAdmin: user?.isPlatformAdmin === true,
    orgRole: activeOrg?.role,
  });

  return (
    <DropdownMenu onOpenChange={setOpen} open={open}>
      <DropdownMenuTrigger
        render={
          <button
            aria-label={`Model: ${current?.label ?? "Model"}`}
            className={cn(PICKER_CLASS, "ml-auto")}
            disabled={options.length === 0}
            title={current?.label}
            type="button"
          />
        }
      >
        <span className="truncate font-medium">
          {current?.model.name ?? "Model"}
        </span>
        {effortLabel ? (
          <span className="shrink-0 text-muted-foreground">{effortLabel}</span>
        ) : null}
        <ArrowDown01Icon
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="max-h-112 w-75 overflow-y-auto"
        onKeyDown={selectByNumberKey}
        side="top"
      >
        {options.map((option, index) => {
          const groupStart =
            options[index - 1]?.providerLabel !== option.providerLabel;

          return (
            <Fragment key={option.value}>
              {groupStart && index > 0 ? <DropdownMenuSeparator /> : null}
              {groupStart ? (
                <div className="flex h-8 items-center justify-between gap-2 px-2 font-medium text-muted-foreground text-xs">
                  {option.providerLabel}
                  {index === 0 && options.length > 1 ? (
                    <CycleHint keyLabel="M" label="Cycle models" />
                  ) : null}
                </div>
              ) : null}
              <DropdownMenuItem
                className="h-8 gap-2.5 px-2 py-0 font-medium text-[13px]"
                onClick={() => pick(option.value)}
              >
                <ModelLogo model={option.model} />
                <span className="min-w-0 flex-1 truncate">
                  {option.model.name}
                </span>
                <span className="flex size-5 shrink-0 items-center justify-center">
                  {option.value === value ? (
                    <Tick02Icon
                      aria-hidden
                      className="size-3.5 text-foreground"
                      strokeWidth={1.75}
                    />
                  ) : index < 9 ? (
                    <kbd className={SHORTCUT_KEY_CLASS}>{index + 1}</kbd>
                  ) : null}
                </span>
              </DropdownMenuItem>
            </Fragment>
          );
        })}
        {efforts && effort ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuSub>
              <DropdownMenuSubTrigger
                aria-label={`Thinking effort: ${effortLabel ?? effort}`}
                className="h-8 gap-2.5 px-2 py-0 font-medium text-[13px]"
                openOnHover
              >
                <DashboardSpeed01Icon aria-hidden strokeWidth={1.75} />
                <span className="flex-1">Effort</span>
                <span className="font-normal text-muted-foreground">
                  {effortLabel ?? effort}
                </span>
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent
                align="end"
                className="w-62"
                side="inline-start"
                sideOffset={4}
              >
                <div className="flex h-8 items-center justify-between gap-2 px-2 font-medium text-muted-foreground text-xs">
                  Effort
                  {efforts.length > 1 ? (
                    <CycleHint keyLabel="/" label="Cycle effort" />
                  ) : null}
                </div>
                {efforts.map((option) => (
                  <DropdownMenuCheckboxItem
                    checked={option.value === effort}
                    className="h-8 gap-2.5 px-2 py-0 font-medium text-[13px]"
                    key={option.value}
                    onCheckedChange={() => onEffortChange(option.value)}
                  >
                    <span className="flex-1">{option.label}</span>
                    {option.value === effort ? (
                      <Tick02Icon
                        aria-hidden
                        className="size-3.5"
                        strokeWidth={1.75}
                      />
                    ) : null}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </>
        ) : null}
        {canManageProviders ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="h-8 gap-2.5 px-2 py-0 font-medium text-[13px]"
              onClick={() => navigate(PAGE_PATHS.providers)}
            >
              <SlidersHorizontalIcon aria-hidden strokeWidth={1.75} />
              Manage providers
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
