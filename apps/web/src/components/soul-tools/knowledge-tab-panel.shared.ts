import type { KnowledgeBaseDocument } from "@nakama/core/contract";
import { MAX_KNOWLEDGE_DOCUMENT_BYTES } from "@nakama/core/message-content";

export type KnowledgeScope = "all" | "profile" | "organization";

export type KnowledgeRow = {
  /** An organization document this profile can search. */
  attached: boolean;
  document: KnowledgeBaseDocument;
  source: "profile" | "organization";
};

/**
 * Profile documents, then every organization document. The profile list also
 * carries the organization documents attached to it, so those merge by id.
 */
export function knowledgeRows(
  profileDocuments: readonly KnowledgeBaseDocument[],
  organizationDocuments: readonly KnowledgeBaseDocument[]
): KnowledgeRow[] {
  const rows = new Map<string, KnowledgeRow>();

  for (const document of profileDocuments) {
    const source =
      document.scope === "organization" ? "organization" : "profile";

    rows.set(document.id, {
      attached: source === "organization",
      document,
      source,
    });
  }

  for (const document of organizationDocuments) {
    if (!rows.has(document.id)) {
      rows.set(document.id, {
        attached: false,
        document,
        source: "organization",
      });
    }
  }

  return [...rows.values()].sort((left, right) =>
    left.document.filename.localeCompare(right.document.filename)
  );
}

export function knowledgeCounts(
  rows: readonly KnowledgeRow[]
): Record<KnowledgeScope, number> {
  const organization = rows.filter(
    (row) => row.source === "organization"
  ).length;

  return {
    all: rows.length,
    organization,
    profile: rows.length - organization,
  };
}

export function knowledgeStatusLabel(row: KnowledgeRow): string {
  if (row.document.status === "failed") {
    return "Failed";
  }

  return row.source === "profile" || row.attached ? "Ready" : "Not attached";
}

export const KNOWLEDGE_MAX_MB = MAX_KNOWLEDGE_DOCUMENT_BYTES / (1024 * 1024);

/** The status bar's left side for one scope. */
export function knowledgeScopeSummary(
  scope: KnowledgeScope,
  counts: Record<KnowledgeScope, number>
): string {
  if (scope === "all") {
    return `All knowledge · ${counts.profile} profile · ${counts.organization} organization`;
  }

  return scope === "profile"
    ? `This profile · txt, md, csv, pdf, docx, zip · ${KNOWLEDGE_MAX_MB} MB max`
    : "Organization · managed by admins";
}
