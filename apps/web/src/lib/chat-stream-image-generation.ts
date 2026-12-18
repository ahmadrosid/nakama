import { toArtifactsRelativePath } from "@nakama/core/channel-artifacts";
import type { ImageGenerationAspect } from "@/components/chat/ImageGeneration";
import type { ChatListItem } from "@/lib/chat-history";
import { readRecord, readString } from "@/lib/json-readers";

const GENERATE_IMAGE_TOOL_NAME = "generate_image";

type ImageGenerationToolStatus = "running" | "done" | "error";

export interface ImageGenerationToolState {
  artifactPath: string | null;
  aspect: ImageGenerationAspect;
  error: string | null;
  prompt: string;
  resolution: string;
  status: ImageGenerationToolStatus;
}

const DEFAULT_PROMPT = "a calm mountain lake at dawn";

const DEFAULT_SIZE = "1024x1024";

export function isGenerateImageTool(tool: string | undefined): boolean {
  return tool === GENERATE_IMAGE_TOOL_NAME;
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- The tool-call boundary supplies an unvalidated argument object.
function parseGenerateImagePrompt(input: unknown): string | null {
  const record = readRecord(input);

  if (!record) {
    return null;
  }

  return readString(record.prompt);
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- The tool-call boundary supplies an unvalidated argument object.
function parseGenerateImageSize(input: unknown): string | null {
  const record = readRecord(input);

  if (!record) {
    return null;
  }

  return readString(record.size);
}

/** Format tool size (`1024x1024`) as display resolution (`1024 × 1024`). */
function formatImageGenerationResolution(size: string | null): string {
  const normalized = (size ?? DEFAULT_SIZE).trim().toLowerCase();

  if (!normalized || normalized === "auto") {
    return normalized === "auto" ? "auto" : "1024 × 1024";
  }

  const match = normalized.match(/^(\d+)\s*[x×]\s*(\d+)$/i);

  if (!match) {
    return size?.trim() || "1024 × 1024";
  }

  return `${match[1]} × ${match[2]}`;
}

function imageGenerationAspectFromSize(
  size: string | null
): ImageGenerationAspect {
  const normalized = (size ?? DEFAULT_SIZE).trim().toLowerCase();
  const match = normalized.match(/^(\d+)\s*[x×]\s*(\d+)$/i);

  if (!match) {
    return "square";
  }

  const width = Number(match[1]);
  const height = Number(match[2]);

  if (!(width > 0 && height > 0)) {
    return "square";
  }

  if (width === height) {
    return "square";
  }

  return width > height ? "landscape" : "portrait";
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Error causes may come from browser or network code and are narrowed by this handler.
function parseGenerateImageError(result: unknown): string | null {
  const record = readRecord(result);

  if (!record) {
    return null;
  }

  return readString(record.error);
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- This parser decodes a field from an external tool result.
function parseGenerateImagePath(result: unknown): string | null {
  const record = readRecord(result);

  if (!record) {
    return null;
  }

  const path = readString(record.path);

  if (!path) {
    return null;
  }

  return toArtifactsRelativePath(path) ?? path.replace(/^\.\//, "");
}

export function buildGenerateImageToolState(
  item: ChatListItem
): ImageGenerationToolState {
  const prompt = parseGenerateImagePrompt(item.toolInput) ?? DEFAULT_PROMPT;
  const size = parseGenerateImageSize(item.toolInput);
  const resolution = formatImageGenerationResolution(size);
  const aspect = imageGenerationAspectFromSize(size);

  if (item.toolStatus === "running") {
    return {
      artifactPath: null,
      aspect,
      error: null,
      prompt,
      resolution,
      status: "running",
    };
  }

  const error = parseGenerateImageError(item.toolResult);

  if (error) {
    return {
      artifactPath: null,
      aspect,
      error,
      prompt,
      resolution,
      status: "error",
    };
  }

  const relativePath = parseGenerateImagePath(item.toolResult);

  if (!relativePath) {
    return {
      artifactPath: null,
      aspect,
      error: "Image generation returned no path.",
      prompt,
      resolution,
      status: "error",
    };
  }

  return {
    artifactPath: relativePath,
    aspect,
    error: null,
    prompt,
    resolution,
    status: "done",
  };
}

export function shouldRenderGenerateImageToolRow(
  message: ChatListItem
): boolean {
  return isGenerateImageTool(message.tool);
}
