import { describe, expect, test } from "bun:test";
import type { KnowledgeBaseDocument } from "@nakama/core/contract";
import { knowledgeRows } from "@/components/soul-tools/knowledge-tab-panel.shared";

function document(
  id: string,
  filename: string,
  scope?: KnowledgeBaseDocument["scope"]
): KnowledgeBaseDocument {
  return {
    filename,
    id,
    mediaType: "text/markdown",
    scope,
    sizeBytes: 10,
    status: "ready",
    uploadedAt: "2026-12-01T00:00:00.000Z",
  };
}

describe("knowledgeRows", () => {
  test("lists every organization document once and marks the attached ones", () => {
    const rows = knowledgeRows(
      [
        document("p1", "notes.md", "profile"),
        document("o1", "handbook.pdf", "organization"),
      ],
      [document("o1", "handbook.pdf"), document("o2", "faq.md")]
    );

    expect(
      rows.map(({ attached, document, source }) => ({
        attached,
        id: document.id,
        source,
      }))
    ).toEqual([
      { attached: false, id: "o2", source: "organization" },
      { attached: true, id: "o1", source: "organization" },
      { attached: false, id: "p1", source: "profile" },
    ]);
  });

  test("treats a legacy document without a scope as a profile document", () => {
    const rows = knowledgeRows([document("p1", "notes.md")], []);

    expect(rows[0]?.source).toBe("profile");
  });
});
