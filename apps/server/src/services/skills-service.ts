import { createHash } from "node:crypto";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import type {
  CreateSkillRequest,
  InstallSkillRequest,
  ListSkillsResponse,
  ListSkillVersionsResponse,
  PatchSkillRequest,
  PublishedSkillResponse,
  PublishedSkillSummary,
  SkillFileResponse,
  SkillFilesResponse,
  SkillResponse,
  SkillSummary,
  SkillUsageSummary,
  SyncSkillsResponse,
  ToolContext,
  ToolDefinition,
} from "@nakama/core";
import {
  assertNotBundledSkillName,
  assertValidSkillName,
  BUNDLED_SKILL_NAMES,
  buildToolExecutionContext,
  composeAgentBrowserCapabilityPrompt,
  composeSkillMarkdown,
  composeSkillsCatalog,
  createBlockedSkillCodeTool,
  createId,
  createSkillFile,
  type DiscoveredSkill,
  dedupeSkillsByName,
  deleteSkillDirectory,
  discoverSkillDirectory,
  discoverSkills,
  fetchGitHubSkillBundle,
  findExplicitSkill,
  type GitHubSkillBundle,
  getGlobalSkillsDir,
  getOrgConfigDir,
  getProfileSoulDir,
  guardFilePath,
  isGlobalSkillSourcePath,
  isMemberAuthoredSkillDirectory,
  isPathWithinProfileSkillsDir,
  loadSkillTools,
  NakamaApiError,
  orgIdFromSkillSourcePath,
  parseRawProfileSkillContent,
  parseSkillMarkdown,
  patchSkillFile,
  pickPreferredSkillSourcePath,
  RETIRED_BUNDLED_SKILL_NAMES,
  readUploadedSkillBundle,
  removeProfileSkillSupportingFile,
  requireToolOrgMember,
  resolveProfileSkillDirectory,
  resolveProfileSkillSupportingFilePath,
  resolveSkillCodeExecutionPolicy,
  SKILL_FILE_NAME,
  writeProfileSkillSupportingFile,
  writeRawProfileSkillMarkdown,
} from "@nakama/core";
import { inferArtifactMimeType } from "@nakama/core/artifact-mime";
import { pathExists } from "@nakama/core/fs";
import type {
  DatabaseAdapter,
  SkillCreatedBy,
  StoredSkillRecord,
  StoredSkillUsageRecord,
} from "@nakama/db";
import { z } from "zod";
import {
  REMOTE_BACKEND_HOST_CODE_REFUSAL,
  resolveBashBackend,
} from "../tools/bash-config";
import { isCloudBrowserRuntime } from "./agent-browser-service";
import { loadJavascriptSkillTool } from "./javascript-tool-loader";
import type { PluginService } from "./plugin-service";
import {
  type ProfileChangeMeta,
  recordProfileChangeEvent,
  withAssignmentChange,
} from "./profile-change-history";
import {
  createPythonSkillRunner,
  installSkillPythonPackages,
  loadPythonSkillTool,
} from "./python-skill-tool-loader";
import { isSkillWriteApprovalRequired } from "./skill-write-approval";

export interface SkillUsageRecordingContext {
  seenCatalogSkillIds: Set<string>;
  sessionId: string;
}

const bundledSkillNames = new Set<string>(BUNDLED_SKILL_NAMES);

// `<pluginId>.<skillKey>.<hash>` under skills/.plugins/. Plugin ids and skill
// keys cannot contain ".", so the parts never run into each other.
const PLUGIN_SKILL_COPY_NAME =
  /^[a-z][a-z0-9-]*\.[a-z][a-z0-9_-]*\.[a-f0-9]{12}$/;

function isPluginOwnedSkill(record: StoredSkillRecord): boolean {
  return Boolean(record.pluginId && record.pluginKey);
}

function assertEditableSkill(record: StoredSkillRecord): void {
  if (isPluginOwnedSkill(record)) {
    throw new Error("Plugin-owned skills cannot be edited.");
  }

  if (bundledSkillNames.has(record.name)) {
    throw new Error("Bundled system skills cannot be edited.");
  }
}

// The skills CLI finds a skill by its folder name anywhere in the repo, not at the root.
async function findSkillDirectory(
  ownerRepo: string,
  skillName: string
): Promise<string | null> {
  const slug = (value: string) =>
    value
      .toLowerCase()
      .replace(/[\s_]+/g, "-")
      .replace(/[^a-z0-9-]/g, "");

  try {
    const response = await fetch(
      `https://api.github.com/repos/${ownerRepo}/git/trees/HEAD?recursive=1`,
      {
        headers: { "User-Agent": "nakama-skill-install" },
        signal: AbortSignal.timeout(10_000),
      }
    );

    const { tree } = z
      .object({ tree: z.array(z.object({ path: z.string() })) })
      .parse(await response.json());

    const match = tree.find(
      ({ path }) =>
        path.endsWith("/SKILL.md") &&
        slug(path.split("/").at(-2)!) === slug(skillName)
    );

    return match ? match.path.slice(0, -"/SKILL.md".length) : null;
  } catch {
    // Rate limited or unreachable: fall back to a folder at the repo root.
    return null;
  }
}

export async function resolveSkillsAddCommand(
  command: string
): Promise<string> {
  const tokens = command
    .match(/"[^"]*"|'[^']*'|\S+/g)
    ?.map((token) => token.replace(/^("|')|("|')$/g, ""));

  if (
    !tokens ||
    tokens.length < 4 ||
    tokens[0] !== "npx" ||
    !/^skills(?:@[\w.-]+)?$/.test(tokens[1] ?? "") ||
    tokens[2] !== "add"
  ) {
    throw new NakamaApiError(
      "Use: npx skills add <github-owner>/<repo> --skill <name>.",
      400
    );
  }

  const source = tokens[3];
  const skillIndex = tokens.indexOf("--skill");
  const skillName = skillIndex >= 0 ? tokens[skillIndex + 1] : undefined;

  if (!(source && skillName) || tokens.length !== skillIndex + 2) {
    throw new NakamaApiError(
      "Include one skill, for example: npx skills add vercel-labs/agent-skills --skill pdf.",
      400
    );
  }

  let baseUrl: URL;

  try {
    baseUrl = new URL(
      source.includes("://") ? source : `https://github.com/${source}`
    );
  } catch {
    throw new NakamaApiError(
      "The npx skills add source must be a public GitHub repository.",
      400
    );
  }

  if (
    baseUrl.hostname !== "github.com" ||
    baseUrl.pathname.split("/").filter(Boolean).length !== 2
  ) {
    throw new NakamaApiError(
      "The npx skills add source must be a public GitHub repository.",
      400
    );
  }

  const directory =
    (await findSkillDirectory(baseUrl.pathname.slice(1), skillName)) ??
    skillName;

  return `${baseUrl.origin}${baseUrl.pathname}/tree/HEAD/${directory.split("/").map(encodeURIComponent).join("/")}`;
}

export class SkillsService {
  private pluginService: PluginService | null = null;
  private readonly profileSkillSyncs = new Map<string, Promise<unknown>>();

  constructor(private readonly db: DatabaseAdapter) {}

  setPluginService(service: PluginService | null): void {
    this.pluginService?.setProfileSkillSync(null);
    this.pluginService = service;
    service?.setProfileSkillSync(async (orgId) => {
      for (const profile of await this.db.listProfiles()) {
        if (profile.orgId === orgId) {
          await this.materializeAssignedPluginSkills(orgId, profile.id);
        }
      }
    });
  }

  async syncDiscoveredSkills(): Promise<SyncSkillsResponse> {
    await this.removeRetiredBundledSkills();

    const discovered = await discoverSkills();
    let created = 0;
    let updated = 0;

    for (const skill of discovered) {
      const result = await this.upsertDiscoveredSkill(skill);
      created += result.created ? 1 : 0;
      updated += result.created ? 0 : 1;
    }

    await this.consolidateDuplicateSkills();

    return {
      created,
      discovered: discovered.length,
      updated,
    };
  }

  // Startup already deleted their files; the rows and assignments go here.
  private async removeRetiredBundledSkills(): Promise<void> {
    const retired = (
      await Promise.all(
        RETIRED_BUNDLED_SKILL_NAMES.map((name) =>
          this.db.getSkillBySourcePath(path.join(getGlobalSkillsDir(), name))
        )
      )
    ).filter((skill) => skill !== null);

    if (retired.length === 0) {
      return;
    }

    for (const profile of await this.db.listProfiles()) {
      for (const skill of retired) {
        await this.db.unassignSkillFromProfile(profile.id, skill.id);
      }
    }

    for (const skill of retired) {
      await this.db.deleteSkill(skill.id);
    }
  }

  async syncProfileSkills(orgId: string, profileId: string): Promise<void> {
    const discovered = await discoverSkills({ orgId, profileId });

    for (const skill of discovered) {
      if (isGlobalSkillSourcePath(skill.directory)) {
        continue;
      }

      await this.upsertDiscoveredSkill(skill);
    }
  }

  async listSkills(orgId?: string): Promise<ListSkillsResponse> {
    await this.syncDiscoveredSkills();

    const profiles = await this.db.listProfiles();

    for (const profile of profiles) {
      if (!profile.orgId || (orgId && profile.orgId !== orgId)) {
        continue;
      }

      await this.syncProfileSkills(profile.orgId, profile.id);
    }

    const skills = await this.db.listSkills();
    const publishedSkills: PublishedSkillSummary[] = [];
    const team = orgId ? await this.db.getOrganizationById(orgId) : null;

    const parent = team?.parentOrgId
      ? await this.db.getOrganizationById(team.parentOrgId)
      : null;

    if (
      team &&
      !team.archivedAt &&
      !team.setupPending &&
      parent &&
      !parent.archivedAt &&
      !parent.setupPending
    ) {
      const publications = await this.db.listOrgSharedResources(parent.id);

      for (const publication of publications) {
        if (publication.resourceKind !== "skill") {
          continue;
        }

        try {
          const source = await this.resolvePublishedSkill(
            team.id,
            publication.id
          );

          publishedSkills.push(source.summary);
        } catch (error) {
          if (!(error instanceof NakamaApiError && error.status === 404)) {
            throw error;
          }
        }
      }
    }

    return {
      publishedSkills,
      skills: skills
        .filter((skill) => !(orgId && skill.orgId) || skill.orgId === orgId)
        .map((skill) => toSkillSummary(skill)),
    };
  }

  async getPublishedSkill(
    orgId: string,
    publicationId: string
  ): Promise<PublishedSkillResponse> {
    const source = await this.resolvePublishedSkill(orgId, publicationId);

    return { skill: { ...source.summary, body: source.body } };
  }

  async getPublishedSkillSummaryForResource(
    orgId: string,
    skillId: string
  ): Promise<PublishedSkillSummary> {
    const team = await this.db.getOrganizationById(orgId);

    const publication = team?.parentOrgId
      ? (await this.db.listOrgSharedResources(team.parentOrgId)).find(
          (entry) =>
            entry.resourceKind === "skill" && entry.resourceId === skillId
        )
      : null;

    if (!publication) {
      throw new NakamaApiError("Skill is unavailable.", 404);
    }

    return (await this.resolvePublishedSkill(orgId, publication.id)).summary;
  }

  private async resolvePublishedSkill(
    orgId: string,
    publicationId: string
  ): Promise<{
    summary: PublishedSkillSummary;
    body: string;
    directory: string;
    sourceProfileId: string;
  }> {
    const team = await this.db.getOrganizationById(orgId);

    const parent = team?.parentOrgId
      ? await this.db.getOrganizationById(team.parentOrgId)
      : team;

    if (
      !team ||
      team.archivedAt ||
      team.setupPending ||
      !parent ||
      parent.archivedAt ||
      parent.setupPending
    ) {
      throw new NakamaApiError("Skill is unavailable.", 404);
    }

    const publication = await this.db.getOrgSharedResource(
      parent.id,
      publicationId
    );

    if (!publication || publication.resourceKind !== "skill") {
      throw new NakamaApiError("Skill is unavailable.", 404);
    }

    const record = await this.db.getSkill(publication.resourceId);

    if (
      !record ||
      record.orgId !== parent.id ||
      !record.enabled ||
      isPluginOwnedSkill(record)
    ) {
      throw new NakamaApiError("Skill is unavailable.", 404);
    }

    const profiles = await this.db.listProfilesForOrg(parent.id);

    try {
      const { resolved: sourcePath } = await guardFilePath(
        record.sourcePath,
        null,
        undefined,
        { allowedDirs: [getOrgConfigDir(parent.id)] }
      );

      const owner = profiles.find(
        (profile) =>
          sourcePath ===
          resolveProfileSkillDirectory(parent.id, profile.id, record.name)
      );

      if (!owner) {
        throw new NakamaApiError("Skill is unavailable.", 404);
      }

      const { resolved } = await guardFilePath(
        path.join(record.sourcePath, SKILL_FILE_NAME),
        null,
        undefined,
        { allowedDirs: [record.sourcePath] }
      );

      const parsed = parseSkillMarkdown(
        await readFile(resolved, "utf8"),
        resolved
      );

      if (parsed.frontmatter.name !== record.name) {
        throw new NakamaApiError("Skill is unavailable.", 404);
      }

      return {
        body: parsed.body,
        directory: sourcePath,
        sourceProfileId: owner.id,
        summary: {
          createdAt: record.createdAt,
          createdBy: record.createdBy,
          description: parsed.frontmatter.description,
          disableModelInvocation:
            parsed.frontmatter.disableModelInvocation ?? false,
          enabled: record.enabled,
          hasTool: record.hasTool,
          id: record.id,
          name: record.name,
          publicationId: publication.id,
          scope: "parent",
          sourceOrganization: { id: parent.id, name: parent.name },
          updatedAt: record.updatedAt,
        },
      };
    } catch {
      throw new NakamaApiError("Skill is unavailable.", 404);
    }
  }

  async createSkill(
    orgId: string,
    request: CreateSkillRequest,
    options?: { meta?: ProfileChangeMeta }
  ): Promise<SkillResponse> {
    const name = request.name.trim();

    if (!name) {
      throw new Error("Skill name is required.");
    }

    // Optional chaining because a create with no description used to reach
    // .trim() on undefined and answer 500, which reads as a server fault for
    // what is a missing field.
    if (!request.description?.trim()) {
      throw new Error("Skill description is required.");
    }

    const profileId = request.profileId?.trim() || undefined;

    const directory = await createSkillFile({
      body: request.body,
      description: request.description.trim(),
      disableModelInvocation: request.disableModelInvocation,
      name,
      orgId: profileId ? orgId : undefined,
      profileId,
      scripts: request.scripts,
    });

    const discovered = await discoverSkillDirectory(directory);

    if (!discovered) {
      throw new Error("Skill was created but could not be discovered.");
    }

    await this.upsertDiscoveredSkill(discovered);

    const record = await this.db.getSkillBySourcePath(directory);

    if (!record) {
      throw new Error("Skill was created but could not be synced.");
    }

    await this.recordSkillVersion(
      record,
      null,
      await readFile(path.join(directory, SKILL_FILE_NAME), "utf8"),
      options?.meta
    );

    return this.getSkill(record.id);
  }

  async patchSkill(
    orgId: string,
    skillId: string,
    request: PatchSkillRequest,
    options?: { meta?: ProfileChangeMeta; profileId?: string }
  ): Promise<SkillResponse> {
    const hasDescription = request.description !== undefined;
    const hasBody = request.body !== undefined;

    const hasDisableModelInvocation =
      request.disableModelInvocation !== undefined;

    if (!(hasDescription || hasBody || hasDisableModelInvocation)) {
      throw new Error("No skill changes provided.");
    }

    const record = await this.requireSkill(skillId, orgId);
    assertEditableSkill(record);

    const skillFilePath = path.join(record.sourcePath, SKILL_FILE_NAME);
    const existing = await readFile(skillFilePath, "utf8");
    const parsed = parseSkillMarkdown(existing, skillFilePath);

    const description =
      request.description === undefined
        ? parsed.frontmatter.description
        : request.description.trim();

    if (!description) {
      throw new Error("Skill description is required.");
    }

    const body = request.body === undefined ? parsed.body : request.body;

    const disableModelInvocation =
      request.disableModelInvocation === undefined
        ? parsed.frontmatter.disableModelInvocation
        : request.disableModelInvocation;

    const content = composeSkillMarkdown({
      body,
      description,
      disableModelInvocation,
      name: parsed.frontmatter.name,
      // Carried from what is on disk. A patch edits prose; it has no opinion
      // about which scripts the skill ships, and dropping the key here leaves
      // the skill installed with none of its scripts loaded as tools.
      scripts: parsed.frontmatter.scripts,
    });

    parseSkillMarkdown(content, skillFilePath);
    await writeFile(skillFilePath, content, "utf8");

    const synced = await this.syncSkillRecordFromDirectory(
      record.sourcePath,
      parsed.frontmatter.name,
      "patched"
    );

    await this.recordSkillVersion(synced, existing, content, options?.meta, {
      note: request.note,
    });

    const profileId = options?.profileId?.trim();

    if (profileId) {
      await this.recordPatch(orgId, profileId, synced.id);
    }

    return this.getSkill(synced.id);
  }

  async installSkillFromGitHub(
    orgId: string,
    request: InstallSkillRequest
  ): Promise<SkillResponse> {
    const profileId = request.profileId?.trim() ?? "";
    const url = request.url?.trim() ?? "";
    const command = request.command?.trim() ?? "";

    if (!profileId) {
      throw new NakamaApiError("profileId is required.", 400);
    }

    if (!(url || command || request.zipBase64)) {
      throw new NakamaApiError(
        "A GitHub URL, npx skills add command, or ZIP file is required.",
        400
      );
    }

    const profile = await this.db.getProfileForOrg(profileId, orgId);

    if (!profile) {
      throw new NakamaApiError("Profile not found.", 404);
    }

    const commandUrl = command ? await resolveSkillsAddCommand(command) : "";

    const bundle = request.zipBase64
      ? (() => {
          const archive = Buffer.from(request.zipBase64!, "base64");

          if (archive.length > 50 * 1024 * 1024) {
            throw new NakamaApiError("Skill ZIP is too large.", 400);
          }

          return readUploadedSkillBundle(archive);
        })()
      : await fetchGitHubSkillBundle(url || commandUrl);

    const { content } = bundle;

    try {
      parseSkillMarkdown(content, url || commandUrl);
    } catch (error) {
      throw new NakamaApiError(
        error instanceof Error
          ? error.message
          : "Skill file is missing or has invalid frontmatter.",
        400
      );
    }

    try {
      const installed = await this.createAndAssignRawSkillToProfile(
        orgId,
        profileId,
        content,
        { createdBy: "human", supportingFiles: bundle.files }
      );

      return { skill: installed.skill };
    } catch (error) {
      if (error instanceof NakamaApiError) {
        throw error;
      }

      const message =
        error instanceof Error ? error.message : "Failed to install skill.";

      if (
        /already exists|already assigned|cannot be attached|bundled/i.test(
          message
        )
      ) {
        throw new NakamaApiError(message, 409);
      }

      throw new NakamaApiError(message, 400);
    }
  }

  /**
   * Single-write create/adopt path for agents: write raw SKILL.md under the profile
   * skills dir, upsert discovered metadata, and assign. Does not call createSkill
   * then createAndAssign (which would double-write).
   */
  async createAndAssignRawSkillToProfile(
    orgId: string,
    profileId: string,
    content: string,
    options?: {
      createdBy?: SkillCreatedBy;
      changeMeta?: ProfileChangeMeta;
      supportingFiles?: GitHubSkillBundle["files"];
    }
  ): Promise<SkillResponse & { created: boolean }> {
    const { name } = parseRawProfileSkillContent(content, orgId, profileId);
    const createdBy = options?.createdBy ?? "agent";
    const changeMeta = options?.changeMeta;

    const existingByName = await this.getMutableSkillByName(name, orgId);

    if (
      existingByName &&
      !isPathWithinProfileSkillsDir(orgId, profileId, existingByName.sourcePath)
    ) {
      throw new Error(
        `Skill "${name}" already exists at a different source path and cannot be attached to this profile.`
      );
    }

    if (
      existingByName &&
      isPathWithinProfileSkillsDir(orgId, profileId, existingByName.sourcePath)
    ) {
      const assigned = await this.db.listSkillsForProfile(profileId);

      if (assigned.some((skill) => skill.id === existingByName.id)) {
        const skillFile = path.join(existingByName.sourcePath, SKILL_FILE_NAME);
        const existingContent = await readFile(skillFile, "utf8");
        const nextContent = content.endsWith("\n") ? content : `${content}\n`;

        const normalizedExisting = existingContent.endsWith("\n")
          ? existingContent
          : `${existingContent}\n`;

        if (normalizedExisting !== nextContent) {
          throw new Error(
            `Skill "${name}" is already assigned to this profile. Use action patch or edit to update it.`
          );
        }
      }
    }

    // A reinstall may repair missing files, but must never overwrite local edits.
    if (options?.supportingFiles) {
      const directory = resolveProfileSkillDirectory(orgId, profileId, name);

      try {
        const existing = await readFile(
          path.join(directory, SKILL_FILE_NAME),
          "utf8"
        );

        if (existing.trimEnd() !== content.trimEnd()) {
          throw new Error(
            `Skill "${name}" already exists with different content.`
          );
        }
      } catch (error) {
        if (!hasSystemErrorCode(error, ["ENOENT"])) {
          throw error;
        }
      }
    }

    const missingFiles: GitHubSkillBundle["files"] = [];

    for (const file of options?.supportingFiles ?? []) {
      const { absolutePath } = resolveProfileSkillSupportingFilePath(
        orgId,
        profileId,
        name,
        file.path
      );

      try {
        const existing = await readFile(absolutePath);

        if (!existing.equals(Buffer.from(file.content))) {
          throw new Error(
            `Supporting file "${file.path}" already exists with different content.`
          );
        }
      } catch (error) {
        if (!hasSystemErrorCode(error, ["ENOENT"])) {
          throw error;
        }

        missingFiles.push(file);
      }
    }

    // Publish SKILL.md last. If a disk write fails, remove only files this call added.
    const addedPaths: string[] = [];
    let written: Awaited<ReturnType<typeof writeRawProfileSkillMarkdown>>;

    try {
      for (const file of missingFiles) {
        const added = await writeProfileSkillSupportingFile({
          content: file.content,
          name,
          orgId,
          overwrite: false,
          profileId,
          relativePath: file.path,
        });

        addedPaths.push(added.absolutePath);
      }

      written = await writeRawProfileSkillMarkdown({
        allowExisting: true,
        content,
        orgId,
        profileId,
      });
    } catch (error) {
      await Promise.all(addedPaths.map((file) => unlink(file)));
      throw error;
    }

    // written.directory came from resolveProfileSkillDirectory (containment already
    // enforced); syncSkillRecordFromDirectory keys off that same path.
    const record = await this.syncSkillRecordFromDirectory(
      written.directory,
      written.name,
      "written",
      createdBy
    );

    await withAssignmentChange(
      this.db,
      { field: "skills", meta: changeMeta, orgId, profileId },
      () => this.db.assignSkillToProfile(profileId, record.id)
    );

    const response = await this.getSkill(record.id);

    return { ...response, created: written.created };
  }

  async editAssignedProfileSkill(
    orgId: string,
    profileId: string,
    name: string,
    content: string,
    meta?: ProfileChangeMeta
  ): Promise<SkillResponse> {
    const skillName = assertValidSkillName(name);

    const { name: parsedName } = parseRawProfileSkillContent(
      content,
      orgId,
      profileId
    );

    if (parsedName !== skillName) {
      throw new Error(
        `Frontmatter name "${parsedName}" must match skill name "${skillName}".`
      );
    }

    const recordBefore = await this.assertProfileOwnedSkill(
      orgId,
      profileId,
      skillName
    );

    const beforeContent = await readFile(
      path.join(recordBefore.sourcePath, SKILL_FILE_NAME),
      "utf8"
    );

    const written = await writeRawProfileSkillMarkdown({
      allowExisting: true,
      content,
      orgId,
      profileId,
    });

    if (written.created) {
      throw new Error(
        `Skill "${skillName}" was not found on disk; use action create instead of edit.`
      );
    }

    const record = await this.syncSkillRecordFromDirectory(
      written.directory,
      written.name,
      "patched"
    );

    await this.recordPatch(orgId, profileId, record.id);
    await this.recordSkillVersion(record, beforeContent, content, meta);

    if (meta && beforeContent !== content) {
      await recordProfileChangeEvent(this.db, {
        actorUserId: meta.actorUserId,
        afterValue: content,
        beforeValue: beforeContent,
        field: "skills",
        orgId,
        profileId,
        source: meta.source,
      });
    }

    return this.getSkill(record.id);
  }

  async writeAssignedProfileSkillSupportingFile(
    orgId: string,
    profileId: string,
    name: string,
    relativePath: string,
    content: string
  ): Promise<{ skillName: string; relativePath: string }> {
    const skillName = assertValidSkillName(name);
    await this.assertProfileOwnedSkill(orgId, profileId, skillName);

    const written = await writeProfileSkillSupportingFile({
      content,
      name: skillName,
      orgId,
      profileId,
      relativePath,
    });

    return { relativePath: written.relativePath, skillName };
  }

  async removeAssignedProfileSkillSupportingFile(
    orgId: string,
    profileId: string,
    name: string,
    relativePath: string
  ): Promise<{ skillName: string; relativePath: string }> {
    const skillName = assertValidSkillName(name);
    await this.assertProfileOwnedSkill(orgId, profileId, skillName);

    const removed = await removeProfileSkillSupportingFile({
      name: skillName,
      orgId,
      profileId,
      relativePath,
    });

    return { relativePath: removed.relativePath, skillName };
  }

  async patchAssignedProfileSkill(
    orgId: string,
    profileId: string,
    name: string,
    oldString: string,
    newString: string,
    meta?: ProfileChangeMeta
  ): Promise<SkillResponse> {
    if (meta) {
      await this.assertProfileOwnedSkill(
        orgId,
        profileId,
        assertValidSkillName(name)
      );
    }

    const patched = await patchSkillFile({
      name,
      newString,
      oldString,
      orgId,
      profileId,
    });

    const record = await this.syncSkillRecordFromDirectory(
      patched.directory,
      patched.name,
      "patched"
    );

    await this.recordPatch(orgId, profileId, record.id);

    const afterContent = await readFile(
      path.join(record.sourcePath, SKILL_FILE_NAME),
      "utf8"
    );

    await this.recordSkillVersion(
      record,
      patched.previousContent,
      afterContent,
      meta
    );

    if (meta) {
      await recordProfileChangeEvent(this.db, {
        actorUserId: meta.actorUserId,
        afterValue: afterContent,
        beforeValue: patched.previousContent,
        field: "skills",
        orgId,
        profileId,
        source: meta.source,
      });
    }

    return this.getSkill(record.id);
  }

  async deleteAssignedProfileSkill(
    orgId: string,
    profileId: string,
    name: string,
    meta?: ProfileChangeMeta
  ): Promise<void> {
    const skillName = assertValidSkillName(name);
    assertNotBundledSkillName(skillName);

    const record = await this.getMutableSkillByName(skillName, orgId);

    if (!record) {
      throw new Error(`Skill "${skillName}" not found.`);
    }

    if (isPluginOwnedSkill(record)) {
      throw new Error("Plugin-owned skills cannot be deleted.");
    }

    if (isGlobalSkillSourcePath(record.sourcePath)) {
      throw new Error("Global skills cannot be deleted by agents.");
    }

    if (!isPathWithinProfileSkillsDir(orgId, profileId, record.sourcePath)) {
      throw new Error(
        `Skill "${skillName}" is not owned by this profile and cannot be deleted.`
      );
    }

    await withAssignmentChange(
      this.db,
      { field: "skills", meta, orgId, profileId },
      async () => {
        await this.db.unassignSkillFromProfile(profileId, record.id);
        const deleted = await this.db.deleteSkill(record.id);

        if (!deleted) {
          throw new Error("Skill not found.");
        }

        await deleteSkillDirectory(record.sourcePath);
      }
    );
  }

  async unassignArchivedProfileSkill(
    orgId: string,
    profileId: string,
    skillId: string,
    archivedDirectory: string
  ): Promise<void> {
    const record = await this.requireSkill(skillId);

    if (isPluginOwnedSkill(record)) {
      throw new Error("Plugin-owned skills cannot be archived.");
    }

    if (isGlobalSkillSourcePath(record.sourcePath)) {
      throw new Error("Global skills cannot be archived by the curator.");
    }

    if (!isPathWithinProfileSkillsDir(orgId, profileId, archivedDirectory)) {
      throw new Error(
        "Archived skill path is outside the profile skills directory."
      );
    }

    await this.db.upsertSkill({
      ...record,
      sourcePath: archivedDirectory,
      updatedAt: new Date().toISOString(),
    });

    try {
      await this.db.unassignSkillFromProfile(profileId, skillId);
    } catch (error) {
      await this.db.upsertSkill(record);
      throw error;
    }
  }

  async deleteSkill(skillId: string, orgId: string): Promise<void> {
    if (!orgId) {
      throw new NakamaApiError("Skill not found.", 404);
    }

    const record = await this.requireSkill(skillId, orgId);

    if (isPluginOwnedSkill(record)) {
      throw new NakamaApiError("Plugin-owned skills cannot be deleted.", 409);
    }

    if (bundledSkillNames.has(record.name)) {
      throw new Error("Bundled system skills cannot be deleted.");
    }

    if (record.sourcePath) {
      await deleteSkillDirectory(record.sourcePath);
    }

    const deleted = await this.db.deleteSkill(skillId);

    if (!deleted) {
      throw new Error("Skill not found.");
    }
  }

  async getSkill(skillId: string, orgId?: string): Promise<SkillResponse> {
    const record = await this.requireSkill(skillId, orgId);

    const directory = await this.resolveSkillDirectory(record);

    const discovered = directory
      ? await discoverSkillDirectory(directory)
      : null;

    const body =
      discovered?.body ?? (await readSkillBody(directory ?? record.sourcePath));

    return {
      skill: {
        ...toSkillSummary(record),
        body,
        scriptIssues: discovered?.scriptIssues ?? [],
      },
    };
  }

  async listSkillVersions(
    orgId: string,
    skillId: string
  ): Promise<ListSkillVersionsResponse> {
    const record = await this.db.getSkill(skillId);

    if (!record || (record.orgId && record.orgId !== orgId)) {
      throw new NakamaApiError("Skill not found.", 404);
    }

    const actorNames = new Map<string, Promise<string | null>>();

    const actorName = (userId: string) => {
      let name = actorNames.get(userId);

      if (!name) {
        name = this.db
          .getUserById(userId)
          .then((user) => user?.name?.trim() || null);
        actorNames.set(userId, name);
      }

      return name;
    };

    const versions = await this.db.listSkillVersions(skillId);

    const currentContent = await readFile(
      path.join(record.sourcePath, SKILL_FILE_NAME),
      "utf8"
    ).catch(() => "");

    const ownerOrgId = record.orgId;

    const proposals = ownerOrgId
      ? (
          await this.db.listSkillProposals(ownerOrgId, { status: "pending" })
        ).filter(
          (proposal) =>
            proposal.skillName === record.name &&
            isPathWithinProfileSkillsDir(
              ownerOrgId,
              proposal.profileId,
              record.sourcePath
            )
        )
      : [];

    const pending = await Promise.all(
      proposals.map(async (proposal) => {
        let content: string | null = null;

        if (proposal.action === "edit") {
          content = proposal.content;
        } else if (
          proposal.action === "patch" &&
          proposal.patchOldString &&
          proposal.patchNewString !== null &&
          currentContent.split(proposal.patchOldString).length === 2
        ) {
          const newString = proposal.patchNewString;
          content = currentContent.replace(
            proposal.patchOldString,
            () => newString
          );
        }

        return content === null
          ? null
          : {
              content,
              createdAt: proposal.createdAt,
              id: proposal.id,
              proposedByName: proposal.proposedByUserId
                ? await actorName(proposal.proposedByUserId)
                : null,
            };
      })
    );

    return {
      currentContent,
      pending: pending
        .filter((entry) => entry !== null)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      versions: await Promise.all(
        versions.map(async (version) => ({
          actorName: version.actorUserId
            ? await actorName(version.actorUserId)
            : null,
          content: version.content,
          createdAt: version.createdAt,
          id: version.id,
          kind: version.kind,
          note: version.note,
          source: version.source,
          version: version.version,
        }))
      ),
    };
  }

  async restoreSkillVersion(
    orgId: string,
    skillId: string,
    versionId: string,
    meta?: ProfileChangeMeta
  ): Promise<SkillResponse> {
    const record = await this.db.getSkill(skillId);

    if (!record || (record.orgId && record.orgId !== orgId)) {
      throw new NakamaApiError("Skill not found.", 404);
    }

    assertEditableSkill(record);
    const version = await this.db.getSkillVersion(skillId, versionId);

    if (!version) {
      throw new NakamaApiError("Skill version not found.", 404);
    }

    const skillFilePath = path.join(record.sourcePath, SKILL_FILE_NAME);
    const existing = await readFile(skillFilePath, "utf8");

    const currentName = parseSkillMarkdown(existing, skillFilePath).frontmatter
      .name;

    if (
      parseSkillMarkdown(version.content, skillFilePath).frontmatter.name !==
      currentName
    ) {
      throw new NakamaApiError("A restore cannot rename the skill.", 409);
    }

    await writeFile(skillFilePath, version.content, "utf8");

    const synced = await this.syncSkillRecordFromDirectory(
      record.sourcePath,
      currentName,
      "patched"
    );

    await this.recordSkillVersion(synced, existing, version.content, meta, {
      kind: "restored",
      note: `Restored v${version.version}`,
    });

    return this.getSkill(synced.id);
  }

  private async skillFilesRoot(
    orgId: string,
    skillId: string
  ): Promise<string> {
    const record = await this.db.getSkill(skillId);

    if (!record || (record.orgId && record.orgId !== orgId)) {
      throw new NakamaApiError("Skill not found.", 404);
    }

    const directory = await this.resolveSkillDirectory(record);

    if (!directory) {
      throw new NakamaApiError("Skill files are unavailable.", 404);
    }

    try {
      return await realpath(directory);
    } catch {
      throw new NakamaApiError("Skill files are unavailable.", 404);
    }
  }

  async listSkillFiles(
    orgId: string,
    skillId: string
  ): Promise<SkillFilesResponse> {
    const root = await this.skillFilesRoot(orgId, skillId);

    return this.listFilesInRoot(root);
  }

  async listPublishedSkillFiles(
    orgId: string,
    publicationId: string
  ): Promise<SkillFilesResponse> {
    const { directory } = await this.resolvePublishedSkill(
      orgId,
      publicationId
    );

    try {
      return await this.listFilesInRoot(directory);
    } catch {
      throw new NakamaApiError("Skill files are unavailable.", 404);
    }
  }

  private async listFilesInRoot(root: string): Promise<SkillFilesResponse> {
    const files: SkillFilesResponse["files"] = [];
    let truncated = false;

    async function visit(
      directory: string,
      prefix: string,
      depth: number
    ): Promise<void> {
      if (depth > 12) {
        truncated = true;

        return;
      }

      const entries = await readdir(directory, { withFileTypes: true });
      entries.sort(
        (a, b) =>
          Number(b.isDirectory()) - Number(a.isDirectory()) ||
          a.name.localeCompare(b.name)
      );

      for (const entry of entries) {
        if (
          entry.isSymbolicLink() ||
          !(entry.isDirectory() || entry.isFile())
        ) {
          continue;
        }

        if (files.length >= 1000) {
          truncated = true;

          return;
        }

        const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
        files.push({
          path: relative,
          type: entry.isDirectory() ? "directory" : "file",
        });

        if (entry.isDirectory()) {
          await visit(path.join(directory, entry.name), relative, depth + 1);
        }
      }
    }

    await visit(root, "", 0);

    return { files, truncated };
  }

  async installSkillPythonPackages(
    orgId: string,
    skillId: string
  ): Promise<{ output: string }> {
    return installSkillPythonPackages(
      await this.skillFilesRoot(orgId, skillId)
    );
  }

  async readSkillFile(
    orgId: string,
    skillId: string,
    filePath: string
  ): Promise<SkillFileResponse> {
    const root = await this.skillFilesRoot(orgId, skillId);

    return this.readFileFromRoot(root, filePath);
  }

  async readPublishedSkillFile(
    orgId: string,
    publicationId: string,
    filePath: string
  ): Promise<SkillFileResponse> {
    const { directory } = await this.resolvePublishedSkill(
      orgId,
      publicationId
    );

    try {
      return await this.readFileFromRoot(directory, filePath);
    } catch (error) {
      if (error instanceof NakamaApiError) {
        throw error;
      }

      throw new NakamaApiError("Skill file is unavailable.", 404);
    }
  }

  async readPublishedSkillFileForProfile(
    orgId: string,
    profileId: string,
    publicationId: string,
    filePath: string,
    maxBytes: number
  ): Promise<Uint8Array> {
    const profile = await this.db.getProfile(profileId);

    if (profile?.orgId !== orgId) {
      throw new NakamaApiError("Profile not found.", 404);
    }

    const { summary, directory } = await this.resolvePublishedSkill(
      orgId,
      publicationId
    );

    const assigned = await this.getAssignedSkills(orgId, profileId);

    if (!assigned.some((item) => item.id === summary.id)) {
      throw new NakamaApiError("Skill is unavailable.", 404);
    }

    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
      throw new NakamaApiError("Invalid file size limit.", 400);
    }

    try {
      const bytes = await this.readBytesFromRoot(
        directory,
        filePath,
        Math.min(maxBytes, 10 * 1024 * 1024)
      );

      if (!bytes) {
        throw new NakamaApiError("Skill file exceeds the size limit.", 413);
      }

      return bytes;
    } catch (error) {
      if (error instanceof NakamaApiError) {
        throw error;
      }

      throw new NakamaApiError("Skill file is unavailable.", 404);
    }
  }

  private async readFileFromRoot(
    root: string,
    filePath: string
  ): Promise<SkillFileResponse> {
    const bytes = await this.readBytesFromRoot(root, filePath, 1024 * 1024);

    if (!bytes) {
      return {
        content: null,
        path: filePath,
        unavailableReason: "Preview is limited to files up to 1 MB.",
      };
    }

    const mediaType = inferArtifactMimeType(filePath);

    if (mediaType.startsWith("image/")) {
      return {
        content: null,
        image: { dataBase64: bytes.toString("base64"), mediaType },
        path: filePath,
      };
    }

    try {
      if (bytes.includes(0)) {
        throw new Error("Binary file");
      }

      return {
        content: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        path: filePath,
      };
    } catch {
      return {
        content: null,
        path: filePath,
        unavailableReason: "Preview is unavailable for binary files.",
      };
    }
  }

  private async readBytesFromRoot(
    root: string,
    filePath: string,
    maxBytes: number
  ): Promise<Buffer | null> {
    if (
      !filePath ||
      filePath.includes("\0") ||
      filePath.includes("\\") ||
      path.isAbsolute(filePath) ||
      filePath.split("/").includes("..")
    ) {
      throw new NakamaApiError("Invalid skill file path.", 400);
    }

    let target: string;

    try {
      target = await realpath(path.join(root, filePath));
    } catch {
      throw new NakamaApiError("Skill file not found.", 404);
    }

    if (!target.startsWith(`${root}${path.sep}`)) {
      throw new NakamaApiError("File is outside the skill directory.", 403);
    }

    const handle = await open(target, "r");

    try {
      const stat = await handle.stat();

      if (!stat.isFile()) {
        throw new NakamaApiError("Select a file.", 400);
      }

      if (stat.size > maxBytes) {
        return null;
      }

      const buffer = Buffer.alloc(maxBytes + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);

      if (bytesRead > maxBytes) {
        return null;
      }

      return buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  }

  async composeCatalogForProfile(
    orgId: string,
    profileId: string,
    usageContext?: SkillUsageRecordingContext,
    // False in a cognito session: a usage row records which skills the chat
    // touched, which is a durable trace of what it was about.
    recordUsage = true,
    includeParent = true
  ): Promise<string> {
    const assigned = includeParent
      ? await this.getPromptSkills(orgId, profileId)
      : await this.getAssignedDiscoveredSkills(orgId, profileId);

    const skillIds = assigned
      .map((item) => item.record.id)
      .filter((skillId): skillId is string => Boolean(skillId));

    if (recordUsage) {
      void this.recordCatalogViews(orgId, profileId, skillIds, usageContext);
    }

    return composeSkillsCatalog(assigned.map((item) => item.discovered));
  }

  async composePublishedSkillsCatalogForProfile(
    orgId: string,
    profileId: string,
    usageContext?: SkillUsageRecordingContext,
    recordUsage = true
  ): Promise<string> {
    const assigned = (await this.getPromptSkills(orgId, profileId)).filter(
      (item) => item.discovered.sourceOrganization
    );

    if (recordUsage) {
      void this.recordCatalogViews(
        orgId,
        profileId,
        assigned.map((item) => item.record.id),
        usageContext
      );
    }

    const discovered = assigned.map((item) => item.discovered);

    return [
      composeSkillsCatalog(discovered),
      composeAgentBrowserCapabilityPrompt(discovered, {
        cloudBrowser: await isCloudBrowserRuntime(),
      }),
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  async composeAgentBrowserCapabilityForProfile(
    orgId: string,
    profileId: string,
    includeParent = true
  ): Promise<string> {
    const assigned = includeParent
      ? await this.getPromptSkills(orgId, profileId)
      : await this.getAssignedDiscoveredSkills(orgId, profileId);

    return composeAgentBrowserCapabilityPrompt(
      assigned.map((item) => item.discovered),
      { cloudBrowser: await isCloudBrowserRuntime() }
    );
  }

  /** True when the catalog lists a skill, so the profile needs `load_skill`. */
  async hasModelLoadableSkills(
    orgId: string,
    profileId: string
  ): Promise<boolean> {
    return (await this.getPromptSkills(orgId, profileId)).some(
      (item) => !item.discovered.disableModelInvocation
    );
  }

  /**
   * One assigned skill the model asked for with `load_skill`. Null when the
   * profile has no such skill, or the skill only runs on `/skill <name>`.
   */
  async loadSkillForModel(
    orgId: string,
    profileId: string,
    name: string,
    /** False in a cognito session, for the same reason as the catalog. */
    recordUsage = true
  ): Promise<DiscoveredSkill | null> {
    const entry = (await this.getPromptSkills(orgId, profileId)).find(
      (item) => item.discovered.name === name
    );

    if (!entry || entry.discovered.disableModelInvocation) {
      return null;
    }

    if (recordUsage) {
      void this.recordMatches(orgId, profileId, [entry.record.id]);
    }

    return entry.discovered;
  }

  /** The assigned skill a `/skill <name>` message names. */
  async findExplicitSkillForMessage(
    orgId: string,
    profileId: string,
    userMessage: string,
    recordUsage = true
  ): Promise<DiscoveredSkill | null> {
    const assigned = await this.getPromptSkills(orgId, profileId);

    const skill = findExplicitSkill(
      assigned.map((item) => item.discovered),
      userMessage
    );

    const skillId = assigned.find((item) => item.discovered === skill)?.record
      .id;

    if (skillId && recordUsage) {
      void this.recordMatches(orgId, profileId, [skillId]);
    }

    return skill;
  }

  async listSkillSummariesForProfile(
    orgId: string,
    profileId: string
  ): Promise<SkillSummary[]> {
    const profile = await this.db.getProfile(profileId);

    if (profile?.orgId !== orgId) {
      throw new NakamaApiError("Profile not found.", 404);
    }

    const records = (await this.db.listSkillsForProfile(profileId)).filter(
      (record) => !record.orgId || record.orgId === orgId
    );

    const usage = await this.listSkillUsageForProfile(profileId);

    return toSkillSummaries(records, usage);
  }

  async capabilityRevisionForProfile(
    orgId: string,
    profileId: string
  ): Promise<string> {
    const assigned = await this.getPromptSkills(orgId, profileId);
    const instance = await this.db.getSharedAgentInstance(orgId, profileId);

    const shared = assigned.filter(
      (item) => item.discovered.sourceOrganization && item.discovered.hasTool
    );

    if (shared.length === 0 && !instance) {
      return "";
    }

    const hash = createHash("sha256");

    if (instance) {
      hash.update(JSON.stringify(assigned.map((item) => item.record)));
    }

    for (const item of shared.sort((a, b) =>
      a.record.id.localeCompare(b.record.id)
    )) {
      const publication = await this.getPublishedSkillSummaryForResource(
        orgId,
        item.record.id
      );

      const source = await this.resolvePublishedSkill(
        orgId,
        publication.publicationId
      );

      hash.update(JSON.stringify(publication));
      hash.update(
        JSON.stringify(
          await this.db.getOrganizationById(
            source.summary.sourceOrganization.id
          )
        )
      );
      hash.update(
        JSON.stringify(await this.db.getProfile(source.sourceProfileId))
      );
      hash.update(
        JSON.stringify(
          await this.db.listSkillProposals(
            source.summary.sourceOrganization.id,
            { profileId: source.sourceProfileId, status: "approved" }
          )
        )
      );
      const listing = await this.listFilesInRoot(source.directory);

      if (listing.truncated) {
        throw new NakamaApiError("Shared skill code is unavailable.", 503);
      }

      for (const file of listing.files.filter(
        (entry) =>
          entry.type === "file" &&
          (entry.path === SKILL_FILE_NAME ||
            /\.(?:py|js|ts|mjs|cjs|jsx|tsx)$/i.test(entry.path))
      )) {
        const bytes = await this.readBytesFromRoot(
          source.directory,
          file.path,
          10 * 1024 * 1024
        );

        if (!bytes) {
          throw new NakamaApiError("Shared skill code is unavailable.", 503);
        }

        hash.update(file.path);
        hash.update(bytes);
      }
    }

    return hash.digest("hex");
  }

  async loadToolsForProfile(
    orgId: string,
    profileId: string
  ): Promise<ToolDefinition[]> {
    const assigned = await this.getPromptSkills(orgId, profileId);

    const tools = await this.loadAssignedSkillTools(
      orgId,
      profileId,
      assigned.filter((item) => !item.discovered.sourceOrganization)
    );

    for (const item of assigned.filter(
      (entry) => entry.discovered.sourceOrganization
    )) {
      const publication = await this.getPublishedSkillSummaryForResource(
        orgId,
        item.record.id
      );

      for (const tool of await this.loadPublishedSkillTools(
        orgId,
        profileId,
        publication.publicationId
      )) {
        tools.push({
          ...tool,
          run: async (input, context) => {
            requireToolOrgMember(context);

            if (context.orgId !== orgId || context.profileId !== profileId) {
              throw new NakamaApiError("Skill is unavailable.", 404);
            }

            const current = (
              await this.loadPublishedSkillTools(
                orgId,
                profileId,
                publication.publicationId
              )
            ).find((entry) => entry.name === tool.name);

            if (!current) {
              throw new NakamaApiError("Skill tool is unavailable.", 404);
            }

            try {
              return await current.run(
                input,
                buildToolExecutionContext({
                  ...context,
                  workspaceRoot: undefined,
                })
              );
            } catch {
              throw new NakamaApiError(
                "Shared skill code is unavailable.",
                503
              );
            }
          },
        });
      }
    }

    if (new Set(tools.map((tool) => tool.name)).size !== tools.length) {
      throw new NakamaApiError(
        "Conflicting skill tool names are assigned.",
        409
      );
    }

    return tools;
  }

  private async loadPublishedSkillTools(
    orgId: string,
    profileId: string,
    publicationId: string
  ): Promise<ToolDefinition[]> {
    const profile = await this.db.getProfile(profileId);

    if (profile?.orgId !== orgId) {
      throw new NakamaApiError("Profile not found.", 404);
    }

    const source = await this.resolvePublishedSkill(orgId, publicationId);
    const assigned = await this.getAssignedSkills(orgId, profileId);
    const record = assigned.find((item) => item.id === source.summary.id);

    if (!record) {
      throw new NakamaApiError("Skill is unavailable.", 404);
    }

    const discovered = await discoverSkillDirectory(source.directory);

    if (!discovered) {
      throw new NakamaApiError("Skill is unavailable.", 404);
    }

    try {
      return await this.loadAssignedSkillTools(
        source.summary.sourceOrganization.id,
        source.sourceProfileId,
        [{ discovered, record }],
        buildToolExecutionContext({ orgId, profileId })
      );
    } catch {
      throw new NakamaApiError("Shared skill code is unavailable.", 503);
    }
  }

  private async loadAssignedSkillTools(
    orgId: string,
    profileId: string,
    assigned: Array<{ discovered: DiscoveredSkill; record: StoredSkillRecord }>,
    sharedContext?: ToolContext
  ): Promise<ToolDefinition[]> {
    // What a member asks the agent to write lands under this profile's own
    // skills dir, and a skill's tool module and `scripts:` entries are host
    // code. The setting alone cannot approve files written before it was on:
    // each code file must still match content from an approved proposal.
    // Approval is read fail-closed:
    // a database hiccup, or an org the adapter cannot resolve, must not read as
    // approved. The write path still 404s on a profile that is really missing,
    // so only the exec decision degrades.
    const memberAuthoredCodeApproved = await isSkillWriteApprovalRequired(
      this.db,
      orgId,
      profileId
    ).catch((error) => {
      console.warn(
        `[nakama:skills] Treating ${orgId}/${profileId} skill code as unapproved:`,
        error instanceof Error ? error.message : error
      );

      return false;
    });

    const approvedCode = new Map<string, Set<string>>();

    if (memberAuthoredCodeApproved) {
      const proposals = await this.db
        .listSkillProposals(orgId, { profileId, status: "approved" })
        .catch((error) => {
          console.warn(
            "[nakama:skills] Could not read approved skill code:",
            error
          );

          return [];
        });

      for (const proposal of proposals) {
        const files =
          proposal.action === "create"
            ? (proposal.supportingFiles ?? []).map((file) => ({
                bytes: Buffer.from(file.contentBase64, "base64"),
                path: file.path,
              }))
            : (proposal.action === "write_file" ||
                  proposal.action === "approve_code") &&
                proposal.relativePath &&
                proposal.content !== null
              ? [
                  {
                    bytes: Buffer.from(proposal.content),
                    path: proposal.relativePath,
                  },
                ]
              : [];

        for (const file of files) {
          const key = `${proposal.skillName}/${file.path.replaceAll("\\", "/")}`;
          const hashes = approvedCode.get(key) ?? new Set<string>();
          hashes.add(createHash("sha256").update(file.bytes).digest("hex"));
          approvedCode.set(key, hashes);
        }
      }
    }

    const codeIsReviewed = async (skill: DiscoveredSkill): Promise<boolean> => {
      const directories = [skill.directory];

      while (directories.length > 0) {
        const directory = directories.pop()!;

        for (const entry of await readdir(directory, { withFileTypes: true })) {
          const file = path.join(directory, entry.name);

          if (entry.isSymbolicLink()) {
            return false;
          }

          if (entry.isDirectory()) {
            directories.push(file);
          } else if (/\.(?:py|js|ts|mjs|cjs|jsx|tsx)$/i.test(entry.name)) {
            const key = `${skill.name}/${path.relative(skill.directory, file).split(path.sep).join("/")}`;

            const digest = createHash("sha256")
              .update(await readFile(file))
              .digest("hex");

            if (!approvedCode.get(key)?.has(digest)) {
              return false;
            }
          }
        }
      }

      return true;
    };

    const remoteBackend = resolveBashBackend() === "remote";

    const loadable: typeof assigned = [];

    const blocked: Array<{
      discovered: DiscoveredSkill;
      reason: string;
    }> = [];

    for (const item of assigned) {
      if (isPluginOwnedSkill(item.record)) {
        continue;
      }

      // Review approves code for the host, but under the remote backend only
      // code the operator installed may run there.
      if (
        remoteBackend &&
        !isGlobalSkillSourcePath(item.discovered.directory)
      ) {
        blocked.push({
          discovered: item.discovered,
          reason: REMOTE_BACKEND_HOST_CODE_REFUSAL,
        });
        continue;
      }

      const reviewed =
        memberAuthoredCodeApproved &&
        isMemberAuthoredSkillDirectory({
          directory: item.discovered.directory,
          orgId,
          profileId,
        })
          ? await codeIsReviewed(item.discovered).catch(() => false)
          : memberAuthoredCodeApproved;

      const policy = resolveSkillCodeExecutionPolicy({
        directory: item.discovered.directory,
        memberAuthoredCodeApproved: reviewed,
        orgId,
        profileId,
      });

      if (policy.executable) {
        loadable.push(item);
      } else {
        blocked.push({ discovered: item.discovered, reason: policy.reason });
      }
    }

    const skillTools = loadable.filter((item) => item.discovered.hasTool);

    const javascriptSkills = skillTools
      .filter((item) => !item.discovered.toolPath?.endsWith(".py"))
      .map((item) => item.discovered);

    const javascriptTools = sharedContext
      ? (
          await Promise.all(
            javascriptSkills.map((skill) =>
              loadJavascriptSkillTool(skill, sharedContext)
            )
          )
        ).filter((tool): tool is ToolDefinition => tool !== null)
      : await loadSkillTools(javascriptSkills);

    const pythonTools = await Promise.all(
      skillTools
        .filter((item) => item.discovered.toolPath?.endsWith(".py"))
        .map((item) =>
          loadPythonSkillTool(item.discovered, undefined, {
            exposeConfigDir: isGlobalSkillSourcePath(item.discovered.directory),
            useWorkspaceCwd: Boolean(sharedContext),
          })
        )
    );

    // Scripts named in `scripts:` each become their own tool, so a skill is no
    // longer capped at the single tool.py slot.
    const declaredTools = await Promise.all(
      loadable.flatMap((item) =>
        item.discovered.scriptTools.map((script) =>
          loadPythonSkillTool(item.discovered, script, {
            exposeConfigDir: isGlobalSkillSourcePath(item.discovered.directory),
            useWorkspaceCwd: Boolean(sharedContext),
          })
        )
      )
    );

    // The refusals keep the tool names occupied so the model is told why the
    // skill's code did nothing, rather than finding an unknown tool and
    // answering from the script's text as if it had run. A blocked tool
    // module's own exported name is never read, because reading it means
    // importing it, which is exactly what is being refused.
    const refusals = blocked.flatMap(({ discovered, reason }) => {
      const moduleStub = discovered.toolPath
        ? [
            createBlockedSkillCodeTool({
              description: discovered.description,
              name: discovered.name,
              reason,
            }),
          ]
        : [];

      return [
        ...moduleStub,
        ...discovered.scriptTools.map((script) =>
          createBlockedSkillCodeTool({
            description: script.description,
            name: script.name,
            reason,
          })
        ),
      ];
    });

    // A profile that already holds a host shell gets a runner for each skill
    // whose Python no harness reaches, so nothing runs here that the profile
    // could not already run through bash. A shared skill executes for another
    // org's profile, whose tools this one does not see, so it gets none. Under
    // the remote backend bash is not a host shell, so no profile gets one.
    const runners =
      !(sharedContext || remoteBackend) &&
      (await this.db.listToolsForProfile(profileId)).some(
        (tool) => tool.handlerType === "bash"
      )
        ? loadable.map((item) => createPythonSkillRunner(item.discovered))
        : [];

    return [
      ...javascriptTools,
      ...refusals,
      ...[...pythonTools, ...declaredTools, ...runners].filter(
        (tool): tool is ToolDefinition => tool !== null
      ),
    ];
  }

  async listSkillsForProfile(profileId: string): Promise<SkillSummary[]> {
    const profile = await this.db.getProfile(profileId);

    const skills = profile?.orgId
      ? await this.getAssignedSkills(profile.orgId, profileId)
      : await this.db.listSkillsForProfile(profileId);

    return skills
      .filter((record) => !record.orgId || record.orgId === profile?.orgId)
      .map((record) => toSkillSummary(record));
  }

  async recordCatalogViews(
    orgId: string,
    profileId: string,
    skillIds: string[],
    context?: SkillUsageRecordingContext
  ): Promise<void> {
    if (skillIds.length === 0) {
      return;
    }

    const now = new Date().toISOString();

    for (const skillId of skillIds) {
      if (context) {
        const dedupeKey = `${context.sessionId}:${skillId}`;

        if (context.seenCatalogSkillIds.has(dedupeKey)) {
          continue;
        }

        context.seenCatalogSkillIds.add(dedupeKey);
      }

      await this.safeIncrementSkillUsage({
        orgId,
        profileId,
        skillId,
        viewDelta: 1,
        viewedAt: now,
      });
    }
  }

  async recordMatches(
    orgId: string,
    profileId: string,
    skillIds: string[]
  ): Promise<void> {
    if (skillIds.length === 0) {
      return;
    }

    const now = new Date().toISOString();

    for (const skillId of skillIds) {
      await this.safeIncrementSkillUsage({
        orgId,
        profileId,
        skillId,
        useDelta: 1,
        usedAt: now,
      });
    }
  }

  async recordPatch(
    orgId: string,
    profileId: string,
    skillId: string
  ): Promise<void> {
    const now = new Date().toISOString();
    await this.safeIncrementSkillUsage({
      orgId,
      patchDelta: 1,
      patchedAt: now,
      profileId,
      skillId,
    });
  }

  async listSkillUsageForProfile(profileId: string) {
    return this.db.listSkillUsageForProfile(profileId);
  }

  private async safeIncrementSkillUsage(input: {
    orgId: string;
    profileId: string;
    skillId: string;
    viewDelta?: number;
    useDelta?: number;
    patchDelta?: number;
    viewedAt?: string;
    usedAt?: string;
    patchedAt?: string;
  }): Promise<void> {
    try {
      const assigned = await this.getAssignedSkills(
        input.orgId,
        input.profileId
      );

      if (!assigned.some((skill) => skill.id === input.skillId)) {
        return;
      }

      await this.db.incrementSkillUsage(input);
    } catch (error) {
      console.error("Failed to record skill usage:", error);
    }
  }

  async materializeAssignedPluginSkills(
    orgId: string,
    profileId: string
  ): Promise<void> {
    await this.getAssignedDiscoveredSkills(orgId, profileId);
  }

  private async copyPluginSkillToProfile(
    orgId: string,
    profileId: string,
    record: StoredSkillRecord
  ): Promise<string | null> {
    const profile = await this.db.getProfile(profileId);

    if (profile?.orgId !== orgId || record.orgId !== orgId) {
      return null;
    }

    const source = await this.resolveSkillDirectory(record);

    if (!source) {
      return null;
    }

    // Releases are immutable. A new release gets a new copy, and concurrent
    // readers only see complete bundles. Nesting prevents standalone discovery.
    // The name is short and readable so models copy it correctly; the source
    // hash suffix keeps each release in its own directory.
    const version = createHash("sha256")
      .update(source)
      .digest("hex")
      .slice(0, 12);

    const name = `${record.pluginId}.${record.pluginKey}.${version}`;

    if (!PLUGIN_SKILL_COPY_NAME.test(name)) {
      return null;
    }

    const workspace = getProfileSoulDir(orgId, profileId);
    await mkdir(workspace, { mode: 0o700, recursive: true });
    const parent = path.join(workspace, "skills", ".plugins");
    const directory = path.join(parent, name);
    await guardFilePath(directory, null, undefined, { cwd: workspace });
    await guardFilePath(
      path.join(directory, SKILL_FILE_NAME),
      null,
      undefined,
      { cwd: workspace }
    );

    if (await pathExists(path.join(directory, SKILL_FILE_NAME))) {
      return directory;
    }

    await mkdir(parent, { mode: 0o700, recursive: true });
    const staging = await mkdtemp(path.join(parent, ".copy-"));

    try {
      await cp(source, staging, {
        filter: async (file) => {
          if ((await lstat(file)).isSymbolicLink()) {
            throw new Error(
              "Plugin skill bundles cannot contain symbolic links."
            );
          }

          return true;
        },
        recursive: true,
      });

      try {
        await rename(staging, directory);
      } catch (error) {
        // Another request may have published the same immutable release.
        if (!hasSystemErrorCode(error, ["EEXIST", "ENOTEMPTY"])) {
          throw error;
        }
      }

      return directory;
    } finally {
      await rm(staging, { force: true, recursive: true });
    }
  }

  private async getAssignedDiscoveredSkills(
    orgId: string,
    profileId: string
  ): Promise<
    Array<{ discovered: DiscoveredSkill; record: StoredSkillRecord }>
  > {
    // Serialize copies and removals so an in-flight prompt cannot restore a
    // revoked skill after cleanup has completed.
    const key = JSON.stringify([orgId, profileId]);
    const previous = this.profileSkillSyncs.get(key) ?? Promise.resolve();

    const pending = previous
      .catch(() => undefined)
      .then(() => this.syncAssignedDiscoveredSkills(orgId, profileId));

    this.profileSkillSyncs.set(key, pending);

    try {
      return await pending;
    } finally {
      if (this.profileSkillSyncs.get(key) === pending) {
        this.profileSkillSyncs.delete(key);
      }
    }
  }

  private async getAssignedSkills(
    orgId: string,
    profileId: string
  ): Promise<StoredSkillRecord[]> {
    const instance = await this.db.getSharedAgentInstance(orgId, profileId);

    if (!instance) {
      return this.db.listSkillsForProfile(profileId);
    }

    const [team, parent, publication, source] = await Promise.all([
      this.db.getOrganizationById(orgId),
      this.db.getOrganizationById(instance.sourceOrgId),
      this.db.getOrgSharedResource(
        instance.sourceOrgId,
        instance.publicationId
      ),
      this.db.getProfileForOrg(instance.sourceProfileId, instance.sourceOrgId),
    ]);

    if (
      !team ||
      team.archivedAt ||
      team.setupPending ||
      team.parentOrgId !== instance.sourceOrgId ||
      !parent ||
      parent.archivedAt ||
      parent.setupPending ||
      parent.parentOrgId ||
      publication?.resourceKind !== "agent" ||
      publication.resourceId !== instance.sourceProfileId ||
      !source ||
      source.isDefault ||
      source.isSuper ||
      source.acpAgent ||
      source.acpSettings
    ) {
      throw new NakamaApiError("Shared agent is unavailable.", 404);
    }

    const assigned = await this.db.listSkillsForProfile(source.id);
    const publications = await this.db.listOrgSharedResources(parent.id);

    if (
      assigned.some(
        (skill) =>
          !skill.enabled ||
          (skill.orgId &&
            (skill.orgId !== parent.id ||
              !publications.some(
                (entry) =>
                  entry.resourceKind === "skill" &&
                  entry.resourceId === skill.id
              )))
      )
    ) {
      throw new NakamaApiError("Shared agent skills are unavailable.", 409);
    }

    return assigned;
  }

  private async getPromptSkills(
    orgId: string,
    profileId: string
  ): Promise<
    Array<{ discovered: DiscoveredSkill; record: StoredSkillRecord }>
  > {
    const profile = await this.db.getProfile(profileId);

    if (profile?.orgId !== orgId) {
      throw new NakamaApiError("Profile not found.", 404);
    }

    const result = await this.getAssignedDiscoveredSkills(orgId, profileId);
    const team = await this.db.getOrganizationById(orgId);

    const publications = team?.parentOrgId
      ? await this.db.listOrgSharedResources(team.parentOrgId)
      : [];

    for (const record of await this.getAssignedSkills(orgId, profileId)) {
      if (!record.orgId || record.orgId === orgId) {
        continue;
      }

      const publication = publications.find(
        (item) => item.resourceKind === "skill" && item.resourceId === record.id
      );

      if (!publication) {
        continue;
      }

      try {
        const source = await this.resolvePublishedSkill(orgId, publication.id);

        if (
          result.some((item) => item.discovered.name === source.summary.name)
        ) {
          throw new NakamaApiError(
            "Conflicting skill names are assigned.",
            409
          );
        }

        const code = await discoverSkillDirectory(source.directory);
        const directory = `published-skill://${encodeURIComponent(publication.id)}`;
        result.push({
          discovered: {
            body: source.body,
            description: source.summary.description,
            directory,
            disableModelInvocation: source.summary.disableModelInvocation,
            hasTool: code?.hasTool ?? false,
            name: source.summary.name,
            scriptIssues: code?.scriptIssues ?? [],
            scriptTools: (code?.scriptTools ?? []).map((script) => ({
              ...script,
              path: `${directory}/${path.relative(source.directory, script.path).split(path.sep).join("/")}`,
            })),
            skillFilePath: `${directory}/${SKILL_FILE_NAME}`,
            sourceOrganization: source.summary.sourceOrganization,
            toolPath: code?.toolPath
              ? `${directory}/${path.basename(code.toolPath)}`
              : null,
          },
          record,
        });
      } catch (error) {
        if (!(error instanceof NakamaApiError && error.status === 404)) {
          throw error;
        }
      }
    }

    return result;
  }

  private async syncAssignedDiscoveredSkills(
    orgId: string,
    profileId: string
  ): Promise<
    Array<{ discovered: DiscoveredSkill; record: StoredSkillRecord }>
  > {
    const assigned = await this.getAssignedSkills(orgId, profileId);
    const discovered = await discoverSkills({ orgId, profileId });

    const bySourcePath = new Map(
      discovered.map((skill) => [skill.directory, skill])
    );

    const standaloneByName = new Map(
      discovered.map((skill) => [skill.name, skill])
    );

    const resolved: Array<{
      discovered: DiscoveredSkill;
      record: StoredSkillRecord;
    }> = [];

    for (const record of assigned) {
      if (record.orgId && record.orgId !== orgId) {
        continue;
      }

      if (isPluginOwnedSkill(record)) {
        const directory = await this.copyPluginSkillToProfile(
          orgId,
          profileId,
          record
        );

        if (!directory) {
          continue;
        }

        const pluginSkill = await discoverSkillDirectory(directory);

        if (!pluginSkill) {
          continue;
        }

        resolved.push({
          discovered: { ...pluginSkill, hasTool: false, toolPath: null },
          record,
        });
        continue;
      }

      const match =
        bySourcePath.get(record.sourcePath) ??
        standaloneByName.get(record.name) ??
        null;

      if (match) {
        resolved.push({ discovered: match, record });
      }
    }

    await this.prunePluginSkillCopies(
      orgId,
      profileId,
      new Set(
        resolved.flatMap((item) =>
          isPluginOwnedSkill(item.record) ? [item.discovered.directory] : []
        )
      )
    );

    return resolved;
  }

  private async prunePluginSkillCopies(
    orgId: string,
    profileId: string,
    retained: Set<string>
  ): Promise<void> {
    const profile = await this.db.getProfile(profileId);

    if (profile?.orgId !== orgId || !this.pluginService) {
      return;
    }

    const workspace = getProfileSoulDir(orgId, profileId);
    const parent = path.join(workspace, "skills", ".plugins");

    if (!(await pathExists(parent))) {
      return;
    }

    await guardFilePath(parent, null, undefined, { cwd: workspace });

    for (const entry of await readdir(parent)) {
      const directory = path.join(parent, entry);

      // Only delete host-generated release copies, never unrelated files.
      // Older installs named copies by the full 64-char source hash.
      if (
        (PLUGIN_SKILL_COPY_NAME.test(entry) || /^[a-f0-9]{64}$/.test(entry)) &&
        !retained.has(directory)
      ) {
        await guardFilePath(directory, null, undefined, { cwd: workspace });
        await rm(directory, { force: true, recursive: true });
      }
    }
  }

  private async resolveSkillDirectory(
    record: StoredSkillRecord
  ): Promise<string | null> {
    if (isPluginOwnedSkill(record) && record.pluginId && record.pluginKey) {
      if (!(this.pluginService && record.orgId)) {
        return null;
      }

      return this.pluginService.resolveEnabledSkillDirectory(
        record.orgId,
        record.pluginId,
        record.pluginKey
      );
    }

    return record.sourcePath;
  }

  private async getMutableSkillByName(
    name: string,
    orgId: string
  ): Promise<StoredSkillRecord | null> {
    const skills = await this.db.listSkills();

    return (
      skills.find(
        (skill) =>
          skill.name === name &&
          !isPluginOwnedSkill(skill) &&
          (skill.orgId === orgId || skill.orgId == null)
      ) ?? null
    );
  }

  private async syncSkillRecordFromDirectory(
    directory: string,
    name: string,
    verb: "written" | "patched",
    createdBy?: SkillCreatedBy
  ): Promise<StoredSkillRecord> {
    const discovered = await discoverSkillDirectory(directory);

    if (!discovered) {
      throw new Error(`Skill was ${verb} but could not be discovered.`);
    }

    await this.upsertDiscoveredSkill(discovered, createdBy);

    const record =
      (await this.db.getSkillBySourcePath(directory)) ??
      (await this.getMutableSkillByName(
        name,
        orgIdFromSkillSourcePath(directory) ?? ""
      ));

    if (!record) {
      throw new Error(`Skill was ${verb} but could not be synced.`);
    }

    if (createdBy && record.createdBy !== createdBy) {
      const now = new Date().toISOString();
      const updated = { ...record, createdBy, updatedAt: now };
      await this.db.upsertSkill(updated);

      return updated;
    }

    return record;
  }

  private async upsertDiscoveredSkill(
    skill: DiscoveredSkill,
    createdByOverride?: SkillCreatedBy
  ): Promise<{ created: boolean }> {
    const existingByPath = await this.db.getSkillBySourcePath(skill.directory);

    const existingByName = existingByPath
      ? null
      : await this.db.getSkillByName(
          skill.name,
          orgIdFromSkillSourcePath(skill.directory)
        );

    const existing =
      existingByPath ??
      (existingByName && !isPluginOwnedSkill(existingByName)
        ? existingByName
        : null);

    const now = new Date().toISOString();

    const defaultCreatedBy: SkillCreatedBy = isGlobalSkillSourcePath(
      skill.directory
    )
      ? "bundled"
      : "human";

    const sourcePath = existing
      ? pickPreferredSkillSourcePath(existing.sourcePath, skill.directory)
      : skill.directory;

    const record: StoredSkillRecord = {
      createdAt: existing?.createdAt ?? now,
      createdBy: existing?.createdBy ?? createdByOverride ?? defaultCreatedBy,
      description: skill.description,
      disableModelInvocation: skill.disableModelInvocation,
      enabled: existing?.enabled ?? true,
      hasTool: skill.hasTool,
      id: existing?.id ?? createId("skill"),
      name: skill.name,
      // Ownership always follows the winning path, so org_id cannot drift from it.
      orgId: orgIdFromSkillSourcePath(sourcePath),
      sourcePath,
      updatedAt: now,
    };

    await this.db.upsertSkill(record);

    return { created: existing === null };
  }

  /** Snapshot SKILL.md after a write. The first tracked change also keeps the prior content. */
  private async recordSkillVersion(
    record: StoredSkillRecord,
    beforeContent: string | null,
    afterContent: string,
    meta?: ProfileChangeMeta,
    options?: { kind?: "restored"; note?: string | null }
  ): Promise<void> {
    if (beforeContent === afterContent) {
      return;
    }

    if (
      beforeContent !== null &&
      (await this.db.listSkillVersions(record.id, { limit: 1 })).length === 0
    ) {
      await this.db.createSkillVersion({
        actorUserId: null,
        content: beforeContent,
        createdAt: record.createdAt,
        id: createId("skill_version"),
        kind: "original",
        note: null,
        skillId: record.id,
        source: null,
      });
    }

    await this.db.createSkillVersion({
      actorUserId: meta?.actorUserId?.trim() || null,
      content: afterContent,
      createdAt: new Date().toISOString(),
      id: createId("skill_version"),
      kind: options?.kind ?? (beforeContent === null ? "created" : "updated"),
      note: options?.note?.trim() || null,
      skillId: record.id,
      source: meta?.source ?? null,
    });
  }

  private async requireSkill(
    skillId: string,
    orgId?: string
  ): Promise<StoredSkillRecord> {
    const skill = await this.db.getSkill(skillId);

    if (!skill || (orgId && skill.orgId && skill.orgId !== orgId)) {
      throw new NakamaApiError("Skill not found.", 404);
    }

    return skill;
  }

  private async assertProfileOwnedSkill(
    orgId: string,
    profileId: string,
    name: string
  ): Promise<StoredSkillRecord> {
    assertNotBundledSkillName(name);

    const record = await this.getMutableSkillByName(name, orgId);

    if (!record) {
      throw new Error(`Skill "${name}" not found.`);
    }

    if (isPluginOwnedSkill(record)) {
      throw new Error("Plugin-owned skills cannot be edited.");
    }

    if (isGlobalSkillSourcePath(record.sourcePath)) {
      throw new Error("Global skills cannot be modified by agents.");
    }

    if (!isPathWithinProfileSkillsDir(orgId, profileId, record.sourcePath)) {
      throw new Error(`Skill "${name}" is not owned by this profile.`);
    }

    const skillFile = path.join(record.sourcePath, SKILL_FILE_NAME);

    try {
      await readFile(skillFile, "utf8");
    } catch {
      throw new Error(`Skill "${name}" is missing SKILL.md on disk.`);
    }

    return record;
  }

  private async consolidateDuplicateSkills(): Promise<void> {
    const skills = await this.db.listSkills();
    const grouped = new Map<string, StoredSkillRecord[]>();

    for (const skill of skills) {
      if (isPluginOwnedSkill(skill)) {
        continue;
      }

      const key = JSON.stringify([skill.orgId ?? null, skill.name]);
      const group = grouped.get(key) ?? [];
      group.push(skill);
      grouped.set(key, group);
    }

    const profiles = await this.db.listProfiles();

    for (const group of grouped.values()) {
      if (group.length <= 1) {
        continue;
      }

      const canonical = dedupeSkillsByName(group)[0];

      if (!canonical) {
        continue;
      }

      const duplicates = group.filter((skill) => skill.id !== canonical.id);

      for (const profile of profiles) {
        const assigned = await this.db.listSkillsForProfile(profile.id);

        for (const assignedSkill of assigned) {
          if (
            !duplicates.some((duplicate) => duplicate.id === assignedSkill.id)
          ) {
            continue;
          }

          await this.db.assignSkillToProfile(profile.id, canonical.id);
          await this.db.unassignSkillFromProfile(profile.id, assignedSkill.id);
        }
      }

      for (const duplicate of duplicates) {
        await this.db.deleteSkill(duplicate.id);
      }
    }
  }
}

function hasSystemErrorCode<T>(error: T, codes: string[]): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    codes.includes(String(error.code))
  );
}

function toSkillSummary(
  record: StoredSkillRecord,
  usage?: StoredSkillUsageRecord | null
): SkillSummary {
  return {
    createdAt: record.createdAt,
    createdBy: record.createdBy,
    description: record.description,
    disableModelInvocation: record.disableModelInvocation,
    enabled: record.enabled,
    hasTool: record.hasTool,
    id: record.id,
    name: record.name,
    orgId: record.orgId ?? null,
    pluginId: record.pluginId ?? null,
    pluginKey: record.pluginKey ?? null,
    sourcePath: record.sourcePath,
    updatedAt: record.updatedAt,
    usage: usage ? toSkillUsageSummary(usage) : undefined,
  };
}

function toSkillUsageSummary(
  record: StoredSkillUsageRecord | null | undefined
): SkillUsageSummary {
  if (!record) {
    return {
      lastPatchedAt: null,
      lastUsedAt: null,
      lastViewedAt: null,
      patchCount: 0,
      useCount: 0,
      viewCount: 0,
    };
  }

  return {
    lastPatchedAt: record.lastPatchedAt,
    lastUsedAt: record.lastUsedAt,
    lastViewedAt: record.lastViewedAt,
    patchCount: record.patchCount,
    useCount: record.useCount,
    viewCount: record.viewCount,
  };
}

async function readSkillBody(sourcePath: string): Promise<string> {
  try {
    const content = await readFile(`${sourcePath}/SKILL.md`, "utf8");

    const bodyMatch = content.match(
      /^---\r?\n[\s\S]*?\r?\n---\r?\n?([\s\S]*)$/
    );

    return bodyMatch?.[1]?.trim() ?? "";
  } catch {
    return "";
  }
}

export function toSkillSummaries(
  records: StoredSkillRecord[],
  usageRecords: StoredSkillUsageRecord[] = []
): SkillSummary[] {
  const usageBySkillId = new Map(
    usageRecords.map((usage) => [usage.skillId, usage])
  );

  return records.map((record) => ({
    ...toSkillSummary(record, usageBySkillId.get(record.id) ?? null),
    usage: toSkillUsageSummary(usageBySkillId.get(record.id)),
  }));
}
