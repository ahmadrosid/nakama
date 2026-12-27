import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBundledSkillMarkdown } from "./index";
import { ensureBundledSkillFiles } from "./install";

describe("ensureBundledSkillFiles", () => {
  let configDir: string;

  beforeEach(async () => {
    configDir = await mkdtemp(join(tmpdir(), "nakama-bundled-skills-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;
    await mkdir(join(configDir, "agent", "skills"), { recursive: true });
  });

  afterEach(() => {
    delete process.env.NAKAMA_CONFIG_DIR;
  });

  test("does not overwrite existing skill files", async () => {
    const skillPath = join(
      configDir,
      "agent",
      "skills",
      "create-automation",
      "SKILL.md"
    );

    await mkdir(join(configDir, "agent", "skills", "create-automation"), {
      recursive: true,
    });
    await Bun.write(
      skillPath,
      "---\nname: create-automation\ndescription: custom\n---\n"
    );

    const created = await ensureBundledSkillFiles();

    expect(created).not.toContain("create-automation");
    expect(await readFile(skillPath, "utf8")).toContain("description: custom");
  });

  test("force-refreshes manage-skills even when an installed copy exists", async () => {
    const skillPath = join(
      configDir,
      "agent",
      "skills",
      "manage-skills",
      "SKILL.md"
    );

    await mkdir(join(configDir, "agent", "skills", "manage-skills"), {
      recursive: true,
    });
    await Bun.write(
      skillPath,
      "---\nname: manage-skills\ndescription: stale\n---\n"
    );

    const created = await ensureBundledSkillFiles();
    const content = await readFile(skillPath, "utf8");

    expect(created).toContain("manage-skills");
    expect(content).toContain("skill_manage");
    expect(content).not.toContain("description: stale");
  });

  test("moves an installed save-artifact skill to artifact-design", async () => {
    const skillsDir = join(configDir, "agent", "skills");
    const legacyDir = join(skillsDir, "save-artifact");
    await mkdir(legacyDir, { recursive: true });
    await Bun.write(join(legacyDir, "SKILL.md"), "legacy skill");

    await ensureBundledSkillFiles();

    expect(await readdir(skillsDir)).not.toContain("save-artifact");
    expect(
      await readFile(join(skillsDir, "artifact-design", "SKILL.md"), "utf8")
    ).toBe(await readBundledSkillMarkdown("artifact-design"));
  });

  test("deletes installed copies of retired bundled skills", async () => {
    const skillsDir = join(configDir, "agent", "skills");
    await mkdir(join(skillsDir, "coding-agent"), { recursive: true });
    await Bun.write(join(skillsDir, "coding-agent", "SKILL.md"), "old skill");

    await ensureBundledSkillFiles();

    expect(await readdir(skillsDir)).not.toContain("coding-agent");
  });

  test("installs the slide deck template and patterns beside the skill", async () => {
    await ensureBundledSkillFiles();

    const assets = join(
      configDir,
      "agent",
      "skills",
      "slide-deck-design",
      "assets"
    );

    const template = await readFile(join(assets, "deck.html"), "utf8");
    const patternFiles = await readdir(join(assets, "patterns"));

    expect(template).toContain('class="slide"');
    expect(patternFiles.length).toBeGreaterThan(0);

    for (const file of patternFiles) {
      expect(await readFile(join(assets, "patterns", file), "utf8")).toContain(
        'class="slide'
      );
    }
  });
});
