import { NakamaApiError } from "./api-error";
import type {
  DocumentAttachment,
  MessageContentPart,
  ProviderName,
} from "./contract";

export type DocumentTextParser = (
  document: DocumentAttachment
) => string | Promise<string>;

const DOCX_MEDIA_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const XLSX_MEDIA_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const XLS_MEDIA_TYPE = "application/vnd.ms-excel";

const XLSM_MEDIA_TYPE = "application/vnd.ms-excel.sheet.macroEnabled.12";

const XLSB_MEDIA_TYPE = "application/vnd.ms-excel.sheet.binary.macroEnabled.12";

function decodeDocumentText(data: string): string {
  return Buffer.from(data, "base64").toString("utf8");
}

async function parseWithAnydoc(document: DocumentAttachment): Promise<string> {
  const { convertDocumentBytes } = await import("./anydoc-text");

  const { text, truncated } = await convertDocumentBytes(
    Buffer.from(document.data, "base64"),
    {
      filename: document.filename,
      mediaType: document.mediaType,
    }
  );

  if (!text) {
    return "No extractable text was found. OCR is not supported.";
  }

  if (truncated) {
    return `${text}\n\n[Extracted text was truncated.]`;
  }

  return text;
}

const BUILTIN_DOCUMENT_TEXT_PARSERS = {
  "application/pdf": parseWithAnydoc,
  "text/csv": (document) => decodeDocumentText(document.data),
  "text/markdown": (document) => decodeDocumentText(document.data),
  "text/plain": (document) => decodeDocumentText(document.data),
  [DOCX_MEDIA_TYPE]: parseWithAnydoc,
  [XLSX_MEDIA_TYPE]: parseWithAnydoc,
  [XLS_MEDIA_TYPE]: parseWithAnydoc,
  [XLSM_MEDIA_TYPE]: parseWithAnydoc,
  [XLSB_MEDIA_TYPE]: parseWithAnydoc,
} satisfies Record<string, DocumentTextParser>;

const NATIVE_DOCUMENT_MEDIA_TYPES: Record<ProviderName, ReadonlySet<string>> = {
  anthropic: new Set([
    "application/pdf",
    "text/plain",
    "text/csv",
    DOCX_MEDIA_TYPE,
  ]),
  api_route: new Set<string>(),
  cerebras: new Set<string>(),
  chatgpt: new Set([
    "application/pdf",
    "text/plain",
    "text/csv",
    DOCX_MEDIA_TYPE,
  ]),
  cheaper_inference: new Set<string>(),
  cloudflare: new Set<string>(),
  // Command Code accepts text and image parts only; documents go through the
  // local text parser.
  command_code: new Set<string>(),
  deepseek: new Set<string>(),
  doubao: new Set<string>(),
  fireworks: new Set<string>(),
  gemini: new Set([
    "application/pdf",
    "text/plain",
    "text/csv",
    DOCX_MEDIA_TYPE,
  ]),
  groq: new Set<string>(),
  meta: new Set<string>(),
  minimax: new Set<string>(),
  minimax_cn: new Set<string>(),
  mistral: new Set<string>(),
  moonshot: new Set<string>(),
  moonshot_cn: new Set<string>(),
  nakama_cloud: new Set<string>(),
  netra: new Set<string>(),
  ollama: new Set<string>(),
  openai: new Set([
    "application/pdf",
    "text/plain",
    "text/csv",
    DOCX_MEDIA_TYPE,
  ]),
  openai_compatible: new Set<string>(),
  opencode_go: new Set<string>(),
  openrouter: new Set([
    "application/pdf",
    "text/plain",
    "text/csv",
    DOCX_MEDIA_TYPE,
  ]),
  perplexity: new Set<string>(),
  qwen: new Set<string>(),
  qwen_cn: new Set<string>(),
  standardcompute: new Set<string>(),
  together: new Set<string>(),
  vercel_ai_gateway: new Set<string>(),
  xai: new Set<string>(),
  xai_oauth: new Set<string>(),
  xiaomi: new Set<string>(),
  zhipu: new Set<string>(),
  zhipu_cn: new Set<string>(),
};

export function findDocumentTextParser(
  mediaType: string
): DocumentTextParser | undefined {
  return Object.entries(BUILTIN_DOCUMENT_TEXT_PARSERS).find(
    ([candidate]) => candidate === mediaType
  )?.[1];
}

export function providerSupportsNativeDocument(
  provider: ProviderName,
  mediaType: string
): boolean {
  return NATIVE_DOCUMENT_MEDIA_TYPES[provider].has(mediaType);
}

export async function resolveDocumentPartForProvider(
  part: Extract<MessageContentPart, { type: "document" }>,
  provider: ProviderName
): Promise<MessageContentPart> {
  if (providerSupportsNativeDocument(provider, part.mediaType)) {
    return part;
  }

  const parser = findDocumentTextParser(part.mediaType);

  if (parser) {
    const text = await parser({
      data: part.data,
      filename: part.filename,
      mediaType: part.mediaType,
    });

    return {
      text: `[File: ${part.filename}]\n${text}`,
      type: "text",
    };
  }

  throw new NakamaApiError(
    `Provider "${provider}" does not support ${part.mediaType} documents natively.`,
    400
  );
}

export async function resolveUserContentForProvider(
  content: string | MessageContentPart[],
  provider: ProviderName
): Promise<string | MessageContentPart[]> {
  if (Array.isArray(content)) {
    const resolved: MessageContentPart[] = [];

    for (const part of content) {
      if (part.type === "document") {
        resolved.push(await resolveDocumentPartForProvider(part, provider));
        continue;
      }

      resolved.push(part);
    }

    return resolved;
  }

  return content;
}

export function toAnthropicDocumentBlock(
  part: Extract<MessageContentPart, { type: "document" }>
) {
  return {
    source: {
      data: part.data,
      media_type: part.mediaType,
      type: "base64",
    },
    type: "document",
  };
}

export function toOpenAIResponsesDocumentBlock(
  part: Extract<MessageContentPart, { type: "document" }>,
  toDataUrl: (mediaType: string, base64: string) => string
) {
  return {
    file_data: toDataUrl(part.mediaType, part.data),
    filename: part.filename,
    type: "input_file",
  };
}
