import type { CodePermissionMode } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { cn } from "@nakama/ui/utils";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckListIcon, Wrench01Icon } from "hugeicons-react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  CodeFolderPlace,
  NewSessionBranch,
} from "@/components/CodeModeBranches";
import {
  AttachMenu,
  PermissionPicker,
  PICKER_CLASS,
  ProjectPicker,
} from "@/components/CodeModeComposerMenus";
import { ModelError, ModelPicker } from "@/components/CodeModeModelPicker";
import {
  commandSource,
  createSession,
  type PastedImage,
  useModelChoice,
} from "@/components/CodeModeNewSessionModel";
import { RunsOnPicker } from "@/components/CodeModeRunsOnPicker";
import { useCodeProjects } from "@/components/CodeModeSidebar";
import { TaskBox } from "@/components/CodeModeTaskBox";
import {
  CodePanelRows,
  SidePanelToggle,
} from "@/components/chat/attachment-detail-panel";
import { ChatAttachmentPanelProvider } from "@/context/chat-attachment-panel-context";
import { useAuth } from "@/context/use-auth";
import { useChatAttachmentPanel } from "@/context/use-chat-attachment-panel";
import type { FileUIPart } from "@/lib/ai-ui-types";
import { matchComposerPlanCommand } from "@/lib/chat-composer-skills";
import {
  buildChatPath,
  chatComposerDraftKey,
  storeComposerDraft,
} from "@/lib/chat-history";
import { pendingTaskMessages } from "@/lib/chat-stream";
import { client, formatError } from "@/lib/client";
import {
  codingAgentChoice,
  isCodeModeAvailable,
  queueCodeTask,
  selectCodeProject,
  useCodeWorktree,
} from "@/lib/code-mode";
import { useWorktreeStart } from "@/lib/code-worktrees";
import { queryKeys } from "@/lib/query-keys";
import { readFileAsDataUrl } from "@/lib/read-file-as-data-url";

type MessageList =
  typeof import("@/components/chat/chat-message-list").ChatMessageList;

/**
 * The chat's message list. Every page loads this module, so the list stays out
 * of it. Not `lazy`: that shows its fallback for 300 ms even when loaded.
 */
function useMessageList(): MessageList | null {
  const [list, setList] = useState<{ component: MessageList } | null>(null);

  useEffect(() => {
    import("@/components/chat/chat-message-list")
      .then(({ ChatMessageList }) => setList({ component: ChatMessageList }))
      // The task still starts; the chat page shows it.
      .catch(console.error);
  }, []);

  return list?.component ?? null;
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
    effort,
    model,
    modelError,
    modelOptions,
    modelReady,
    pickedEffort,
    retryModels,
    setPickedEffort,
    setPickedModel,
    shownModel,
  } = useModelChoice(shortcuts);

  const start = useMutation({
    mutationFn: async ({ planMode }: { planMode: boolean; task: string }) => {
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
        pickedEffort && effort ? effort : undefined,
        planMode
      );

      return { files, session };
    },
    onSuccess: ({ files, session }, { task: sent }) => {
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

  const planTask = matchComposerPlanCommand(task);
  const sentTask = planTask ?? task.trim();
  const canStart = Boolean(sentTask) && modelReady && !start.isPending;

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
            start.mutate({ planMode: planTask !== null, task: sentTask });
          }
        }}
        pending={start.isPending}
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
      <ModelError error={modelError} onRetry={retryModels} />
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
  const state = useNewSessionState();
  const { isPending, isSuccess, variables } = state.start;

  // Loaded before the first submit needs it.
  const MessageList = useMessageList();

  return (
    <ChatAttachmentPanelProvider
      sidePanelToggle={
        isCodeModeAvailable() ? <NewSessionPanelButton /> : undefined
      }
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="app-shell-header hidden gap-2 px-4 sm:flex">
          <h1 className="min-w-0 truncate px-1 font-semibold text-[15px] text-foreground tracking-tight">
            New session
          </h1>
          <div className="ml-auto flex shrink-0 items-center">
            <NewSessionPanelButton inPageHeader />
          </div>
        </header>
        {/* After a success the chat page is about to take over. */}
        {variables && (isPending || isSuccess) ? (
          <StartingSession
            files={variables.files}
            MessageList={MessageList}
            startedAt={state.start.submittedAt}
            state={state}
            task={variables.task}
          />
        ) : (
          <NewSessionBody {...state} />
        )}
      </div>
    </ChatAttachmentPanelProvider>
  );
}

/** Opens and closes the panel list. Its rows are off until a session starts. */
function NewSessionPanelButton({
  inPageHeader = false,
}: {
  /** Hides the button while a panel is open: the panel's header has it. */
  inPageHeader?: boolean;
}) {
  const { hide, isOpen, show } = useChatAttachmentPanel();

  if (!isCodeModeAvailable() || (inPageHeader && isOpen)) {
    return null;
  }

  return (
    <SidePanelToggle
      isOpen={isOpen}
      onClick={() =>
        isOpen
          ? hide()
          : show({
              bodyClassName: "flex min-h-0 flex-col p-0",
              content: (
                <CodePanelRows
                  simulator={Boolean(window.nakamaDesktop?.codeSimulator)}
                />
              ),
              id: "code-panels",
              title: "Panels",
            })
      }
    />
  );
}

/**
 * The sent task and the composer, laid out as the chat page shows them, until
 * that page opens.
 */
function StartingSession({
  files,
  MessageList,
  startedAt,
  state,
  task,
}: {
  files: FileUIPart[];
  MessageList: MessageList | null;
  startedAt: number;
  state: NewSessionState;
  task: string;
}) {
  const messages = useMemo(
    () => pendingTaskMessages(task, files, true),
    [files, task]
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col px-3 sm:px-6">
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {MessageList ? (
          <MessageList
            contentClassName="mx-auto w-full max-w-3xl px-4"
            messages={messages}
            readOnly
            streamActive
            turnStartedAt={new Date(startedAt).toISOString()}
          />
        ) : null}
      </div>
      <div className="mx-auto w-full max-w-3xl shrink-0 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:pt-4 sm:pb-4">
        <TaskBox
          canStart={false}
          commands={null}
          onChange={state.setFollowUp}
          onSubmit={() => undefined}
          pending
          placeholder="Do anything..."
          value={state.followUp}
        >
          {null}
        </TaskBox>
        {/* The session already starts with these, so they only show. */}
        <div className="flex min-w-0 items-center gap-1 px-1 pt-1.5" inert>
          {state.project ? (
            <CodeFolderPlace
              project={state.project.name}
              worktree={state.runsInWorktree}
            />
          ) : null}
          {state.project?.isGit && !state.worktree ? (
            <NewSessionBranch picked={state.picked} project={state.project} />
          ) : null}
          {codingAgentChoice(state.model) ? null : (
            <PermissionPicker
              canAsk={false}
              mode={state.permissionMode}
              onChange={state.setPermissionMode}
            />
          )}
          <div className="ml-auto flex min-w-0 justify-end">
            <ModelPicker
              effort={state.effort}
              onChange={state.setPickedModel}
              onEffortChange={state.setPickedEffort}
              options={state.modelOptions}
              value={state.shownModel}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

/** The state the new session page reads and sends on. */
function useNewSessionState() {
  const { active, loading: projectsLoading, projects } = useCodeProjects();
  const [pickedScratch, setPickedScratch] = useState(false);
  // With no project yet, a session starts from scratch.
  const scratch = pickedScratch || (!projectsLoading && projects.length === 0);
  const { activeOrg, user } = useAuth();
  const [task, setTask] = useState("");
  // Typed while the session starts. The chat page's composer opens with it.
  const [followUp, setFollowUp] = useState("");
  const [files, setFiles] = useState<PastedImage[]>([]);
  const canPreview = Boolean(window.nakamaDesktop?.codeBrowser);
  const [previewUrl, setPreviewUrl] = useState("");
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [planMode, setPlanMode] = useState(false);

  const [permissionMode, setPermissionMode] =
    useState<CodePermissionMode>("full");

  const {
    effort,
    model,
    modelError,
    modelOptions,
    modelReady,
    pickedEffort,
    retryModels,
    setPickedEffort,
    setPickedModel,
    shownModel,
  } = useModelChoice();

  const start = useMutation({
    mutationFn: async ({
      model: sessionModel,
      planMode: startsInPlan,
      projectPath: pickedPath,
      thinkingEffort,
      worktree: useWorktree,
    }: {
      files: FileUIPart[];
      model: string | null;
      planMode: boolean;
      /** Null starts from scratch, in a new empty folder. */
      projectPath: string | null;
      task: string;
      previewUrl?: string;
      thinkingEffort?: string;
      worktree: boolean | { name: string };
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
        startsInPlan,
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
      queueCodeTask(
        session.sessionId,
        variables.task,
        variables.previewUrl,
        variables.files
      );
      storeComposerDraft(
        chatComposerDraftKey(
          user?.id,
          activeOrg?.id,
          session.profileId,
          session.sessionId
        ),
        followUp
      );
      navigate(buildChatPath(session.profileId, session.sessionId));
    },
    // The task goes back in the box, with what was typed after it.
    onError: () => {
      if (followUp.trim()) {
        setTask((current) => `${current}\n\n${followUp}`.trim());
        setFollowUp("");
      }
    },
  });

  const project = scratch ? null : active;
  const { picked, pickWorktree } = useWorktreeStart(project?.path);
  const worktree = useCodeWorktree() && project?.isGit === true && !picked;

  // Until the model is ready, a session could start on the wrong one.
  const canStart =
    Boolean((scratch || active) && (task.trim() || files.length > 0)) &&
    modelReady &&
    !start.isPending;

  const submit = () => {
    if (canStart) {
      const planTask = matchComposerPlanCommand(task);

      // A bare `/plan` has no task to start on, so it only sets the mode.
      if (planTask === "" && files.length === 0) {
        setPlanMode(true);
        setTask("");

        return;
      }

      start.mutate({
        files,
        model,
        planMode: planMode || planTask !== null,
        projectPath: project?.absolutePath ?? null,
        previewUrl: canPreview ? previewUrl.trim() : undefined,
        task: planTask ?? task.trim(),
        // With no pick the session follows the profile's effort, so none is sent.
        thinkingEffort: pickedEffort && effort ? effort : undefined,
        worktree: picked ? { name: picked } : worktree,
      });
    }
  };

  return {
    active,
    canPreview,
    canStart,
    effort,
    files,
    followUp,
    picked,
    pickWorktree,
    model,
    modelError,
    modelOptions,
    permissionMode,
    pickedEffort,
    planMode,
    previewUrl,
    project,
    projects,
    retryModels,
    runsInWorktree: worktree || Boolean(picked),
    scratch,
    setFiles,
    setFollowUp,
    setPickedEffort,
    setPickedModel,
    setPermissionMode,
    setPickedScratch,
    setPlanMode,
    setPreviewUrl,
    setTask,
    shownModel,
    start,
    submit,
    task,
    worktree,
  };
}

type NewSessionState = ReturnType<typeof useNewSessionState>;

function NewSessionBody(state: NewSessionState) {
  const {
    active,
    canPreview,
    canStart,
    effort,
    files,
    picked,
    pickWorktree,
    model,
    modelError,
    modelOptions,
    permissionMode,
    planMode,
    previewUrl,
    project,
    projects,
    retryModels,
    scratch,
    setFiles,
    setPickedEffort,
    setPickedModel,
    setPermissionMode,
    setPickedScratch,
    setPlanMode,
    setPreviewUrl,
    setTask,
    shownModel,
    start,
    submit,
    task,
    worktree,
  } = state;

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-4 pb-16 sm:px-8">
      <h2 className="mb-6 text-center font-semibold text-[28px] text-foreground tracking-tight">
        What should we work on?
      </h2>
      <div className="flex w-full max-w-160 flex-col gap-1.5">
        <TaskBox
          attachments={{ files, onChange: setFiles }}
          canStart={canStart}
          commands={commandSource(model, project?.absolutePath ?? null)}
          onChange={setTask}
          onSubmit={submit}
          placeholder="Describe a task"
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
          <RunsOnPicker
            key={project?.absolutePath}
            onPick={pickWorktree}
            picked={picked}
            project={project}
            task={task}
            worktree={worktree}
          />
          {project?.isGit && !worktree ? (
            <NewSessionBranch picked={picked} project={project} />
          ) : null}
          <ModelPicker
            effort={effort}
            onChange={setPickedModel}
            onEffortChange={setPickedEffort}
            options={modelOptions}
            value={shownModel}
          />
          <button
            aria-pressed={planMode}
            className={cn(PICKER_CLASS, "shrink-0", planMode && "bg-muted")}
            disabled={start.isPending}
            onClick={() => setPlanMode(!planMode)}
            type="button"
          >
            {planMode ? (
              <CheckListIcon
                aria-hidden
                className="size-3.5 shrink-0"
                strokeWidth={1.75}
              />
            ) : (
              <Wrench01Icon
                aria-hidden
                className="size-3.5 shrink-0"
                strokeWidth={1.75}
              />
            )}
            {planMode ? "Plan" : "Build"}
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
      <ModelError error={modelError} onRetry={retryModels} />
      {start.isError ? (
        <p className="mt-2 text-destructive text-sm" role="alert">
          {formatError(start.error)}
        </p>
      ) : null}
    </div>
  );
}
