import { describe, expect, test } from "bun:test";
import { parseSkillMarkdown } from "./parse";

describe("parseSkillMarkdown", () => {
  test("rejects missing frontmatter", () => {
    expect(() =>
      parseSkillMarkdown("# No frontmatter", "/tmp/SKILL.md")
    ).toThrow("YAML frontmatter");
  });
});
