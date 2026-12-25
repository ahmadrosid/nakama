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
  assertConfigPathSegment,
  buildToolExecutionContext,
  derivePluginToolName,
  ensureDir,
  getNakamaVersion,
  getOrgPluginDatabasePath,
  getOrgPluginDataDir,
  getPluginReleaseDir,
  getPluginStagingRootDir,
  getPluginsRootDir,
  getProfileSoulDir,
  type OrgPluginDetail,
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
  resolvePluginReleaseEntry,
  validatePluginJsonInstance,
  validatePluginManifest,
} from "@nakama/core";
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
  StoredOrgPluginRecord,
  StoredSkillRecord,
  StoredToolRecord,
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

const BUN_BIN = process.env.NAKAMA_BUN_BIN ?? "bun";

const PLUGIN_RUNNER_PATH = fileURLToPath(
  new URL("./plugin-runner.js", import.meta.url)
);

const MAX_PLUGIN_INVOCATIONS = 4;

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

interface MaterializedPluginContributions {
  skills: StoredSkillRecord[];
  tools: StoredToolRecord[];
}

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
  tail: Promise<unknown>;
}

const admissionGates = new Map<string, AdmissionGate>();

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

    return withKeyedLock(
      localInstallLocks,
      `${this.configDir}:${request.orgId}`,
      async () => {
        const inspected = await this.inspectLocalPlugin(request);

        if (inspected.digest !== request.expectedDigest) {
          throw new PluginHostError("digest_mismatch");
        }

        const pluginId = inspected.manifest.id;

        return withKeyedLock(
          officialInstallLocks,
          `${this.configDir}:${request.orgId}:${pluginId}`,
          async () => {
            let install = await this.db.getOrgPlugin(request.orgId, pluginId);

            if ((install?.revision ?? null) !== request.expectedRevision) {
              throw new PluginHostError("stale_revision");
            }

            if (
              install &&
              !["disabled", "enabled", "retained"].includes(
                install.lifecycleState
              )
            ) {
              throw new PluginHostError("invalid_state");
            }

            const shouldEnable = install?.lifecycleState === "enabled";
            await withPluginMutation(() =>
              withKeyedLock(
                installLocks,
                `${pluginId}@${inspected.manifest.version}`,
                () =>
                  withKeyedLock(stagingLocks, "staging", () =>
                    this.publishInspectedPackage(inspected)
                  )
              )
            );

            if (!install || install.lifecycleState === "retained") {
              return this.addOrgPlugin(
                request.orgId,
                pluginId,
                inspected.manifest.version
              );
            }

            if (install.lifecycleState === "enabled") {
              install = await this.disableOrgPlugin(
                request.orgId,
                pluginId,
                install.revision
              );
            }

            if (install.selectedVersion !== inspected.manifest.version) {
              install = await this.updateOrgPlugin(
                request.orgId,
                pluginId,
                inspected.manifest.version,
                install.revision
              );
            }

            return shouldEnable
              ? this.enableOrgPlugin(
                  request.orgId,
                  pluginId,
                  install.revision,
                  {
                    restart: true,
                  }
                )
              : install;
          }
        );
      }
    );
  }

  private assertLocalPluginApprover(actor: { isPlatformAdmin: boolean }) {
    if (!actor.isPlatformAdmin) {
      throw new PluginHostError("forbidden");
    }
  }

  private async inspectLocalPlugin(
    draft: LocalPluginDraftRequest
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

    let manifest: unknown;
    let packageJson: z.infer<typeof localPackageSchema>;

    try {
      manifest = JSON.parse(
        Buffer.from(files.get(PLUGIN_MANIFEST_FILENAME) ?? []).toString()
      );
      packageJson = localPackageSchema.parse(
        JSON.parse(Buffer.from(files.get("package.json") ?? []).toString())
      );
    } catch {
      throw new PluginHostError("invalid_manifest");
    }

    const validated = validatePluginManifest(manifest);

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
      [
        [
          packageJson.dependencies,
          packageJson.optionalDependencies,
          packageJson.peerDependencies,
        ].some((dependencies) => Object.keys(dependencies ?? {}).length > 0),
        "package_dependencies",
      ],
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

    const version = `${validated.manifest.version.split("+")[0]}+dev.${digestLocalFiles(files).slice(0, 12)}`;
    validated.manifest.version = version;

    for (const name of ["package.json", PLUGIN_MANIFEST_FILENAME]) {
      const metadata = JSON.parse(Buffer.from(files.get(name)!).toString());
      files.set(name, Buffer.from(JSON.stringify({ ...metadata, version })));
    }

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
          lifecycleErrorMessage(error instanceof Error ? error : String(error))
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
          if (
            !(
              install &&
              ["enabled", "disabled", "retained"].includes(
                install.lifecycleState
              )
            )
          ) {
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

        const shouldEnable =
          !reinstall || install?.lifecycleState === "enabled";

        await withPluginMutation(() =>
          withKeyedLock(
            installLocks,
            `${pluginId}@${inspected.manifest.version}`,
            () =>
              withKeyedLock(stagingLocks, "staging", () =>
                this.publishInspectedPackage(inspected)
              )
          )
        );

        if (!install || install.lifecycleState === "retained") {
          install = await this.addOrgPlugin(
            orgId,
            pluginId,
            inspected.manifest.version
          );
        } else if (reinstall) {
          if (install.lifecycleState === "enabled") {
            install = await this.disableOrgPlugin(
              orgId,
              pluginId,
              install.revision
            );
          }

          if (install.selectedVersion !== inspected.manifest.version) {
            install = await this.updateOrgPlugin(
              orgId,
              pluginId,
              inspected.manifest.version,
              install.revision
            );
          }

          if (!shouldEnable) {
            return install;
          }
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

    for (const folder of ["actions", "migrations", "ui", "skills", "workers"]) {
      if (!(await pathExists(join(directory, folder)))) {
        continue;
      }

      for (const entry of await readdir(join(directory, folder), {
        recursive: true,
        withFileTypes: true,
      })) {
        if (!entry.isFile()) {
          continue;
        }

        const path = join(entry.parentPath, entry.name);
        files.set(
          relative(directory, path).split(sep).join("/"),
          await readFile(path)
        );
      }
    }

    const validated = validatePluginManifest(
      JSON.parse(Buffer.from(files.get(PLUGIN_MANIFEST_FILENAME)!).toString())
    );

    if (!validated.ok || validated.manifest.id !== pluginId) {
      throw new PluginHostError("invalid_manifest");
    }

    if (validated.manifest.id === "google-meet") {
      throw new PluginHostError("invalid_manifest");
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
      const version = `${validated.manifest.version.split("+")[0]}+dev.${digestLocalFiles(files).slice(0, 12)}`;
      validated.manifest.version = version;

      for (const file of ["package.json", PLUGIN_MANIFEST_FILENAME]) {
        const metadata = JSON.parse(Buffer.from(files.get(file)!).toString());
        files.set(file, Buffer.from(JSON.stringify({ ...metadata, version })));
      }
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

      return withKeyedLock(installLocks, `${id}@${version}`, async () =>
        withKeyedLock(stagingLocks, "staging", async () => {
          await cleanupAbandonedStaging(this.configDir);

          try {
            return await this.publishInspectedPackage(inspected);
          } finally {
            await cleanupAbandonedStaging(this.configDir);
          }
        })
      );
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

      const context = this.buildInvocationContext({
        actor: input.actor,
        install,
        invocationId: handle.invocationId,
        manifest,
        orgId: input.orgId,
        pluginId: input.pluginId,
        profileId: input.access === "tool" ? input.profileId : undefined,
        sessionId: input.access === "tool" ? input.sessionId : undefined,
      });

      context.actionKey = action.key;

      if (input.callerPluginId) {
        context.callerPluginId = input.callerPluginId;
      }

      if (input.access === "tool" && !context.profileId) {
        throw new PluginHostError("invalid_input");
      }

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
    const install = await this.db.getOrgPlugin(orgId, pluginId);

    if (
      !(
        install &&
        install.lifecycleState === "enabled" &&
        install.selectedVersion
      )
    ) {
      return null;
    }

    const release = await this.db.getPluginRelease(
      pluginId,
      install.selectedVersion
    );

    const skill = release?.manifest.skills.find(
      (item) => item.key === pluginKey
    );

    if (!skill) {
      return null;
    }

    const releaseDir = getPluginReleaseDir(
      pluginId,
      install.selectedVersion,
      this.configDir
    );

    try {
      return resolvePluginReleaseEntry(releaseDir, skill.directory);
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
    const install = await this.db.getOrgPlugin(orgId, pluginId);

    if (
      !(
        install &&
        install.lifecycleState === "enabled" &&
        install.selectedVersion
      )
    ) {
      return null;
    }

    const release = await this.db.getPluginRelease(
      pluginId,
      install.selectedVersion
    );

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
    await withAdmissionGate(gate, () => {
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
        return this.writeOrgPluginState({
          databaseGeneration: null,
          expectedRevision: 0,
          lifecycleState: "disabled",
          orgId,
          pluginId,
          selectedVersion: release.version,
        });
      }

      if (existing.lifecycleState === "retained") {
        await this.assertReinstallCompatible(
          orgId,
          pluginId,
          existing,
          release.manifest
        );

        return this.writeOrgPluginState({
          databaseGeneration: existing.databaseGeneration,
          expectedRevision: existing.revision,
          lastLifecycleError: null,
          lifecycleState: "disabled",
          orgId,
          pluginId,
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

      const operationId = randomUUID();

      const targetGeneration = await this.planDatabaseGeneration(
        orgId,
        pluginId,
        install,
        release.manifest
      );

      const pending = serializePending({
        kind: "enable",
        operationId,
        targetGeneration,
        targetVersion: install.selectedVersion,
      });

      const enabling = await this.writeOrgPluginState({
        databaseGeneration: install.databaseGeneration,
        expectedRevision,
        lastLifecycleError: null,
        lifecycleState: "enabling",
        orgId,
        pendingOperation: pending,
        pluginId,
        selectedVersion: install.selectedVersion,
      });

      let published = false;

      try {
        await this.preparePluginDatabase({
          install,
          manifest: release.manifest,
          orgId,
          pluginId,
          targetGeneration,
          version: install.selectedVersion,
        });
        await this.startPluginWorkers(orgId, pluginId, release.manifest, true);
        await pluginLifecycleTestHooks.afterMigrationBeforePublish?.();
        await this.publishInstallation({
          databaseGeneration: targetGeneration,
          expectedRevision: enabling.revision,
          lastLifecycleError: null,
          lifecycleState: "enabling",
          manifest: release.manifest,
          orgId,
          pendingOperation: pending,
          pluginId,
          selectedVersion: install.selectedVersion,
        });
        published = true;
        await pluginLifecycleTestHooks.afterPublishBeforeFinalize?.();

        const enabled = await this.writeOrgPluginState({
          databaseGeneration: targetGeneration,
          expectedRevision: enabling.revision + 1,
          lastLifecycleError: null,
          lifecycleState: "enabled",
          orgId,
          pendingOperation: null,
          pluginId,
          selectedVersion: install.selectedVersion,
        });

        this.openPluginAdmission(orgId, pluginId);

        return enabled;
      } catch (error) {
        if (error instanceof PluginHostError && error.code === "interrupted") {
          throw error;
        }

        if (!published) {
          await this.options.workerManager?.unregisterPluginWorkers(
            orgId,
            pluginId
          );
          await this.restoreUnpublishedInstall(
            install,
            enabling.revision,
            targetGeneration,
            error instanceof Error ? error : String(error)
          );
        }

        throw asMigrationFailure(
          error instanceof Error ? error : String(error)
        );
      }
    });
  }

  async disableOrgPlugin(
    orgId: string,
    pluginId: string,
    expectedRevision: number
  ): Promise<StoredOrgPluginRecord> {
    return this.withOrgPluginMutation(orgId, pluginId, async () => {
      const install = await this.requireOrgPlugin(orgId, pluginId);

      if (install.revision !== expectedRevision) {
        throw new PluginHostError("stale_revision");
      }

      // A disable that failed half way stays `disabling` with its error; a
      // retry runs the cleanup again from the start.
      const retry =
        install.lifecycleState === "disabling" &&
        parsePending(install.pendingOperation)?.kind === "disable";

      if (install.lifecycleState !== "enabled" && !retry) {
        throw new PluginHostError("invalid_state");
      }

      const pending = retry
        ? install.pendingOperation
        : serializePending({
            kind: "disable",
            operationId: randomUUID(),
            targetGeneration: install.databaseGeneration,
            targetVersion: install.selectedVersion,
          });

      const disabling = await this.writeOrgPluginState({
        databaseGeneration: install.databaseGeneration,
        expectedRevision,
        lastLifecycleError: null,
        lifecycleState: "disabling",
        orgId,
        pendingOperation: pending,
        pluginId,
        selectedVersion: install.selectedVersion,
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
        await this.writeOrgPluginState({
          databaseGeneration: install.databaseGeneration,
          expectedRevision: disabling.revision,
          lastLifecycleError: lifecycleErrorMessage(
            error instanceof Error ? error : String(error)
          ),
          lifecycleState: "disabling",
          orgId,
          pendingOperation: pending,
          pluginId,
          selectedVersion: install.selectedVersion,
        });

        throw error;
      }

      return this.writeOrgPluginState({
        databaseGeneration: install.databaseGeneration,
        expectedRevision: disabling.revision,
        lastLifecycleError: null,
        lifecycleState: "disabled",
        orgId,
        pendingOperation: null,
        pluginId,
        selectedVersion: install.selectedVersion,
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

      const targetGeneration = await this.planDatabaseGeneration(
        orgId,
        pluginId,
        install,
        target.manifest
      );

      const pending = serializePending({
        kind: "update",
        operationId: randomUUID(),
        targetGeneration,
        targetVersion,
      });

      const updating = await this.writeOrgPluginState({
        databaseGeneration: install.databaseGeneration,
        expectedRevision,
        lastLifecycleError: null,
        lifecycleState: "updating",
        orgId,
        pendingOperation: pending,
        pluginId,
        selectedVersion: install.selectedVersion,
      });

      let published = false;

      try {
        await this.closePluginAdmission(orgId, pluginId);
        await this.preparePluginDatabase({
          install,
          manifest: target.manifest,
          orgId,
          pluginId,
          targetGeneration,
          version: targetVersion,
        });
        await pluginLifecycleTestHooks.afterMigrationBeforePublish?.();
        await this.publishInstallation({
          databaseGeneration: targetGeneration,
          expectedRevision: updating.revision,
          lastLifecycleError: null,
          lifecycleState: "updating",
          manifest: target.manifest,
          orgId,
          pendingOperation: pending,
          pluginId,
          selectedVersion: targetVersion,
        });
        published = true;
        await pluginLifecycleTestHooks.afterPublishBeforeFinalize?.();

        return this.writeOrgPluginState({
          databaseGeneration: targetGeneration,
          expectedRevision: updating.revision + 1,
          lastLifecycleError: null,
          lifecycleState: "disabled",
          orgId,
          pendingOperation: null,
          pluginId,
          selectedVersion: targetVersion,
        });
      } catch (error) {
        if (error instanceof PluginHostError && error.code === "interrupted") {
          throw error;
        }

        if (!published) {
          await this.restoreUnpublishedInstall(
            install,
            updating.revision,
            targetGeneration,
            error instanceof Error ? error : String(error)
          );
        }

        throw asMigrationFailure(
          error instanceof Error ? error : String(error)
        );
      }
    });
  }

  async uninstallOrgPlugin(
    orgId: string,
    pluginId: string,
    expectedRevision: number
  ): Promise<StoredOrgPluginRecord> {
    return this.withOrgPluginMutation(orgId, pluginId, async () => {
      const install = await this.requireOrgPlugin(orgId, pluginId);

      if (install.revision !== expectedRevision) {
        throw new PluginHostError("stale_revision");
      }

      if (
        install.lifecycleState !== "disabled" &&
        install.lifecycleState !== "retained"
      ) {
        throw new PluginHostError("invalid_state");
      }

      await this.closePluginAdmission(orgId, pluginId);
      await this.syncProfileSkills?.(orgId);

      return this.writeOrgPluginState({
        databaseGeneration: install.databaseGeneration,
        expectedRevision,
        lastLifecycleError: null,
        lifecycleState: "retained",
        orgId,
        pendingOperation: null,
        pluginId,
        selectedVersion: install.selectedVersion,
      });
    });
  }

  async deleteRetainedPluginData(
    orgId: string,
    pluginId: string,
    expectedRevision: number
  ): Promise<void> {
    return this.withOrgPluginMutation(orgId, pluginId, async () => {
      const install = await this.requireOrgPlugin(orgId, pluginId);

      if (install.revision !== expectedRevision) {
        throw new PluginHostError("stale_revision");
      }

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

  async resolveEnabledUiAsset(
    orgId: string,
    pluginId: string,
    assetPath: string
  ): Promise<{ isDocument: boolean; path: string } | null> {
    const install = await this.db.getOrgPlugin(orgId, pluginId);

    if (
      !(
        install &&
        install.lifecycleState === "enabled" &&
        install.selectedVersion
      )
    ) {
      return null;
    }

    const release = await this.db.getPluginRelease(
      pluginId,
      install.selectedVersion
    );

    const ui = release?.manifest.ui;

    if (!ui) {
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

    const releaseDir = getPluginReleaseDir(
      pluginId,
      install.selectedVersion,
      this.configDir
    );

    try {
      const resolved = resolvePluginReleaseEntry(releaseDir, relativePath);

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
          lifecycleErrorMessage(error instanceof Error ? error : String(error))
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
          await this.writeOrgPluginState({
            databaseGeneration: install.databaseGeneration,
            expectedRevision: install.revision,
            lastLifecycleError: lifecycleErrorMessage(
              error instanceof Error ? error : String(error)
            ),
            lifecycleState: "disabled",
            orgId: install.orgId,
            pendingOperation: null,
            pluginId: install.pluginId,
            selectedVersion: install.selectedVersion,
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
          const message = lifecycleErrorMessage(
            error instanceof Error ? error : String(error)
          );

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
        await this.writeOrgPluginState({
          ...row,
          expectedRevision: row.revision,
          lastLifecycleError: message,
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

  private async admitInvocation(
    orgId: string,
    pluginId: string
  ): Promise<{
    handle: {
      abort: AbortController;
      invocationId: string;
      release: () => void;
    };
    install: NonNullable<Awaited<ReturnType<DatabaseAdapter["getOrgPlugin"]>>>;
    manifest: PluginManifest;
    releaseDir: string;
  }> {
    const gate = admissionGateFor(orgId, pluginId);

    return withAdmissionGate(gate, async () => {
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

      if (gate.active >= MAX_PLUGIN_INVOCATIONS) {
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

  private buildInvocationContext(input: {
    actor: PluginExecutionActor;
    install: NonNullable<Awaited<ReturnType<DatabaseAdapter["getOrgPlugin"]>>>;
    invocationId: string;
    manifest: PluginManifest;
    orgId: string;
    pluginId: string;
    profileId?: string;
    sessionId?: string;
  }): PluginExecutionContext {
    const dataDir = getOrgPluginDataDir(
      input.orgId,
      input.pluginId,
      this.configDir
    );

    const context: PluginExecutionContext = {
      actor: { id: input.actor.id, role: input.actor.role },
      apiVersion: PLUGIN_MANIFEST_API_VERSION,
      dataDir,
      invocationId: input.invocationId,
      orgId: input.orgId,
      pluginId: input.pluginId,
      pluginVersion: input.manifest.version,
    };

    const generation = input.install.databaseGeneration;

    if (generation) {
      context.databasePath = getOrgPluginDatabasePath(
        input.orgId,
        input.pluginId,
        generation,
        this.configDir
      );
    }

    if (input.profileId) {
      const toolContext = buildToolExecutionContext({
        orgId: input.orgId,
        profileId: input.profileId,
        sessionId: input.sessionId,
        workspaceRoot: join(
          this.configDir,
          "orgs",
          assertConfigPathSegment(input.orgId, "orgId"),
          "profiles",
          assertConfigPathSegment(input.profileId, "profileId")
        ),
      });

      context.profileId = input.profileId;

      if (input.sessionId) {
        context.sessionId = input.sessionId;
      }

      if (toolContext.workspaceRoot) {
        context.workspaceRoot = toolContext.workspaceRoot;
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

  private openPluginAdmission(orgId: string, pluginId: string): void {
    admissionGateFor(orgId, pluginId).closed = false;
  }

  private async requireOrgPlugin(
    orgId: string,
    pluginId: string
  ): Promise<StoredOrgPluginRecord> {
    const install = await this.db.getOrgPlugin(orgId, pluginId);

    if (!install) {
      throw new PluginHostError("not_found");
    }

    return install;
  }

  /** Drops a generation that never went live and puts the install back to disabled. */
  private async restoreUnpublishedInstall(
    install: StoredOrgPluginRecord,
    expectedRevision: number,
    targetGeneration: string | null,
    error: Error | string
  ): Promise<void> {
    await this.discardUnpublishedGeneration(
      install.orgId,
      install.pluginId,
      install.databaseGeneration,
      targetGeneration
    );
    await this.writeOrgPluginState({
      databaseGeneration: install.databaseGeneration,
      expectedRevision,
      lastLifecycleError: lifecycleErrorMessage(error),
      lifecycleState: "disabled",
      orgId: install.orgId,
      pendingOperation: null,
      pluginId: install.pluginId,
      selectedVersion: install.selectedVersion,
    }).catch(() => undefined);
  }

  /** A disabled install with a selected version, at the caller's revision. */
  private async requireDisabledOrgPlugin(
    orgId: string,
    pluginId: string,
    expectedRevision: number
  ): Promise<StoredOrgPluginRecord & { selectedVersion: string }> {
    const install = await this.requireOrgPlugin(orgId, pluginId);

    if (install.revision !== expectedRevision) {
      throw new PluginHostError("stale_revision");
    }

    if (install.lifecycleState !== "disabled" || !install.selectedVersion) {
      throw new PluginHostError("invalid_state");
    }

    return { ...install, selectedVersion: install.selectedVersion };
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

  private async writeOrgPluginState(input: {
    databaseGeneration: string | null;
    expectedRevision: number;
    lastLifecycleError?: string | null;
    lifecycleState: StoredOrgPluginRecord["lifecycleState"];
    orgId: string;
    pendingOperation?: string | null;
    pluginId: string;
    selectedVersion: string | null;
  }): Promise<StoredOrgPluginRecord> {
    const result = await this.db.compareAndSetOrgPluginState({
      databaseGeneration: input.databaseGeneration,
      expectedRevision: input.expectedRevision,
      lastLifecycleError: input.lastLifecycleError ?? null,
      lifecycleState: input.lifecycleState,
      now: new Date().toISOString(),
      orgId: input.orgId,
      pendingOperation: input.pendingOperation ?? null,
      pluginId: input.pluginId,
      selectedVersion: input.selectedVersion,
    });

    if (!result.ok) {
      throw new PluginHostError("stale_revision");
    }

    const saved = await this.db.getOrgPlugin(input.orgId, input.pluginId);

    if (!saved) {
      throw new PluginHostError("not_found");
    }

    return saved;
  }

  private async publishInstallation(input: {
    databaseGeneration: string | null;
    expectedRevision: number;
    lastLifecycleError: string | null;
    lifecycleState: StoredOrgPluginRecord["lifecycleState"];
    manifest: PluginManifest;
    orgId: string;
    pendingOperation: string | null;
    pluginId: string;
    selectedVersion: string;
  }): Promise<void> {
    const now = new Date().toISOString();

    const result = await this.db.publishOrgPluginRelease({
      contributions: materializeContributions(
        input.orgId,
        input.pluginId,
        input.manifest,
        now
      ),
      databaseGeneration: input.databaseGeneration,
      expectedRevision: input.expectedRevision,
      lastLifecycleError: input.lastLifecycleError,
      lifecycleState: input.lifecycleState,
      now,
      orgId: input.orgId,
      pendingOperation: input.pendingOperation,
      pluginId: input.pluginId,
      selectedVersion: input.selectedVersion,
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
    orgId: string,
    pluginId: string,
    install: StoredOrgPluginRecord,
    manifest: PluginManifest
  ): Promise<string | null> {
    const migrations = manifest.database?.migrations ?? [];

    if (migrations.length === 0) {
      return install.databaseGeneration;
    }

    if (!install.databaseGeneration) {
      return newDatabaseGeneration();
    }

    const selectedPath = getOrgPluginDatabasePath(
      orgId,
      pluginId,
      install.databaseGeneration,
      this.configDir
    );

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

  private async preparePluginDatabase(input: {
    install: StoredOrgPluginRecord;
    manifest: PluginManifest;
    orgId: string;
    pluginId: string;
    targetGeneration: string | null;
    version: string;
  }): Promise<void> {
    if (!input.targetGeneration) {
      return;
    }

    const targetPath = getOrgPluginDatabasePath(
      input.orgId,
      input.pluginId,
      input.targetGeneration,
      this.configDir
    );

    await ensureDir(dirname(targetPath));
    const sourceGeneration = input.install.databaseGeneration;

    if (
      sourceGeneration &&
      sourceGeneration !== input.targetGeneration &&
      (await pathExists(
        getOrgPluginDatabasePath(
          input.orgId,
          input.pluginId,
          sourceGeneration,
          this.configDir
        )
      ))
    ) {
      await vacuumPluginDatabaseInto(
        getOrgPluginDatabasePath(
          input.orgId,
          input.pluginId,
          sourceGeneration,
          this.configDir
        ),
        targetPath
      );
    }

    const migrations = await this.loadMigrationFiles(input.manifest);
    applyPluginMigrations(targetPath, migrations);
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

  private async discardUnpublishedGeneration(
    orgId: string,
    pluginId: string,
    selectedGeneration: string | null,
    targetGeneration: string | null
  ): Promise<void> {
    if (!targetGeneration || targetGeneration === selectedGeneration) {
      return;
    }

    await rm(
      getOrgPluginDatabasePath(
        orgId,
        pluginId,
        targetGeneration,
        this.configDir
      ),
      { force: true }
    );
  }

  private async assertReinstallCompatible(
    orgId: string,
    pluginId: string,
    install: StoredOrgPluginRecord,
    manifest: PluginManifest
  ): Promise<void> {
    if (!install.databaseGeneration) {
      return;
    }

    const databasePath = getOrgPluginDatabasePath(
      orgId,
      pluginId,
      install.databaseGeneration,
      this.configDir
    );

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

      const recovered = await this.writeOrgPluginState({
        databaseGeneration: install.databaseGeneration,
        expectedRevision: install.revision,
        lastLifecycleError: install.lastLifecycleError,
        lifecycleState: "disabled",
        orgId: install.orgId,
        pendingOperation: null,
        pluginId: install.pluginId,
        selectedVersion: install.selectedVersion,
      });

      if (
        pending?.targetGeneration &&
        !published &&
        pending.targetGeneration !== recovered.databaseGeneration
      ) {
        await this.discardUnpublishedGeneration(
          install.orgId,
          install.pluginId,
          recovered.databaseGeneration,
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

    await this.writeOrgPluginState({
      databaseGeneration: current.databaseGeneration,
      expectedRevision: current.revision,
      lastLifecycleError: missing,
      lifecycleState: "disabled",
      orgId: current.orgId,
      pendingOperation: null,
      pluginId: current.pluginId,
      selectedVersion: current.selectedVersion,
    }).catch(() => undefined);
  }

  private async describeMissingPluginBytes(
    install: StoredOrgPluginRecord
  ): Promise<string | null> {
    if (install.selectedVersion) {
      const releaseDir = getPluginReleaseDir(
        install.pluginId,
        install.selectedVersion,
        this.configDir
      );

      if (!(await pathExists(releaseDir))) {
        return "package_unavailable";
      }

      if (
        !(await pluginReleaseIntegrityMatches(
          install.pluginId,
          install.selectedVersion,
          this.configDir
        ))
      ) {
        return "package_unavailable";
      }
    }

    if (install.databaseGeneration) {
      const databasePath = getOrgPluginDatabasePath(
        install.orgId,
        install.pluginId,
        install.databaseGeneration,
        this.configDir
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

      return {
        createdAt: existing.createdAt,
        digest,
        manifest,
        pluginId: manifest.id,
        releaseDir,
        reused: true,
        version: manifest.version,
      };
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

      return {
        createdAt,
        digest,
        manifest,
        pluginId: manifest.id,
        releaseDir,
        reused: Boolean(existing?.digest === digest && !published),
        version: manifest.version,
      };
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

const localPackageSchema = z
  .object({
    dependencies: z.record(z.string(), z.string()).optional(),
    name: packageNameSchema,
    optionalDependencies: z.record(z.string(), z.string()).optional(),
    peerDependencies: z.record(z.string(), z.string()).optional(),
    version: z.string(),
  })
  .loose();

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
  let manifest: unknown;

  let packageJson: {
    name?: string;
    version?: string;
    dependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
  };

  try {
    manifest = JSON.parse(
      Buffer.from(files.get(PLUGIN_MANIFEST_FILENAME) ?? []).toString()
    );
    packageJson = JSON.parse(
      Buffer.from(files.get("package.json") ?? []).toString()
    );
  } catch {
    throw new PluginHostError("invalid_manifest");
  }

  const validated = validatePluginManifest(manifest);

  if (
    !validated.ok ||
    validated.manifest.version !== identity.data.version ||
    !packageJson ||
    packageJson.name !== identity.data.packageName ||
    packageJson.version !== identity.data.version ||
    [
      packageJson.dependencies,
      packageJson.optionalDependencies,
      packageJson.peerDependencies,
    ].some((deps) => Object.keys(deps ?? {}).length > 0)
  ) {
    throw new PluginHostError("invalid_manifest");
  }

  if (validated.manifest.id === "google-meet") {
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
        ].includes(entry.name)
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
    tail: Promise.resolve(),
  };

  admissionGates.set(key, created);

  return created;
}

async function withAdmissionGate<T>(
  gate: AdmissionGate,
  work: () => Promise<T> | T
): Promise<T> {
  let releaseLock = () => {};

  const current = new Promise<void>((resolveLock) => {
    releaseLock = resolveLock;
  });

  const previous = gate.tail;
  gate.tail = previous.then(() => current);
  await previous;

  try {
    return await work();
  } finally {
    releaseLock();
  }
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

function lifecycleErrorMessage(error: Error | string): string {
  return error instanceof Error ? error.message || String(error) : error;
}

function isTransientLifecycle(state: string): boolean {
  return state === "enabling" || state === "disabling" || state === "updating";
}

function asMigrationFailure(error: Error | string): PluginHostError {
  if (error instanceof PluginHostError) {
    return error;
  }

  return new PluginHostError("migration_failed", lifecycleErrorMessage(error));
}

function materializeContributions(
  orgId: string,
  pluginId: string,
  manifest: PluginManifest,
  now: string
): MaterializedPluginContributions {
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
    throw asMigrationFailure(error instanceof Error ? error : String(error));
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
