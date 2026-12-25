import type { CodePermissionMode } from "@nakama/core/contract";
import { isThinkingEffort } from "@nakama/core/thinking-effort";
import { useEffect, useState } from "react";
import { useModelOptions } from "@/components/CodeModeModelPicker";
import { client } from "@/lib/client";
import {
  codingAgentChoice,
  effortFor,
  isCycleShortcut,
  nextOf,
} from "@/lib/code-mode";

/** The model and effort the session starts with, and the shortcuts that cycle them. */
export function useModelChoice(shortcuts = true) {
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
export function createSession(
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
