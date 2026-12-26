import type { CodePermissionMode, CodingAgentId } from "@nakama/core/contract";
import { isThinkingEffort } from "@nakama/core/thinking-effort";
import { Button } from "@nakama/ui/button";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp02Icon } from "hugeicons-react";
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { useNavigate } from "react-router-dom";
import {
  AttachMenu,
  PlanModeButton,
  PreviewUrlField,
  ProjectPicker,
  RunsOnPicker,
} from "@/components/CodeModeComposerMenus";
import { ModelPicker, useModelOptions } from "@/components/CodeModeModelPicker";
import { useCodeProjects } from "@/components/CodeModeSidebar";
import { ChatSkillPicker } from "@/components/chat/chat-skill-picker";
import type { FileUIPart } from "@/lib/ai-ui-types";
import {
  type ComposerSuggestion,
  filterReservedSlashCommands,
  findActiveSkillSlashRange,
  replaceSlashRangeWithReservedCommand,
} from "@/lib/chat-composer-skills";
import { buildChatPath } from "@/lib/chat-history";
import { client, formatError } from "@/lib/client";
import {
  codingAgentChoice,
  effortFor,
  isCycleShortcut,
  nextOf,
  queueCodeTask,
  selectCodeProject,
  useCodeWorktree,
} from "@/lib/code-mode";
import { queryKeys } from "@/lib/query-keys";
import { readFileAsDataUrl } from "@/lib/read-file-as-data-url";

/** The model and effort the session starts with, and the shortcuts that cycle them. */
function useModelChoice(shortcuts = true) {
  const {
    defaultModel,
    defaultPending,
    options: modelOptions,
    profileEffort,
  } = useModelOptions();

  const [pickedModel, setPickedModel] = useState<string | null>(null);
  const [pickedEffort, setPickedEffort] = useState<string | null>(null);

  // The pick, while it is still configured. With none, the session runs on
  // the profile's model, as an agent chat does, so none is sent. The server
  // cannot infer a coding agent, so a coding agent default is sent.
  const model =
    modelOptions.find((option) => option.value === pickedModel)?.value ??
    (codingAgentChoice(defaultModel) ? defaultModel : null);

  const shownModel = model ?? defaultModel;

  const shownOption = modelOptions.find(
    (option) => option.value === shownModel
  );

  const effort = effortFor(shownOption, pickedEffort, profileEffort);

  // Cmd+Shift+M (Ctrl+Shift+M off a Mac) cycles the models, and
  // Cmd+Shift+E cycles the effort of the one shown.
  useEffect(() => {
    if (!shortcuts) {
      return;
    }

    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (isCycleShortcut(event, "KeyM") && modelOptions.length > 1) {
        event.preventDefault();
        setPickedModel(
          nextOf(
            modelOptions.map((option) => option.value),
            shownModel
          ) ?? null
        );
      } else if (isCycleShortcut(event, "KeyE") && shownOption?.efforts) {
        event.preventDefault();
        setPickedEffort(
          nextOf(
            shownOption.efforts.map((option) => option.value),
            effort
          ) ?? null
        );
      }
    };

    window.addEventListener("keydown", onKeyDown);

    return () => window.removeEventListener("keydown", onKeyDown);
  }, [effort, modelOptions, shortcuts, shownModel, shownOption]);

  return {
    defaultPending,
    effort,
    model,
    modelOptions,
    pickedEffort,
    setPickedEffort,
    setPickedModel,
    shownModel,
  };
}

/** Creates the code chat. A coding agent takes its own model and effort. */
function createSession(
  projectPath: string,
  model: string | null,
  thinkingEffort: string | undefined,
  planMode = false,
  permissionMode: CodePermissionMode = "full",
  worktree = false
) {
  const codingAgent = codingAgentChoice(model);

  // A coding agent has neither setting. No value is build and full access.
  const isDefault = !!codingAgent || (!planMode && permissionMode === "full");

  const settings: [
    planMode?: boolean,
    permissionMode?: CodePermissionMode,
    worktree?: boolean,
  ] = isDefault ? [] : [planMode, permissionMode];

  if (worktree) {
    settings[2] = true;
  }

  return client.createCodeSession(
    projectPath,
    codingAgent ? undefined : (model ?? undefined),
    codingAgent ? { ...codingAgent, effort: thinkingEffort } : undefined,
    codingAgent || !isThinkingEffort(thinkingEffort)
      ? undefined
      : thinkingEffort,
    ...settings
  );
}

interface CommandSource {
  agent: CodingAgentId;
  /** Null for a session from scratch. */
  projectPath: string | null;
}

function commandSource(
  model: string | null,
  projectPath: string | null
): CommandSource | null {
  const choice = codingAgentChoice(model);

  return choice ? { agent: choice.agent, projectPath } : null;
}

/** The coding agent's slash commands, for a task that starts with `/`. */
function useCommandPicker(
  source: CommandSource | null,
  value: string,
  onChange: (value: string) => void
) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [cursor, setCursor] = useState(0);
  const [closed, setClosed] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const range = closed ? null : findActiveSkillSlashRange(value, cursor);

  // The agent reads a command only at the start of the task.
  const slash =
    source && range && !value.slice(0, range.start).trim() ? range : null;

  // The read starts the agent, so it waits for the first slash.
  const { data, error } = useQuery({
    enabled: Boolean(slash),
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

  const suggestions: ComposerSuggestion[] =
    slash && data
      ? filterReservedSlashCommands(slash.query, data.commands).map(
          (command) => ({ command, kind: "command" })
        )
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
      slash && (suggestions.length > 0 || !data) ? (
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
function TaskBox({
  canStart,
  children,
  commands,
  onChange,
  onSubmit,
  placeholder,
  value,
}: {
  canStart: boolean;
  /** The controls at the left of the send button. */
  children: ReactNode;
  /** Whose slash commands to offer. Null offers none. */
  commands: CommandSource | null;
  onChange: (value: string) => void;
  onSubmit: () => void;
  placeholder: string;
  value: string;
}) {
  const picker = useCommandPicker(commands, value, onChange);

  return (
    <div className="relative flex w-full flex-col gap-2 rounded-[14px] border border-border bg-card px-3 pt-2.5 pb-2 shadow-xs">
      {picker.picker}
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
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            onSubmit();
          }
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
          <ArrowUp02Icon aria-hidden className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

/**
 * Starts a code session about what the page shows, such as a pull request.
 * The chat page sends the task, with `context` after it and `contextFile` attached.
 */
export function SessionComposer({
  context,
  contextFile,
  placeholder,
  projectPath,
  prompts,
  shortcuts,
}: {
  /** Names what the task is about, for the session. */
  context: string;
  /** Markdown that goes with the task as an attachment. */
  contextFile: { filename: string; text: string } | null;
  placeholder: string;
  projectPath: string;
  /** Tasks the user can pick. A pick goes in the box and does not send. */
  prompts: readonly string[];
  /** False while the page hides the box. */
  shortcuts: boolean;
}) {
  const [task, setTask] = useState("");
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const {
    defaultPending,
    effort,
    model,
    modelOptions,
    pickedEffort,
    setPickedEffort,
    setPickedModel,
    shownModel,
  } = useModelChoice(shortcuts);

  const start = useMutation({
    mutationFn: async (_task: string) => {
      const files: FileUIPart[] = [];

      if (contextFile) {
        const { filename, text } = contextFile;
        const mediaType = "text/markdown";

        files.push({
          filename,
          mediaType,
          type: "file",
          url: await readFileAsDataUrl(
            new File([text], filename, { type: mediaType })
          ),
        });
      }

      // With no pick the session follows the profile's effort, so none is sent.
      const session = await createSession(
        projectPath,
        model,
        pickedEffort && effort ? effort : undefined
      );

      return { files, session };
    },
    onSuccess: ({ files, session }, sent) => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.codeSessions(projectPath),
      });
      queueCodeTask(
        session.sessionId,
        `${sent}\n\n${context}`,
        undefined,
        files
      );
      navigate(buildChatPath(session.profileId, session.sessionId));
    },
  });

  // A pick replaces another pick, and goes after what the user typed.
  const pickPrompt = (prompt: string) =>
    setTask((current) =>
      !current.trim() || prompts.includes(current)
        ? prompt
        : `${current.trimEnd()}\n${prompt}`
    );

  // The default model is unknown while the coding agents load.
  const canStart = Boolean(task.trim()) && !(start.isPending || defaultPending);

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap gap-2">
        {prompts.map((prompt) => (
          <Button
            className="rounded-full px-3 font-normal"
            disabled={start.isPending}
            key={prompt}
            onClick={() => pickPrompt(prompt)}
            size="sm"
            type="button"
            variant="outline"
          >
            {prompt}
          </Button>
        ))}
      </div>
      <TaskBox
        canStart={canStart}
        commands={commandSource(model, projectPath)}
        onChange={setTask}
        onSubmit={() => {
          if (canStart) {
            start.mutate(task.trim());
          }
        }}
        placeholder={placeholder}
        value={task}
      >
        {/* Holds the picker at the left: its own margin would center it. */}
        <div className="-ml-2 flex min-w-0">
          <ModelPicker
            effort={effort}
            onChange={setPickedModel}
            onEffortChange={setPickedEffort}
            options={modelOptions}
            value={shownModel}
          />
        </div>
      </TaskBox>
      {start.isError ? (
        <p className="text-destructive text-sm" role="alert">
          {formatError(start.error)}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Code mode new session. It starts a code chat in the picked project and opens
 * it in the chat page, which sends the task.
 */
export function CodeModeNewSession() {
  const { active, loading: projectsLoading, projects } = useCodeProjects();
  const [pickedScratch, setPickedScratch] = useState(false);
  // With no project yet, a session starts from scratch.
  const scratch = pickedScratch || (!projectsLoading && projects.length === 0);
  const [task, setTask] = useState("");
  const canPreview = Boolean(window.nakamaDesktop?.codeBrowser);
  const [previewUrl, setPreviewUrl] = useState("");
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [planMode, setPlanMode] = useState(false);

  const [permissionMode, setPermissionMode] =
    useState<CodePermissionMode>("full");

  const {
    defaultPending,
    effort,
    model,
    modelOptions,
    pickedEffort,
    setPickedEffort,
    setPickedModel,
    shownModel,
  } = useModelChoice();

  const start = useMutation({
    mutationFn: async ({
      model: sessionModel,
      projectPath: pickedPath,
      thinkingEffort,
      worktree: useWorktree,
    }: {
      model: string | null;
      /** Null starts from scratch, in a new empty folder. */
      projectPath: string | null;
      task: string;
      previewUrl?: string;
      thinkingEffort?: string;
      worktree: boolean;
    }) => {
      let projectPath = pickedPath;

      if (projectPath === null) {
        const { project } = await client.startScratchCodeProject();

        // The new folder is the project from now on, as an added one is.
        selectCodeProject(project.path);
        setPickedScratch(false);
        void queryClient.invalidateQueries({
          queryKey: queryKeys.codeProjects,
        });
        projectPath = project.absolutePath;
      }

      const session = await createSession(
        projectPath,
        sessionModel,
        thinkingEffort,
        planMode,
        permissionMode,
        useWorktree
      );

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

  const project = scratch ? null : active;
  const canUseWorktree = project?.isGit === true;
  const worktree = useCodeWorktree() && canUseWorktree;

  // The default model is unknown while the coding agents load. A session
  // with no pick would then start as a native chat with no provider.
  const canStart =
    Boolean((scratch || active) && task.trim()) &&
    !(start.isPending || defaultPending);

  const submit = () => {
    if (canStart) {
      start.mutate({
        model,
        projectPath: project?.absolutePath ?? null,
        previewUrl: canPreview ? previewUrl.trim() : undefined,
        task: task.trim(),
        // With no pick the session follows the profile's effort, so none is sent.
        thinkingEffort: pickedEffort && effort ? effort : undefined,
        worktree,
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
        <div className="flex w-full max-w-160 flex-col gap-1.5">
          <TaskBox
            canStart={canStart}
            commands={commandSource(model, project?.absolutePath ?? null)}
            onChange={setTask}
            onSubmit={submit}
            placeholder={
              project ? `What should ${project.name} build?` : "Describe a task"
            }
            value={task}
          >
            <AttachMenu
              canAsk={!codingAgentChoice(model)}
              mode={codingAgentChoice(model) ? "full" : permissionMode}
              onChange={setPermissionMode}
            />
          </TaskBox>
          <div className="flex items-center gap-1 px-1">
            <ProjectPicker
              active={active}
              onScratchChange={setPickedScratch}
              projects={projects}
              scratch={scratch}
            />
            <RunsOnPicker canUseWorktree={canUseWorktree} worktree={worktree} />
            <ModelPicker
              effort={effort}
              onChange={setPickedModel}
              onEffortChange={setPickedEffort}
              options={modelOptions}
              value={shownModel}
            />
            {codingAgentChoice(model) ? null : (
              <PlanModeButton
                disabled={start.isPending}
                onChange={setPlanMode}
                planMode={planMode}
              />
            )}
          </div>
        </div>
        {canPreview && (
          <PreviewUrlField
            disabled={start.isPending}
            onChange={setPreviewUrl}
            value={previewUrl}
          />
        )}
        {start.isError ? (
          <p className="mt-2 text-destructive text-sm" role="alert">
            {formatError(start.error)}
          </p>
        ) : null}
      </div>
    </div>
  );
}
