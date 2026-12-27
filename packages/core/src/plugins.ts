import { isAbsolute, join, resolve, sep } from "node:path";
import { z } from "zod";
import { assertConfigPathSegment } from "./soul/resolve";
import { getUserConfigDir } from "./user-config";

export const PLUGIN_MANIFEST_API_VERSION = 1;

export const PLUGIN_TOOL_NAME_MAX_LENGTH = 64;

export const PLUGIN_MANIFEST_FILENAME = "nakama.plugin.json";

const PLUGIN_PACKAGES_DIR_NAME = "plugins";

const PLUGIN_STAGING_DIR_NAME = ".staging";

const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

const PLUGIN_ID = /^[a-z][a-z0-9-]*$/;

const CONTRIBUTION_KEY = /^[a-z][a-z0-9_-]*$/;

interface PluginJsonSchema {
  additionalProperties?: boolean | PluginJsonSchema;
  enum?: Array<boolean | null | number | string>;
  exclusiveMaximum?: number;
  exclusiveMinimum?: number;
  items?: PluginJsonSchema;
  maxItems?: number;
  maximum?: number;
  maxLength?: number;
  minItems?: number;
  minimum?: number;
  minLength?: number;
  properties?: Record<string, PluginJsonSchema>;
  required?: string[];
  type?: z.infer<typeof JsonSchemaType> | Array<z.infer<typeof JsonSchemaType>>;
}

const JsonSchemaType = z.enum([
  "array",
  "boolean",
  "integer",
  "null",
  "number",
  "object",
  "string",
]);

const JsonSchemaValue: z.ZodType<PluginJsonSchema> = z.lazy(() =>
  z
    .object({
      additionalProperties: z.union([z.boolean(), JsonSchemaValue]).optional(),
      enum: z
        .array(z.union([z.string(), z.number(), z.boolean(), z.null()]))
        .min(1)
        .optional(),
      exclusiveMaximum: z.number().finite().optional(),
      exclusiveMinimum: z.number().finite().optional(),
      items: JsonSchemaValue.optional(),
      maxItems: z.number().finite().optional(),
      maximum: z.number().finite().optional(),
      maxLength: z.number().finite().optional(),
      minItems: z.number().finite().optional(),
      minimum: z.number().finite().optional(),
      minLength: z.number().finite().optional(),
      properties: z.record(z.string(), JsonSchemaValue).optional(),
      required: z.array(z.string()).optional(),
      type: z
        .union([JsonSchemaType, z.array(JsonSchemaType).min(1)])
        .optional(),
    })
    .strict()
);

const JsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number().finite(),
    z.boolean(),
    z.null(),
    z.array(JsonValueSchema),
    z.record(z.string(), JsonValueSchema),
  ])
);

type JsonValue =
  | boolean
  | null
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export type PluginActionAccess = "admin" | "member";

export type PluginActionEffect = "read" | "write";

export type OrgPluginLifecycleState =
  | "disabled"
  | "disabling"
  | "enabled"
  | "enabling"
  | "retained"
  | "updating";

export type PluginManifestValidationCode =
  | "duplicate_key"
  | "invalid_identity"
  | "invalid_path"
  | "invalid_version"
  | "missing_field"
  | "undeclared_entrypoint"
  | "unsupported_api"
  | "unsupported_hooks"
  | "unsupported_schema";

export interface PluginSkillContribution {
  directory: string;
  key: string;
}

export interface PluginActionContribution {
  access: PluginActionAccess;
  description: string;
  effect: PluginActionEffect;
  entry: string;
  exposeAsTool?: boolean;
  inputSchema: unknown;
  key: string;
}

export interface PluginUiContribution {
  assetsDir: string;
  entryModule: string;
  pageLabel: string;
}

export interface PluginMigrationContribution {
  id: string;
  path: string;
}

export interface PluginWorkerContribution {
  /** Bundled Bun entry, run as a supervised process per organization. */
  entry: string;
  key: string;
  name: string;
  useHostLlm?: boolean;
}

export interface PluginManifest {
  actions: PluginActionContribution[];
  apiVersion: typeof PLUGIN_MANIFEST_API_VERSION;
  author: string;
  database?: { migrations: PluginMigrationContribution[] };
  description: string;
  /** HTTPS URL of the plugin's display icon. */
  icon?: string;
  id: string;
  license: string;
  minNakamaVersion: string;
  name: string;
  skills: PluginSkillContribution[];
  ui?: PluginUiContribution;
  version: string;
  workers?: PluginWorkerContribution[];
}

export type PluginValidationResult =
  | { ok: true; manifest: PluginManifest }
  | { code: PluginManifestValidationCode; ok: false };

export type PluginSchemaValidationResult =
  | { ok: true }
  | { code: "unsupported_schema"; ok: false };

export type PluginInstanceValidationResult =
  | { ok: true }
  | { code: "invalid_input"; ok: false };

export type PluginActorRole = "admin" | "member";

export interface PluginExecutionActor {
  id: string;
  role: PluginActorRole;
}

export interface PluginExecutionContext {
  actionKey?: string;
  actor: PluginExecutionActor;
  apiVersion: typeof PLUGIN_MANIFEST_API_VERSION;
  /** The plugin whose host call started this action. */
  callerPluginId?: string;
  databasePath?: string;
  dataDir: string;
  invocationId: string;
  orgId: string;
  pluginId: string;
  pluginVersion: string;
  profileId?: string;
  sessionId?: string;
  workspaceRoot?: string;
}

export function validatePluginManifest(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- Package manifests are untrusted inputs validated by JsonValueSchema.
  input: unknown
): PluginValidationResult {
  try {
    return { manifest: parseManifest(input), ok: true };
  } catch (error) {
    if (error instanceof InvalidManifestError) {
      return { code: error.code, ok: false };
    }

    throw error;
  }
}

class InvalidManifestError extends Error {
  constructor(readonly code: PluginManifestValidationCode) {
    super(code);
  }
}

function check(
  condition: boolean,
  code: PluginManifestValidationCode
): asserts condition {
  if (!condition) {
    throw new InvalidManifestError(code);
  }
}

function parseManifest<T>(input: T): PluginManifest {
  const parsed = z.record(z.string(), JsonValueSchema).safeParse(input);
  check(parsed.success, "invalid_identity");
  const value = parsed.data;
  check(value.apiVersion === PLUGIN_MANIFEST_API_VERSION, "unsupported_api");
  check(
    isNonEmptyString(value.id) &&
      PLUGIN_ID.test(value.id) &&
      isNonEmptyString(value.name) &&
      isNonEmptyString(value.description) &&
      isNonEmptyString(value.author) &&
      isNonEmptyString(value.license),
    "invalid_identity"
  );
  check(
    isNonEmptyString(value.version) &&
      SEMVER.test(value.version) &&
      isNonEmptyString(value.minNakamaVersion) &&
      SEMVER.test(value.minNakamaVersion),
    "invalid_version"
  );

  const icon = z.string().max(2048).optional().safeParse(value.icon);
  check(
    icon.success &&
      (icon.data === undefined ||
        (URL.canParse(icon.data) && new URL(icon.data).protocol === "https:")),
    "invalid_identity"
  );

  const workers = parseWorkers(value.workers);
  const skills = parseSkills(value.skills);
  const actions = parseActions(value.actions);
  const ui = parseUi(value.ui);
  const database = parseDatabase(value.database);
  check(value.hooks === undefined, "unsupported_hooks");

  return {
    actions,
    apiVersion: PLUGIN_MANIFEST_API_VERSION,
    author: value.author,
    description: value.description,
    id: value.id,
    license: value.license,
    minNakamaVersion: value.minNakamaVersion,
    name: value.name,
    skills,
    version: value.version,
    ...(workers.length > 0 && { workers }),
    ...(database && { database }),
    ...(icon.data !== undefined && { icon: icon.data }),
    ...(ui && { ui }),
  };
}

export function validatePluginJsonSchema(
  input: JsonValue
): PluginSchemaValidationResult {
  return JsonSchemaValue.safeParse(input).success
    ? { ok: true }
    : { code: "unsupported_schema", ok: false };
}

export function validatePluginJsonInstance(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- Package schemas are untrusted inputs validated by JsonSchemaValue.
  schemaInput: unknown,
  rawInput: JsonValue
): PluginInstanceValidationResult {
  const schema = JsonSchemaValue.safeParse(schemaInput);

  return schema.success && matchesSchema(schema.data, rawInput)
    ? { ok: true }
    : { code: "invalid_input", ok: false };
}

function isWithin(
  value: number,
  min = Number.NEGATIVE_INFINITY,
  max = Number.POSITIVE_INFINITY
): boolean {
  return value >= min && value <= max;
}

function matchesSchema(schema: PluginJsonSchema, input: JsonValue): boolean {
  if (
    !matchesSchemaType(schema.type, input) ||
    (schema.enum && !schema.enum.some((item) => Object.is(item, input)))
  ) {
    return false;
  }

  const text = z.string().safeParse(input);

  if (text.success) {
    return isWithin(text.data.length, schema.minLength, schema.maxLength);
  }

  const number = z.number().finite().safeParse(input);

  if (number.success) {
    return (
      isWithin(number.data, schema.minimum, schema.maximum) &&
      number.data > (schema.exclusiveMinimum ?? Number.NEGATIVE_INFINITY) &&
      number.data < (schema.exclusiveMaximum ?? Number.POSITIVE_INFINITY)
    );
  }

  const array = z.array(JsonValueSchema).safeParse(input);

  if (array.success) {
    const { items } = schema;

    return (
      isWithin(array.data.length, schema.minItems, schema.maxItems) &&
      (!items || array.data.every((item) => matchesSchema(items, item)))
    );
  }

  const object = z.record(z.string(), JsonValueSchema).safeParse(input);

  if (!(object.success && matchesObjectType(schema.type))) {
    return true;
  }

  const { additionalProperties = true, properties = {} } = schema;

  return (
    (schema.required ?? []).every((key) => Object.hasOwn(object.data, key)) &&
    Object.entries(properties).every(
      ([key, property]) =>
        !Object.hasOwn(object.data, key) ||
        matchesSchema(property, object.data[key])
    ) &&
    Object.entries(object.data).every(
      ([key, value]) =>
        Object.hasOwn(properties, key) ||
        additionalProperties === true ||
        (additionalProperties !== false &&
          matchesSchema(additionalProperties, value))
    )
  );
}

export function getPluginsRootDir(configDir = getUserConfigDir()): string {
  return join(assertAbsoluteConfigDir(configDir), PLUGIN_PACKAGES_DIR_NAME);
}

export function getPluginStagingRootDir(
  configDir = getUserConfigDir()
): string {
  return join(getPluginsRootDir(configDir), PLUGIN_STAGING_DIR_NAME);
}

export function getPluginReleaseDir(
  pluginId: string,
  version: string,
  configDir = getUserConfigDir()
): string {
  return join(
    getPluginsRootDir(configDir),
    assertConfigPathSegment(pluginId, "pluginId"),
    assertConfigPathSegment(version, "version")
  );
}

export function getOrgPluginDataDir(
  orgId: string,
  pluginId: string,
  configDir = getUserConfigDir()
): string {
  return join(
    assertAbsoluteConfigDir(configDir),
    "orgs",
    assertConfigPathSegment(orgId, "orgId"),
    PLUGIN_PACKAGES_DIR_NAME,
    assertConfigPathSegment(pluginId, "pluginId")
  );
}

export function getOrgPluginDatabasePath(
  orgId: string,
  pluginId: string,
  databaseGeneration: string,
  configDir = getUserConfigDir()
): string {
  return join(
    getOrgPluginDataDir(orgId, pluginId, configDir),
    "db",
    `${assertConfigPathSegment(databaseGeneration, "databaseGeneration")}.sqlite`
  );
}

export function resolvePluginReleaseEntry(
  releaseDir: string,
  entry: string
): string {
  if (!isAbsolute(releaseDir)) {
    throw new Error(
      "releaseDir must be an absolute path; relative paths resolve against process.cwd() and break plugin isolation."
    );
  }

  if (!isRelativePluginPath(entry)) {
    throw new Error("plugin entry must stay inside the release root.");
  }

  const root = resolve(releaseDir);
  const resolved = resolve(root, entry);

  if (resolved !== root && !resolved.startsWith(`${root}${sep}`)) {
    throw new Error("plugin entry must stay inside the release root.");
  }

  return resolved;
}

function assertAbsoluteConfigDir(configDir: string): string {
  if (!isAbsolute(configDir)) {
    throw new Error(
      "configDir must be an absolute path; relative paths resolve against process.cwd() and break plugin isolation."
    );
  }

  return configDir;
}

export function derivePluginToolName(
  pluginId: string,
  actionKey: string
): string | null {
  const pluginPart = sanitizeToolNamePart(pluginId);
  const actionPart = sanitizeToolNamePart(actionKey);

  if (!(pluginPart && actionPart)) {
    return null;
  }

  const name = `plugin_${pluginPart}__${actionPart}`;

  if (name.length > PLUGIN_TOOL_NAME_MAX_LENGTH) {
    return null;
  }

  return name;
}

/** Parses a list of contributions; each needs its own key. */
function parseEntries<Entry>(
  value: JsonValue | undefined,
  parse: (item: JsonValue) => Entry,
  keyOf: (entry: Entry) => string
): Entry[] {
  if (value === undefined) {
    return [];
  }

  check(Array.isArray(value), "missing_field");
  const keys = new Set<string>();

  return value.map((item) => {
    const entry = parse(item);
    check(!keys.has(keyOf(entry)), "duplicate_key");
    keys.add(keyOf(entry));

    return entry;
  });
}

function parseFlag(value: JsonValue | undefined): boolean | undefined {
  const flag = z.boolean().optional().safeParse(value);
  check(flag.success, "missing_field");

  return flag.data;
}

function isContributionKey(value: JsonValue): value is string {
  return isNonEmptyString(value) && CONTRIBUTION_KEY.test(value);
}

function parseSkills(value: JsonValue | undefined): PluginSkillContribution[] {
  return parseEntries(
    value,
    (item) => {
      check(isRecord(item), "missing_field");
      check(
        !("entrypoint" in item || "tool" in item || "tools" in item),
        "undeclared_entrypoint"
      );
      check(isContributionKey(item.key), "invalid_identity");
      check(isNonEmptyString(item.directory), "missing_field");
      check(isRelativePluginPath(item.directory), "invalid_path");

      return { directory: item.directory, key: item.key };
    },
    (skill) => skill.key
  );
}

function parseWorkers(
  value: JsonValue | undefined
): PluginWorkerContribution[] {
  check(!(Array.isArray(value) && value.length > 8), "missing_field");

  return parseEntries(
    value,
    (item) => {
      check(
        isRecord(item) &&
          isContributionKey(item.key) &&
          isNonEmptyString(item.name),
        "invalid_identity"
      );
      check(
        isNonEmptyString(item.entry) &&
          isRelativePluginPath(item.entry) &&
          /\.m?js$/.test(item.entry),
        "invalid_path"
      );
      const useHostLlm = parseFlag(item.useHostLlm);

      return {
        entry: item.entry,
        key: item.key,
        name: item.name,
        ...(useHostLlm !== undefined && { useHostLlm }),
      };
    },
    (worker) => worker.key
  );
}

function parseActions(
  value: JsonValue | undefined
): PluginActionContribution[] {
  return parseEntries(
    value,
    (item) => {
      check(isRecord(item), "missing_field");
      check(isContributionKey(item.key), "invalid_identity");
      check(
        isNonEmptyString(item.description) &&
          isNonEmptyString(item.entry) &&
          item.inputSchema !== undefined &&
          (item.access === "member" || item.access === "admin") &&
          (item.effect === "read" || item.effect === "write"),
        "missing_field"
      );
      check(isRelativePluginPath(item.entry), "invalid_path");
      check(
        validatePluginJsonSchema(item.inputSchema).ok,
        "unsupported_schema"
      );
      const exposeAsTool = parseFlag(item.exposeAsTool);

      return {
        access: item.access,
        description: item.description,
        effect: item.effect,
        entry: item.entry,
        inputSchema: item.inputSchema,
        key: item.key,
        ...(exposeAsTool !== undefined && { exposeAsTool }),
      };
    },
    (action) => action.key
  );
}

function parseUi(
  value: JsonValue | undefined
): PluginUiContribution | undefined {
  if (value === undefined) {
    return;
  }

  check(
    isRecord(value) &&
      isNonEmptyString(value.pageLabel) &&
      isNonEmptyString(value.entryModule) &&
      isNonEmptyString(value.assetsDir),
    "missing_field"
  );
  check(
    isRelativePluginPath(value.entryModule) &&
      isRelativePluginPath(value.assetsDir) &&
      /\.m?js$/.test(value.entryModule),
    "invalid_path"
  );

  return {
    assetsDir: value.assetsDir,
    entryModule: value.entryModule,
    pageLabel: value.pageLabel,
  };
}

function parseDatabase(
  value: JsonValue | undefined
): PluginManifest["database"] {
  if (value === undefined) {
    return;
  }

  check(isRecord(value) && Array.isArray(value.migrations), "missing_field");

  return {
    migrations: parseEntries(
      value.migrations,
      (item) => {
        check(
          isRecord(item) &&
            isNonEmptyString(item.id) &&
            isNonEmptyString(item.path),
          "missing_field"
        );
        check(isRelativePluginPath(item.path), "invalid_path");

        return { id: item.id, path: item.path };
      },
      (migration) => migration.id
    ),
  };
}

function isRecord(value: JsonValue): value is Record<string, JsonValue> {
  return z.record(z.string(), JsonValueSchema).safeParse(value).success;
}

function isNonEmptyString(value: JsonValue): value is string {
  const parsed = z.string().trim().min(1).safeParse(value);

  return parsed.success;
}

function schemaTypes(type: PluginJsonSchema["type"]): string[] | null {
  if (type === undefined) {
    return null;
  }

  return Array.isArray(type) ? type : [type];
}

function matchesSchemaType(
  type: PluginJsonSchema["type"],
  value: JsonValue
): boolean {
  const types = schemaTypes(type);

  if (!types) {
    return true;
  }

  return types.some((item) => matchesSingleType(item, value));
}

function matchesSingleType(type: string, value: JsonValue): boolean {
  switch (type) {
    case "array":
      return Array.isArray(value);
    case "boolean":
      return z.boolean().safeParse(value).success;
    case "integer":
      return z.number().int().safeParse(value).success;
    case "null":
      return value === null;
    case "number":
      return z.number().finite().safeParse(value).success;
    case "object":
      return isRecord(value);
    case "string":
      return z.string().safeParse(value).success;
    default:
      return false;
  }
}

function matchesObjectType(type: PluginJsonSchema["type"]): boolean {
  const types = schemaTypes(type);

  return types === null || types.includes("object");
}

function isRelativePluginPath(value: string): boolean {
  if (value.startsWith("/") || value.includes("\\") || value.includes(":")) {
    return false;
  }

  const parts = value.split("/");

  return (
    parts.length > 0 &&
    parts.every((part) => part !== "" && part !== "." && part !== "..")
  );
}

function sanitizeToolNamePart(value: string): string {
  return value
    .toLowerCase()
    .replace(/-/g, "_")
    .replace(/[^a-z0-9_]/g, "");
}
