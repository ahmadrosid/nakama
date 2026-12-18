import { readRecord, readString } from "@/lib/json-readers";

export type WebSearchSiteState = "pending" | "loading" | "done";

export type WebSourceCardMode = "search" | "fetch";

export interface WebSearchSource {
  href?: string;
  title: string;
  url: string;
}

export interface WebSearchToolState {
  query: string | null;
  sources: WebSearchSource[];
  status: "running" | "done";
}

export interface WebFetchToolState {
  headerText: string | null;
  sources: WebSearchSource[];
  status: "running" | "done";
}

export function normalizeSourceUrl(url: string) {
  const trimmed = url.trim();
  const href = trimmed.startsWith("http") ? trimmed : `https://${trimmed}`;

  return { href, url: trimmed };
}

export function dedupeSources(sources: WebSearchSource[]): WebSearchSource[] {
  const seen = new Set<string>();
  const next: WebSearchSource[] = [];

  for (const source of sources) {
    const key = source.href ?? source.url;

    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    next.push(source);
  }

  return next;
}

/** The text blocks of an MCP tool result, joined. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- This parser accepts untrusted provider or tool output and decodes it at this boundary.
export function parseMcpTextContent(content: unknown): string | null {
  if (!Array.isArray(content)) {
    return null;
  }

  const parts: string[] = [];

  for (const entry of content) {
    const record = readRecord(entry);
    const text = readString(record?.text);

    if (record?.type === "text" && text) {
      parts.push(text);
    }
  }

  return parts.length > 0 ? parts.join("\n\n") : null;
}
