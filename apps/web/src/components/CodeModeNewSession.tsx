import type {
  CodeAgentSelection,
  CodingAgentProviderSummary,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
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
  Tick02Icon,
} from "hugeicons-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useCodeProjects } from "@/components/CodeModeSidebar";
import {
  type CodeModelChoice,
  type CodeModelOption,
  CodeModelPicker,
} from "@/components/code-model-picker";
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
  codeAgentModels,
  codeModelEffort,
  codingAgentModelGroup,
  effectiveProfileModelSelection,
  encodeModelSelection,
  groupModelsByProvider,
} from "@/lib/models";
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

const NO_CODING_AGENTS: CodingAgentProviderSummary[] = [];

/**
 * The configured models, and the one a session runs on with no pick: the
 * default profile's model. The provider is named only when there are several.
 */
function useModelOptions(): {
  options: CodeModelOption[];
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

    const nakamaOptions: CodeModelOption[] = groups.flatMap((group) =>
      group.models.map((model) => ({
        model,
        sourceId: group.providerId,
        sourceLabel: group.providerLabel,
        value: encodeModelSelection(
          model.providerId ?? group.providerId,
          model.id
        ),
      }))
    );

    const installed = new Set(catalog?.installedAgents);

    const agentOptions: CodeModelOption[] = codingAgents.flatMap((provider) => {
      if (!installed.has(provider.agent)) {
        return [];
      }

      const {
        providerId,
        providerLabel,
        models: enabled,
      } = codingAgentModelGroup({
        ...provider,
        models: codeAgentModels(provider),
      });

      return enabled.map((model) => ({
        agent: {
          defaultEffort: provider.modelEfforts[model.id],
          id: provider.agent,
          model,
        },
        model,
        sourceId: providerId,
        sourceLabel: providerLabel,
        value: encodeModelSelection(providerId, model.id),
      }));
    });

    return {
      options: [...nakamaOptions, ...agentOptions],
      requiresAgentChoice: !nakamaOptions.length && codingAgents.length > 0,
      profileModel: effectiveProfileModelSelection(
        profileModel,
        groups,
        models?.currentProviderId
      ),
    };
  }, [catalog, codingAgents, models, profileModel]);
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

  const [choice, setChoice] = useState<CodeModelChoice | null>(null);

  // The pick, while it is still configured. With none, the session runs on
  // the profile's model, as an agent chat does, so none is sent.
  const picked = modelOptions.find((option) => option.value === choice?.value);

  const lostAgentPick =
    !picked && Boolean(choice?.value.startsWith(CODING_AGENT_PROVIDER_PREFIX));

  const fallback =
    !lostAgentPick && profileModel ? { value: profileModel } : null;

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
      let selection: CodeAgentSelection | string | undefined = picked?.value;

      if (picked?.agent) {
        selection = { agent: picked.agent.id, modelId: picked.model.id };
        const effort = codeModelEffort(picked.agent, choice?.effort)?.id;

        if (effort) {
          selection.effort = effort;
        }
      }

      start.mutate({
        selection,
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
            <CodeModelPicker
              choice={picked ? choice : fallback}
              onChange={setChoice}
              options={modelOptions}
            />
            {picked?.agent ? null : <PermissionPicker />}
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
