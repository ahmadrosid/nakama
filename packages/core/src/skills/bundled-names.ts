export const DEFAULT_BUNDLED_SKILL_NAMES = [
  "create-automation",
  "manage-skills",
  "skill-installer",
  "update-profile-memory",
  "archive-profile-memory",
  "artifact-design",
  "slide-deck-design",
  "composio-integrations",
  "nakama-guide",
  "grounded-research",
] as const;

export const SUPER_NAKAMA_BUNDLED_SKILL_NAMES = [
  "create-plugin",
  "create-profile",
  "create-skill",
] as const;

/** Bundled skills taken out of Nakama; startup deletes their installed copies. */
export const RETIRED_BUNDLED_SKILL_NAMES = [
  "coding-delegation",
  "coding-agent",
  "coding-backend-codex",
  "coding-backend-claude-code",
  "coding-backend-opencode",
  "coding-backend-pi",
  "coding-backend-cursor",
] as const;

/** Bundled skills that install/sync but are never auto-assigned (manual opt-in). */
export const OPT_IN_BUNDLED_SKILL_NAMES = [
  "agent-browser",
  "google-meet",
  "knowledge-base-wiki",
] as const;

export const BUNDLED_SKILL_NAMES = [
  ...DEFAULT_BUNDLED_SKILL_NAMES,
  ...SUPER_NAKAMA_BUNDLED_SKILL_NAMES,
  ...OPT_IN_BUNDLED_SKILL_NAMES,
] as const;

export type BundledSkillName = (typeof BUNDLED_SKILL_NAMES)[number];
