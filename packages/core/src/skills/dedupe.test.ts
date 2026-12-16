import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dedupeSkillsByName, isGlobalSkillSourcePath } from "./dedupe";
import { getGlobalSkillsDir, getProfileSkillsDir } from "./paths";

const ORG_ID = "org_test";

const PROFILE_ID = "profile_default";

describe("dedupeSkillsByName", () => {
  let configDir: string;

  beforeEach(async () => {
    configDir = await mkdtemp(join(tmpdir(), "nakama-skill-dedupe-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;
  });

  afterEach(() => {
    delete process.env.NAKAMA_CONFIG_DIR;
  });

  test("keeps the global copy when the same skill name exists in multiple directories", () => {
    const globalPath = join(getGlobalSkillsDir(), "shared-guide");

    const profilePath = join(
      getProfileSkillsDir(ORG_ID, PROFILE_ID),
      "shared-guide"
    );

    const deduped = dedupeSkillsByName([
      {
        id: "skill_profile_copy",
        name: "shared-guide",
        sourcePath: profilePath,
      },
      {
        id: "skill_global_copy",
        name: "shared-guide",
        sourcePath: globalPath,
      },
    ]);

    expect(deduped).toHaveLength(1);
    expect(deduped[0]?.id).toBe("skill_global_copy");
    expect(deduped[0]?.sourcePath).toBe(globalPath);
  });
});

describe("isGlobalSkillSourcePath", () => {
  let configDir: string;

  beforeEach(async () => {
    configDir = await mkdtemp(join(tmpdir(), "nakama-skill-dedupe-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;
  });

  afterEach(() => {
    delete process.env.NAKAMA_CONFIG_DIR;
  });

  test("detects global and profile skill directories", () => {
    expect(
      isGlobalSkillSourcePath(join(getGlobalSkillsDir(), "shared-guide"))
    ).toBe(true);
    expect(
      isGlobalSkillSourcePath(
        join(getProfileSkillsDir(ORG_ID, PROFILE_ID), "shared-guide")
      )
    ).toBe(false);
  });
});
