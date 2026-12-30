import type { CodePermissionMode, CodingAgentId } from "@nakama/core/contract";
import { MAX_ATTACHMENTS_PER_MESSAGE } from "@nakama/core/message-content";
import { isThinkingEffort } from "@nakama/core/thinking-effort";
import { useQueryClient } from "@tanstack/react-query";
import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useState,
} from "react";
import { useModelOptions } from "@/components/CodeModeModelPicker";
import type { FileUIPart } from "@/lib/ai-ui-types";
import { client } from "@/lib/client";
import { createClientId } from "@/lib/client-id";
import {
  codingAgentChoice,
  effortFor,
  isCycleShortcut,
  nextOf,
  selectCodeModel,
  useSelectedCodeModel,
} from "@/lib/code-mode";
import { prepareChatUploadFiles } from "@/lib/compress-image";
import { invalidateQueries } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";
import { readFileAsDataUrl } from "@/lib/read-file-as-data-url";

/** A pasted image, with the id its thumbnail uses for remove. */
export type PastedImage = FileUIPart & { id: string };

/** Whose slash commands the task box offers. */
export interface CommandSource {
  agent: CodingAgentId;
  /** Null for a session from scratch. */
  projectPath: string | null;
}

export function commandSource(
  model: string | null,
  projectPath: string | null
): CommandSource | null {
  const choice = codingAgentChoice(model);

  return choice ? { agent: choice.agent, projectPath } : null;
}

/** With no pick, whether there is no default to run on, and the list that failed. */
function missingDefault(
  { agents, native, noModel }: ReturnType<typeof useModelOptions>,
  pick: string | undefined
) {
  const missing = noModel && !pick;

  return { error: missing ? (agents.error ?? native.error) : null, missing };
}

/** The model and effort the session starts with, and the shortcuts that cycle them. */
export function useModelChoice(shortcuts = true) {
  const modelLists = useModelOptions();

  const {
    agents,
    defaultModel,
    native,
    options: modelOptions,
    profileDefault,
    profileEffort,
  } = modelLists;

  const pickedModel = useSelectedCodeModel();
  const [pickedEffort, setPickedEffort] = useState<string | null>(null);

  const queryClient = useQueryClient();

  // The profile's own model is not saved as a pick, so new sessions keep
  // following the profile when its model changes.
  const pickModel = useCallback(
    (value: string | null) =>
      selectCodeModel(value === profileDefault ? null : value),
    [profileDefault]
  );

  const configuredPick = modelOptions.find(
    (option) => option.value === pickedModel
  )?.value;

  // A pick from an earlier visit is not in the list until its models load.
  const pickMissing = pickedModel !== null && !configuredPick;
  const pickList = codingAgentChoice(pickedModel) ? agents : native;
  const pickPending = pickMissing && pickList.pending;

  // Its list did not load, so nobody knows if the pick is gone. The session
  // must not start on another model in its place.
  const pickError = pickMissing && !pickPending ? pickList.error : null;

  const noDefault = missingDefault(modelLists, configuredPick);

  // The pick, while it is still configured. With none, the session runs on
  // the profile's model, as an agent chat does, so none is sent. The server
  // cannot infer a coding agent, so a coding agent default is sent.
  const model =
    configuredPick ?? (codingAgentChoice(defaultModel) ? defaultModel : null);

  const shownModel = pickPending || pickError ? null : (model ?? defaultModel);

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
        pickModel(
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
  }, [effort, modelOptions, pickModel, shortcuts, shownModel, shownOption]);

  return {
    effort,
    model,
    modelError: pickError ?? noDefault.error,
    modelOptions,
    /** False with no model to run on, or while the picked one is unknown. */
    modelReady: !(noDefault.missing || pickPending || pickError),
    pickedEffort,
    retryModels: () =>
      void invalidateQueries(
        queryClient,
        queryKeys.health,
        queryKeys.models,
        queryKeys.codingAgentProviders
      ),
    setPickedEffort,
    setPickedModel: pickModel,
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
  worktree: boolean | { name: string } = false
) {
  const codingAgent = codingAgentChoice(model);

  // A coding agent has no permission mode. No value is build and full access.
  const permission = codingAgent ? undefined : permissionMode;

  const isDefault =
    !planMode && (permission === undefined || permission === "full");

  const settings: [
    planMode?: boolean,
    permissionMode?: CodePermissionMode,
    worktree?: boolean | { name: string },
  ] = isDefault ? [] : [planMode, permission];

  if (worktree) {
    settings[2] = worktree;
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

/** Image files from a clipboard event. Text pastes return an empty list. */
export function pastedImageFiles(event: {
  clipboardData: { items: DataTransferItemList };
}): File[] {
  const images: File[] = [];

  for (const item of event.clipboardData.items) {
    const file = item.kind === "file" ? item.getAsFile() : null;

    if (file?.type.startsWith("image/")) {
      images.push(file);
    }
  }

  return images;
}

/** Reads pasted images into data URLs, under the per-message limit. */
export async function addPastedImages({
  files,
  images,
  onChange,
  onError,
}: {
  files: PastedImage[];
  images: File[];
  onChange: Dispatch<SetStateAction<PastedImage[]>>;
  onError: (message: string | null) => void;
}): Promise<void> {
  const room = MAX_ATTACHMENTS_PER_MESSAGE - files.length;

  if (room <= 0) {
    onError(`At most ${MAX_ATTACHMENTS_PER_MESSAGE} images per task.`);

    return;
  }

  const kept = images.slice(0, room);

  onError(
    kept.length < images.length
      ? `At most ${MAX_ATTACHMENTS_PER_MESSAGE} images per task.`
      : null
  );

  try {
    const prepared = await prepareChatUploadFiles(kept);

    const parts: PastedImage[] = await Promise.all(
      prepared.map(async (file) => ({
        filename: file.name,
        id: createClientId(),
        mediaType: file.type,
        type: "file" as const,
        url: await readFileAsDataUrl(file),
      }))
    );

    onChange((current) => [...current, ...parts]);
  } catch (error) {
    onError(
      error instanceof Error ? error.message : "Could not read the image."
    );
  }
}
