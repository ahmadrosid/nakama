import { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import {
  derivePluginToolName,
  ensureDir,
  getNakamaVersion,
  getOrgPluginDatabasePath,
  getOrgPluginDataDir,
  getPluginReleaseDir,
  getPluginStagingRootDir,
  getPluginsRootDir,
  getProfileSoulDir,
  isPluginIconFile,
  type OrgPluginDetail,
  PLUGIN_ICON_MAX_BYTES,
  PLUGIN_MANIFEST_API_VERSION,
  PLUGIN_MANIFEST_FILENAME,
  type PluginActionAccess,
  type PluginActionDescription,
  type PluginActorRole,
  type PluginExecutionActor,
  type PluginExecutionContext,
  type PluginManifest,
  type PluginReleaseSummary,
  type PluginUiContribution,
  type PluginUsageOrg,
  pathExists,
  pluginIconMediaType,
  resolvePluginReleaseEntry,
  validatePluginJsonInstance,
  validatePluginManifest,
} from "@nakama/core";
import { readAttachmentBytes } from "@nakama/core/attachments/store";
import type {
  InstallLocalPluginRequest,
  LocalPluginDraftRequest,
  LocalPluginPreviewResponse,
  PluginPackageRequest,
  PluginRevisionRequest,
  PluginUpdateSummary,
  ReadLocalPluginFileRequest,
} from "@nakama/core/contract";
import type {
  DatabaseAdapter,
  PublishOrgPluginReleaseInput,
  StoredOrgPluginRecord,
} from "@nakama/db";
import { Parser } from "tar";
import { z } from "zod";
import { spawnJsonTool } from "./custom-tool-subprocess";
import {
  formatMemoryGb,
  meetsMemoryRequirement,
  readMachineMemoryMib,
} from "./machine-memory";
import type { WorkerManagerService } from "./worker-manager-service";

const MAX_COMPRESSED_BYTES = 20 * 1024 * 1024;

const MAX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;

const MAX_FILE_BYTES = 20 * 1024 * 1024;

const MAX_FILES = 2000;

const MAX_PATH_BYTES = 240;

const pluginJsonSchema = z.json();

type PluginJsonValue = z.infer<typeof pluginJsonSchema>;

const pluginManifestObjectSchema = z.record(z.string(), pluginJsonSchema);

/** The first version that accepts an icon file; older ones refuse the package. */
const ICON_FILE_MIN_VERSION = "0.4.90";

const ICON_EXTENSIONS = new Map([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
]);

const pluginRunnerOutputSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), result: pluginJsonSchema }),
  z.object({ error: z.string(), ok: z.literal(false) }),
]);

const MAX_ACTION_ERROR_CHARS = 500;

// Plugin authors write these messages for people, so they can leak a host
// path from a template string. Redact absolute paths and cap the length.
const ABSOLUTE_PATH_PATTERN =
  /(?<=^|[\s"'(=])(?:file:\/\/)?(?:[A-Za-z]:)?[\\/](?:[^\s\\/:"'`]+[\\/])+[^\s\\/:"'`]*/g;

function safeActionErrorMessage(message: string): string {
  const cleaned = message
    .replace(ABSOLUTE_PATH_PATTERN, "[path]")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) {
    return "Plugin action failed.";
  }

  return cleaned.length > MAX_ACTION_ERROR_CHARS
    ? `${cleaned.slice(0, MAX_ACTION_ERROR_CHARS - 1)}…`
    : cleaned;
}

export class PluginHostError extends Error {
  constructor(
    readonly code: string,
    message = code
  ) {
    super(message);
  }
}

export interface PluginPackagePreview {
  contributions: PluginContributionSummary;
  digest: string;
  integrity: string;
  manifest: PluginManifest;
}

export interface PluginPackageInstallResult {
  createdAt: string;
  digest: string;
  manifest: PluginManifest;
  pluginId: string;
  releaseDir: string;
  reused: boolean;
  version: string;
}

export interface InstallPluginPackageOptions {
  expectedDigest?: string;
  expectedIntegrity?: string;
  /** The plugin id and version the package must declare; checked before it is published. */
  expectedManifest?: { id: string; version: string };
}

interface PluginContributionSummary {
  actionKeys: string[];
  hasDatabase: boolean;
  hasUi: boolean;
  skillKeys: string[];
  workerKeys?: string[];
}

interface InspectedPackage {
  digest: string;
  files: Map<string, Uint8Array>;
  integrity: string;
  manifest: PluginManifest;
  source?: PluginReleaseSummary["source"];
}

const installLocks = new Map<string, Promise<unknown>>();

const officialInstallLocks = new Map<string, Promise<unknown>>();

// A local install writes under the config tree that holds the draft, so a
// second install's draft read would see changed ancestors. Installs in one org
// read and publish one at a time.
const localInstallLocks = new Map<string, Promise<unknown>>();

// Shipped composition, rather than package author/id claims, grants official status.
const OFFICIAL_PLUGINS = new Map<
  string,
  { minMemoryMib?: number; requiresHost: boolean; setupAction?: string }
>([
  ["workflows", { requiresHost: true, setupAction: "import_legacy" }],
  // Its bundled server takes 1–1.5 GB while it starts, on top of Nakama, so a
  // 1 GB machine kills it on every start.
  ["supermemory", { minMemoryMib: 2048, requiresHost: true }],
  ["data-view", { requiresHost: true }],
]);

const lifecycleLocks = new Map<string, Promise<unknown>>();

// The Bun that runs this server. `bun` on PATH can be a version manager's
// launcher, which does not pass on the IPC pipe: each action then times out.
const BUN_BIN = process.env.NAKAMA_BUN_BIN ?? process.execPath;

const PLUGIN_RUNNER_PATH = fileURLToPath(
  new URL("./plugin-runner.js", import.meta.url)
);

const DEFAULT_PLUGIN_INVOCATIONS = 4;

// An action can run one tool of its own plugin while it holds a slot, so with
// a limit of 1 that inner call could never start.
const MIN_PLUGIN_INVOCATIONS = 2;

// Each running call is its own Bun process, so an operator cannot go past this.
const MAX_PLUGIN_INVOCATIONS = 16;

function resolvePluginInvocationLimit(): number {
  const configured = Number(process.env.NAKAMA_PLUGIN_MAX_INVOCATIONS);

  return Number.isSafeInteger(configured) && configured > 0
    ? Math.min(
        Math.max(configured, MIN_PLUGIN_INVOCATIONS),
        MAX_PLUGIN_INVOCATIONS
      )
    : DEFAULT_PLUGIN_INVOCATIONS;
}

const SPOOFABLE_INPUT_KEYS = new Set([
  "actor",
  "actorId",
  "apiVersion",
  "context",
  "databasePath",
  "callerPluginId",
  "dataDir",
  "dataDirectory",
  "invocationId",
  "orgId",
  "organizationId",
  "orgRole",
  "pluginId",
  "pluginVersion",
  "profileId",
  "role",
  "sessionId",
  "workspaceRoot",
]);

export interface PluginServiceOptions {
  drainTimeoutMs?: number;
  /** Memory this server can use, in MiB; defaults to the machine's. */
  machineMemoryMib?: () => number;
  officialPackagesDir?: string;
  onHostRequest?: (
    request: PluginJsonValue,
    context: PluginExecutionContext,
    signal?: AbortSignal
  ) => Promise<PluginJsonValue>;
  workerManager?: Pick<
    WorkerManagerService,
    "registerPluginWorkers" | "unregisterPluginWorkers"
  > &
    Partial<
      Pick<
        WorkerManagerService,
        | "pausePluginWorkers"
        | "resumePluginWorkers"
        | "removeOrphanPluginWorkers"
      >
    >;
}

const pluginWorkerManagers = new Set<
  NonNullable<PluginServiceOptions["workerManager"]>
>();

type PluginLifecycleTestHooks = {
  beforeLocalFileRead?: (path: string) => Promise<void>;
  afterMigrationBeforePublish?: () => Promise<void>;
  afterPublishBeforeFinalize?: () => Promise<void>;
};

let pluginLifecycleTestHooks: PluginLifecycleTestHooks = {};

export function setPluginLifecycleTestHooks(
  hooks: typeof pluginLifecycleTestHooks | null
): void {
  pluginLifecycleTestHooks = hooks ?? {};
}

interface PendingPluginOperation {
  kind: "disable" | "enable" | "uninstall" | "update";
  operationId: string;
  targetGeneration: string | null;
  targetVersion: string | null;
}

type PluginInstallState = Omit<
  StoredOrgPluginRecord,
  "createdAt" | "updatedAt"
>;

type PluginActionAccessKind = "tool" | "ui";

export interface InvokePluginActionInput {
  access: PluginActionAccessKind;
  actionKey: string;
  actor: PluginExecutionActor;
  callerPluginId?: string;
  input: unknown;
  orgId: string;
  pluginId: string;
  profileId?: string;
  sessionId?: string;
  signal?: AbortSignal;
}

export interface PluginInvocationResult {
  invocationId: string;
  result: unknown;
}

interface AdmissionGate {
  active: number;
  closed: boolean;
  controllers: Set<AbortController>;
  key: string;
}

const admissionGates = new Map<string, AdmissionGate>();

const admissionLocks = new Map<string, Promise<unknown>>();

// One API process owns plugin execution. Exports also exclude package/lifecycle
// mutations, which may change the selected database while it is being copied.
let exportPending = false;

let activeMutations = 0;

const MIGRATION_LEDGER_TABLE = "_nakama_plugin_migrations";

const DEFAULT_DRAIN_TIMEOUT_MS = 6000;

export async function resetPluginAdmissionForTests(): Promise<void> {
  await shutdownPluginRuntime(DEFAULT_DRAIN_TIMEOUT_MS);
  admissionGates.clear();
  pluginWorkerManagers.clear();
  pluginLifecycleTestHooks = {};
  exportPending = false;
  activeMutations = 0;
}

export class PluginExportBarrierError extends Error {
  constructor(
    message = "Plugin export timed out waiting for in-flight calls."
  ) {
    super(message);
    this.name = "PluginExportBarrierError";
  }
}

function pluginReleaseIntegrityPath(
  pluginId: string,
  version: string,
  configDir: string
): string {
  return `${getPluginReleaseDir(pluginId, version, configDir)}.integrity`;
}

export async function runWithPluginExportBarrier<T>(
  work: () => Promise<T>,
  options: { drainTimeoutMs?: number } = {}
): Promise<T> {
  if (exportPending) {
    throw new PluginExportBarrierError(
      "A plugin export is already in progress."
    );
  }

  exportPending = true;
  const timeoutMs = options.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS;

  const paused: {
    manager: NonNullable<PluginServiceOptions["workerManager"]>;
    names: string[];
  }[] = [];

  try {
    const deadline = Date.now() + timeoutMs;

    while (activeMutations > 0 && Date.now() < deadline) {
      await Bun.sleep(10);
    }

    if (activeMutations > 0) {
      throw new PluginExportBarrierError();
    }

    const gates = [...admissionGates.values()];
    await Promise.all(gates.map((gate) => drainAdmissionGate(gate, timeoutMs)));

    if (gates.some((gate) => gate.active > 0)) {
      throw new PluginExportBarrierError();
    }

    for (const manager of pluginWorkerManagers) {
      if (manager.pausePluginWorkers) {
        paused.push({ manager, names: await manager.pausePluginWorkers() });
      }
    }

    return await work();
  } finally {
    exportPending = false;

    for (const { manager, names } of paused) {
      await manager.resumePluginWorkers?.(names);
    }
  }
}

async function withPluginMutation<T>(work: () => Promise<T>): Promise<T> {
  if (exportPending) {
    throw new PluginHostError("in_use");
  }

  activeMutations += 1;

  try {
    return await work();
  } finally {
    activeMutations -= 1;
  }
}

/** Host-owned backend I/O shares lifecycle and export exclusion with plugins. */
export function withPluginDataLock<T>(
  directory: string,
  work: () => Promise<T>
): Promise<T> {
  return withPluginMutation(() =>
    withKeyedLock(lifecycleLocks, directory, work)
  );
}

export async function vacuumPluginDatabaseInto(
  sourcePath: string,
  targetPath: string
): Promise<void> {
  await ensureDir(dirname(targetPath));
  const source = new Database(sourcePath);

  try {
    source.exec(`VACUUM INTO ${sqlQuote(targetPath)}`);
  } finally {
    source.close(true);
  }
}

export async function shutdownPluginRuntime(timeoutMs = 1500): Promise<void> {
  const gates = [...admissionGates.values()];

  for (const gate of gates) {
    gate.closed = true;

    for (const controller of gate.controllers) {
      controller.abort();
    }
  }

  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (gates.every((gate) => gate.active === 0)) {
      return;
    }

    await Bun.sleep(25);
  }
}

export class PluginService {
  private syncProfileSkills: ((orgId: string) => Promise<void>) | null = null;

  setProfileSkillSync(sync: ((orgId: string) => Promise<void>) | null): void {
    this.syncProfileSkills = sync;
  }

  private readonly configDir: string;
  private readonly options: PluginServiceOptions;

  constructor(
    private readonly db: DatabaseAdapter,
    configDir: string,
    options: PluginServiceOptions = {}
  ) {
    if (!isAbsolute(configDir)) {
      throw new Error(
        "configDir must be an absolute path; relative paths resolve against process.cwd() and break plugin isolation."
      );
    }

    this.configDir = configDir;
    this.options = options;

    if (options.workerManager?.pausePluginWorkers) {
      pluginWorkerManagers.add(options.workerManager);
    }
  }

  async previewPluginPackage(
    source: PluginPackageRequest
  ): Promise<PluginPackagePreview> {
    const inspected = await inspectPluginPackage(source);

    return toPreview(inspected);
  }

  async previewLocalPlugin(
    draft: LocalPluginDraftRequest,
    actor: { id: string; isPlatformAdmin: boolean }
  ): Promise<LocalPluginPreviewResponse> {
    this.assertLocalPluginApprover(actor);
    const inspected = await this.inspectLocalPlugin(draft);

    const install = await this.db.getOrgPlugin(
      draft.orgId,
      inspected.manifest.id
    );

    return {
      ...toPreview(inspected),
      draft,
      expectedRevision: install?.revision ?? null,
      files: [...inspected.files].map(([path, data]) => ({
        path,
        size: data.byteLength,
      })),
    };
  }

  /** An agent's handoff: validates its own draft without approving it. */
  async describeLocalPlugin(draft: LocalPluginDraftRequest) {
    const inspected = await this.inspectLocalPlugin(draft);

    return { ...toPreview(inspected), fileCount: inspected.files.size };
  }

  async readLocalPluginFile(
    request: ReadLocalPluginFileRequest,
    actor: { id: string; isPlatformAdmin: boolean }
  ) {
    this.assertLocalPluginApprover(actor);
    const inspected = await this.inspectLocalPlugin(request);

    if (inspected.digest !== request.expectedDigest) {
      throw new PluginHostError("digest_mismatch");
    }

    const file = inspected.files.get(request.path);

    if (!file) {
      throw new PluginHostError("not_found");
    }

    // Review never serves code as an executable browser response.
    const offset = request.offset ?? 0;

    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset > file.byteLength
    ) {
      throw new PluginHostError("invalid_input");
    }

    const end = Math.min(offset + 1024 * 1024, file.byteLength);

    return {
      content: Buffer.from(file.subarray(offset, end)).toString("base64"),
      encoding: "base64" as const,
      nextOffset: end < file.byteLength ? end : null,
      path: request.path,
    };
  }

  async installLocalPlugin(
    request: InstallLocalPluginRequest,
    actor: { id: string; isPlatformAdmin: boolean }
  ) {
    this.assertLocalPluginApprover(actor);
    const { expectedRevision, orgId } = request;

    return withKeyedLock(
      localInstallLocks,
      `${this.configDir}:${orgId}`,
      async () => {
        const inspected = await this.inspectLocalPlugin(request);

        if (inspected.digest !== request.expectedDigest) {
          throw new PluginHostError("digest_mismatch");
        }

        const pluginId = inspected.manifest.id;

        return withKeyedLock(
          officialInstallLocks,
          `${this.configDir}:${orgId}:${pluginId}`,
          async () => {
            const install = await this.db.getOrgPlugin(orgId, pluginId);

            if ((install?.revision ?? null) !== expectedRevision) {
              throw new PluginHostError("stale_revision");
            }

            if (install && !isSettledLifecycle(install.lifecycleState)) {
              throw new PluginHostError("invalid_state");
            }

            await this.publishRelease(inspected);

            const selected = await this.selectRelease(
              orgId,
              install,
              inspected.manifest
            );

            return install?.lifecycleState === "enabled"
              ? this.enableOrgPlugin(orgId, pluginId, selected.revision, {
                  restart: true,
                })
              : selected;
          }
        );
      }
    );
  }

  private publishRelease(inspected: InspectedPackage) {
    return withPluginMutation(() =>
      withReleaseLock(inspected.manifest, () =>
        this.publishInspectedPackage(inspected)
      )
    );
  }

  /** Puts an organization on a published release and leaves it disabled. */
  private async selectRelease(
    orgId: string,
    install: StoredOrgPluginRecord | null,
    { id, version }: PluginManifest
  ): Promise<StoredOrgPluginRecord> {
    if (!install || install.lifecycleState === "retained") {
      return this.addOrgPlugin(orgId, id, version);
    }

    const disabled =
      install.lifecycleState === "enabled"
        ? await this.disableOrgPlugin(orgId, id, install.revision)
        : install;

    return disabled.selectedVersion === version
      ? disabled
      : this.updateOrgPlugin(orgId, id, version, disabled.revision);
  }

  private assertLocalPluginApprover(actor: { isPlatformAdmin: boolean }) {
    if (!actor.isPlatformAdmin) {
      throw new PluginHostError("forbidden");
    }
  }

  private async inspectLocalPlugin(
    draft: LocalPluginDraftRequest,
    /** Skips the icon, for a draft whose icon is about to be replaced. */
    { ignoreIcon = false }: { ignoreIcon?: boolean } = {}
  ): Promise<InspectedPackage> {
    for (const id of [draft.orgId, draft.profileId, draft.draftId]) {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
        throw new PluginHostError("unsafe_path");
      }
    }

    const org = await this.db.getOrganizationById(draft.orgId);
    const profile = await this.db.getProfile(draft.profileId);

    if (!org || org.archivedAt || !profile || profile.orgId !== draft.orgId) {
      throw new PluginHostError("not_found");
    }

    const workspace = getProfileSoulDir(
      draft.orgId,
      draft.profileId,
      this.configDir
    );

    const directory = join(workspace, "plugin-drafts", draft.draftId);

    const files = await readLocalPluginFiles(
      this.configDir,
      directory,
      true
    ).catch((error) => {
      if (error instanceof PluginHostError) {
        throw error;
      }

      throw new PluginHostError("unsafe_path");
    });

    const { packageJson, validated } = readPackageMetadata(files, ignoreIcon);

    if (!validated.ok) {
      throw invalidLocalManifest(validated.code);
    }

    const { id, minNakamaVersion } = validated.manifest;

    // HTTP maps only the code; the reason lets the agent fix its own draft.
    const failures: Array<[boolean, string]> = [
      [
        packageJson.version !== validated.manifest.version,
        "package_version_mismatch",
      ],
      [id !== draft.draftId, "id_must_match_draft_folder"],
      [
        getNakamaVersion() === "dev" ||
          !Bun.semver.satisfies(getNakamaVersion(), `>=${minNakamaVersion}`),
        "unsupported_nakama_version",
      ],
      [OFFICIAL_PLUGINS.has(id) || id === "google-meet", "official_plugin_id"],
      [hasDependencies(packageJson), "package_dependencies"],
    ];

    const failure = failures.find(([failed]) => failed);

    if (failure) {
      throw invalidLocalManifest(failure[1]);
    }

    assertReferencedFilesExist(validated.manifest, files);

    if (
      (validated.manifest.workers?.length ?? 0) > 0 &&
      !this.options.workerManager
    ) {
      throw new PluginHostError("package_unavailable");
    }

    tagDevVersion(validated.manifest, files);

    return {
      digest: digestLocalFiles(files),
      files,
      integrity: "local",
      manifest: validated.manifest,
      source: "local",
    };
  }

  /** The machine's size is shown only to platform admins; orgs are tenants. */
  async listOfficialPlugins({
    showMachineMemory = false,
  }: { showMachineMemory?: boolean } = {}) {
    if (!this.options.officialPackagesDir) {
      return [];
    }

    return Promise.all(
      [...OFFICIAL_PLUGINS.keys()].map(async (pluginId) => {
        const inspected = await this.inspectOfficialPlugin(pluginId);
        const { id, name, description, version, icon } = inspected.manifest;
        const requirement = this.officialMemoryRequirement(pluginId);

        const memory =
          requirement && !showMachineMemory
            ? {
                enough: requirement.enough,
                requiredMib: requirement.requiredMib,
              }
            : requirement;

        return {
          description,
          id,
          name,
          version,
          ...(icon && { icon }),
          ...(memory && { memory }),
        };
      })
    );
  }

  /** What an official plugin needs in memory and what this machine has. */
  private officialMemoryRequirement(pluginId: string) {
    const requiredMib = OFFICIAL_PLUGINS.get(pluginId)?.minMemoryMib;

    if (!requiredMib) {
      return null;
    }

    const availableMib = (
      this.options.machineMemoryMib ?? readMachineMemoryMib
    )();

    return {
      availableMib,
      enough: meetsMemoryRequirement(availableMib, requiredMib),
      requiredMib,
    };
  }

  private assertEnoughMemory(pluginId: string, name: string) {
    const memory = this.officialMemoryRequirement(pluginId);

    if (memory && !memory.enough) {
      throw new PluginHostError(
        "insufficient_memory",
        // The machine's own size goes only to platform admins, through the list.
        `${name} needs at least ${formatMemoryGb(memory.requiredMib)} of memory, and this server has less. Move Nakama to a machine with at least ${formatMemoryGb(memory.requiredMib)}, then add it.`
      );
    }
  }

  /**
   * Moves every organization onto the official plugin bytes this build ships.
   * An install keeps the release it was given, so without this an upgraded
   * Nakama would go on running the old copy until an admin reinstalled it.
   * Organization data stays; a disabled plugin is updated but stays disabled.
   */
  async syncOfficialPlugins(): Promise<void> {
    if (!this.options.officialPackagesDir) {
      return;
    }

    // The versions this build's bytes publish as: the plain version, or the
    // digest-tagged one a reinstall or a changed rebuild gives them.
    const shipped = new Map<string, Promise<Set<string>>>();

    const shippedVersions = (pluginId: string) => {
      let versions = shipped.get(pluginId);

      if (!versions) {
        versions = Promise.all([
          this.inspectOfficialPlugin(pluginId),
          this.inspectOfficialPlugin(pluginId, true),
        ]).then(
          (inspected) =>
            new Set(inspected.map((package_) => package_.manifest.version))
        );
        shipped.set(pluginId, versions);
      }

      return versions;
    };

    for (const install of await this.db.listOrgPlugins()) {
      if (
        !(OFFICIAL_PLUGINS.has(install.pluginId) && install.selectedVersion) ||
        install.pendingOperation ||
        !["enabled", "disabled"].includes(install.lifecycleState)
      ) {
        continue;
      }

      try {
        if (
          (await shippedVersions(install.pluginId)).has(install.selectedVersion)
        ) {
          continue;
        }

        const release = await this.db.getPluginRelease(
          install.pluginId,
          install.selectedVersion
        );

        // Releases from before provenance was recorded read as legacy; a
        // package installed from elsewhere under an official id stays put.
        if (
          release &&
          !["official", "legacy", undefined].includes(release.source)
        ) {
          continue;
        }

        const updated = await this.installOfficialPlugin(
          install.orgId,
          install.pluginId,
          { id: "system", role: "admin" },
          { expectedRevision: install.revision },
          { runSetup: false }
        );

        console.log(
          `Updated the ${install.pluginId} plugin for org ${install.orgId} from ${install.selectedVersion} to ${updated.selectedVersion}.`
        );
      } catch (error) {
        console.warn(
          "Could not update official plugin",
          install.pluginId,
          "for org",
          install.orgId,
          lifecycleErrorMessage(error)
        );
      }
    }
  }

  async installOfficialPlugin(
    orgId: string,
    pluginId: string,
    actor: PluginExecutionActor,
    reinstall?: PluginRevisionRequest,
    // The boot-time sync skips setup: it ran at install, and a failure here
    // would disable a plugin that was working.
    { runSetup = true }: { runSetup?: boolean } = {}
  ) {
    if (actor.role !== "admin") {
      throw new PluginHostError("forbidden");
    }

    const official = OFFICIAL_PLUGINS.get(pluginId);

    if (!official) {
      throw new PluginHostError("not_found");
    }

    if (official.requiresHost && !this.options.onHostRequest) {
      throw new PluginHostError(
        "package_unavailable",
        "This plugin requires agent host capabilities."
      );
    }

    const inspected = await this.inspectOfficialPlugin(
      pluginId,
      Boolean(reinstall)
    );

    return withKeyedLock(
      officialInstallLocks,
      `${this.configDir}:${orgId}:${pluginId}`,
      async () => {
        let install = await this.db.getOrgPlugin(orgId, pluginId);

        if (reinstall) {
          if (!(install && isSettledLifecycle(install.lifecycleState))) {
            throw new PluginHostError("invalid_state");
          }

          if (install.revision !== reinstall.expectedRevision) {
            throw new PluginHostError("stale_revision");
          }
        }

        // Only a new start is refused: an install that already runs, a
        // reinstall and the boot-time sync keep working as they are.
        if (!reinstall && install?.lifecycleState !== "enabled") {
          this.assertEnoughMemory(pluginId, inspected.manifest.name);
        }

        const staysDisabled =
          reinstall && install?.lifecycleState === "disabled";

        await this.publishRelease(inspected);

        if (reinstall || !install || install.lifecycleState === "retained") {
          install = await this.selectRelease(
            orgId,
            install,
            inspected.manifest
          );
        }

        if (staysDisabled) {
          return install;
        }

        const enabledByInstall = install.lifecycleState === "disabled";

        if (enabledByInstall) {
          // A new start passed the memory check above.
          install = await this.enableOrgPlugin(
            orgId,
            pluginId,
            install.revision,
            { restart: true }
          );
        }

        if (install.lifecycleState !== "enabled") {
          throw new PluginHostError("invalid_state");
        }

        if (official.setupAction && runSetup) {
          try {
            await this.invokePluginAction({
              access: "ui",
              actionKey: official.setupAction,
              actor,
              input: {},
              orgId,
              pluginId,
            });
          } catch (error) {
            if (enabledByInstall) {
              await this.disableOrgPlugin(orgId, pluginId, install.revision);
            }

            throw error;
          }
        }

        return install;
      }
    );
  }

  private async inspectOfficialPlugin(
    pluginId: string,
    developmentSnapshot = false
  ): Promise<InspectedPackage> {
    // This allowlist is shipped with Nakama; package metadata cannot grant official status.
    if (!(OFFICIAL_PLUGINS.has(pluginId) && this.options.officialPackagesDir)) {
      throw new PluginHostError("not_found");
    }

    const directory = join(this.options.officialPackagesDir, pluginId);
    const files = new Map<string, Uint8Array>();

    for (const file of ["package.json", PLUGIN_MANIFEST_FILENAME]) {
      files.set(file, await readFile(join(directory, file)));
    }

    const paths: string[] = [];

    for (const folder of ["actions", "migrations", "ui", "skills", "workers"]) {
      if (await pathExists(join(directory, folder))) {
        await collectReleaseFiles(directory, join(directory, folder), paths);
      }
    }

    for (const path of paths) {
      files.set(path, await readFile(join(directory, path)));
    }

    const validated = validatePluginManifest(
      JSON.parse(Buffer.from(files.get(PLUGIN_MANIFEST_FILENAME)!).toString())
    );

    if (!validated.ok || validated.manifest.id !== pluginId) {
      throw new PluginHostError("invalid_manifest");
    }

    const { icon } = validated.manifest;

    if (icon && isPluginIconFile(icon) && !files.has(icon)) {
      const iconPath = join(directory, icon);

      if (await pathExists(iconPath)) {
        files.set(icon, await readFile(iconPath));
      }
    }

    assertReferencedFilesExist(validated.manifest, files);

    const existing = await this.db.getPluginRelease(
      pluginId,
      validated.manifest.version
    );

    if (
      developmentSnapshot ||
      (existing?.digest && existing.digest !== digestLocalFiles(files))
    ) {
      // New bytes get their own release; other organizations keep their selected copy.
      tagDevVersion(validated.manifest, files);
    }

    return {
      digest: digestLocalFiles(files),
      files,
      integrity: "bundled",
      manifest: validated.manifest,
      source: "official",
    };
  }

  async installPluginPackage(
    source: PluginPackageRequest,
    options: InstallPluginPackageOptions = {}
  ): Promise<PluginPackageInstallResult> {
    return withPluginMutation(async () => {
      const inspected = await inspectPluginPackage(
        source,
        options.expectedIntegrity
      );

      if (
        options.expectedDigest !== undefined &&
        options.expectedDigest !== inspected.digest
      ) {
        throw new PluginHostError("digest_mismatch");
      }

      const { id, version } = inspected.manifest;

      if (
        options.expectedManifest &&
        (options.expectedManifest.id !== id ||
          options.expectedManifest.version !== version)
      ) {
        throw new PluginHostError("manifest_mismatch");
      }

      return withReleaseLock(inspected.manifest, async () => {
        await cleanupAbandonedStaging(this.configDir);

        try {
          return await this.publishInspectedPackage(inspected);
        } finally {
          await cleanupAbandonedStaging(this.configDir);
        }
      });
    });
  }

  async invokePluginAction(
    input: InvokePluginActionInput
  ): Promise<PluginInvocationResult> {
    if (input.access === "tool") {
      await this.assertToolAssignment(input);
    }

    const { handle, install, manifest, releaseDir } =
      await this.admitInvocation(input.orgId, input.pluginId);

    try {
      const action = manifest.actions.find(
        (item) => item.key === input.actionKey
      );

      if (!action) {
        throw new PluginHostError("unknown_action");
      }

      if (!actorMayInvoke(action.access, input.actor.role)) {
        throw new PluginHostError("forbidden");
      }

      const pluginInput = pluginJsonSchema.safeParse(input.input);

      if (!pluginInput.success) {
        throw new PluginHostError("invalid_input");
      }

      const cleanedInput = stripSpoofedInput(pluginInput.data);

      if (!validatePluginJsonInstance(action.inputSchema, cleanedInput).ok) {
        throw new PluginHostError("invalid_input");
      }

      const context = this.buildInvocationContext(
        input,
        install,
        manifest,
        handle.invocationId
      );

      return {
        invocationId: handle.invocationId,
        result: await this.spawnPluginModule({
          context,
          entry: action.entry,
          input: cleanedInput,
          label: "Plugin action",
          releaseDir,
          signal: mergeAbortSignals(input.signal, handle.abort.signal),
        }),
      };
    } finally {
      handle.release();
    }
  }

  async capabilityRevisionForOrg(orgId: string): Promise<string> {
    const installs = await this.db.listOrgPlugins(orgId);

    return installs
      .map(
        (install) =>
          `${install.pluginId}:${install.revision}:${install.lifecycleState}:${install.selectedVersion ?? ""}`
      )
      .sort()
      .join(";");
  }

  async resolveEnabledSkillDirectory(
    orgId: string,
    pluginId: string,
    pluginKey: string
  ): Promise<string | null> {
    const release = await this.enabledRelease(orgId, pluginId);

    const skill = release?.manifest.skills.find(
      (item) => item.key === pluginKey
    );

    if (!(release && skill)) {
      return null;
    }

    try {
      return resolvePluginReleaseEntry(release.releaseDir, skill.directory);
    } catch {
      return null;
    }
  }

  async getEnabledExposedAction(
    orgId: string,
    pluginId: string,
    actionKey: string
  ): Promise<
    (PluginManifest["actions"][number] & { pluginDescription: string }) | null
  > {
    const release = await this.enabledRelease(orgId, pluginId);

    const action = release?.manifest.actions.find(
      (item) => item.key === actionKey && item.exposeAsTool
    );

    return action && release
      ? { ...action, pluginDescription: release.manifest.description }
      : null;
  }

  async previewPluginContributionChanges(
    orgId: string,
    pluginId: string,
    targetVersion: string
  ): Promise<{
    removedActionKeys: string[];
    removedSkillKeys: string[];
    retainedSkillIds: string[];
    retainedToolIds: string[];
  }> {
    const target = await this.db.getPluginRelease(pluginId, targetVersion);

    if (!target) {
      throw new PluginHostError("not_found");
    }

    const targetSkillKeys = new Set(
      target.manifest.skills.map((skill) => skill.key)
    );

    const targetActionKeys = new Set(
      target.manifest.actions
        .filter((action) => action.exposeAsTool)
        .map((action) => action.key)
    );

    const skills = (await this.db.listSkills()).filter(
      (skill) => skill.orgId === orgId && skill.pluginId === pluginId
    );

    const tools = (await this.db.listTools()).filter(
      (tool) => tool.orgId === orgId && tool.pluginId === pluginId
    );

    return {
      removedActionKeys: tools
        .filter((tool) => !targetActionKeys.has(tool.pluginKey ?? ""))
        .map((tool) => tool.pluginKey ?? "")
        .filter(Boolean)
        .sort(),
      removedSkillKeys: skills
        .filter((skill) => !targetSkillKeys.has(skill.pluginKey ?? ""))
        .map((skill) => skill.pluginKey ?? "")
        .filter(Boolean)
        .sort(),
      retainedSkillIds: skills
        .filter((skill) => targetSkillKeys.has(skill.pluginKey ?? ""))
        .map((skill) => skill.id)
        .sort(),
      retainedToolIds: tools
        .filter((tool) => targetActionKeys.has(tool.pluginKey ?? ""))
        .map((tool) => tool.id)
        .sort(),
    };
  }

  async closePluginAdmission(orgId: string, pluginId: string): Promise<void> {
    const gate = admissionGateFor(orgId, pluginId);
    await withKeyedLock(admissionLocks, gate.key, async () => {
      gate.closed = true;
    });

    for (const controller of [...gate.controllers]) {
      controller.abort();
    }

    await drainAdmissionGate(
      gate,
      this.options.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS
    );

    if (gate.active > 0) {
      throw new PluginHostError("in_use");
    }
  }

  async addOrgPlugin(
    orgId: string,
    pluginId: string,
    version?: string
  ): Promise<StoredOrgPluginRecord> {
    return this.withOrgPluginMutation(orgId, pluginId, async () => {
      const existing = await this.db.getOrgPlugin(orgId, pluginId);
      const release = await this.resolveApprovedRelease(pluginId, version);

      if (!release) {
        throw new PluginHostError("not_found");
      }

      if (!existing) {
        return this.writeOrgPluginState(
          {
            databaseGeneration: null,
            lastLifecycleError: null,
            lifecycleState: "disabled",
            orgId,
            pendingOperation: null,
            pluginId,
            revision: 0,
            selectedVersion: release.version,
          },
          {}
        );
      }

      if (existing.lifecycleState === "retained") {
        await this.assertReinstallCompatible(existing, release.manifest);

        return this.writeOrgPluginState(existing, {
          lifecycleState: "disabled",
          selectedVersion: release.version,
        });
      }

      if (existing.lifecycleState === "disabled") {
        if (version && existing.selectedVersion !== version) {
          throw new PluginHostError("invalid_state");
        }

        return existing;
      }

      throw new PluginHostError("invalid_state");
    });
  }

  async enableOrgPlugin(
    orgId: string,
    pluginId: string,
    expectedRevision: number,
    // A restart of an install that already ran is not a new start.
    { restart = false }: { restart?: boolean } = {}
  ): Promise<StoredOrgPluginRecord> {
    return this.withOrgPluginMutation(orgId, pluginId, async () => {
      const install = await this.requireDisabledOrgPlugin(
        orgId,
        pluginId,
        expectedRevision
      );

      const release = await this.db.getPluginRelease(
        pluginId,
        install.selectedVersion
      );

      if (!release) {
        throw new PluginHostError("package_unavailable");
      }

      if (!restart) {
        this.assertEnoughMemory(pluginId, release.manifest.name);
      }

      if (await this.describeMissingPluginBytes(install)) {
        throw new PluginHostError("package_unavailable");
      }

      return this.switchPluginRelease("enable", install, release.manifest);
    });
  }

  /**
   * Migrates the database, then publishes the release and its contributions.
   * A failure before the publish puts the install back to disabled.
   */
  private async switchPluginRelease(
    kind: "enable" | "update",
    install: StoredOrgPluginRecord,
    manifest: PluginManifest
  ): Promise<StoredOrgPluginRecord> {
    const { orgId, pluginId } = install;
    const enabling = kind === "enable";
    const lifecycleState = enabling ? "enabling" : "updating";

    const databaseGeneration = await this.planDatabaseGeneration(
      install,
      manifest
    );

    const pendingOperation = serializePending({
      kind,
      operationId: randomUUID(),
      targetGeneration: databaseGeneration,
      targetVersion: manifest.version,
    });

    const started = await this.writeOrgPluginState(install, {
      lifecycleState,
      pendingOperation,
    });

    let published = false;

    try {
      if (!enabling) {
        await this.closePluginAdmission(orgId, pluginId);
      }

      await this.preparePluginDatabase(install, manifest, databaseGeneration);

      if (enabling) {
        await this.startPluginWorkers(orgId, pluginId, manifest, true);
      }

      await pluginLifecycleTestHooks.afterMigrationBeforePublish?.();
      await this.publishInstallation(started, manifest, {
        databaseGeneration,
        pendingOperation,
      });
      published = true;
      await pluginLifecycleTestHooks.afterPublishBeforeFinalize?.();

      const finished = await this.writeOrgPluginState(started, {
        databaseGeneration,
        lifecycleState: enabling ? "enabled" : "disabled",
        revision: started.revision + 1,
        selectedVersion: manifest.version,
      });

      if (enabling) {
        admissionGateFor(orgId, pluginId).closed = false;
      }

      return finished;
    } catch (error) {
      if (error instanceof PluginHostError && error.code === "interrupted") {
        throw error;
      }

      if (!published) {
        if (enabling) {
          await this.options.workerManager?.unregisterPluginWorkers(
            orgId,
            pluginId
          );
        }

        await this.discardUnpublishedGeneration(install, databaseGeneration);
        await this.writeOrgPluginState(install, {
          lastLifecycleError: lifecycleErrorMessage(error),
          lifecycleState: "disabled",
          revision: started.revision,
        }).catch(() => undefined);

        throw asMigrationFailure(error);
      }

      // The migration succeeded, so keep the original error for the tracker.
      await this.recordFinalizeError(started, error);

      throw error;
    }
  }

  /** The row stays busy until startup recovery; keep the reason on it. */
  private async recordFinalizeError<T>(
    started: StoredOrgPluginRecord,
    error: T
  ): Promise<void> {
    const { orgId, pluginId } = started;

    try {
      const row = await this.db.getOrgPlugin(orgId, pluginId);

      // The final write can commit before its read back fails.
      if (row?.pendingOperation !== started.pendingOperation) {
        return;
      }

      await this.writeOrgPluginState(row, {
        lastLifecycleError: lifecycleErrorMessage(error),
        pendingOperation: row.pendingOperation,
      });
    } catch (writeError) {
      console.warn(
        "Could not record plugin lifecycle error",
        pluginId,
        lifecycleErrorMessage(writeError)
      );
    }
  }

  async disableOrgPlugin(
    orgId: string,
    pluginId: string,
    expectedRevision: number
  ): Promise<StoredOrgPluginRecord> {
    return this.withOrgPluginMutation(orgId, pluginId, async () => {
      const install = await this.requireOrgPlugin(
        orgId,
        pluginId,
        expectedRevision
      );

      // A disable that failed half way stays `disabling` with its error; a
      // retry runs the cleanup again from the start.
      const retry =
        install.lifecycleState === "disabling" &&
        parsePending(install.pendingOperation)?.kind === "disable";

      if (install.lifecycleState !== "enabled" && !retry) {
        throw new PluginHostError("invalid_state");
      }

      const pendingOperation = retry
        ? install.pendingOperation
        : serializePending({
            kind: "disable",
            operationId: randomUUID(),
            targetGeneration: install.databaseGeneration,
            targetVersion: install.selectedVersion,
          });

      const disabling = await this.writeOrgPluginState(install, {
        lifecycleState: "disabling",
        pendingOperation,
      });

      try {
        await this.closePluginAdmission(orgId, pluginId);
        await this.options.workerManager?.unregisterPluginWorkers(
          orgId,
          pluginId
        );

        await this.syncProfileSkills?.(orgId);
      } catch (error) {
        // Keep admission closed and the row `disabling`, with the error, so
        // the admin can see it and turn the plugin off again.
        await this.writeOrgPluginState(disabling, {
          lastLifecycleError: lifecycleErrorMessage(error),
          pendingOperation,
        });

        throw error;
      }

      return this.writeOrgPluginState(disabling, {
        lifecycleState: "disabled",
      });
    });
  }

  async updateOrgPlugin(
    orgId: string,
    pluginId: string,
    targetVersion: string,
    expectedRevision: number
  ): Promise<StoredOrgPluginRecord> {
    return this.withOrgPluginMutation(orgId, pluginId, async () => {
      const install = await this.requireDisabledOrgPlugin(
        orgId,
        pluginId,
        expectedRevision
      );

      const target = await this.db.getPluginRelease(pluginId, targetVersion);

      if (!target) {
        throw new PluginHostError("not_found");
      }

      this.assertContributionNames(pluginId, target.manifest);

      return this.switchPluginRelease("update", install, target.manifest);
    });
  }

  async uninstallOrgPlugin(
    orgId: string,
    pluginId: string,
    expectedRevision: number
  ): Promise<StoredOrgPluginRecord> {
    return this.withOrgPluginMutation(orgId, pluginId, async () => {
      const install = await this.requireOrgPlugin(
        orgId,
        pluginId,
        expectedRevision
      );

      if (
        install.lifecycleState !== "disabled" &&
        install.lifecycleState !== "retained"
      ) {
        throw new PluginHostError("invalid_state");
      }

      await this.closePluginAdmission(orgId, pluginId);
      await this.syncProfileSkills?.(orgId);

      return this.writeOrgPluginState(install, { lifecycleState: "retained" });
    });
  }

  async deleteRetainedPluginData(
    orgId: string,
    pluginId: string,
    expectedRevision: number
  ): Promise<void> {
    return this.withOrgPluginMutation(orgId, pluginId, async () => {
      const install = await this.requireOrgPlugin(
        orgId,
        pluginId,
        expectedRevision
      );

      if (install.lifecycleState !== "retained") {
        throw new PluginHostError("invalid_state");
      }

      const deleted = await this.db.deleteOrgPlugin(
        orgId,
        pluginId,
        expectedRevision
      );

      if (!deleted) {
        throw new PluginHostError("stale_revision");
      }

      await rm(getOrgPluginDataDir(orgId, pluginId, this.configDir), {
        force: true,
        recursive: true,
      });
    });
  }

  async listApprovedPluginReleases(
    pluginId?: string
  ): Promise<PluginReleaseSummary[]> {
    return this.db.listPluginReleases(pluginId);
  }

  /** Every organization that holds this plugin, with the agents there that use it. */
  async listPluginUsage(pluginId: string): Promise<PluginUsageOrg[]> {
    const installs = (await this.db.listOrgPlugins()).filter(
      (install) => install.pluginId === pluginId
    );

    if (installs.length === 0) {
      return [];
    }

    const profiles = await this.db.listProfiles();

    return Promise.all(
      installs.map(async (install) => {
        const organization = await this.db.getOrganizationById(install.orgId);
        const agents: PluginUsageOrg["agents"] = [];

        for (const profile of profiles) {
          if (profile.orgId !== install.orgId) {
            continue;
          }

          const [tools, skills] = await Promise.all([
            this.db.listToolsForProfile(profile.id),
            this.db.listSkillsForProfile(profile.id),
          ]);

          if (
            [...tools, ...skills].some((item) => item.pluginId === pluginId)
          ) {
            agents.push({ id: profile.id, name: profile.name });
          }
        }

        return {
          agents,
          lifecycleState: install.lifecycleState,
          name: organization?.name ?? install.orgId,
          orgId: install.orgId,
          revision: install.revision,
          selectedVersion: install.selectedVersion,
        };
      })
    );
  }

  /**
   * Asks the registry for the latest version of every approved external
   * plugin. Nothing is downloaded or approved here: the caller still previews
   * and approves the release. A plugin the registry cannot answer for is left out.
   */
  async listPluginUpdates(): Promise<PluginUpdateSummary[]> {
    const releases = await this.db.listPluginReleases();

    const newest = new Map(
      releases
        .filter((release) => !OFFICIAL_PLUGINS.has(release.pluginId))
        .map((release) => [release.pluginId, release.version])
    );

    const updates = await Promise.all(
      [...newest].map(async ([pluginId, approved]) => {
        try {
          const packageName = packageNameSchema.parse(
            JSON.parse(
              await readFile(
                join(
                  getPluginReleaseDir(pluginId, approved, this.configDir),
                  "package.json"
                ),
                "utf8"
              )
            ).name
          );

          const pacote = await import("pacote");

          const { version } = await pacote.manifest(`${packageName}@latest`, {
            ...registryOptions(),
            signal: AbortSignal.timeout(10_000),
            timeout: 10_000,
          });

          return releases.some(
            (release) =>
              release.pluginId === pluginId && release.version === version
          )
            ? null
            : { packageName, pluginId, version };
        } catch {
          return null;
        }
      })
    );

    return updates.filter((update) => update !== null);
  }

  async listOrgPluginDetails(orgId: string): Promise<OrgPluginDetail[]> {
    const releases = await this.db.listPluginReleases();
    const installs = await this.db.listOrgPlugins(orgId);

    const pluginIds = [
      ...new Set([
        ...releases.map((release) => release.pluginId),
        ...installs.map((install) => install.pluginId),
      ]),
    ].sort();

    const details: OrgPluginDetail[] = [];

    for (const pluginId of pluginIds) {
      const detail = await this.getOrgPluginDetail(orgId, pluginId);

      if (detail) {
        details.push(detail);
      }
    }

    return details;
  }

  async getOrgPluginDetail(
    orgId: string,
    pluginId: string
  ): Promise<OrgPluginDetail | null> {
    const releases = await this.db.listPluginReleases(pluginId);
    const install = await this.db.getOrgPlugin(orgId, pluginId);

    if (releases.length === 0 && !install) {
      return null;
    }

    const selected =
      (install?.selectedVersion
        ? releases.find(
            (release) => release.version === install.selectedVersion
          )
        : null) ??
      releases.at(-1) ??
      null;

    const manifest = selected?.manifest ?? null;

    return {
      actions: actionDescriptions(manifest),
      availableVersions: releases.map((release) => release.version),
      databaseGeneration: install?.databaseGeneration ?? null,
      description: manifest?.description ?? "",
      ...(manifest?.icon && { icon: manifest.icon }),
      installed: Boolean(install),
      lastLifecycleError: install?.lastLifecycleError ?? null,
      lifecycleState: install?.lifecycleState ?? "disabled",
      name: manifest?.name ?? pluginId,
      pendingOperation: install?.pendingOperation ?? null,
      pluginId,
      revision: install?.revision ?? 0,
      selectedVersion: install?.selectedVersion ?? selected?.version ?? null,
      ui: manifest?.ui
        ? {
            assetsDir: manifest.ui.assetsDir,
            entryModule: manifest.ui.entryModule,
            pageLabel: manifest.ui.pageLabel,
          }
        : null,
      updatedAt: install?.updatedAt ?? selected?.createdAt ?? "",
    };
  }

  async removePluginRelease(pluginId: string, version: string): Promise<void> {
    return withPluginMutation(async () => {
      const release = await this.db.getPluginRelease(pluginId, version);

      if (!release) {
        throw new PluginHostError("not_found");
      }

      const dependents = (await this.db.listOrgPlugins()).filter(
        (install) =>
          install.pluginId === pluginId && install.selectedVersion === version
      );

      if (dependents.length > 0) {
        throw new PluginHostError("in_use");
      }

      const deleted = await this.db.deletePluginRelease(pluginId, version);

      if (!deleted) {
        throw new PluginHostError("not_found");
      }

      await rm(getPluginReleaseDir(pluginId, version, this.configDir), {
        force: true,
        recursive: true,
      });
    });
  }

  /** Packs a stored release as the npm tarball that would install it again. */
  async exportPluginRelease(
    pluginId: string,
    version: string
  ): Promise<{ data: Uint8Array<ArrayBuffer>; filename: string }> {
    return withPluginMutation(async () => {
      if (!(await this.db.getPluginRelease(pluginId, version))) {
        throw new PluginHostError("not_found");
      }

      const releaseDir = getPluginReleaseDir(pluginId, version, this.configDir);

      if (
        !(
          (await pathExists(releaseDir)) &&
          (await pluginReleaseIntegrityMatches(
            pluginId,
            version,
            this.configDir
          ))
        )
      ) {
        throw new PluginHostError("package_unavailable");
      }

      const files = await readLocalPluginFiles(
        this.configDir,
        releaseDir,
        false
      );

      // npm drops build metadata from the version it publishes, so a package
      // that keeps the dev tag fails the version check when it is installed.
      const exportedVersion = version.replace(DEV_VERSION_TAG, "");

      if (exportedVersion !== version) {
        setPackageVersion(files, exportedVersion, 2);
      }

      const archive = new Bun.Archive(
        Object.fromEntries(
          [...files].map(([path, data]) => [`package/${path}`, data])
        ),
        { compress: "gzip" }
      );

      return {
        data: await archive.bytes(),
        filename: `${pluginId}-${exportedVersion}.tgz`,
      };
    });
  }

  /** The icon file of a stored release; null when it has none of its own. */
  async readReleaseIcon(
    pluginId: string,
    version: string
  ): Promise<{ bytes: Uint8Array<ArrayBuffer>; mediaType: string } | null> {
    const release = await this.db.getPluginRelease(pluginId, version);
    const icon = release?.manifest.icon;
    const mediaType = icon ? pluginIconMediaType(icon) : null;

    if (!(icon && mediaType && isPluginIconFile(icon))) {
      return null;
    }

    const path = resolvePluginReleaseEntry(
      getPluginReleaseDir(pluginId, version, this.configDir),
      icon
    );

    if (!(await pathExists(path))) {
      return null;
    }

    return { bytes: new Uint8Array(await readFile(path)), mediaType };
  }

  /**
   * Makes the newest image the user attached in a chat the draft's icon.
   * Attachment files are closed to agents, so the agent cannot copy the image
   * itself. A cognito chat has no stored session, so it passes its own ids.
   */
  async setDraftIconFromChat(
    draft: LocalPluginDraftRequest,
    sessionId: string,
    cognitoAttachmentIds?: string[] | null
  ): Promise<void> {
    // Refuses links and other unsafe entries before anything is written.
    await this.inspectLocalPlugin(draft, { ignoreIcon: true });

    const attachments = cognitoAttachmentIds
      ? (
          await Promise.all(
            cognitoAttachmentIds.map((id) => this.db.getAttachment(id))
          )
        ).filter((item) => item !== null)
      : await this.db.listAttachmentsForSession(sessionId);

    const image = attachments
      .filter(
        (item) =>
          item.kind === "image" &&
          // Only an image the agent generated is stored with a filename.
          item.filename === null &&
          item.orgId === draft.orgId &&
          item.profileId === draft.profileId
      )
      .toSorted((left, right) => left.createdAt.localeCompare(right.createdAt))
      .at(-1);

    if (!image) {
      throw new PluginHostError(
        "invalid_input",
        "No image is attached in this chat. Ask the user to attach the logo."
      );
    }

    const extension = ICON_EXTENSIONS.get(image.mediaType);

    if (!extension) {
      throw new PluginHostError(
        "invalid_input",
        "The attached logo must be a PNG, JPEG, or WebP image."
      );
    }

    if (image.sizeBytes > PLUGIN_ICON_MAX_BYTES) {
      throw new PluginHostError(
        "invalid_input",
        "The attached logo is larger than 1 MB. Ask the user for a smaller image."
      );
    }

    const bytes = await readAttachmentBytes(
      draft.orgId,
      draft.profileId,
      image.id
    );

    if (!bytes) {
      throw new PluginHostError(
        "not_found",
        "The attached logo is no longer stored. Ask the user to attach it again."
      );
    }

    const icon = `logo.${extension}`;

    const directory = join(
      getProfileSoulDir(draft.orgId, draft.profileId, this.configDir),
      "plugin-drafts",
      draft.draftId
    );

    // The inspected copy has a tagged version, so read the author's own file.
    const manifest = pluginManifestObjectSchema.parse(
      JSON.parse(
        await readFile(join(directory, PLUGIN_MANIFEST_FILENAME), "utf8")
      )
    );

    const authorVersion = z.string().parse(manifest.minNakamaVersion);

    // This server can run a build from before the release that is named here.
    const iconVersion =
      Bun.semver.order(getNakamaVersion(), ICON_FILE_MIN_VERSION) < 0
        ? getNakamaVersion()
        : ICON_FILE_MIN_VERSION;

    const minNakamaVersion =
      Bun.semver.order(authorVersion, iconVersion) > 0
        ? authorVersion
        : iconVersion;

    await replaceFile(join(directory, icon), bytes);
    await replaceFile(
      join(directory, PLUGIN_MANIFEST_FILENAME),
      `${JSON.stringify({ ...manifest, icon, minNakamaVersion }, null, 2)}\n`
    );
  }

  async resolveEnabledUiAsset(
    orgId: string,
    pluginId: string,
    assetPath: string
  ): Promise<{ isDocument: boolean; path: string } | null> {
    const release = await this.enabledRelease(orgId, pluginId);

    const ui = release?.manifest.ui;

    if (!(release && ui)) {
      return null;
    }

    const uiDirectory = dirname(ui.entryModule);

    const relativePath =
      assetPath === ""
        ? ui.entryModule
        : uiDirectory === "."
          ? assetPath
          : `${uiDirectory}/${assetPath}`;

    if (!isUiReleasePath(ui, relativePath)) {
      return null;
    }

    try {
      const resolved = resolvePluginReleaseEntry(
        release.releaseDir,
        relativePath
      );

      if (!(await pathExists(resolved))) {
        return null;
      }

      return {
        isDocument: relativePath.endsWith(".html"),
        path: resolved,
      };
    } catch {
      return null;
    }
  }

  private async startPluginWorkers(
    orgId: string,
    pluginId: string,
    manifest: PluginManifest,
    start: boolean
  ) {
    if (!manifest.workers?.length) {
      return;
    }

    if (!this.options.workerManager) {
      throw new PluginHostError("workers_unavailable");
    }

    await this.options.workerManager.registerPluginWorkers(
      {
        configDir: this.configDir,
        dataDir: getOrgPluginDataDir(orgId, pluginId, this.configDir),
        orgId,
        pluginId,
        releaseDir: getPluginReleaseDir(
          pluginId,
          manifest.version,
          this.configDir
        ),
        version: manifest.version,
        workers: manifest.workers,
      },
      start
    );
  }

  async recoverPluginWorkers(): Promise<void> {
    for (const install of await this.db.listOrgPlugins()) {
      if (install.lifecycleState !== "enabled" || !install.selectedVersion) {
        continue;
      }

      try {
        const release = await this.resolveApprovedRelease(
          install.pluginId,
          install.selectedVersion
        );

        if (!release) {
          throw new PluginHostError("package_unavailable");
        }

        await this.startPluginWorkers(
          install.orgId,
          install.pluginId,
          release.manifest,
          false
        );
      } catch (error) {
        console.warn(
          "Could not recover plugin worker",
          install.pluginId,
          lifecycleErrorMessage(error)
        );
      }
    }

    await this.options.workerManager?.removeOrphanPluginWorkers?.(
      this.configDir
    );
  }

  async recoverInterruptedPluginOperations(): Promise<void> {
    return withPluginMutation(async () => {
      const installs = await this.db.listOrgPlugins();
      // An interrupted operation, or a plugin turned off because its files are
      // missing, can leave plugin skill files in profile workspaces; sync each
      // affected org once after its rows are reset.
      const recoveredByOrg = new Map<string, string[]>();

      for (const install of installs) {
        try {
          await this.recoverOneInstall(install);
        } catch (error) {
          await this.writeOrgPluginState(install, {
            lastLifecycleError: lifecycleErrorMessage(error),
            lifecycleState: "disabled",
          }).catch(() => undefined);
        }

        const transient = isTransientLifecycle(install.lifecycleState);

        const turnedOff =
          install.lifecycleState === "enabled" &&
          (await this.db.getOrgPlugin(install.orgId, install.pluginId))
            ?.lifecycleState === "disabled";

        if (transient || turnedOff) {
          const pluginIds = recoveredByOrg.get(install.orgId) ?? [];

          // A turned-off row already holds the reason; do not replace it with
          // a skill sync error.
          if (transient) {
            pluginIds.push(install.pluginId);
          }

          recoveredByOrg.set(install.orgId, pluginIds);
        }
      }

      for (const [orgId, pluginIds] of recoveredByOrg) {
        try {
          await this.syncProfileSkills?.(orgId);
        } catch (error) {
          const message = lifecycleErrorMessage(error);

          console.warn(
            "Could not sync profile skills after plugin recovery:",
            orgId,
            message
          );
          await this.recordSkillSyncError(orgId, pluginIds, message);
        }
      }
    });
  }

  // Record a failed skill sync on each recovered row, so the admin sees it.
  private async recordSkillSyncError(
    orgId: string,
    pluginIds: string[],
    message: string
  ): Promise<void> {
    for (const pluginId of pluginIds) {
      const row = await this.db.getOrgPlugin(orgId, pluginId);

      if (row) {
        await this.writeOrgPluginState(row, {
          lastLifecycleError: message,
          pendingOperation: row.pendingOperation,
        });
      }
    }
  }

  private async assertToolAssignment(
    input: InvokePluginActionInput
  ): Promise<void> {
    const profileId = input.profileId?.trim();

    if (!profileId) {
      throw new PluginHostError("invalid_input");
    }

    const profile = await this.db.getProfileForOrg(profileId, input.orgId);

    if (!profile) {
      throw new PluginHostError("forbidden");
    }

    const assigned = await this.db.listToolsForProfile(profileId);

    const ok = assigned.some(
      (tool) =>
        tool.handlerType === "plugin" &&
        tool.pluginId === input.pluginId &&
        tool.pluginKey === input.actionKey
    );

    if (!ok) {
      throw new PluginHostError("forbidden");
    }
  }

  private async admitInvocation(orgId: string, pluginId: string) {
    const gate = admissionGateFor(orgId, pluginId);

    return withKeyedLock(admissionLocks, gate.key, async () => {
      if (gate.closed) {
        throw new PluginHostError("admission_closed");
      }

      const install = await this.db.getOrgPlugin(orgId, pluginId);

      if (!(install && install.selectedVersion)) {
        throw new PluginHostError("not_installed");
      }

      if (install.lifecycleState !== "enabled") {
        throw new PluginHostError("not_enabled");
      }

      if (gate.active >= resolvePluginInvocationLimit()) {
        throw new PluginHostError("busy");
      }

      const release = await this.db.getPluginRelease(
        pluginId,
        install.selectedVersion
      );

      if (!release) {
        throw new PluginHostError("not_installed");
      }

      const releaseDir = getPluginReleaseDir(
        pluginId,
        install.selectedVersion,
        this.configDir
      );

      if (!(await pathExists(releaseDir))) {
        throw new PluginHostError("not_installed");
      }

      // Check immediately before reserving the handle, after all asynchronous
      // lookups, so a pending admission cannot slip into an active snapshot.
      if (exportPending) {
        throw new PluginHostError("admission_closed");
      }

      gate.active += 1;
      const abort = new AbortController();
      gate.controllers.add(abort);

      return {
        handle: {
          abort,
          invocationId: randomUUID(),
          release: () => {
            gate.controllers.delete(abort);
            gate.active = Math.max(0, gate.active - 1);
          },
        },
        install,
        manifest: release.manifest,
        releaseDir,
      };
    });
  }

  private buildInvocationContext(
    input: InvokePluginActionInput,
    install: StoredOrgPluginRecord,
    manifest: PluginManifest,
    invocationId: string
  ): PluginExecutionContext {
    const { orgId, pluginId, profileId, sessionId } = input;

    const context: PluginExecutionContext = {
      actionKey: input.actionKey,
      actor: { id: input.actor.id, role: input.actor.role },
      apiVersion: PLUGIN_MANIFEST_API_VERSION,
      dataDir: getOrgPluginDataDir(orgId, pluginId, this.configDir),
      invocationId,
      orgId,
      pluginId,
      pluginVersion: manifest.version,
    };

    if (input.callerPluginId) {
      context.callerPluginId = input.callerPluginId;
    }

    if (install.databaseGeneration) {
      context.databasePath = this.databasePath(
        install,
        install.databaseGeneration
      );
    }

    if (input.access === "tool") {
      if (!profileId) {
        throw new PluginHostError("invalid_input");
      }

      context.profileId = profileId;
      context.workspaceRoot = getProfileSoulDir(
        orgId,
        profileId,
        this.configDir
      );

      if (sessionId) {
        context.sessionId = sessionId;
      }
    }

    return context;
  }

  private async spawnPluginModule(input: {
    context: PluginExecutionContext;
    entry: string;
    input: PluginJsonValue;
    label: string;
    releaseDir: string;
    signal?: AbortSignal;
  }): Promise<PluginJsonValue> {
    let entryPath: string;

    try {
      entryPath = resolvePluginReleaseEntry(input.releaseDir, input.entry);
    } catch {
      throw new PluginHostError("invalid_entry");
    }

    if (!(await pathExists(entryPath))) {
      throw new PluginHostError("invalid_entry");
    }

    await ensureDir(input.context.dataDir);

    const result = await spawnJsonTool({
      args: ["--no-install", PLUGIN_RUNNER_PATH, entryPath],
      bin: BUN_BIN,
      context: { signal: input.signal },
      cwd: input.releaseDir,
      input: { context: input.context, input: input.input },
      label: input.label,
      transport: {
        includeConfigDir: false,
        onHostRequest: this.options.onHostRequest
          ? (request, signal) =>
              this.options.onHostRequest!(
                pluginJsonSchema.parse(request),
                input.context,
                mergeAbortSignals(input.signal, signal)
              )
          : undefined,
        timeoutMs:
          input.context.pluginId === "workflows" &&
          input.context.actionKey === "run_workflow"
            ? 300_000
            : undefined,
      },
      workspaceRoot: input.context.workspaceRoot,
    }).catch((error) => {
      // Plugin code that runs past its deadline failed like plugin code that
      // throws: it is not a server bug. A deadline hit while the host still
      // owed the plugin an answer is a host failure and keeps the 500 path.
      if (
        error instanceof Error &&
        "timedOut" in error &&
        "waitingOnHost" in error &&
        !error.waitingOnHost
      ) {
        // The stderr tail is for the operator; members get the reason only.
        console.warn(error.message);

        throw new PluginHostError("action_failed", `${input.label} timed out.`);
      }

      throw error;
    });

    const output = pluginRunnerOutputSchema.parse(result);

    if (!output.ok) {
      throw new PluginHostError(
        "action_failed",
        safeActionErrorMessage(output.error)
      );
    }

    return output.result;
  }

  private withOrgPluginMutation<T>(
    orgId: string,
    pluginId: string,
    work: () => Promise<T>
  ): Promise<T> {
    // Keep the lock through filesystem cleanup, after revision checks can no
    // longer protect an installation whose database record has been deleted.
    return withPluginDataLock(
      getOrgPluginDataDir(orgId, pluginId, this.configDir),
      work
    );
  }

  /** An install at the caller's revision. */
  private async requireOrgPlugin(
    orgId: string,
    pluginId: string,
    expectedRevision: number
  ): Promise<StoredOrgPluginRecord> {
    const install = await this.db.getOrgPlugin(orgId, pluginId);

    if (!install) {
      throw new PluginHostError("not_found");
    }

    if (install.revision !== expectedRevision) {
      throw new PluginHostError("stale_revision");
    }

    return install;
  }

  /** A disabled install with a selected version, at the caller's revision. */
  private async requireDisabledOrgPlugin(
    orgId: string,
    pluginId: string,
    expectedRevision: number
  ): Promise<StoredOrgPluginRecord & { selectedVersion: string }> {
    const install = await this.requireOrgPlugin(
      orgId,
      pluginId,
      expectedRevision
    );

    if (install.lifecycleState !== "disabled" || !install.selectedVersion) {
      throw new PluginHostError("invalid_state");
    }

    return { ...install, selectedVersion: install.selectedVersion };
  }

  /** The manifest and files of the release an enabled install runs. */
  private async enabledRelease(orgId: string, pluginId: string) {
    const install = await this.db.getOrgPlugin(orgId, pluginId);

    if (install?.lifecycleState !== "enabled" || !install.selectedVersion) {
      return null;
    }

    const release = await this.db.getPluginRelease(
      pluginId,
      install.selectedVersion
    );

    return (
      release && {
        manifest: release.manifest,
        releaseDir: getPluginReleaseDir(
          pluginId,
          install.selectedVersion,
          this.configDir
        ),
      }
    );
  }

  private databasePath(
    install: { orgId: string; pluginId: string },
    generation: string
  ): string {
    return getOrgPluginDatabasePath(
      install.orgId,
      install.pluginId,
      generation,
      this.configDir
    );
  }

  private async resolveApprovedRelease(pluginId: string, version?: string) {
    if (version) {
      return this.db.getPluginRelease(pluginId, version);
    }

    const releases = await this.db.listPluginReleases(pluginId);

    return (
      releases.sort((left, right) =>
        compareSemver(right.version, left.version)
      )[0] ?? null
    );
  }

  /**
   * Moves an install to its next state if nobody changed it since `revision`.
   * The last error and the pending operation clear unless `changes` sets them.
   */
  private async writeOrgPluginState(
    install: PluginInstallState,
    changes: Partial<PluginInstallState>
  ): Promise<StoredOrgPluginRecord> {
    const result = await this.db.compareAndSetOrgPluginState(
      nextPluginState(install, changes)
    );

    if (!result.ok) {
      throw new PluginHostError("stale_revision");
    }

    const saved = await this.db.getOrgPlugin(install.orgId, install.pluginId);

    if (!saved) {
      throw new PluginHostError("not_found");
    }

    return saved;
  }

  private async publishInstallation(
    install: PluginInstallState,
    manifest: PluginManifest,
    changes: Partial<PluginInstallState>
  ): Promise<void> {
    const state = nextPluginState(install, changes);

    const result = await this.db.publishOrgPluginRelease({
      ...state,
      contributions: materializeContributions(
        install.orgId,
        install.pluginId,
        manifest,
        state.now
      ),
      selectedVersion: manifest.version,
    });

    if (!result.ok) {
      throw new PluginHostError(
        result.reason === "stale_revision" ? "stale_revision" : "invalid_state"
      );
    }
  }

  private assertContributionNames(
    pluginId: string,
    manifest: PluginManifest
  ): void {
    for (const action of manifest.actions) {
      if (!action.exposeAsTool) {
        continue;
      }

      if (!derivePluginToolName(pluginId, action.key)) {
        throw new PluginHostError("invalid_state");
      }
    }
  }

  private async planDatabaseGeneration(
    install: StoredOrgPluginRecord,
    manifest: PluginManifest
  ): Promise<string | null> {
    if (!manifest.database?.migrations.length) {
      return install.databaseGeneration;
    }

    if (!install.databaseGeneration) {
      return newDatabaseGeneration();
    }

    const selectedPath = this.databasePath(install, install.databaseGeneration);

    if (!(await pathExists(selectedPath))) {
      return newDatabaseGeneration();
    }

    const pending = await this.countPendingMigrations(selectedPath, manifest);

    return pending > 0 ? newDatabaseGeneration() : install.databaseGeneration;
  }

  private async countPendingMigrations(
    databasePath: string,
    manifest: PluginManifest
  ): Promise<number> {
    const migrations = await this.loadMigrationFiles(manifest);
    const db = new Database(databasePath);

    try {
      db.exec("PRAGMA synchronous = EXTRA");
      ensureMigrationLedger(db);
      const applied = readAppliedMigrations(db);
      assertMigrationCompatibility(applied, migrations);

      return migrations.filter(
        (migration) => !applied.some((row) => row.id === migration.id)
      ).length;
    } finally {
      db.close(true);
    }
  }

  private async preparePluginDatabase(
    install: StoredOrgPluginRecord,
    manifest: PluginManifest,
    targetGeneration: string | null
  ): Promise<void> {
    if (!targetGeneration) {
      return;
    }

    const targetPath = this.databasePath(install, targetGeneration);
    await ensureDir(dirname(targetPath));

    if (
      install.databaseGeneration &&
      install.databaseGeneration !== targetGeneration
    ) {
      const sourcePath = this.databasePath(install, install.databaseGeneration);

      if (await pathExists(sourcePath)) {
        await vacuumPluginDatabaseInto(sourcePath, targetPath);
      }
    }

    applyPluginMigrations(targetPath, await this.loadMigrationFiles(manifest));
  }

  private async loadMigrationFiles(
    manifest: PluginManifest
  ): Promise<Array<{ checksum: string; id: string; sql: string }>> {
    const releaseDir = getPluginReleaseDir(
      manifest.id,
      manifest.version,
      this.configDir
    );

    const loaded: Array<{ checksum: string; id: string; sql: string }> = [];

    for (const migration of manifest.database?.migrations ?? []) {
      const path = resolvePluginReleaseEntry(releaseDir, migration.path);
      const sql = await readFile(path, "utf8");
      loaded.push({
        checksum: createHash("sha256").update(sql).digest("hex"),
        id: migration.id,
        sql,
      });
    }

    return loaded;
  }

  /** Deletes a database generation that never went live. */
  private async discardUnpublishedGeneration(
    install: StoredOrgPluginRecord,
    targetGeneration: string | null
  ): Promise<void> {
    if (targetGeneration && targetGeneration !== install.databaseGeneration) {
      await rm(this.databasePath(install, targetGeneration), { force: true });
    }
  }

  private async assertReinstallCompatible(
    install: StoredOrgPluginRecord,
    manifest: PluginManifest
  ): Promise<void> {
    if (!install.databaseGeneration) {
      return;
    }

    const databasePath = this.databasePath(install, install.databaseGeneration);

    if (!(await pathExists(databasePath))) {
      if (
        install.selectedVersion &&
        install.selectedVersion !== manifest.version
      ) {
        throw new PluginHostError("incompatible");
      }

      return;
    }

    try {
      await this.countPendingMigrations(databasePath, manifest);
    } catch (error) {
      if (error instanceof PluginHostError) {
        throw error;
      }

      throw new PluginHostError("incompatible");
    }
  }

  private async recoverOneInstall(
    install: StoredOrgPluginRecord
  ): Promise<void> {
    const pending = parsePending(install.pendingOperation);

    if (isTransientLifecycle(install.lifecycleState)) {
      const published = isPublishedPair(install, pending);

      const recovered = await this.writeOrgPluginState(install, {
        lastLifecycleError: install.lastLifecycleError,
        lifecycleState: "disabled",
      });

      if (pending?.targetGeneration && !published) {
        await this.discardUnpublishedGeneration(
          recovered,
          pending.targetGeneration
        );
      }
    }

    const current =
      (await this.db.getOrgPlugin(install.orgId, install.pluginId)) ?? install;

    const missing = await this.describeMissingPluginBytes(current);

    if (!missing) {
      return;
    }

    if (
      current.lastLifecycleError === missing &&
      current.lifecycleState !== "enabled"
    ) {
      return;
    }

    await this.writeOrgPluginState(current, {
      lastLifecycleError: missing,
      lifecycleState: "disabled",
    }).catch(() => undefined);
  }

  private async describeMissingPluginBytes(
    install: StoredOrgPluginRecord
  ): Promise<string | null> {
    if (install.selectedVersion) {
      const { pluginId, selectedVersion } = install;

      if (
        !(
          (await pathExists(
            getPluginReleaseDir(pluginId, selectedVersion, this.configDir)
          )) &&
          (await pluginReleaseIntegrityMatches(
            pluginId,
            selectedVersion,
            this.configDir
          ))
        )
      ) {
        return "package_unavailable";
      }
    }

    if (install.databaseGeneration) {
      const databasePath = this.databasePath(
        install,
        install.databaseGeneration
      );

      if (!(await pathExists(databasePath))) {
        return "database_unavailable";
      }

      try {
        const db = new Database(databasePath);
        db.close(true);
      } catch {
        return "database_unavailable";
      }
    }

    return null;
  }

  private async publishInspectedPackage(
    inspected: InspectedPackage
  ): Promise<PluginPackageInstallResult> {
    const { digest, manifest } = inspected;

    const releaseDir = getPluginReleaseDir(
      manifest.id,
      manifest.version,
      this.configDir
    );

    const existing = await this.db.getPluginRelease(
      manifest.id,
      manifest.version
    );

    const publishedAs = (createdAt: string, reused: boolean) => ({
      createdAt,
      digest,
      manifest,
      pluginId: manifest.id,
      releaseDir,
      reused,
      version: manifest.version,
    });

    if (existing && existing.digest && existing.digest !== digest) {
      throw new PluginHostError("version_conflict");
    }

    if (existing?.digest === digest && (await pathExists(releaseDir))) {
      if (
        inspected.source === "local" &&
        digestLocalFiles(
          await readLocalPluginFiles(this.configDir, releaseDir, false)
        ) !== digest
      ) {
        throw new PluginHostError("digest_mismatch");
      }

      await writePluginReleaseIntegrity(
        manifest.id,
        manifest.version,
        this.configDir
      );

      return publishedAs(existing.createdAt, true);
    }

    if ((await pathExists(releaseDir)) && !existing) {
      await rm(releaseDir, { force: true, recursive: true });
    }

    const stagingDir = join(
      getPluginStagingRootDir(this.configDir),
      randomUUID()
    );

    let published = false;

    try {
      await writePackageTree(stagingDir, inspected.files);

      if (await pathExists(releaseDir)) {
        await rm(stagingDir, { force: true, recursive: true });
      } else {
        await ensureDir(dirname(releaseDir));
        await rename(stagingDir, releaseDir);
        published = true;
      }

      const createdAt = existing?.createdAt ?? new Date().toISOString();

      const result = await this.db.upsertPluginRelease({
        createdAt,
        digest,
        manifest,
        pluginId: manifest.id,
        source: inspected.source ?? "npm",
        version: manifest.version,
      });

      if (!result.ok) {
        if (published) {
          await rm(releaseDir, { force: true, recursive: true });
        }

        throw new PluginHostError("version_conflict");
      }

      await writePluginReleaseIntegrity(
        manifest.id,
        manifest.version,
        this.configDir
      );

      return publishedAs(
        createdAt,
        Boolean(existing?.digest === digest && !published)
      );
    } catch (error) {
      await rm(stagingDir, { force: true, recursive: true });

      if (
        published &&
        !(await this.db.getPluginRelease(manifest.id, manifest.version))
      ) {
        await rm(releaseDir, { force: true, recursive: true });
      }

      throw error;
    }
  }
}

function actionDescriptions(
  manifest: PluginManifest | null
): PluginActionDescription[] {
  return (
    manifest?.actions.map((action) => ({
      access: action.access,
      description: action.description,
      effect: action.effect,
      key: action.key,
    })) ?? []
  );
}

function isUiReleasePath(
  ui: PluginUiContribution,
  relativePath: string
): boolean {
  if (relativePath === ui.entryModule) {
    return true;
  }

  const assetsDir = ui.assetsDir.replace(/\/+$/, "");

  return relativePath === assetsDir || relativePath.startsWith(`${assetsDir}/`);
}

/** Swaps a file in whole. The rename replaces a link instead of following it. */
async function replaceFile(path: string, data: string | Uint8Array) {
  const temporary = `${path}.${randomUUID()}.tmp`;

  try {
    await writeFile(temporary, data, { flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

function invalidLocalManifest(reason: string): PluginHostError {
  return new PluginHostError("invalid_manifest", `invalid_manifest: ${reason}`);
}

function toPreview(inspected: InspectedPackage): PluginPackagePreview {
  return {
    contributions: {
      actionKeys: inspected.manifest.actions.map((action) => action.key),
      ...(inspected.manifest.workers?.length && {
        workerKeys: inspected.manifest.workers.map((worker) => worker.key),
      }),
      hasDatabase: Boolean(inspected.manifest.database?.migrations.length),
      hasUi: Boolean(inspected.manifest.ui),
      skillKeys: inspected.manifest.skills.map((skill) => skill.key),
    },
    digest: inspected.digest,
    integrity: inspected.integrity,
    manifest: inspected.manifest,
  };
}

const packageNameSchema = z
  .string()
  .max(214)
  .regex(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/);

const packageJsonSchema = z
  .object({
    dependencies: z.record(z.string(), z.string()).nullish(),
    name: packageNameSchema,
    optionalDependencies: z.record(z.string(), z.string()).nullish(),
    peerDependencies: z.record(z.string(), z.string()).nullish(),
    version: z.string(),
  })
  .loose();

function readPackageMetadata(
  files: Map<string, Uint8Array>,
  ignoreIcon = false
) {
  const read = (name: string) =>
    JSON.parse(Buffer.from(files.get(name) ?? []).toString());

  try {
    const manifest = pluginManifestObjectSchema.parse(
      read(PLUGIN_MANIFEST_FILENAME)
    );

    if (ignoreIcon) {
      delete manifest.icon;
    }

    return {
      packageJson: packageJsonSchema.parse(read("package.json")),
      validated: validatePluginManifest(manifest),
    };
  } catch {
    throw new PluginHostError("invalid_manifest");
  }
}

function hasDependencies(
  packageJson: z.infer<typeof packageJsonSchema>
): boolean {
  return [
    packageJson.dependencies,
    packageJson.optionalDependencies,
    packageJson.peerDependencies,
  ].some((dependencies) => Object.keys(dependencies ?? {}).length > 0);
}

/** New bytes get their own release version, named after their digest. */
function tagDevVersion(
  manifest: PluginManifest,
  files: Map<string, Uint8Array>
): void {
  manifest.version = `${manifest.version.split("+")[0]}+dev.${digestLocalFiles(files).slice(0, 12)}`;
  setPackageVersion(files, manifest.version);
}

const DEV_VERSION_TAG = /\+dev\.[0-9a-f]{12}$/;

function setPackageVersion(
  files: Map<string, Uint8Array>,
  version: string,
  indent?: number
): void {
  for (const name of ["package.json", PLUGIN_MANIFEST_FILENAME]) {
    const metadata = JSON.parse(Buffer.from(files.get(name)!).toString());
    files.set(
      name,
      Buffer.from(JSON.stringify({ ...metadata, version }, null, indent))
    );
  }
}

const REGISTRY_OPTIONS = {
  allowDirectory: "none",
  allowFile: "none",
  allowGit: "none",
  allowRemote: "none",
  fetchRetries: 0,
  fullMetadata: true,
  ignoreScripts: true,
  preferOnline: true,
  registry: "https://registry.npmjs.org/",
} as const;

/**
 * The token key names the host, so pacote sends it to registry.npmjs.org and
 * to nothing else.
 */
function registryOptions() {
  const token = process.env.NAKAMA_PLUGIN_NPM_TOKEN?.trim();

  if (!token) {
    return REGISTRY_OPTIONS;
  }

  return { ...REGISTRY_OPTIONS, "//registry.npmjs.org/:_authToken": token };
}

async function inspectPluginPackage<T>(
  source: T,
  expectedIntegrity?: string
): Promise<InspectedPackage> {
  const identity = z
    .object({
      packageName: packageNameSchema,
      version: z
        .string()
        .max(128)
        .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/),
    })
    .safeParse(source);

  if (!identity.success) {
    throw new PluginHostError("invalid_package");
  }

  const spec = `${identity.data.packageName}@${identity.data.version}`;

  const options = {
    ...registryOptions(),
    signal: AbortSignal.timeout(30_000),
    timeout: 30_000,
  } as const;

  let archive: Buffer;
  let integrity: string;

  try {
    const pacote = await import("pacote");
    const metadata = await pacote.manifest(spec, options);
    integrity = metadata.dist?.integrity ?? "";
    const tarball = new URL(metadata.dist?.tarball ?? "");

    if (
      metadata.name !== identity.data.packageName ||
      metadata.version !== identity.data.version ||
      !/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(integrity) ||
      tarball.protocol !== "https:" ||
      tarball.hostname !== "registry.npmjs.org" ||
      tarball.port ||
      tarball.username ||
      tarball.password
    ) {
      throw new PluginHostError("invalid_package");
    }

    if (expectedIntegrity !== undefined && integrity !== expectedIntegrity) {
      throw new PluginHostError("digest_mismatch");
    }

    archive = await pacote.tarball.stream(
      tarball.href,
      async (stream) => {
        const chunks: Buffer[] = [];
        let size = 0;

        for await (const chunk of stream) {
          size += chunk.length;

          if (size > MAX_COMPRESSED_BYTES) {
            throw new PluginHostError("archive_too_large");
          }

          chunks.push(chunk);
        }

        return Buffer.concat(chunks);
      },
      { ...options, allowRemote: "all", integrity }
    );
  } catch (error) {
    if (error instanceof PluginHostError) {
      throw error;
    }

    throw new PluginHostError("package_unavailable");
  }

  const files = await readNpmPackage(archive);
  const { packageJson, validated } = readPackageMetadata(files);

  if (
    !validated.ok ||
    validated.manifest.id === "google-meet" ||
    validated.manifest.version !== identity.data.version ||
    packageJson.name !== identity.data.packageName ||
    packageJson.version !== identity.data.version ||
    hasDependencies(packageJson)
  ) {
    throw new PluginHostError("invalid_manifest");
  }

  assertReferencedFilesExist(validated.manifest, files);

  return {
    digest: digestArchive(archive),
    files,
    integrity,
    manifest: validated.manifest,
  };
}

async function readNpmPackage(
  archive: Uint8Array
): Promise<Map<string, Uint8Array>> {
  let unpacked: Buffer;

  try {
    // Include tar headers and metadata in the expansion budget, not just file bodies.
    unpacked = gunzipSync(archive, { maxOutputLength: MAX_UNCOMPRESSED_BYTES });
  } catch {
    throw new PluginHostError("invalid_archive");
  }

  const files = new Map<string, Uint8Array>();
  const seen = new Set<string>();
  let count = 0;
  // Pull parser: it does not decompress, so the budget above stays the limit.
  const parser = new Parser({ strict: true });
  let body: Uint8Array[] | undefined;
  let bodyPath = "";

  try {
    parser.push(unpacked);
    parser.end();

    for (
      let event = parser.next();
      event && event.type !== "end";
      event = parser.next()
    ) {
      if (event.type === "body") {
        body?.push(event.data);
        continue;
      }

      if (event.type === "entryEnd") {
        if (body) {
          files.set(bodyPath.slice("package/".length), Buffer.concat(body));
        }

        body = undefined;
        continue;
      }

      const { path, size, type } = event.entry;
      count += 1;

      if (count > MAX_FILES || size > MAX_FILE_BYTES) {
        throw new PluginHostError("expansion_limit");
      }

      if (Buffer.byteLength(path) > MAX_PATH_BYTES) {
        throw new PluginHostError("unsafe_path");
      }

      const name = normalizeArchivePath(path);

      if (seen.has(name)) {
        throw new PluginHostError("duplicate_entry");
      }

      seen.add(name);

      if (type !== "File" && type !== "Directory") {
        throw new PluginHostError("unsupported_entry");
      }

      if (
        !(
          (name === "package" && type === "Directory") ||
          name.startsWith("package/")
        )
      ) {
        throw new PluginHostError("unsafe_path");
      }

      body = type === "File" ? [] : undefined;
      bodyPath = path;
    }
  } catch (error) {
    if (error instanceof PluginHostError) {
      throw error;
    }

    throw new PluginHostError("invalid_archive");
  }

  return files;
}

function digestLocalFiles(files: Map<string, Uint8Array>): string {
  const hash = createHash("sha256");

  for (const [name, data] of [...files].sort(([a], [b]) =>
    a.localeCompare(b)
  )) {
    hash.update(JSON.stringify([name, data.byteLength])).update(data);
  }

  return hash.digest("hex");
}

async function readLocalPluginFiles(
  configDir: string,
  directory: string,
  isDraft: boolean
) {
  const files = new Map<string, Uint8Array>();
  const directories = new Map<string, Awaited<ReturnType<typeof lstat>>>();
  let count = 0;
  let size = 0;
  const base = await realpath(configDir);
  const prefix = relative(configDir, directory).split(sep);
  let ancestor = configDir;

  async function checkDirectory(path: string) {
    const info = await lstat(path);

    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new PluginHostError("unsafe_path");
    }

    const canonical = await realpath(path);

    if (canonical !== base && !canonical.startsWith(base + sep)) {
      throw new PluginHostError("unsafe_path");
    }

    directories.set(path, info);
  }

  await checkDirectory(configDir);

  for (const segment of prefix) {
    ancestor = join(ancestor, segment);
    await checkDirectory(ancestor);
  }

  async function collect(current: string, depth: number) {
    if (depth > 24) {
      throw new PluginHostError("expansion_limit");
    }

    for (const entry of await readdir(current, { withFileTypes: true })) {
      count += 1;

      if (count > MAX_FILES) {
        throw new PluginHostError("expansion_limit");
      }

      const path = join(current, entry.name);
      const name = relative(directory, path).split(sep).join("/");

      if (
        Buffer.byteLength(name) > MAX_PATH_BYTES ||
        normalizeArchivePath(name) !== name
      ) {
        throw new PluginHostError("unsafe_path");
      }

      if (
        isDraft &&
        current === directory &&
        ![
          "package.json",
          PLUGIN_MANIFEST_FILENAME,
          "src",
          "actions",
          "ui",
          "skills",
          "migrations",
          "workers",
          "assets",
        ].includes(entry.name) &&
        // The logo, such as logo.png, sits beside the manifest.
        !(entry.isFile() && pluginIconMediaType(entry.name))
      ) {
        continue;
      }

      const before = await lstat(path);

      if (
        before.isSymbolicLink() ||
        !(before.isDirectory() || before.isFile())
      ) {
        throw new PluginHostError("unsafe_path");
      }

      if (
        isDraft &&
        before.isDirectory() &&
        ["node_modules", ".git", "cache", "caches", "logs"].includes(entry.name)
      ) {
        continue;
      }

      if (before.isDirectory()) {
        await checkDirectory(path);
        await collect(path, depth + 1);
        continue;
      }

      if (before.nlink !== 1 || before.size > MAX_FILE_BYTES) {
        throw new PluginHostError("expansion_limit");
      }

      size += before.size;

      if (size > MAX_UNCOMPRESSED_BYTES) {
        throw new PluginHostError("expansion_limit");
      }

      await pluginLifecycleTestHooks.beforeLocalFileRead?.(path);

      const handle = await open(
        path,
        // biome-ignore lint/suspicious/noBitwiseOperators: POSIX open flags must be combined.
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
      );

      try {
        const opened = await handle.stat();

        if (
          !opened.isFile() ||
          opened.nlink !== 1 ||
          opened.ino !== before.ino ||
          opened.dev !== before.dev ||
          opened.size !== before.size ||
          opened.mtimeMs !== before.mtimeMs
        ) {
          throw new PluginHostError("unsafe_path");
        }

        // Read only the approved size, even if another process grows the file.
        const data = Buffer.alloc(opened.size);
        let offset = 0;

        while (offset < data.length) {
          const read = await handle.read(
            data,
            offset,
            data.length - offset,
            offset
          );

          if (!read.bytesRead) {
            throw new PluginHostError("digest_mismatch");
          }

          offset += read.bytesRead;
        }

        const after = await handle.stat();
        const selected = await lstat(path);

        if (
          after.size !== opened.size ||
          after.mtimeMs !== opened.mtimeMs ||
          after.ctimeMs !== opened.ctimeMs ||
          selected.ino !== opened.ino ||
          selected.dev !== opened.dev ||
          selected.isSymbolicLink()
        ) {
          throw new PluginHostError("digest_mismatch");
        }

        files.set(name, data);
      } finally {
        await handle.close();
      }
    }
  }

  await collect(directory, 0);

  for (const [path, before] of directories) {
    const after = await lstat(path);

    if (
      !after.isDirectory() ||
      after.isSymbolicLink() ||
      before.ino !== after.ino ||
      before.dev !== after.dev ||
      before.mtimeMs !== after.mtimeMs ||
      before.ctimeMs !== after.ctimeMs
    ) {
      throw new PluginHostError("digest_mismatch");
    }

    const canonical = await realpath(path);

    if (canonical !== base && !canonical.startsWith(base + sep)) {
      throw new PluginHostError("unsafe_path");
    }
  }

  return files;
}

function normalizeArchivePath(name: string): string {
  if (
    !name ||
    name.includes("\0") ||
    name.includes("%") ||
    name.includes("\\") ||
    name.startsWith("/") ||
    /^[a-zA-Z]:/.test(name)
  ) {
    throw new PluginHostError("unsafe_path");
  }

  const trimmed = name.endsWith("/") ? name.slice(0, -1) : name;
  const parts = trimmed.split("/");

  if (
    parts.length === 0 ||
    parts.some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new PluginHostError("unsafe_path");
  }

  return parts.join("/");
}

function assertReferencedFilesExist(
  manifest: PluginManifest,
  files: Map<string, Uint8Array>
): void {
  for (const skill of manifest.skills) {
    if (!hasPrefix(files, skill.directory)) {
      throw new PluginHostError("missing_referenced_file");
    }
  }

  for (const action of [...manifest.actions, ...(manifest.workers ?? [])]) {
    if (!files.has(action.entry)) {
      throw new PluginHostError("missing_referenced_file");
    }
  }

  if (
    manifest.ui &&
    !(
      files.has(manifest.ui.entryModule) &&
      hasPrefix(files, manifest.ui.assetsDir)
    )
  ) {
    throw new PluginHostError("missing_referenced_file");
  }

  for (const migration of manifest.database?.migrations ?? []) {
    if (!files.has(migration.path)) {
      throw new PluginHostError("missing_referenced_file");
    }
  }

  if (manifest.icon && isPluginIconFile(manifest.icon)) {
    const icon = files.get(manifest.icon);

    if (!icon) {
      throw new PluginHostError("missing_referenced_file");
    }

    if (icon.byteLength > PLUGIN_ICON_MAX_BYTES) {
      throw invalidLocalManifest("icon_too_large");
    }
  }
}

function hasPrefix(files: Map<string, Uint8Array>, directory: string): boolean {
  const prefix = `${directory}/`;

  for (const name of files.keys()) {
    if (name === directory || name.startsWith(prefix)) {
      return true;
    }
  }

  return false;
}

async function writePackageTree(
  stagingDir: string,
  files: Map<string, Uint8Array>
): Promise<void> {
  const root = resolve(stagingDir);
  await ensureDir(root);

  for (const [relativePath, data] of files) {
    const dest = resolve(root, relativePath);

    if (dest !== root && !dest.startsWith(`${root}${sep}`)) {
      throw new PluginHostError("unsafe_path");
    }

    await ensureDir(dirname(dest));
    await writeFile(dest, data, { mode: 0o600 });
  }
}

async function cleanupAbandonedStaging(configDir: string): Promise<void> {
  await rm(getPluginStagingRootDir(configDir), {
    force: true,
    recursive: true,
  });
}

function digestArchive(archive: Uint8Array): string {
  return createHash("sha256").update(archive).digest("hex");
}

async function writePluginReleaseIntegrity(
  pluginId: string,
  version: string,
  configDir: string
): Promise<void> {
  const releaseDir = getPluginReleaseDir(pluginId, version, configDir);
  const digest = await hashPluginReleaseTree(releaseDir);
  await writeFile(
    pluginReleaseIntegrityPath(pluginId, version, configDir),
    `${digest}\n`,
    { mode: 0o600 }
  );
}

async function pluginReleaseIntegrityMatches(
  pluginId: string,
  version: string,
  configDir: string
): Promise<boolean> {
  const integrityPath = pluginReleaseIntegrityPath(
    pluginId,
    version,
    configDir
  );

  if (!(await pathExists(integrityPath))) {
    return true;
  }

  const expected = (await readFile(integrityPath, "utf8")).trim();

  const actual = await hashPluginReleaseTree(
    getPluginReleaseDir(pluginId, version, configDir)
  );

  return expected === actual;
}

export async function quarantineInvalidPluginReleases(
  configDir: string
): Promise<string[]> {
  const root = getPluginsRootDir(configDir);

  if (!(await pathExists(root))) {
    return [];
  }

  const quarantined: string[] = [];

  for (const plugin of await readdir(root, { withFileTypes: true })) {
    if (!plugin.isDirectory() || plugin.name.startsWith(".")) {
      continue;
    }

    const pluginDir = join(root, plugin.name);

    for (const entry of await readdir(pluginDir, { withFileTypes: true })) {
      if (!(entry.isFile() && entry.name.endsWith(".integrity"))) {
        continue;
      }

      const version = entry.name.slice(0, -".integrity".length);
      const integrityPath = join(pluginDir, entry.name);
      const releaseDir = getPluginReleaseDir(plugin.name, version, configDir);

      if (!(await pathExists(releaseDir))) {
        // An orphan marker (restored from an export whose release dir was
        // empty) has nothing to hash; hashing it crashes restore finalization.
        await rm(integrityPath, { force: true });
        quarantined.push(`${plugin.name}@${version}`);
        continue;
      }

      if (
        await pluginReleaseIntegrityMatches(plugin.name, version, configDir)
      ) {
        continue;
      }

      await rename(releaseDir, `${releaseDir}.unavailable`);
      quarantined.push(`${plugin.name}@${version}`);
    }
  }

  return quarantined;
}

async function hashPluginReleaseTree(releaseDir: string): Promise<string> {
  const files: string[] = [];
  await collectReleaseFiles(releaseDir, releaseDir, files);
  files.sort();
  const hash = createHash("sha256");

  for (const relativePath of files) {
    hash.update(relativePath);
    hash.update("\0");
    hash.update(await readFile(join(releaseDir, relativePath)));
    hash.update("\0");
  }

  return hash.digest("hex");
}

async function collectReleaseFiles(
  root: string,
  current: string,
  out: string[]
): Promise<void> {
  for (const entry of await readdir(current, { withFileTypes: true })) {
    const absolute = join(current, entry.name);

    if (entry.isDirectory()) {
      await collectReleaseFiles(root, absolute, out);
    } else if (entry.isFile()) {
      out.push(relative(root, absolute).split(sep).join("/"));
    }
  }
}

function admissionGateFor(orgId: string, pluginId: string): AdmissionGate {
  const key = `${orgId}\0${pluginId}`;
  const existing = admissionGates.get(key);

  if (existing) {
    return existing;
  }

  const created: AdmissionGate = {
    active: 0,
    closed: false,
    controllers: new Set(),
    key,
  };

  admissionGates.set(key, created);

  return created;
}

async function drainAdmissionGate(
  gate: AdmissionGate,
  timeoutMs: number
): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (gate.active > 0 && Date.now() < deadline) {
    await Bun.sleep(20);
  }
}

function mergeAbortSignals(
  left?: AbortSignal,
  right?: AbortSignal
): AbortSignal | undefined {
  return left && right ? AbortSignal.any([left, right]) : (left ?? right);
}

function serializePending(pending: PendingPluginOperation): string {
  return JSON.stringify(pending);
}

function parsePending(raw: string | null): PendingPluginOperation | null {
  if (!raw) {
    return null;
  }

  try {
    const parsed = z
      .object({
        kind: z.enum(["disable", "enable", "uninstall", "update"]),
        operationId: z.string(),
        targetGeneration: z.string().nullable(),
        targetVersion: z.string().nullable(),
      })
      .safeParse(JSON.parse(raw));

    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function isPublishedPair(
  install: StoredOrgPluginRecord,
  pending: PendingPluginOperation | null
): boolean {
  if (!pending) {
    return false;
  }

  return (
    install.selectedVersion === pending.targetVersion &&
    install.databaseGeneration === pending.targetGeneration
  );
}

function newDatabaseGeneration(): string {
  return `g${randomUUID().replaceAll("-", "")}`;
}

function compareSemver(left: string, right: string): number {
  const leftParts = left.split("-")[0]?.split(".").map(Number) ?? [];
  const rightParts = right.split("-")[0]?.split(".").map(Number) ?? [];

  for (let index = 0; index < 3; index += 1) {
    const delta = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);

    if (delta !== 0) {
      return delta;
    }
  }

  return 0;
}

function lifecycleErrorMessage<T>(error: T): string {
  return error instanceof Error
    ? error.message || String(error)
    : String(error);
}

function isSettledLifecycle(state: string): boolean {
  return state === "disabled" || state === "enabled" || state === "retained";
}

function isTransientLifecycle(state: string): boolean {
  return state === "enabling" || state === "disabling" || state === "updating";
}

function asMigrationFailure<T>(error: T): PluginHostError {
  if (error instanceof PluginHostError) {
    return error;
  }

  return new PluginHostError("migration_failed", lifecycleErrorMessage(error));
}

function nextPluginState(
  install: PluginInstallState,
  changes: Partial<PluginInstallState>
) {
  const { revision, ...state } = {
    ...install,
    lastLifecycleError: null,
    pendingOperation: null,
    ...changes,
  };

  return {
    databaseGeneration: state.databaseGeneration,
    expectedRevision: revision,
    lastLifecycleError: state.lastLifecycleError,
    lifecycleState: state.lifecycleState,
    now: new Date().toISOString(),
    orgId: state.orgId,
    pendingOperation: state.pendingOperation,
    pluginId: state.pluginId,
    selectedVersion: state.selectedVersion,
  };
}

function materializeContributions(
  orgId: string,
  pluginId: string,
  manifest: PluginManifest,
  now: string
): PublishOrgPluginReleaseInput["contributions"] {
  return {
    skills: manifest.skills.map((skill) => ({
      createdAt: now,
      createdBy: "human",
      description: manifest.name,
      disableModelInvocation: false,
      enabled: true,
      hasTool: false,
      id: randomUUID(),
      name: skill.key,
      orgId,
      pluginId,
      pluginKey: skill.key,
      sourcePath: `plugins/${pluginId}/${skill.key}`,
      updatedAt: now,
    })),
    tools: manifest.actions
      .filter((action) => action.exposeAsTool)
      .map((action) => ({
        createdAt: now,
        description: action.description,
        handlerConfig: { actionKey: action.key },
        handlerType: "plugin",
        id: randomUUID(),
        name: derivePluginToolName(pluginId, action.key) ?? "",
        orgId,
        pluginId,
        pluginKey: action.key,
        updatedAt: now,
      })),
  };
}

function ensureMigrationLedger(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ${MIGRATION_LEDGER_TABLE} (
      id TEXT PRIMARY KEY NOT NULL,
      checksum TEXT NOT NULL,
      applied_at TEXT NOT NULL
    )
  `);
}

function readAppliedMigrations(
  db: Database
): Array<{ checksum: string; id: string }> {
  const rows: unknown = db
    .query(
      `SELECT id, checksum FROM ${MIGRATION_LEDGER_TABLE} ORDER BY applied_at ASC`
    )
    .all();

  return z
    .array(z.object({ checksum: z.string(), id: z.string() }))
    .parse(rows);
}

function assertMigrationCompatibility(
  applied: Array<{ checksum: string; id: string }>,
  incoming: Array<{ checksum: string; id: string }>
): void {
  if (applied.length > incoming.length) {
    throw new PluginHostError("incompatible", "migration downgrade");
  }

  const incomingById = new Map(incoming.map((row) => [row.id, row]));

  for (const row of applied) {
    const expected = incomingById.get(row.id);

    if (!expected) {
      throw new PluginHostError("incompatible", "migration downgrade");
    }

    if (expected.checksum !== row.checksum) {
      throw new PluginHostError("incompatible", "checksum_mismatch");
    }
  }
}

function applyPluginMigrations(
  databasePath: string,
  migrations: Array<{ checksum: string; id: string; sql: string }>
): void {
  const db = new Database(databasePath);

  try {
    db.exec("PRAGMA synchronous = EXTRA");
    ensureMigrationLedger(db);
    const applied = readAppliedMigrations(db);
    assertMigrationCompatibility(applied, migrations);
    const appliedIds = new Set(applied.map((row) => row.id));

    for (const migration of migrations) {
      if (appliedIds.has(migration.id)) {
        continue;
      }

      db.exec(migration.sql);
      db.query(
        `INSERT INTO ${MIGRATION_LEDGER_TABLE} (id, checksum, applied_at) VALUES (?, ?, ?)`
      ).run(migration.id, migration.checksum, new Date().toISOString());
    }
  } catch (error) {
    throw asMigrationFailure(error);
  } finally {
    db.close(true);
  }
}

function sqlQuote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

export function actorMayInvoke(
  access: PluginActionAccess,
  role: PluginActorRole
): boolean {
  if (access === "admin") {
    return role === "admin";
  }

  return role === "admin" || role === "member";
}

function stripSpoofedInput(input: PluginJsonValue): PluginJsonValue {
  const parsed = z.record(z.string(), pluginJsonSchema).safeParse(input);

  if (!parsed.success) {
    return input;
  }

  const cleaned: Record<string, PluginJsonValue> = {};

  for (const [key, value] of Object.entries(parsed.data)) {
    if (!SPOOFABLE_INPUT_KEYS.has(key)) {
      cleaned[key] = value;
    }
  }

  return cleaned;
}

const stagingLocks = new Map<string, Promise<unknown>>();

async function withKeyedLock<T>(
  locks: Map<string, Promise<unknown>>,
  key: string,
  work: () => Promise<T>
): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve();
  let releaseLock = () => {};

  const current = new Promise<void>((resolveLock) => {
    releaseLock = resolveLock;
  });

  const chained = previous.then(() => current);
  locks.set(key, chained);
  await previous;

  try {
    return await work();
  } finally {
    releaseLock();

    if (locks.get(key) === chained) {
      locks.delete(key);
    }
  }
}

/** One publish at a time: per release, and for the shared staging folder. */
function withReleaseLock<T>(
  { id, version }: PluginManifest,
  work: () => Promise<T>
): Promise<T> {
  return withKeyedLock(installLocks, `${id}@${version}`, () =>
    withKeyedLock(stagingLocks, "staging", work)
  );
}
