import type { ThinkingEffort } from "@nakama/core/contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowUp02Icon } from "hugeicons-react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  AttachMenu,
  ProjectPicker,
  RunsOnPicker,
} from "@/components/CodeModeComposerMenus";
import { ModelPicker, useModelOptions } from "@/components/CodeModeModelPicker";
import { useCodeProjects } from "@/components/CodeModeSidebar";
import { buildChatPath } from "@/lib/chat-history";
import { client, formatError } from "@/lib/client";
import {
  codingAgentChoice,
  effortFor,
  isCycleShortcut,
  nextOf,
  queueCodeTask,
  useCodeBackground,
} from "@/lib/code-mode";
import { queryKeys } from "@/lib/query-keys";

// Small stars over the art, by position in the column.
const STARS = [
  { amber: true, left: "8%", opacity: 0.8, size: 3, top: "9%" },
  { amber: false, left: "19%", opacity: 0.4, size: 2, top: "22%" },
  { amber: true, left: "31%", opacity: 0.6, size: 2, top: "6%" },
  { amber: false, left: "43%", opacity: 0.5, size: 3, top: "16%" },
  { amber: true, left: "57%", opacity: 0.5, size: 2, top: "8%" },
  { amber: false, left: "66%", opacity: 0.35, size: 2, top: "24%" },
  { amber: true, left: "74%", opacity: 0.7, size: 3, top: "5%" },
  { amber: true, left: "13%", opacity: 0.45, size: 2, top: "41%" },
  { amber: false, left: "88%", opacity: 0.45, size: 3, top: "33%" },
  { amber: false, left: "5%", opacity: 0.3, size: 2, top: "58%" },
  { amber: true, left: "93%", opacity: 0.5, size: 2, top: "55%" },
  { amber: true, left: "50%", opacity: 0.4, size: 2, top: "28%" },
];

/** The art picked in Code mode settings. It is night art, so dark theme only. */
function CodeBackground() {
  const { background, opacity } = useCodeBackground();

  if (!background) {
    return null;
  }

  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0 hidden dark:block"
    >
      <div className="absolute inset-0" style={{ opacity: opacity / 100 }}>
        <div
          className="absolute inset-0 bg-center bg-cover bg-no-repeat"
          style={{ backgroundImage: `url(${background.src})` }}
        />
        {STARS.map((star) => (
          <span
            className={`absolute ${star.amber ? "bg-primary" : "bg-foreground"}`}
            key={`${star.left}-${star.top}`}
            style={{
              height: star.size,
              left: star.left,
              opacity: star.opacity,
              top: star.top,
              width: star.size,
            }}
          />
        ))}
      </div>
      <div className="absolute inset-0 bg-linear-to-b from-85% from-transparent to-background" />
    </div>
  );
}

/**
 * Code mode new session. It starts a code chat in the picked project and opens
 * it in the chat page, which sends the task.
 */
export function CodeModeNewSession() {
  const { active, projects } = useCodeProjects();
  const [task, setTask] = useState("");
  const canPreview = Boolean(window.nakamaDesktop?.codeBrowser);
  const [previewUrl, setPreviewUrl] = useState("");
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const {
    options: modelOptions,
    profileEffort,
    profileModel,
  } = useModelOptions();

  const [pickedModel, setPickedModel] = useState<string | null>(null);
  const [pickedEffort, setPickedEffort] = useState<ThinkingEffort | null>(null);

  // The pick, while it is still configured. With none, the session runs on
  // the profile's model, as an agent chat does, so none is sent.
  const model =
    modelOptions.find((option) => option.value === pickedModel)?.value ?? null;

  const shownModel = model ?? profileModel;

  const shownOption = modelOptions.find(
    (option) => option.value === shownModel
  );

  const effort = effortFor(shownOption, pickedEffort ?? profileEffort);

  // Cmd+Shift+M (Ctrl+Shift+M off a Mac) cycles the models, and
  // Cmd+Shift+E cycles the effort of the one shown.
  useEffect(() => {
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
  }, [effort, modelOptions, shownModel, shownOption]);

  const start = useMutation({
    mutationFn: async ({
      model: sessionModel,
      projectPath,
      thinkingEffort,
    }: {
      model: string | null;
      projectPath: string;
      task: string;
      previewUrl?: string;
      thinkingEffort?: ThinkingEffort;
    }) => {
      const codingAgent = codingAgentChoice(sessionModel);

      const session = await client.createCodeSession(
        projectPath,
        codingAgent ? undefined : (sessionModel ?? undefined),
        codingAgent ?? undefined,
        codingAgent ? undefined : thinkingEffort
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

  const canStart = Boolean(active && task.trim()) && !start.isPending;

  const submit = () => {
    if (active && canStart) {
      start.mutate({
        model,
        projectPath: active.absolutePath,
        previewUrl: canPreview ? previewUrl.trim() : undefined,
        task: task.trim(),
        // With no pick the session follows the profile's effort, so none is sent.
        thinkingEffort: pickedEffort && effort ? effort : undefined,
      });
    }
  };

  return (
    <div className="relative isolate flex min-h-0 flex-1 flex-col overflow-hidden">
      <CodeBackground />
      <header className="app-shell-header relative hidden bg-background/60 px-4 backdrop-blur sm:flex">
        <h1 className="min-w-0 truncate px-1 font-semibold text-[15px] text-foreground tracking-tight">
          New session
        </h1>
      </header>
      <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-4 pb-16 sm:px-8">
        <h2 className="mb-6 text-center font-semibold text-[28px] text-foreground tracking-tight">
          What should we work on?
        </h2>
        <div className="flex w-full max-w-160 flex-col gap-1.5">
          <div className="flex w-full flex-col gap-2 rounded-[14px] border border-border bg-card px-3 dark:bg-background pt-2.5 pb-2 shadow-xs">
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
              <AttachMenu />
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
          <div className="flex items-center gap-1 px-1">
            <ProjectPicker active={active} projects={projects} />
            <RunsOnPicker />
            <ModelPicker
              effort={effort}
              onChange={setPickedModel}
              onEffortChange={setPickedEffort}
              options={modelOptions}
              value={shownModel}
            />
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
        {start.isError ? (
          <p className="mt-2 text-destructive text-sm" role="alert">
            {formatError(start.error)}
          </p>
        ) : null}
      </div>
    </div>
  );
}
