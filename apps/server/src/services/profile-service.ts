import { existsSync, lstatSync, mkdirSync, renameSync } from "node:fs";
import { cp, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type {
  AcpAgentConfig,
  AssignMcpServerRequest,
  AssignSkillRequest,
  AssignToolRequest,
  CloneProfileRequest,
  CreateProfileRequest,
  CreateToolRequest,
  DeleteKnowledgeBaseResponse,
  DeleteOrganizationKnowledgeBaseResponse,
  DocumentAttachment,
  ImageAttachment,
  ImportKnowledgeBaseZipEntry,
  ImportKnowledgeBaseZipResponse,
  JsonSchema,
  KnowledgeBaseDocument,
  KnowledgeBaseDuplicateAction,
  ListKnowledgeBaseResponse,
  ListProfilesResponse,
  ListToolsResponse,
  MoveProfileRequest,
  ProfileResponse,
  ProfileSummary,
  PublishedKnowledgeBaseDocument,
  PublishedSkillSummary,
  ToolDetail,
  ToolResponse,
  ToolSourceResponse,
  ToolSummary,
  UpdateProfileRequest,
  UploadKnowledgeBaseResponse,
  UploadOrganizationKnowledgeBaseResponse,
} from "@nakama/core";
import {
  createId,
  DEFAULT_KNOWLEDGE_SOURCES,
  deleteProfileAvatar,
  ensureKnowledgeBaseDirs,
  getKnowledgeBaseDir,
  getKnowledgeBaseExtractedPath,
  getKnowledgeBaseManifestPath,
  getKnowledgeBaseStoredDocumentPath,
  getOrgConfigDir,
  getOrgKnowledgeBaseDir,
  getProfileSharedDocumentIds,
  getProfileSoulDir,
  guardFilePath,
  hasProfileAvatar,
  initSoulDirectory,
  KnowledgeBaseDocumentInUseError,
  KnowledgeBaseDuplicateError,
  listKnowledgeBaseDocuments,
  listOrganizationKnowledgeBaseDocuments,
  NakamaApiError,
  nanoid,
  normalizeKnowledgeBaseMediaType,
  pathExists,
  uploadKnowledgeBaseDocument as persistKnowledgeBaseDocument,
  uploadOrganizationKnowledgeBaseDocument as persistOrganizationKnowledgeBaseDocument,
  readKnowledgeBaseDocumentContent,
  readOrganizationKnowledgeBaseDocumentContent,
  readProfileAvatar,
  deleteKnowledgeBaseDocument as removeKnowledgeBaseDocument,
  deleteOrganizationKnowledgeBaseDocument as removeOrganizationKnowledgeBaseDocument,
  resolveSoulStackForProfile,
  saveProfileAvatar,
  writeSoulFile,
} from "@nakama/core";
import { listChannelOwners } from "@nakama/core/channel-config-shared";
import { readTextIfExists } from "@nakama/core/fs";
import {
  MAX_KNOWLEDGE_DOCUMENT_BYTES,
  MAX_KNOWLEDGE_ZIP_BYTES,
} from "@nakama/core/message-content";
import {
  BASH_TOOL_ID,
  BUILTIN_TOOL_IDS,
  GENERATE_IMAGE_TOOL_ID,
  isProtectedToolId,
  SAVE_ARTIFACT_TOOL_ID,
} from "@nakama/core/tools/protected";
import type {
  DatabaseAdapter,
  StoredProfileRecord,
  StoredToolRecord,
} from "@nakama/db";
import {
  ensureBuiltinToolDefinitions,
  ensureProfileDefaultBundledSkills,
} from "@nakama/db";
import { unzipSync } from "fflate";
import { z } from "zod";
import {
  isTenantBashEnabled,
  TENANT_BASH_DISABLED,
} from "../tools/bash-config";
import {
  CUSTOM_TOOL_HANDLERS,
  type CustomToolType,
  customToolTypesLabel,
  getCustomToolHandler,
  isCustomToolType,
} from "./custom-tool-handlers";
import {
  parseToolEnvDeclarations,
  readToolEnvDeclarations,
} from "./custom-tool-shared";
import { toMcpServerSummaries } from "./mcp-service";
import { MemoryBackendService } from "./memory-backend-service";
import {
  describeProfileChangeEvents,
  type ProfileChangeMeta,
  recordProfileChangeEvent,
  soulFieldFromFileName,
  withAssignmentChange,
} from "./profile-change-history";
import {
  deleteProfileWithHistoryArchives,
  sessionHistoryArchivePath,
} from "./session-persistence";
import { sessionTurnRegistry } from "./session-turn-registry";
import { SkillsService, toSkillSummaries } from "./skills-service";
import { readToolSource } from "./tool-source";

const PROFILE_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

const MAX_ZIP_ENTRIES = 100;

/** A ZIP may unpack to this many times its size; more is a ZIP bomb. */
const MAX_ZIP_EXPANSION = 5;

const KNOWLEDGE_ZIP_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".csv",
  ".pdf",
  ".docx",
]);

/**
 * Unpacks an uploaded ZIP in memory, so it holds up to `maxBytes` times
 * MAX_ZIP_EXPANSION at its peak. Rejects unsafe paths and returns only the
 * files, without folders or macOS metadata.
 */
export function readZipUpload(
  zipBase64: string,
  maxBytes: number
): [name: string, bytes: Uint8Array][] {
  const tooLarge = `ZIP file exceeds the ${maxBytes / (1024 * 1024)} MiB limit.`;

  if (!isString(zipBase64) || zipBase64.length === 0) {
    throw new NakamaApiError("ZIP data is required.", 400);
  }

  if (zipBase64.length > Math.ceil(maxBytes / 3) * 4) {
    throw new NakamaApiError(tooLarge, 413);
  }

  const archive = Buffer.from(zipBase64, "base64");

  if (archive.length > maxBytes) {
    throw new NakamaApiError(tooLarge, 413);
  }

  // The canonical round-trip rejects invalid characters and padding without
  // the regex engine's input-size limit on otherwise valid large archives.
  if (archive.toString("base64") !== zipBase64) {
    throw new NakamaApiError("Invalid base64 ZIP data.", 400);
  }

  let count = 0;
  let totalBytes = 0;
  const names = new Set<string>();
  let entries: Record<string, Uint8Array>;

  try {
    entries = unzipSync(archive, {
      filter: ({ name, originalSize }) => {
        count += 1;
        totalBytes += originalSize;

        if (
          count > MAX_ZIP_ENTRIES ||
          !Number.isSafeInteger(originalSize) ||
          originalSize < 0 ||
          originalSize > MAX_KNOWLEDGE_DOCUMENT_BYTES ||
          totalBytes > maxBytes * MAX_ZIP_EXPANSION
        ) {
          throw new NakamaApiError("ZIP file exceeds the entry limits.", 413);
        }

        const path = name.endsWith("/") ? name.slice(0, -1) : name;

        if (
          !path ||
          path.startsWith("/") ||
          path.includes("\\") ||
          /^[A-Za-z]:/.test(path) ||
          /[\u0000-\u001f\u007f]/.test(path) ||
          path
            .split("/")
            .some((segment) => !segment || segment === "." || segment === "..")
        ) {
          throw new NakamaApiError("ZIP file contains an invalid path.", 400);
        }

        if (!name.endsWith("/")) {
          const normalized = path.normalize("NFC");

          if (names.has(normalized)) {
            throw new NakamaApiError("ZIP file contains duplicate paths.", 400);
          }

          names.add(normalized);
        }

        return true;
      },
    });
  } catch (error) {
    if (error instanceof NakamaApiError) {
      throw error;
    }

    throw new NakamaApiError("Invalid ZIP file.", 400);
  }

  return Object.entries(entries).filter(
    ([name]) =>
      !(name.endsWith("/") || name.startsWith("__MACOSX/")) &&
      name.split("/").at(-1) !== ".DS_Store"
  );
}

const BASIC_PROFILE_TOOL_IDS = [
  BUILTIN_TOOL_IDS.write_file,
  BUILTIN_TOOL_IDS.edit_file,
  BUILTIN_TOOL_IDS.read_file,
  BUILTIN_TOOL_IDS.search_files,
  BUILTIN_TOOL_IDS.knowledge_base_search,
  BUILTIN_TOOL_IDS.web_fetch,
  SAVE_ARTIFACT_TOOL_ID,
  GENERATE_IMAGE_TOOL_ID,
] as const;

const SOUL_FILE_KEY_BY_NAME = {
  "INSTRUCTIONS.md": "instructions",
  "MEMORY.md": "memory",
  "SOUL.md": "soul",
  "STYLE.md": "style",
} as const;

/** Everything in the soul stack except MEMORY.md, which a clone starts fresh. */
const CLONED_SOUL_FILE_KEYS = ["instructions", "soul", "style"] as const;

async function copyProfileAvatarTo(
  orgId: string,
  sourceId: string,
  profileId: string
): Promise<void> {
  const avatar = await readProfileAvatar(orgId, sourceId);

  if (!avatar) {
    return;
  }

  await saveProfileAvatar(orgId, profileId, {
    data: avatar.bytes.toString("base64"),
    mediaType: avatar.mediaType,
  });
}

async function copyKnowledgeBaseTo(
  orgId: string,
  sourceId: string,
  profileId: string
): Promise<void> {
  // A legacy `data/knowledge-base` is only moved by KB operations, so migrate
  // it before looking for the current-layout directory.
  await ensureKnowledgeBaseDirs(orgId, sourceId);
  const from = getKnowledgeBaseDir(orgId, sourceId);

  if (!(await pathExists(from))) {
    return;
  }

  // The manifest holds only document metadata and the stored file names carry
  // the document id, not the profile id, so the tree copies as-is.
  await cp(from, getKnowledgeBaseDir(orgId, profileId), {
    force: true,
    recursive: true,
  });
}

export class ProfileService {
  private orgService?: import("./org-service").OrgService;

  setOrgService(service: import("./org-service").OrgService): void {
    this.orgService = service;
  }
  beforeChannelOwnerDelete?: (
    orgId: string,
    profileId: string
  ) => Promise<void>;
  private readonly memoryBackend: MemoryBackendService;
  private readonly skillsService: SkillsService;
  constructor(private readonly db: DatabaseAdapter) {
    this.memoryBackend = new MemoryBackendService(db);
    this.skillsService = new SkillsService(db);
  }

  async listProfiles(orgId: string): Promise<ListProfilesResponse> {
    const profiles = await this.db.listProfilesForOrg(orgId);

    const summaries = await Promise.all(
      profiles.map((profile) => this.toProfileSummary(profile))
    );

    return { profiles: summaries };
  }

  async getProfile(orgId: string, profileId: string): Promise<ProfileResponse> {
    const view = await this.resolveProfileView(
      await this.requireProfile(orgId, profileId)
    );

    const profile = view.profile;

    const tools =
      view.shared?.assignedTools ??
      (await this.db.listToolsForProfile(profileId));

    const mcpServers =
      view.shared?.assignedMcpServers ??
      (await this.db.listMcpServersForProfile(profileId));

    const skills = await this.db.listSkillsForProfile(
      view.shared ? view.instance!.sourceProfileId : profileId
    );

    const skillUsage = await this.db.listSkillUsageForProfile(profileId);
    const publishedSkills: PublishedSkillSummary[] = [];

    for (const skill of skills) {
      if (!skill.orgId || skill.orgId === orgId) {
        continue;
      }

      try {
        publishedSkills.push(
          await this.skillsService.getPublishedSkillSummaryForResource(
            orgId,
            skill.id
          )
        );
      } catch (error) {
        if (!(error instanceof NakamaApiError && error.status === 404)) {
          throw error;
        }
      }
    }

    return {
      profile: {
        ...(await this.toProfileSummary(profile, view)),
        mcpServers: toMcpServerSummaries(mcpServers),
        publishedSkills,
        skills: toSkillSummaries(
          skills.filter((skill) => !skill.orgId || skill.orgId === orgId),
          skillUsage
        ),
        systemPrompt: profile.systemPrompt,
        tools: tools.map(toToolSummary),
      },
    };
  }

  async createProfile(
    orgId: string,
    request: CreateProfileRequest,
    owner?: { ownerUserId: string; sharedWithTeam: boolean }
  ): Promise<ProfileResponse> {
    const name = request.name.trim();

    if (!name) {
      throw new Error("Profile name is required.");
    }

    validateGeneratedSoulFiles(request.soulFiles);

    const profileId = await this.resolveNewProfileId(request.id);
    const now = new Date().toISOString();

    const profile: StoredProfileRecord = {
      automationsEnabled: false,
      createdAt: now,
      id: profileId,
      isDefault: false,
      isSuper: request.isSuper ?? false,
      model: request.model ?? null,
      name,
      orgId,
      ownerUserId: owner?.ownerUserId ?? null,
      sharedWithTeam: owner?.sharedWithTeam ?? true,
      systemPrompt:
        request.systemPrompt?.trim() ?? "You are a helpful personal assistant.",
      updatedAt: now,
    };

    await this.insertNewProfile(profile);
    const soulDir = getProfileSoulDir(orgId, profile.id);
    await initSoulDirectory(soulDir);
    await writeGeneratedSoulFiles(soulDir, request.soulFiles);
    await this.assignDefaultTools(profile.id);
    await ensureProfileDefaultBundledSkills(this.db, profile.id);

    return this.getProfile(orgId, profile.id);
  }

  /**
   * Duplicate a profile inside its own org. Assignments are re-linked by id, as
   * tools, MCP servers and Composio toolkits are shared records; only the soul
   * files, avatar and knowledge base are per-profile bytes and get copied.
   * MEMORY.md is deliberately left at the template `initSoulDirectory` writes,
   * so a clone starts without the source's accumulated continuity.
   */
  async cloneProfile(
    orgId: string,
    sourceId: string,
    request: CloneProfileRequest = {}
  ): Promise<ProfileResponse> {
    const source = await this.requireMutableProfile(orgId, sourceId);

    if (source.isSuper) {
      throw new NakamaApiError("Super Nakama cannot be cloned.", 400);
    }

    const name = request.name?.trim() || `${source.name} (copy)`;
    const profileId = await this.resolveNewProfileId(request.id);
    const now = new Date().toISOString();

    await this.insertNewProfile({
      automationsEnabled: source.automationsEnabled !== false,
      createdAt: now,
      groupsEnabled: source.groupsEnabled !== false,
      id: profileId,
      isDefault: false,
      isSuper: false,
      model: source.model,
      name,
      orgId,
      platformToolsEnabled: source.platformToolsEnabled !== false,
      skillsCuratorConsolidateEnabled: source.skillsCuratorConsolidateEnabled,
      skillsPostTurnReview: source.skillsPostTurnReview,
      skillsWriteApproval: source.skillsWriteApproval,
      systemPrompt: source.systemPrompt,
      updatedAt: now,
    });

    try {
      await this.copyProfileSoul(orgId, sourceId, profileId);
      await this.copyProfileAssignments(sourceId, profileId);
      await copyProfileAvatarTo(orgId, sourceId, profileId);
      await copyKnowledgeBaseTo(orgId, sourceId, profileId);
    } catch (error) {
      await this.cleanupFailedClone(orgId, sourceId, profileId);
      throw error;
    }

    return this.getProfile(orgId, profileId);
  }

  private async cleanupFailedClone(
    orgId: string,
    sourceId: string,
    profileId: string
  ): Promise<void> {
    await rm(getProfileSoulDir(orgId, profileId), {
      force: true,
      recursive: true,
    });

    for (const tool of await this.db.listToolsForProfile(sourceId)) {
      await this.db.unassignToolFromProfile(profileId, tool.id);
    }

    for (const skill of await this.db.listSkillsForProfile(sourceId)) {
      await this.db.unassignSkillFromProfile(profileId, skill.id);
    }

    for (const server of await this.db.listMcpServersForProfile(sourceId)) {
      await this.db.unassignMcpServerFromProfile(profileId, server.id);
    }

    await this.db.replaceProfileComposioToolkits(profileId, []);
    await this.db.deleteProfileForOrg(profileId, orgId);
  }

  // resolveNewProfileId checks the id before this runs, so a concurrent import
  // or create can claim it in between. The insert is the real claim; an upsert
  // here would rewrite the other org's row.
  private async insertNewProfile(profile: StoredProfileRecord): Promise<void> {
    if (!(await this.db.createProfileIfAbsent(profile))) {
      throw new NakamaApiError(
        `Profile id "${profile.id}" is already taken.`,
        409
      );
    }
  }

  private async copyProfileSoul(
    orgId: string,
    sourceId: string,
    profileId: string
  ): Promise<void> {
    const cloneSoulDir = getProfileSoulDir(orgId, profileId);
    await initSoulDirectory(cloneSoulDir);

    const sourceSoul = await resolveSoulStackForProfile(orgId, sourceId);

    for (const key of CLONED_SOUL_FILE_KEYS) {
      const content = sourceSoul?.files[key];

      if (content) {
        await writeSoulFile(cloneSoulDir, key, content);
      }
    }
  }

  private async copyProfileAssignments(
    sourceId: string,
    profileId: string
  ): Promise<void> {
    for (const tool of await this.db.listToolsForProfile(sourceId)) {
      await this.db.assignToolToProfile(profileId, tool.id);
    }

    for (const skill of await this.db.listSkillsForProfile(sourceId)) {
      await this.db.assignSkillToProfile(profileId, skill.id);
    }

    for (const server of await this.db.listMcpServersForProfile(sourceId)) {
      await this.db.assignMcpServerToProfile(profileId, server.id);
    }

    const toolkits = await this.db.listProfileComposioToolkits(sourceId);

    if (toolkits.length > 0) {
      await this.db.replaceProfileComposioToolkits(
        profileId,
        toolkits.map((toolkit) => ({ ...toolkit, profileId }))
      );
    }
  }

  async updateProfile(
    orgId: string,
    profileId: string,
    request: UpdateProfileRequest,
    meta?: ProfileChangeMeta
  ): Promise<ProfileResponse> {
    const profile = await this.requireProfile(orgId, profileId);
    const now = new Date().toISOString();

    if (
      (await this.db.getSharedAgentInstance(orgId, profileId)) &&
      (Object.entries(request).some(
        ([key, value]) => key !== "soulFiles" && value !== undefined
      ) ||
        Object.entries(request.soulFiles ?? {}).some(
          ([name, content]) => name !== "MEMORY.md" && content !== undefined
        ))
    ) {
      throw new NakamaApiError("Shared agent configuration is read-only.", 403);
    }

    validateGeneratedSoulFiles(request.soulFiles);
    validateAcpAgent(request.acpAgent);

    const nextSystemPrompt =
      request.systemPrompt === undefined
        ? profile.systemPrompt
        : request.systemPrompt.trim();

    await this.db.upsertProfile({
      ...profile,
      acpAgent:
        request.acpAgent === undefined ? profile.acpAgent : request.acpAgent,
      automationsEnabled:
        request.automationsEnabled === undefined
          ? profile.automationsEnabled !== false
          : request.automationsEnabled,
      groupsEnabled:
        request.groupsEnabled === undefined
          ? profile.groupsEnabled !== false
          : request.groupsEnabled,
      model: request.model === undefined ? profile.model : request.model,
      name: request.name?.trim() ?? profile.name,
      platformToolsEnabled:
        request.platformToolsEnabled === undefined
          ? profile.platformToolsEnabled !== false
          : request.platformToolsEnabled,
      sharedWithTeam: request.sharedWithTeam ?? profile.sharedWithTeam,
      skillsCuratorConsolidateEnabled:
        request.skillsCuratorConsolidateEnabled === undefined
          ? profile.skillsCuratorConsolidateEnabled
          : request.skillsCuratorConsolidateEnabled,
      skillsPostTurnReview:
        request.skillsPostTurnReview === undefined
          ? profile.skillsPostTurnReview
          : request.skillsPostTurnReview,
      skillsWriteApproval:
        request.skillsWriteApproval === undefined
          ? profile.skillsWriteApproval
          : request.skillsWriteApproval,
      systemPrompt: nextSystemPrompt,
      thinkingEffort:
        request.thinkingEffort === undefined
          ? profile.thinkingEffort
          : request.thinkingEffort,
      updatedAt: now,
    });

    if (meta && request.systemPrompt !== undefined) {
      const before = profile.systemPrompt;

      if (before !== nextSystemPrompt) {
        await recordProfileChangeEvent(this.db, {
          actorUserId: meta.actorUserId,
          afterValue: nextSystemPrompt,
          beforeValue: before,
          createdAt: now,
          field: "system_prompt",
          orgId,
          profileId,
          source: meta.source,
        });
      }
    }

    if (meta && request.soulFiles) {
      const soulDir = getProfileSoulDir(orgId, profileId);

      for (const [fileName, content] of Object.entries(request.soulFiles)) {
        if (content === undefined) {
          continue;
        }

        const field = soulFieldFromFileName(fileName);

        if (!field) {
          continue;
        }

        const before =
          (await readTextIfExists(join(soulDir, fileName))) ?? null;

        if (before === content) {
          continue;
        }

        await recordProfileChangeEvent(this.db, {
          actorUserId: meta.actorUserId,
          afterValue: content,
          beforeValue: before,
          createdAt: now,
          field,
          orgId,
          profileId,
          source: meta.source,
        });
      }
    }

    await writeUpdatedSoulFiles(
      getProfileSoulDir(orgId, profileId),
      request.soulFiles
    );

    return this.getProfile(orgId, profileId);
  }

  async moveProfile(
    orgId: string,
    profileId: string,
    request: MoveProfileRequest
  ): Promise<ProfileResponse> {
    await this.requireMutableProfile(orgId, profileId);

    for (const platform of [
      "telegram",
      "discord",
      "whatsapp",
      "slack",
      "teams",
    ] as const) {
      if (
        (await listChannelOwners(platform)).some(
          (owner) => owner.orgId === orgId && owner.profileId === profileId
        )
      ) {
        throw new NakamaApiError(
          "Disconnect this agent's channels before moving it.",
          409
        );
      }
    }

    const destination = request?.organizationId;

    if (!(isString(destination) && destination.trim())) {
      throw new NakamaApiError("Destination organization is required.", 400);
    }

    const target = await this.db.getOrganizationById(destination);

    if (!target || target.archivedAt) {
      throw new NakamaApiError("Destination organization is unavailable.", 404);
    }

    if (destination === orgId) {
      throw new NakamaApiError("Choose another organization.", 400);
    }

    const sessions = (await this.db.listSessions()).filter(
      (session) => session.profileId === profileId
    );

    if (sessions.some((session) => sessionTurnRegistry.isActive(session.id))) {
      throw new NakamaApiError(
        "Wait for active chats to finish before moving this profile.",
        409
      );
    }

    const from = getProfileSoulDir(orgId, profileId);
    const to = getProfileSoulDir(destination, profileId);

    const paths: [string, string][] = [
      [from, to],
      ...sessions.map((session): [string, string] => [
        sessionHistoryArchivePath(orgId, session.id),
        sessionHistoryArchivePath(destination, session.id),
      ]),
    ];

    const moved: [string, string][] = [];
    const automationIds = await this.listProfileAutomationIds(orgId, profileId);

    // Moved automations are disabled; the owner makes a new secret in the new org.
    // Delete first so a failure leaves no valid secret on a moved automation.
    for (const id of automationIds) {
      await this.db.deleteAutomationWebhookSecret(id);
    }

    try {
      for (const [source, targetPath] of paths) {
        if (lstatSync(targetPath, { throwIfNoEntry: false })) {
          throw new NakamaApiError(
            "Destination already contains profile data.",
            409
          );
        }

        if (!existsSync(source)) {
          continue;
        }

        mkdirSync(dirname(targetPath), { recursive: true });
        renameSync(source, targetPath);
        moved.push([source, targetPath]);
      }

      await this.db.moveProfile(profileId, orgId, destination, from, to);
    } catch (error) {
      for (const [source, targetPath] of moved.reverse()) {
        renameSync(targetPath, source);
      }

      throw error;
    }

    return this.getProfile(destination, profileId);
  }

  private async listProfileAutomationIds(
    orgId: string,
    profileId: string
  ): Promise<string[]> {
    return (await this.db.listAutomationsForOrg(orgId))
      .filter((automation) => automation.profileId === profileId)
      .map((automation) => automation.id);
  }

  async deleteProfile(orgId: string, profileId: string): Promise<void> {
    const profile = await this.requireProfile(orgId, profileId);

    let successorId: string | undefined;

    if (profile.isDefault) {
      const orgProfiles = await this.db.listProfilesForOrg(orgId);

      let successor: StoredProfileRecord | undefined;

      for (const entry of orgProfiles) {
        if (
          entry.id === profileId ||
          entry.isSuper ||
          (await this.db.getSharedAgentInstance(orgId, entry.id))
        ) {
          continue;
        }

        successor = entry;
        break;
      }

      if (orgProfiles.length < 3 || !successor) {
        throw new Error(
          "The default profile can only be deleted when the organization has at least 3 profiles."
        );
      }

      successorId = successor.id;
    }

    await this.beforeChannelOwnerDelete?.(orgId, profileId);

    // Webhook secrets go with the profile's automations (FK cascade).
    const deleted = await deleteProfileWithHistoryArchives(
      this.db,
      orgId,
      profileId,
      successorId
    );

    if (!deleted) {
      throw new Error("Profile not found.");
    }
  }

  async listTools(orgId: string): Promise<ListToolsResponse> {
    await ensureBuiltinToolDefinitions(this.db);

    const records = await this.db.listTools();

    // Custom modules are org-owned; an ownerless one is unclaimed, not shared.
    const tools = records.filter((tool) =>
      tool.orgId ? tool.orgId === orgId : !isCustomToolType(tool.handlerType)
    );

    const details = tools.map(toToolDetail);

    return {
      tools: [...details, ...(await this.listPublishedTools(orgId, records))],
    };
  }

  private async listPublishedTools(
    orgId: string,
    records: StoredToolRecord[]
  ): Promise<ToolDetail[]> {
    const details: ToolDetail[] = [];
    const team = await this.db.getOrganizationById(orgId);

    const parent =
      team?.parentOrgId && !team.archivedAt && !team.setupPending
        ? await this.db.getOrganizationById(team.parentOrgId)
        : null;

    if (
      parent &&
      !parent.archivedAt &&
      !parent.setupPending &&
      !parent.parentOrgId
    ) {
      const publications = await this.db.listOrgSharedResources(parent.id);

      for (const publication of publications) {
        if (publication.resourceKind !== "tool") {
          continue;
        }

        const record = records.find(
          (tool) =>
            tool.id === publication.resourceId && tool.orgId === parent.id
        );

        if (!record) {
          continue;
        }

        const config = z
          .object({ requiresApiKey: z.boolean().optional() })
          .safeParse(record.handlerConfig);

        details.push({
          ...toToolDetail(record),
          handlerConfig: {
            env: readToolEnvDeclarations(record.handlerConfig),
            requiresApiKey:
              config.success && config.data.requiresApiKey === true,
          },
          publicationId: publication.id,
          scope: "parent",
          sourceOrganization: { id: parent.id, name: parent.name },
        });
      }
    }

    return details;
  }

  async getTool(toolId: string, orgId?: string): Promise<ToolResponse> {
    const detail = orgId
      ? (await this.listTools(orgId)).tools.find((tool) => tool.id === toolId)
      : undefined;

    if (orgId && !detail) {
      throw new NakamaApiError("Tool not found.", 404);
    }

    const tool = await this.requireTool(toolId);

    return {
      tool: await enrichToolParameters(detail ?? toToolDetail(tool), tool),
    };
  }

  async getToolSource(
    toolId: string,
    orgId?: string
  ): Promise<ToolSourceResponse> {
    if (orgId) {
      const detail = (await this.listTools(orgId)).tools.find(
        (tool) => tool.id === toolId
      );

      if (!detail || detail.scope === "parent") {
        throw new NakamaApiError("Tool source is unavailable.", 404);
      }
    }

    const tool = await this.requireTool(toolId);

    return readToolSource(tool);
  }

  async listProfileTools(
    orgId: string,
    profileId: string
  ): Promise<ListToolsResponse> {
    const view = await this.resolveProfileView(
      await this.requireProfile(orgId, profileId)
    );

    const tools = view.instance
      ? (view.shared?.assignedTools ?? [])
      : await this.db.listToolsForProfile(profileId);

    const sharedCatalog = tools.some(
      (tool) => tool.orgId && tool.orgId !== orgId
    )
      ? await this.listPublishedTools(orgId, tools)
      : [];

    return {
      tools: tools.flatMap((tool) => {
        if (!tool.orgId || tool.orgId === orgId) {
          return [toToolDetail(tool)];
        }

        const shared = sharedCatalog.find((entry) => entry.id === tool.id);

        return shared ? [shared] : [];
      }),
    };
  }

  async deleteTool(toolId: string): Promise<void> {
    const tool = await this.db.getTool(toolId);

    if (!tool) {
      throw new Error("Tool not found.");
    }

    if (isProtectedToolId(tool.id)) {
      throw new Error(`Built-in tool "${tool.name}" cannot be deleted.`);
    }

    if (tool.pluginId) {
      throw new Error("Plugin-owned tools cannot be deleted.");
    }

    const deleted = await this.db.deleteTool(toolId);

    if (!deleted) {
      throw new Error("Tool not found.");
    }
  }

  async createTool(
    request: CreateToolRequest,
    orgId: string
  ): Promise<ToolDetail> {
    const name = request.name.trim();
    const description = request.description.trim();

    if (!name) {
      throw new Error("Tool name is required.");
    }

    if (!description) {
      throw new Error("Tool description is required.");
    }

    const existing = await this.db.getToolByNameForOrg(orgId, name);

    if (existing) {
      throw new Error(`Tool already exists: ${name}`);
    }

    const handlerType = readToolHandlerType(request.handlerType);

    const rawHandlerConfig = request.handlerConfig;

    if (!isRawCustomToolHandlerConfig(rawHandlerConfig)) {
      throw new Error(
        `Custom tools require handlerConfig.modulePath ending in "${CUSTOM_TOOL_HANDLERS[handlerType].extension}".`
      );
    }

    const handlerConfig = readCustomToolHandlerConfig(
      handlerType,
      rawHandlerConfig
    );

    await CUSTOM_TOOL_HANDLERS[handlerType].validateModule(
      handlerConfig.modulePath,
      orgId
    );

    const now = new Date().toISOString();

    const record: StoredToolRecord = {
      createdAt: now,
      description,
      handlerConfig,
      handlerType,
      id: createId("tool"),
      name,
      orgId,
      updatedAt: now,
    };

    await this.db.upsertTool(record);

    return enrichToolParameters(toToolDetail(record), record);
  }

  async assignTool(
    orgId: string,
    profileId: string,
    request: AssignToolRequest,
    meta?: ProfileChangeMeta
  ): Promise<ProfileResponse> {
    await this.requireMutableProfile(orgId, profileId);

    const tool = (await this.listTools(orgId)).tools.find(
      (item) => item.id === request.toolId
    );

    if (!tool) {
      throw new NakamaApiError("Tool not found.", 404);
    }

    if (tool.id === BASH_TOOL_ID && !isTenantBashEnabled()) {
      throw new NakamaApiError(TENANT_BASH_DISABLED, 403);
    }

    const assigned = await this.db.listToolsForProfile(profileId);

    if (
      assigned.some((item) => item.id !== tool.id && item.name === tool.name)
    ) {
      throw new NakamaApiError("Conflicting tool names are assigned.", 409);
    }

    await withAssignmentChange(
      this.db,
      { field: "tools", meta, orgId, profileId },
      () => this.db.assignToolToProfile(profileId, request.toolId)
    );

    return this.getProfile(orgId, profileId);
  }

  async unassignTool(
    orgId: string,
    profileId: string,
    toolId: string,
    meta?: ProfileChangeMeta
  ): Promise<ProfileResponse> {
    await this.requireMutableProfile(orgId, profileId);

    await withAssignmentChange(
      this.db,
      { field: "tools", meta, orgId, profileId },
      async () => {
        const removed = await this.db.unassignToolFromProfile(
          profileId,
          toolId
        );

        if (!removed) {
          throw new Error("Tool is not assigned to this profile.");
        }
      }
    );

    return this.getProfile(orgId, profileId);
  }

  async assignMcpServer(
    orgId: string,
    profileId: string,
    request: AssignMcpServerRequest,
    meta?: ProfileChangeMeta
  ): Promise<ProfileResponse> {
    await this.requireMutableProfile(orgId, profileId);

    const server = await this.db.getMcpServer(request.serverId);

    if (!server) {
      throw new Error("MCP server not found.");
    }

    await withAssignmentChange(
      this.db,
      { field: "mcp", meta, orgId, profileId },
      () => this.db.assignMcpServerToProfile(profileId, request.serverId)
    );

    return this.getProfile(orgId, profileId);
  }

  async unassignMcpServer(
    orgId: string,
    profileId: string,
    serverId: string,
    meta?: ProfileChangeMeta
  ): Promise<ProfileResponse> {
    await this.requireMutableProfile(orgId, profileId);

    await withAssignmentChange(
      this.db,
      { field: "mcp", meta, orgId, profileId },
      async () => {
        const removed = await this.db.unassignMcpServerFromProfile(
          profileId,
          serverId
        );

        if (!removed) {
          throw new Error("MCP server is not assigned to this profile.");
        }
      }
    );

    return this.getProfile(orgId, profileId);
  }

  async assignSkill(
    orgId: string,
    profileId: string,
    request: AssignSkillRequest,
    meta?: ProfileChangeMeta
  ): Promise<ProfileResponse> {
    await this.requireMutableProfile(orgId, profileId);

    const skill = await this.db.getSkill(request.skillId);

    if (!skill) {
      throw new Error("Skill not found.");
    }

    if (skill.orgId != null && skill.orgId !== orgId) {
      await this.skillsService.getPublishedSkillSummaryForResource(
        orgId,
        skill.id
      );
    }

    const assigned = await this.db.listSkillsForProfile(profileId);

    if (
      assigned.some(
        (existing) => existing.id !== skill.id && existing.name === skill.name
      )
    ) {
      throw new NakamaApiError(
        "A different skill with this name is assigned.",
        409
      );
    }

    await withAssignmentChange(
      this.db,
      { field: "skills", meta, orgId, profileId },
      () => this.db.assignSkillToProfile(profileId, request.skillId)
    );

    return this.getProfile(orgId, profileId);
  }

  async unassignSkill(
    orgId: string,
    profileId: string,
    skillId: string,
    meta?: ProfileChangeMeta
  ): Promise<ProfileResponse> {
    await this.requireMutableProfile(orgId, profileId);

    await withAssignmentChange(
      this.db,
      { field: "skills", meta, orgId, profileId },
      async () => {
        const removed = await this.db.unassignSkillFromProfile(
          profileId,
          skillId
        );

        if (!removed) {
          throw new Error("Skill is not assigned to this profile.");
        }
      }
    );

    return this.getProfile(orgId, profileId);
  }

  async listProfileChangeHistory(
    orgId: string,
    profileId: string,
    options: { limit?: number; offset?: number } = {}
  ) {
    await this.requireProfile(orgId, profileId);

    const events = await this.db.listProfileChangeEvents(
      orgId,
      profileId,
      options
    );

    return {
      events: await describeProfileChangeEvents(this.db, orgId, events),
    };
  }

  async uploadProfileAvatar(
    orgId: string,
    profileId: string,
    attachment: ImageAttachment
  ): Promise<ProfileResponse> {
    const profile = await this.requireMutableProfile(orgId, profileId);

    await saveProfileAvatar(orgId, profileId, attachment);

    const now = new Date().toISOString();
    await this.db.upsertProfile({
      ...profile,
      updatedAt: now,
    });

    return this.getProfile(orgId, profileId);
  }

  async getProfileAvatar(
    orgId: string,
    profileId: string
  ): Promise<{ mediaType: string; bytes: Buffer }> {
    await this.requireProfile(orgId, profileId);

    const avatar = await readProfileAvatar(orgId, profileId);

    if (!avatar) {
      throw new NakamaApiError("Profile avatar not found.", 404);
    }

    return avatar;
  }

  async deleteProfileAvatar(orgId: string, profileId: string): Promise<void> {
    const profile = await this.requireMutableProfile(orgId, profileId);
    const removed = await deleteProfileAvatar(orgId, profileId);

    if (!removed) {
      throw new NakamaApiError("Profile avatar not found.", 404);
    }

    const now = new Date().toISOString();
    await this.db.upsertProfile({
      ...profile,
      updatedAt: now,
    });
  }

  async listKnowledgeBase(
    orgId: string,
    profileId: string
  ): Promise<ListKnowledgeBaseResponse> {
    await this.requireProfile(orgId, profileId);

    const [documents, sharedDocumentIds, organizationDocuments] =
      await Promise.all([
        listKnowledgeBaseDocuments(orgId, profileId),
        getProfileSharedDocumentIds(orgId, profileId),
        listOrganizationKnowledgeBaseDocuments(orgId),
      ]);

    const shared = organizationDocuments
      .filter((document) => sharedDocumentIds.includes(document.id))
      .map((document) => ({ ...document, scope: "organization" as const }));

    const sources = DEFAULT_KNOWLEDGE_SOURCES;

    return {
      documents: [
        ...documents.map((document) => ({
          ...document,
          scope: "profile" as const,
        })),
        ...shared,
      ],
      profileId,
      publishedDocuments: await this.listPublishedKnowledgeBaseDocuments(orgId),
      sources,
    };
  }

  async uploadKnowledgeBaseDocument(
    orgId: string,
    profileId: string,
    document: DocumentAttachment,
    onDuplicate?: KnowledgeBaseDuplicateAction
  ): Promise<UploadKnowledgeBaseResponse> {
    await this.requireProfile(orgId, profileId);

    try {
      const uploaded = await persistKnowledgeBaseDocument(
        orgId,
        profileId,
        document,
        onDuplicate
      );

      await this.memoryBackend.syncKnowledge(orgId, profileId);

      return {
        document: uploaded.document,
        outcome: uploaded.outcome,
        profileId,
      };
    } catch (error) {
      if (error instanceof KnowledgeBaseDuplicateError) {
        throw new NakamaApiError(error.message, 409);
      }

      const message =
        error instanceof Error
          ? error.message
          : "Failed to upload knowledge base document.";

      throw new NakamaApiError(message, 400);
    }
  }

  async importKnowledgeBaseZip(
    orgId: string,
    profileId: string,
    zipBase64: string
  ): Promise<ImportKnowledgeBaseZipResponse> {
    await this.requireProfile(orgId, profileId);
    const files = readZipUpload(zipBase64, MAX_KNOWLEDGE_ZIP_BYTES);

    if (
      !files.some(([name]) =>
        KNOWLEDGE_ZIP_EXTENSIONS.has(
          name.slice(name.lastIndexOf(".")).toLowerCase()
        )
      )
    ) {
      throw new NakamaApiError("ZIP file has no supported documents.", 400);
    }

    const entries: ImportKnowledgeBaseZipEntry[] = [];

    for (const [filename, bytes] of files) {
      const extension = filename.slice(filename.lastIndexOf(".")).toLowerCase();

      if (!KNOWLEDGE_ZIP_EXTENSIONS.has(extension)) {
        entries.push({
          filename,
          outcome: "unsupported",
          reason: "Unsupported document type.",
        });
        continue;
      }

      try {
        const { document } = await persistKnowledgeBaseDocument(
          orgId,
          profileId,
          {
            data: Buffer.from(bytes).toString("base64"),
            filename,
            mediaType: normalizeKnowledgeBaseMediaType("", filename),
          },
          "error"
        );

        const entry: ImportKnowledgeBaseZipEntry = {
          documentId: document.id,
          filename,
          outcome: "created",
          status: document.status,
        };

        if (document.error) {
          entry.reason = document.error;
        }

        entries.push(entry);
      } catch (error) {
        if (error instanceof KnowledgeBaseDuplicateError) {
          entries.push({
            documentId: error.existing.id,
            filename,
            match: error.match,
            outcome: "duplicate",
            status: error.existing.status,
          });
          continue;
        }

        entries.push({
          filename,
          outcome: "error",
          reason:
            error instanceof Error
              ? error.message
              : "Could not import document.",
        });
      }
    }

    await this.memoryBackend.syncKnowledge(orgId, profileId);

    return {
      entries,
      profileId,
      totals: {
        created: entries.filter((entry) => entry.outcome === "created").length,
        duplicate: entries.filter((entry) => entry.outcome === "duplicate")
          .length,
        error: entries.filter((entry) => entry.outcome === "error").length,
        failedExtraction: entries.filter(
          (entry) => entry.outcome === "created" && entry.status === "failed"
        ).length,
        unsupported: entries.filter((entry) => entry.outcome === "unsupported")
          .length,
      },
    };
  }

  async deleteKnowledgeBaseDocument(
    orgId: string,
    profileId: string,
    documentId: string
  ): Promise<DeleteKnowledgeBaseResponse> {
    await this.requireProfile(orgId, profileId);

    const deleted = await removeKnowledgeBaseDocument(
      orgId,
      profileId,
      documentId
    );

    // A retry must also finish a remote deletion after the local file is gone.
    await this.memoryBackend.syncKnowledge(orgId, profileId);

    if (!deleted) {
      throw new NakamaApiError("Knowledge base document not found.", 404);
    }

    return { deleted: true, documentId, profileId };
  }

  /**
   * Profile ids from the profile table, so the shared document guards ignore
   * leftover directories whose profile row is already gone.
   */
  private async orgProfileIds(orgId: string): Promise<string[]> {
    const profiles = await this.db.listProfilesForOrg(orgId);

    return profiles.map((profile) => profile.id);
  }

  async listOrganizationKnowledgeBase(
    orgId: string
  ): Promise<{ documents: KnowledgeBaseDocument[] }> {
    const dir = getOrgKnowledgeBaseDir(orgId);

    try {
      await guardFilePath(dir, null, undefined, {
        allowedDirs: [getOrgConfigDir(orgId)],
      });
      await guardFilePath(getKnowledgeBaseManifestPath(dir), null, undefined, {
        allowedDirs: [dir],
      });
    } catch {
      throw new NakamaApiError("Knowledge catalog is unavailable.", 404);
    }

    const documents = await listOrganizationKnowledgeBaseDocuments(orgId);

    return {
      documents: documents.map((document) => ({
        ...document,
        scope: "organization" as const,
      })),
    };
  }

  async uploadOrganizationKnowledgeBaseDocument(
    orgId: string,
    document: DocumentAttachment,
    onDuplicate?: KnowledgeBaseDuplicateAction
  ): Promise<UploadOrganizationKnowledgeBaseResponse> {
    try {
      const uploaded = await persistOrganizationKnowledgeBaseDocument(
        orgId,
        document,
        onDuplicate,
        await this.orgProfileIds(orgId),
        (documentId) => this.unpublishKnowledgeDocument(orgId, documentId)
      );

      return {
        document: { ...uploaded.document, scope: "organization" },
        outcome: uploaded.outcome,
      };
    } catch (error) {
      if (error instanceof KnowledgeBaseDuplicateError) {
        throw new NakamaApiError(error.message, 409);
      }

      // Replacing a shared document that a profile still references is a
      // conflict, not a bad request.
      if (error instanceof KnowledgeBaseDocumentInUseError) {
        throw new NakamaApiError(error.message, 409);
      }

      const message =
        error instanceof Error
          ? error.message
          : "Failed to upload knowledge base document.";

      throw new NakamaApiError(message, 400);
    }
  }

  /**
   * Organization documents are shared, so removal keeps the `profileIds` that
   * still reference them in the 409 response body for the caller to resolve.
   */
  async deleteOrganizationKnowledgeBaseDocument(
    orgId: string,
    documentId: string
  ): Promise<DeleteOrganizationKnowledgeBaseResponse> {
    const deleted = await removeOrganizationKnowledgeBaseDocument(
      orgId,
      documentId,
      await this.orgProfileIds(orgId),
      (removedId) => this.unpublishKnowledgeDocument(orgId, removedId)
    );

    if (!deleted) {
      throw new NakamaApiError("Knowledge base document not found.", 404);
    }

    return { deleted: true, documentId };
  }

  private async unpublishKnowledgeDocument(
    orgId: string,
    documentId: string
  ): Promise<void> {
    for (const publication of await this.db.listOrgSharedResources(orgId)) {
      if (
        publication.resourceKind === "knowledge" &&
        publication.resourceId === documentId
      ) {
        await this.db.deleteOrgSharedResource(orgId, publication.id);
      }
    }
  }

  async readOrganizationKnowledgeBaseDocument(
    orgId: string,
    documentId: string,
    options: { render?: "text" } = {}
  ): Promise<{ bytes: Buffer; contentType: string; filename: string }> {
    try {
      return await readOrganizationKnowledgeBaseDocumentContent(
        orgId,
        documentId,
        options
      );
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Knowledge base document not found.";

      throw new NakamaApiError(message, 404);
    }
  }

  async listPublishedKnowledgeBaseDocuments(
    orgId: string
  ): Promise<PublishedKnowledgeBaseDocument[]> {
    const organization = await this.db.getOrganizationById(orgId);

    if (!organization || organization.archivedAt || !organization.parentOrgId) {
      return [];
    }

    const documents: PublishedKnowledgeBaseDocument[] = [];

    for (const publication of await this.db.listOrgSharedResources(
      organization.parentOrgId
    )) {
      if (publication.resourceKind !== "knowledge") {
        continue;
      }

      try {
        documents.push(
          await this.resolvePublishedKnowledgeBaseDocument(
            orgId,
            publication.id
          )
        );
      } catch (error) {
        if (!(error instanceof NakamaApiError && error.status === 404)) {
          throw error;
        }
      }
    }

    return documents;
  }

  async readPublishedKnowledgeBaseDocument(
    orgId: string,
    publicationId: string,
    options: { render?: "text" } = {}
  ): Promise<{ bytes: Buffer; contentType: string; filename: string }> {
    const document = await this.resolvePublishedKnowledgeBaseDocument(
      orgId,
      publicationId
    );

    try {
      return await readOrganizationKnowledgeBaseDocumentContent(
        document.sourceOrganization.id,
        document.id,
        options
      );
    } catch {
      throw new NakamaApiError("Not found", 404);
    }
  }

  private async resolvePublishedKnowledgeBaseDocument(
    orgId: string,
    publicationId: string
  ): Promise<PublishedKnowledgeBaseDocument> {
    const organization = await this.db.getOrganizationById(orgId);

    if (!organization || organization.archivedAt) {
      throw new NakamaApiError("Not found", 404);
    }

    const sourceOrgId = organization.parentOrgId ?? orgId;
    const source = await this.db.getOrganizationById(sourceOrgId);

    const publication = await this.db.getOrgSharedResource(
      sourceOrgId,
      publicationId
    );

    if (
      !source ||
      source.archivedAt ||
      publication?.resourceKind !== "knowledge"
    ) {
      throw new NakamaApiError("Not found", 404);
    }

    const dir = getOrgKnowledgeBaseDir(sourceOrgId);

    try {
      await guardFilePath(dir, null, undefined, {
        allowedDirs: [getOrgConfigDir(sourceOrgId)],
      });
      await guardFilePath(getKnowledgeBaseManifestPath(dir), null, undefined, {
        allowedDirs: [dir],
      });

      const document = (
        await listOrganizationKnowledgeBaseDocuments(sourceOrgId)
      ).find(
        (entry) =>
          entry.id === publication.resourceId && entry.status === "ready"
      );

      if (!document) {
        throw new NakamaApiError("Not found", 404);
      }

      const stored = await guardFilePath(
        getKnowledgeBaseStoredDocumentPath(dir, document.id, document.filename),
        null,
        undefined,
        { allowedDirs: [dir] }
      );

      if (!(await stat(stored.resolved)).isFile()) {
        throw new NakamaApiError("Not found", 404);
      }

      await guardFilePath(
        getKnowledgeBaseExtractedPath(dir, document.id),
        null,
        undefined,
        { allowedDirs: [dir] }
      );

      return {
        filename: document.filename,
        id: document.id,
        mediaType: document.mediaType,
        publicationId: publication.id,
        scope: "parent",
        sizeBytes: document.sizeBytes,
        sourceOrganization: { id: source.id, name: source.name },
        status: document.status,
        uploadedAt: document.uploadedAt,
      };
    } catch {
      throw new NakamaApiError("Not found", 404);
    }
  }

  async readKnowledgeBaseDocument(
    orgId: string,
    profileId: string,
    documentId: string,
    options: { render?: "text" } = {}
  ): Promise<{ bytes: Buffer; contentType: string; filename: string }> {
    await this.requireProfile(orgId, profileId);

    try {
      return await readKnowledgeBaseDocumentContent(
        orgId,
        profileId,
        documentId,
        options
      );
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Knowledge base document not found.";

      throw new NakamaApiError(message, 404);
    }
  }

  /**
   * Generated ids are random (names may repeat across orgs), so an id only
   * collides when the caller asked for a specific one.
   */
  private async resolveNewProfileId(
    requestedId: string | undefined
  ): Promise<string> {
    const trimmed = requestedId?.trim();

    if (!trimmed) {
      return nanoid();
    }

    if (!PROFILE_ID_PATTERN.test(trimmed)) {
      throw new NakamaApiError(
        "Profile id must start with a letter or number and use only letters, numbers, underscores, and hyphens (max 64 characters).",
        400
      );
    }

    if (await this.isProfileIdTaken(trimmed)) {
      throw new NakamaApiError(
        `Profile id "${trimmed}" is already taken.`,
        409
      );
    }

    return trimmed;
  }

  /**
   * On Windows `Sales` and `sales` would share one profile folder, because
   * NTFS names are case-insensitive, so there an id taken in any case is taken.
   */
  private async isProfileIdTaken(id: string): Promise<boolean> {
    if (await this.db.getProfile(id)) {
      return true;
    }

    if (process.platform !== "win32") {
      return false;
    }

    const lowered = id.toLowerCase();

    return (await this.db.listProfiles()).some(
      (profile) => profile.id.toLowerCase() === lowered
    );
  }

  private async requireMutableProfile(
    orgId: string,
    profileId: string
  ): Promise<StoredProfileRecord> {
    const profile = await this.requireProfile(orgId, profileId);

    if (await this.db.getSharedAgentInstance(orgId, profileId)) {
      throw new NakamaApiError("Shared agent configuration is read-only.", 403);
    }

    return profile;
  }

  private async requireProfile(
    orgId: string,
    profileId: string
  ): Promise<StoredProfileRecord> {
    const profile = await this.db.getProfileForOrg(profileId, orgId);

    if (!profile) {
      throw new NakamaApiError("Profile not found.", 404);
    }

    return profile;
  }

  private async assignDefaultTools(profileId: string): Promise<void> {
    for (const toolId of BASIC_PROFILE_TOOL_IDS) {
      const tool = await this.db.getTool(toolId);

      if (tool) {
        await this.db.assignToolToProfile(profileId, tool.id);
      }
    }
  }

  private async requireTool(toolId: string): Promise<StoredToolRecord> {
    const tool = await this.db.getTool(toolId);

    if (!tool) {
      throw new NakamaApiError("Tool not found.", 404);
    }

    return tool;
  }

  private async resolveProfileView(profile: StoredProfileRecord) {
    const instance = profile.orgId
      ? await this.db.getSharedAgentInstance(profile.orgId, profile.id)
      : null;

    let shared: Awaited<
      ReturnType<
        import("./org-service").OrgService["resolveSharedAgentProfile"]
      >
    > = null;

    if (instance && this.orgService && profile.orgId) {
      try {
        shared = await this.orgService.resolveSharedAgentProfile(
          profile.orgId,
          profile.id
        );
      } catch (error) {
        if (
          !(
            error instanceof NakamaApiError &&
            [400, 404, 409].includes(error.status)
          )
        ) {
          throw error;
        }
      }
    }

    return { instance, profile: shared ?? profile, shared };
  }

  private async toProfileSummary(
    stored: StoredProfileRecord,
    resolved?: Awaited<ReturnType<ProfileService["resolveProfileView"]>>
  ): Promise<ProfileSummary> {
    const view = resolved ?? (await this.resolveProfileView(stored));
    const profile = view.profile;
    const orgId = profile.orgId;

    if (!orgId) {
      throw new Error("Profile is missing orgId.");
    }

    const tools =
      view.shared?.assignedTools ??
      (await this.db.listToolsForProfile(profile.id));

    const mcpServers =
      view.shared?.assignedMcpServers ??
      (await this.db.listMcpServersForProfile(profile.id));

    const soulStack = await resolveSoulStackForProfile(orgId, profile.id);

    const summary: ProfileSummary = {
      acpAgent: profile.acpAgent ?? null,
      automationsEnabled: profile.automationsEnabled !== false,
      createdAt: profile.createdAt,
      groupsEnabled: profile.groupsEnabled !== false,
      hasAvatar: await hasProfileAvatar(orgId, profile.id),
      id: profile.id,
      isDefault: profile.isDefault ?? false,
      isSuper: profile.isSuper,
      mcpServerCount: mcpServers.length,
      model: profile.model,
      name: profile.name,
      ownerUserId: profile.ownerUserId ?? null,
      platformToolsEnabled: profile.platformToolsEnabled !== false,
      sharedWithTeam: profile.sharedWithTeam !== false,
      skillsCuratorConsolidateEnabled:
        profile.skillsCuratorConsolidateEnabled ?? null,
      skillsPostTurnReview: profile.skillsPostTurnReview ?? null,
      skillsWriteApproval: profile.skillsWriteApproval ?? null,
      soulActive:
        soulStack !== null ||
        Boolean(
          view.shared && Object.values(view.shared.publishedSoul).some(Boolean)
        ),
      thinkingEffort: profile.thinkingEffort ?? null,
      toolCount: tools.length,
      updatedAt: profile.updatedAt,
    };

    if (view.instance) {
      summary.sharedAgent = {
        available: Boolean(view.shared),
        publicationId: view.instance.publicationId,
        sourceOrgId: view.instance.sourceOrgId,
        sourceProfileId: view.instance.sourceProfileId,
      };
    }

    return summary;
  }
}

function toToolSummary(record: StoredToolRecord): ToolSummary {
  return {
    description: record.description,
    handlerType: record.handlerType,
    id: record.id,
    name: record.name,
    pluginId: record.pluginId ?? null,
    pluginKey: record.pluginKey ?? null,
  };
}

async function enrichToolParameters(
  detail: ToolDetail,
  record?: StoredToolRecord
): Promise<ToolDetail> {
  const handler = getCustomToolHandler(detail.handlerType);

  if (!handler) {
    return detail;
  }

  const source =
    record ??
    ({
      createdAt: detail.createdAt,
      description: detail.description,
      handlerConfig: detail.handlerConfig,
      handlerType: detail.handlerType,
      id: detail.id,
      name: detail.name,
      updatedAt: detail.updatedAt,
    } satisfies StoredToolRecord);

  const loaded = await handler.load(source);

  if (!loaded?.parameters) {
    return detail;
  }

  return { ...detail, parameters: loaded.parameters };
}

function toToolDetail(record: StoredToolRecord): ToolDetail {
  return {
    ...toToolSummary(record),
    createdAt: record.createdAt,
    handlerConfig: record.handlerConfig,
    updatedAt: record.updatedAt,
  };
}

function readToolHandlerType(handlerType: string | undefined): CustomToolType {
  if (handlerType === undefined) {
    return "javascript";
  }

  if (isCustomToolType(handlerType)) {
    return handlerType;
  }

  throw new Error(
    `Only ${customToolTypesLabel()} tools can be created. Use handlerType ${customToolTypesLabel()}.`
  );
}

interface ParsedCustomToolHandlerConfig {
  env?: ReturnType<typeof parseToolEnvDeclarations>;
  modulePath: string;
  parameters?: JsonSchema;
  requiresApiKey?: boolean;
}

function isJsonSchema<T>(value: T): value is T & JsonSchema {
  return value instanceof Object && !Array.isArray(value);
}

interface RawCustomToolHandlerConfig {
  env?: unknown;
  modulePath?: unknown;
  parameters?: unknown;
  requiresApiKey?: unknown;
}

function isRawCustomToolHandlerConfig(
  value: unknown
): value is RawCustomToolHandlerConfig {
  return value instanceof Object && !Array.isArray(value);
}

function readCustomToolHandlerConfig(
  handlerType: CustomToolType,
  handlerConfig: RawCustomToolHandlerConfig
) {
  const { extension } = CUSTOM_TOOL_HANDLERS[handlerType];

  const modulePath = handlerConfig.modulePath;

  if (!(isString(modulePath) && modulePath.trim().endsWith(extension))) {
    throw new Error(
      `Custom tools require handlerConfig.modulePath ending in "${extension}".`
    );
  }

  const parameters = handlerConfig.parameters;
  const requiresApiKey = handlerConfig.requiresApiKey;

  if (
    requiresApiKey !== undefined &&
    Object.prototype.toString.call(requiresApiKey) !== "[object Boolean]"
  ) {
    throw new Error("handlerConfig.requiresApiKey must be a boolean.");
  }

  if (parameters !== undefined && !isJsonSchema(parameters)) {
    throw new Error(
      "handlerConfig.parameters must be a JSON schema object when provided."
    );
  }

  const rawEnv = z.array(z.json()).optional().parse(handlerConfig.env);

  const env = parseToolEnvDeclarations(rawEnv);

  const result: ParsedCustomToolHandlerConfig = {
    modulePath: modulePath.trim(),
  };

  if (env.length > 0) {
    result.env = env;
  }

  if (requiresApiKey === true) {
    result.requiresApiKey = true;
  }

  if (parameters !== undefined) {
    result.parameters = parameters;
  }

  return result;
}

async function writeGeneratedSoulFiles(
  soulDir: string,
  soulFiles: CreateProfileRequest["soulFiles"] | undefined
): Promise<void> {
  if (soulFiles === undefined) {
    return;
  }

  const files = {
    ...soulFiles,
    "MEMORY.md": soulFiles["MEMORY.md"] ?? "",
  };

  await writeSoulFileEntries(soulDir, files);
}

async function writeUpdatedSoulFiles(
  soulDir: string,
  soulFiles: UpdateProfileRequest["soulFiles"] | undefined
): Promise<void> {
  if (soulFiles === undefined) {
    return;
  }

  await writeSoulFileEntries(soulDir, soulFiles);
}

async function writeSoulFileEntries(
  soulDir: string,
  soulFiles: NonNullable<
    CreateProfileRequest["soulFiles"] | UpdateProfileRequest["soulFiles"]
  >
): Promise<void> {
  for (const [fileName, content] of Object.entries(soulFiles)) {
    if (content === undefined) {
      continue;
    }

    if (!isString(content)) {
      throw new Error(`Soul file content must be a string: ${fileName}`);
    }

    await writeSoulFile(
      soulDir,
      // SAFETY: The key was checked against SOUL_FILE_KEY_BY_NAME above.
      SOUL_FILE_KEY_BY_NAME[fileName as keyof typeof SOUL_FILE_KEY_BY_NAME],
      content
    );
  }
}

const ACP_AGENT_MAX_ARGS = 32;

function validateAcpAgent(agent: AcpAgentConfig | null | undefined): void {
  if (!agent) {
    return;
  }

  if (!agent.command.trim()) {
    throw new NakamaApiError("ACP agent command is required.", 400);
  }

  if (agent.args.length > ACP_AGENT_MAX_ARGS) {
    throw new NakamaApiError(
      `ACP agent takes at most ${ACP_AGENT_MAX_ARGS} arguments.`,
      400
    );
  }
}

function validateGeneratedSoulFiles(
  soulFiles:
    | CreateProfileRequest["soulFiles"]
    | UpdateProfileRequest["soulFiles"]
    | undefined
): void {
  if (soulFiles === undefined) {
    return;
  }

  for (const [key, value] of Object.entries(soulFiles)) {
    if (!(key in SOUL_FILE_KEY_BY_NAME)) {
      throw new Error(`Unsupported soul file: ${key}`);
    }

    if (!isString(value)) {
      throw new Error(`Soul file content must be a string: ${key}`);
    }
  }
}

function isString<T>(value: T): value is T & string {
  return Object.prototype.toString.call(value) === "[object String]";
}
