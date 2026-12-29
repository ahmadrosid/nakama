import type { MessageContentPart } from "@nakama/core/contract";
import type { FileUIPart } from "@/lib/ai-ui-types";

export const LONG_PASTE_WORD_THRESHOLD = 300;

const PASTED_TEXT_FILENAME_RE = /^Pasted text \((\d+) words\)\.txt$/;

export function normalizePastedText(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

export function countWords(text: string): number {
  const normalized = normalizePastedText(text).trim();

  if (!normalized) {
    return 0;
  }

  return normalized.split(/\s+/).filter(Boolean).length;
}

function pastedTextFilename(wordCount: number): string {
  return `Pasted text (${wordCount} words).txt`;
}

export function createPastedTextFile(text: string): File {
  const normalized = normalizePastedText(text);
  const wordCount = countWords(normalized);

  return new File([normalized], pastedTextFilename(wordCount), {
    type: "text/plain",
  });
}

export function isPastedTextDocument(
  filename: string,
  mediaType: string
): boolean {
  return (
    mediaType.startsWith("text/plain") && PASTED_TEXT_FILENAME_RE.test(filename)
  );
}

export function wordCountFromPastedFilename(filename: string): number | null {
  const match = filename.match(PASTED_TEXT_FILENAME_RE);

  if (!match) {
    return null;
  }

  return Number.parseInt(match[1]!, 10);
}

const DESCRIPTION_FILENAME_RE = /^(Issue|Pull request) (\d+) description\.md$/;

export type DescriptionKind = "Issue" | "Pull request";

/** Names the file that carries an issue or pull request description. */
export function descriptionFilename(
  kind: DescriptionKind,
  number: number
): string {
  return `${kind} ${number} description.md`;
}

export function descriptionFromFilename(
  filename: string
): { kind: DescriptionKind; number: number } | null {
  const match = filename.match(DESCRIPTION_FILENAME_RE);

  if (!match) {
    return null;
  }

  return {
    kind: match[1] === "Issue" ? "Issue" : "Pull request",
    number: Number.parseInt(match[2]!, 10),
  };
}

export interface DisplayDocument {
  /** Present for persisted `document_ref` parts; fetch content via `/v1/attachments/{id}/content`. */
  attachmentId?: string;
  filename: string;
  mediaType: string;
  /** Present for inline/fresh `document` parts (a `data:` URL). */
  url?: string;
}

export function documentDisplayFromContentPart(
  part: Extract<MessageContentPart, { type: "document" | "document_ref" }>
): DisplayDocument {
  if (part.type === "document_ref") {
    return {
      attachmentId: part.attachmentId,
      filename: part.filename,
      mediaType: part.mediaType,
    };
  }

  return {
    filename: part.filename,
    mediaType: part.mediaType,
    url: `data:${part.mediaType};base64,${part.data}`,
  };
}

export function documentDisplayFromFilePart(file: FileUIPart): DisplayDocument {
  return {
    filename: file.filename?.trim() || "document",
    mediaType: file.mediaType ?? "",
    url: file.url,
  };
}
