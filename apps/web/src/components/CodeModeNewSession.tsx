import type {
  CodeAgentSelection,
  CodingAgentProviderSummary,
  ProviderModelOption,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { cn } from "@nakama/ui/utils";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Add01Icon,
  Alert02Icon,
  ArrowUp02Icon,
  FourFinger03Icon,
  SecurityCheckIcon,
  SlidersHorizontalIcon,
  Tick02Icon,
} from "hugeicons-react";
import { Fragment, type KeyboardEvent, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useCodeProjects } from "@/components/CodeModeSidebar";
import { ModelLogo } from "@/components/coding-agent-logos";
import { useAppContext } from "@/context/use-app-context";
import { useAuth } from "@/context/use-auth";
import {
  useCodingAgentProvidersQuery,
  useProfilesQuery,
} from "@/hooks/use-app-queries";
import { buildChatPath } from "@/lib/chat-history";
import { client, formatError } from "@/lib/client";
import { queueCodeTask } from "@/lib/code-mode";
import {
  CODING_AGENT_PROVIDER_PREFIX,
  codingAgentModelGroup,
  effectiveProfileModelSelection,
  encodeModelSelection,
  groupModelsByProvider,
} from "@/lib/models";
import { canOpenPage, PAGE_PATHS } from "@/lib/navigation";
import { findDefaultProfile } from "@/lib/profiles";
import { queryKeys } from "@/lib/query-keys";

const COMPOSER_PICKER_CLASS =
  "flex h-7 items-center gap-1.5 rounded-full px-2 font-medium text-[13px] text-foreground disabled:opacity-50";

const PERMISSIONS = [
  {
    description: "Nakama asks before it edits files or runs commands.",
    icon: FourFinger03Icon,
    label: "Ask",
    mode: "ask",
    title: "Ask for approval",
  },
  {
    description: "A reviewer checks each action and approves the safe ones.",
    icon: SecurityCheckIcon,
    label: "Auto",
    mode: "auto",
    title: "Approve for me",
  },
  {
    description:
      "Nakama runs everything without asking. Use it only in a trusted repo.",
    icon: Alert02Icon,
    label: "Full access",
    mode: "full",
    title: "Full access",
  },
] as const;

type PermissionMode = (typeof PERMISSIONS)[number]["mode"];

/**
 * How much the session may do without asking. Code chats do not ask yet, so it
 * shows Full access and stays off until the server takes the mode.
 */
function PermissionPicker() {
  const [mode, setMode] = useState<PermissionMode>("full");

  const current =
    PERMISSIONS.find((option) => option.mode === mode) ?? PERMISSIONS[0];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            aria-label={`Permissions: ${current.title}`}
            className={cn(
              COMPOSER_PICKER_CLASS,
              "transition-colors hover:bg-muted/60 data-popup-open:bg-muted/60",
              mode === "full" && "text-destructive"
            )}
            disabled
            type="button"
          />
        }
      >
        <current.icon aria-hidden className="size-3.5" strokeWidth={1.75} />
        {current.label}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="flex w-85 flex-col gap-1"
        side="top"
      >
        {PERMISSIONS.map((option) => {
          const selected = option.mode === mode;

          return (
            <DropdownMenuItem
              className={cn(
                "items-start gap-3 px-2.5 py-2",
                selected && "bg-muted"
              )}
              key={option.mode}
              onClick={() => setMode(option.mode)}
            >
              <span
                className={cn(
                  "mt-px flex size-7 shrink-0 items-center justify-center rounded-md",
                  option.mode === "full"
                    ? "bg-destructive/10 text-destructive"
                    : "bg-muted text-foreground"
                )}
              >
                <option.icon
                  aria-hidden
                  className="size-4"
                  strokeWidth={1.75}
                />
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-medium text-[13px] text-foreground leading-5">
                  {option.title}
                </span>
                <span className="text-muted-foreground text-xs leading-4">
                  {option.description}
                </span>
              </span>
              {selected ? (
                <Tick02Icon
                  aria-hidden
                  className="mt-[3px] size-3.5 text-foreground"
                  strokeWidth={1.75}
                />
              ) : null}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

type ModelOption = {
  codingAgent?: CodeAgentSelection;
  label: string;
  model: Pick<
    ProviderModelOption,
    "id" | "name" | "provider" | "providerLabel"
  >;
  providerLabel: string;
  value: string;
};

const NO_CODING_AGENTS: CodingAgentProviderSummary[] = [];

/**
 * The configured models, and the one a session runs on with no pick: the
 * default profile's model. The provider is named only when there are several.
 */
function useModelOptions(): {
  options: ModelOption[];
  requiresAgentChoice: boolean;
  profileModel: string | null;
} {
  const { models } = useAppContext();
  const { user } = useAuth();
  const { data: profiles = [] } = useProfilesQuery();
  const profileModel = findDefaultProfile(profiles)?.model ?? null;

  const isPlatformAdmin = user?.isPlatformAdmin === true;

  const { data: catalog } = useCodingAgentProvidersQuery({
    enabled: isPlatformAdmin,
  });

  const codingAgents = isPlatformAdmin
    ? (catalog?.providers ?? NO_CODING_AGENTS)
    : NO_CODING_AGENTS;

  return useMemo(() => {
    // With no native provider the API returns the setup catalog.
    const groups = groupModelsByProvider(
      models?.providers.length ||
        models?.currentProviderId ||
        !codingAgents.length
        ? (models?.models ?? [])
        : []
    );

    const nakamaOptions: ModelOption[] = groups.flatMap((group) =>
      group.models.map((model) => ({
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

    const agentOptions: ModelOption[] = codingAgents.flatMap((provider) => {
      const {
        providerId,
        providerLabel,
        models: enabled,
      } = codingAgentModelGroup(provider);

      return enabled.map((model) => ({
        codingAgent: { agent: provider.agent, modelId: model.id },
        label: `${model.name} · ${providerLabel}`,
        model,
        providerLabel,
        value: encodeModelSelection(providerId, model.id),
      }));
    });

    return {
      options: [...nakamaOptions, ...agentOptions],
      requiresAgentChoice: !nakamaOptions.length && agentOptions.length > 0,
      profileModel: effectiveProfileModelSelection(
        profileModel,
        groups,
        models?.currentProviderId
      ),
    };
  }, [codingAgents, models, profileModel]);
}

/** Picks the new session's model. */
function ModelPicker({
  onChange,
  options,
  value,
}: {
  onChange: (value: string) => void;
  options: ModelOption[];
  value: string | null;
}) {
  const navigate = useNavigate();
  const { activeOrg, user } = useAuth();
  const [open, setOpen] = useState(false);
  const current = options.find((option) => option.value === value);

  const pick = (next: string) => {
    onChange(next);
    setOpen(false);
  };

  // Keys 1-9 pick the first nine models, in the order the list shows them.
  const selectByNumberKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const option = /^[1-9]$/.test(event.key)
      ? options[Number(event.key) - 1]
      : undefined;

    if (option && !(event.altKey || event.ctrlKey || event.metaKey)) {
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
            className={cn(
              COMPOSER_PICKER_CLASS,
              "min-w-0 transition-colors hover:bg-muted/60 data-popup-open:bg-muted/60"
            )}
            disabled={options.length === 0}
            type="button"
          />
        }
      >
        <span className="truncate">{current?.label ?? "Model"}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="max-h-96 w-75 overflow-y-auto"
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
                <div className="flex h-8 items-center px-2 font-medium text-muted-foreground text-xs">
                  {option.providerLabel}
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
                    <kbd className="flex h-5 min-w-5 items-center justify-center rounded-[4px] border border-border px-1 font-mono text-[11px] text-muted-foreground leading-none">
                      {index + 1}
                    </kbd>
                  ) : null}
                </span>
              </DropdownMenuItem>
            </Fragment>
          );
        })}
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

/**
 * Code mode new session. It starts a code chat in the picked project and opens
 * it in the chat page, which sends the task.
 */
export function CodeModeNewSession() {
  const { active } = useCodeProjects();
  const [task, setTask] = useState("");
  const canPreview = Boolean(window.nakamaDesktop?.codeBrowser);
  const [previewUrl, setPreviewUrl] = useState("");
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const {
    options: modelOptions,
    profileModel,
    requiresAgentChoice,
  } = useModelOptions();

  const [pickedModel, setPickedModel] = useState<string | null>(null);

  // The pick, while it is still configured. With none, the session runs on
  // the profile's model, as an agent chat does, so none is sent.
  const picked = modelOptions.find((option) => option.value === pickedModel);
  const model = picked?.value ?? null;

  const lostAgentPick =
    !picked && Boolean(pickedModel?.startsWith(CODING_AGENT_PROVIDER_PREFIX));

  const start = useMutation({
    mutationFn: async ({
      selection,
      projectPath,
    }: {
      selection?: CodeAgentSelection | string;
      projectPath: string;
      task: string;
      previewUrl?: string;
    }) => {
      const session = await client.createCodeSession(projectPath, selection);

      return { projectPath, session };
    },
    onSuccess: ({ projectPath, session }, variables) => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.codeSessions(projectPath),
      });
      // The task as it was sent, not what the box holds now.
      queueCodeTask(session.sessionId, variables.task, variables.previewUrl);
      navigate(buildChatPath(session.profileId, session.sessionId));
    },
  });

  const canStart =
    Boolean(active && task.trim()) &&
    !start.isPending &&
    !lostAgentPick &&
    (!requiresAgentChoice || Boolean(picked));

  const submit = () => {
    if (active && canStart) {
      start.mutate({
        selection: picked?.codingAgent ?? picked?.value,
        projectPath: active.absolutePath,
        previewUrl: canPreview ? previewUrl.trim() : undefined,
        task: task.trim(),
      });
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="app-shell-header hidden px-4 sm:flex">
        <h1 className="min-w-0 truncate px-1 font-semibold text-[15px] text-foreground tracking-tight">
          New session
        </h1>
      </header>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-4 pb-16 sm:px-8">
        <h2 className="mb-6 text-center font-semibold text-[28px] text-foreground tracking-tight">
          What should we work on?
        </h2>
        <div className="flex w-full max-w-160 flex-col gap-2 rounded-[14px] border border-border bg-card px-3 pt-2.5 pb-2 shadow-xs">
          <textarea
            aria-label="Task"
            className="field-sizing-content max-h-60 min-h-10 w-full resize-none bg-transparent text-foreground text-sm leading-normal outline-none placeholder:text-muted-foreground"
            onChange={(event) => setTask(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                submit();
              }
            }}
            placeholder={
              active ? `What should ${active.name} build?` : "Describe a task"
            }
            value={task}
          />
          <div className="flex items-center gap-1.5">
            <Button
              aria-label="Attach files"
              className="-ml-1 text-muted-foreground"
              disabled
              size="icon-sm"
              title="Attach files"
              type="button"
              variant="ghost"
            >
              <Add01Icon aria-hidden className="size-3.5" />
            </Button>
            <ModelPicker
              onChange={setPickedModel}
              options={modelOptions}
              value={lostAgentPick ? null : (model ?? profileModel)}
            />
            {picked?.codingAgent ? null : <PermissionPicker />}
            <button
              aria-label="Start session"
              className="ml-auto flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground disabled:opacity-50"
              disabled={!canStart}
              onClick={submit}
              title="Start session"
              type="button"
            >
              <ArrowUp02Icon aria-hidden className="size-3.5" />
            </button>
          </div>
        </div>
        {canPreview && (
          <label className="mt-4 flex w-full max-w-160 flex-col gap-1 text-sm">
            Preview URL
            <input
              className="rounded-md border bg-background px-3 py-2"
              disabled={start.isPending}
              onChange={(event) => setPreviewUrl(event.target.value)}
              placeholder="http://127.0.0.1:3000"
              type="url"
              value={previewUrl}
            />
          </label>
        )}
        {lostAgentPick ? (
          <p className="mt-2 text-destructive text-sm" role="alert">
            This agent or model is no longer available. Pick a model again.
          </p>
        ) : null}
        {start.isError ? (
          <p className="mt-2 text-destructive text-sm" role="alert">
            {formatError(start.error)}
          </p>
        ) : null}
      </div>
    </div>
  );
}
