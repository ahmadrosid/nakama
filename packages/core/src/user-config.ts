import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { z } from "zod";

import { NakamaApiError } from "./api-error";
import { createChatLock } from "./channel-chat-lock";
import {
  isValidBaseUrl,
  normalizeBaseUrl,
  parseCustomModelsJson,
  parseWireApi,
  serializeCustomModels,
  validateDisplayName,
} from "./compatible-provider-config";
import { readEnvValue } from "./config";
import {
  type ChatgptOAuthCredentials,
  CODING_AGENT_IDS,
  type CodingAgentId,
  type CodingAgentModel,
  type CustomModelEntry,
  type OpenRouterRoutingSettings,
  type ProviderChatOptions,
  type ThinkingEffort,
  type ThinkingSettings,
  type TranscriptionSettings,
  type VisionSettings,
  type XaiOAuthCredentials,
} from "./contract";
import { ensureDir, readTextOrNull, withLockFile, writeTextFile } from "./fs";
import {
  defaultOllamaBaseUrl,
  defaultOllamaLabel,
  ollamaRequiresApiKey,
  parseOllamaHostMode,
  resolveOllamaHostMode,
} from "./ollama-provider-config";
import {
  apiKeyEnvVarForProvider,
  parseProviderName,
  type UserProviderName,
} from "./provider-resolution";
import { THINKING_EFFORTS } from "./thinking-effort";

export type { UserProviderName } from "./provider-resolution";

export {
  apiKeyEnvVarForProvider,
  isDiscoveryModelProvider,
  resolveProvider,
} from "./provider-resolution";

/** The Nakama Cloud account this computer signed in with. */
export interface NakamaCloudAccount {
  /** The person's email, shown as "Signed in as …". */
  account: string;
  computerId: string;
  orgId: string;
  orgName: string;
}

export interface ProviderInstance {
  apiKey: string;
  baseUrl?: string;
  chatgptAccessToken?: string;
  chatgptAccountId?: string;
  chatgptRefreshToken?: string;
  chatgptTokenExpiresAt?: string;
  createdAt: string;
  customModels?: CustomModelEntry[];
  hostMode?: import("./contract").OllamaHostMode;
  id: string;
  label: string;
  nakamaCloud?: NakamaCloudAccount;
  openRouterRouting?: OpenRouterRoutingSettings;
  type: UserProviderName;
  wireApi?: import("./contract").WireApi;
  xaiAccessToken?: string;
  xaiRefreshToken?: string;
  xaiTokenExpiresAt?: string;
}

interface UserConfigGlobalValues extends Record<string, string | undefined> {}

interface ProviderSectionValues extends Record<string, string> {}

const OpenRouterRoutingSchema = z.record(z.string(), z.json().optional());

const XaiOAuthSchema = z.object({
  accessToken: z.string().trim().min(1),
  expiresAt: z.string().refine((value) => Number.isFinite(Date.parse(value))),
  refreshToken: z.string().trim().min(1),
});

export interface UserConfig {
  defaultProviderId: string | null;
  imageModel?: string | null;
  localAuthToken?: string;
  localAuthTokenHash?: string;
  providers: ProviderInstance[];
  thinkingEffort?: ThinkingEffort;
  thinkingEnabled?: boolean;
  timezone?: string;
  transcriptionModel?: string | null;
  visionModel?: string | null;
}

export const DEFAULT_TIMEZONE = "UTC";

export const DEFAULT_THINKING_ENABLED = true;

export const DEFAULT_THINKING_EFFORT: ThinkingEffort = "medium";

const PROVIDER_SECTION_PREFIX = "provider.";

const PROVIDER_TYPE_LABELS: Record<UserProviderName, string> = {
  anthropic: "Anthropic",
  api_route: "API Route",
  cerebras: "Cerebras",
  chatgpt: "ChatGPT (Plus/Pro)",
  cheaper_inference: "Cheaper Inference",
  cloudflare: "Cloudflare Worker AI",
  command_code: "Command Code",
  deepseek: "DeepSeek",
  doubao: "Doubao (Volcengine)",
  fireworks: "Fireworks",
  gemini: "Gemini",
  groq: "Groq",
  meta: "Meta Model API",
  minimax: "MiniMax",
  minimax_cn: "MiniMax (CN)",
  mistral: "Mistral",
  moonshot: "Moonshot Kimi",
  moonshot_cn: "Moonshot Kimi (CN)",
  nakama_cloud: "Nakama Cloud",
  netra: "Netra Runtime",
  ollama: "Ollama",
  openai: "OpenAI",
  openai_compatible: "Custom",
  opencode_go: "OpenCode Go",
  openrouter: "OpenRouter",
  perplexity: "Perplexity Sonar",
  qwen: "Qwen (DashScope)",
  qwen_cn: "Qwen (DashScope CN)",
  standardcompute: "Standard Compute",
  together: "Together AI",
  vercel_ai_gateway: "Vercel AI Gateway",
  xai: "xAI Grok",
  xai_oauth: "Grok (SuperGrok / Premium+)",
  xiaomi: "Xiaomi MiMo",
  zhipu: "GLM (Z.ai)",
  zhipu_cn: "GLM (CN)",
};

export function createProviderInstanceId(): string {
  return crypto.randomUUID();
}

export function defaultProviderLabel(
  type: UserProviderName,
  existing: ProviderInstance[],
  options?: { hostMode?: import("./contract").OllamaHostMode }
): string {
  if (type === "ollama" && options?.hostMode) {
    const base = defaultOllamaLabel(options.hostMode);

    const sameMode = existing.filter(
      (entry) =>
        entry.type === "ollama" &&
        resolveOllamaHostMode(entry) === options.hostMode
    );

    if (sameMode.length === 0) {
      return base;
    }

    return `${base} (${sameMode.length + 1})`;
  }

  const base = PROVIDER_TYPE_LABELS[type] ?? type.replace(/_/g, " ");
  const sameType = existing.filter((entry) => entry.type === type);

  if (sameType.length === 0) {
    return base;
  }

  return `${base} (${sameType.length + 1})`;
}

export function normalizeProviderInstanceLabel(
  type: UserProviderName,
  label: string | undefined,
  existing: ProviderInstance[],
  options?: { hostMode?: import("./contract").OllamaHostMode }
): string {
  const trimmed = label?.trim();

  if (trimmed && trimmed !== "undefined") {
    return trimmed;
  }

  return defaultProviderLabel(type, existing, options);
}

export function findProviderInstance(
  config: UserConfig | null | undefined,
  providerId: string
): ProviderInstance | null {
  return config?.providers.find((entry) => entry.id === providerId) ?? null;
}

export function getActiveProviderInstance(
  config: UserConfig | null | undefined
): ProviderInstance | null {
  if (!config?.defaultProviderId) {
    return null;
  }

  return findProviderInstance(config, config.defaultProviderId);
}

export function isProviderConfigured(
  config: UserConfig | null | undefined,
  env: Record<string, string | undefined> = process.env
): boolean {
  const active = getActiveProviderInstance(config);

  if (!active) {
    return false;
  }

  if (active.type === "chatgpt") {
    return isChatgptProviderConnected(active);
  }

  if (active.type === "nakama_cloud") {
    return Boolean(active.baseUrl?.trim() && active.nakamaCloud);
  }

  if (active.type === "openai_compatible") {
    return Boolean(active.baseUrl?.trim() && active.label.trim());
  }

  if (active.type === "ollama") {
    const hostMode = resolveOllamaHostMode(active);
    const baseUrl = active.baseUrl?.trim() || defaultOllamaBaseUrl(hostMode);

    if (!baseUrl) {
      return false;
    }

    if (ollamaRequiresApiKey(hostMode)) {
      if (active.apiKey.trim()) {
        return true;
      }

      const envVar = apiKeyEnvVarForProvider(active.type);

      return Boolean(envVar && readEnvValue(env, envVar));
    }

    return true;
  }

  if (active.apiKey.trim()) {
    return true;
  }

  const envVar = apiKeyEnvVarForProvider(active.type);

  return Boolean(envVar && readEnvValue(env, envVar));
}

export function isValidTimezone(timezone: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: timezone });

    return true;
  } catch {
    return false;
  }
}

export function validateTimezone(
  timezone: string | undefined,
  fallback = DEFAULT_TIMEZONE
): string {
  const value = timezone?.trim() || fallback;

  if (!isValidTimezone(value)) {
    throw new Error(`Invalid timezone: ${value}`);
  }

  return value;
}

// Org id reaches this as a path segment, so anything that could climb out of
// the config dir is rejected here rather than at each caller.
const ORG_ID_SEGMENT = /^[A-Za-z0-9][\w.-]{0,63}$/;

export function getOrgConfigDir(orgId: string): string {
  if (!ORG_ID_SEGMENT.test(orgId)) {
    throw new Error(`Invalid organization id: ${orgId}`);
  }

  return join(getUserConfigDir(), "orgs", orgId);
}

export function getUserConfigDir(): string {
  const override = process.env.NAKAMA_CONFIG_DIR?.trim();

  if (override) {
    if (!isAbsolute(override)) {
      throw new Error(
        "NAKAMA_CONFIG_DIR must be an absolute path; relative paths resolve against process.cwd() and break profile isolation."
      );
    }

    return override;
  }

  return join(homedir(), ".nakama");
}

export function getUserConfigPath(): string {
  return join(getUserConfigDir(), "config.ini");
}

export async function ensureUserConfigDir(): Promise<string> {
  const dir = getUserConfigDir();
  await ensureDir(dir);

  return dir;
}

/**
 * Stored credentials (custom tool keys, MCP server config) are AES-256-GCM
 * encrypted. The key lives in its own owner-only file, so a copy of
 * config.ini or the database alone does not reveal them.
 */
const CREDENTIAL_KEY_FILE = "tool-credentials.key";

const ErrorCodeSchema = z.object({ code: z.string().optional() });

function hasErrorCode(error: Error, code: string): boolean {
  return ErrorCodeSchema.safeParse(error).data?.code === code;
}

async function readCredentialEncryptionKey(): Promise<Buffer> {
  const keyPath = join(getUserConfigDir(), CREDENTIAL_KEY_FILE);

  try {
    return Buffer.from((await readFile(keyPath, "utf8")).trim(), "base64url");
  } catch (error) {
    if (!(error instanceof Error && hasErrorCode(error, "ENOENT"))) {
      throw error;
    }
  }

  await ensureUserConfigDir();
  const key = randomBytes(32);

  try {
    await writeFile(keyPath, key.toString("base64url"), {
      flag: "wx",
      mode: 0o600,
    });

    return key;
  } catch (error) {
    if (!(error instanceof Error && hasErrorCode(error, "EEXIST"))) {
      throw error;
    }

    return Buffer.from((await readFile(keyPath, "utf8")).trim(), "base64url");
  }
}

/**
 * `scope` is bound as AAD, so a ciphertext copied to another scope (another
 * org, another MCP server) does not decrypt there.
 */
export async function encryptCredential(
  scope: string,
  plaintext: string
): Promise<string> {
  const iv = randomBytes(12);

  const cipher = createCipheriv(
    "aes-256-gcm",
    await readCredentialEncryptionKey(),
    iv
  );

  cipher.setAAD(Buffer.from(scope, "utf8"));

  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);

  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString(
    "base64url"
  );
}

export async function decryptCredential(
  scope: string,
  value: string
): Promise<string> {
  const encoded = Buffer.from(value, "base64url");

  const decipher = createDecipheriv(
    "aes-256-gcm",
    await readCredentialEncryptionKey(),
    encoded.subarray(0, 12)
  );

  decipher.setAAD(Buffer.from(scope, "utf8"));
  decipher.setAuthTag(encoded.subarray(12, 28));

  return Buffer.concat([
    decipher.update(encoded.subarray(28)),
    decipher.final(),
  ]).toString("utf8");
}

export async function loadUserConfig(): Promise<UserConfig | null> {
  const raw = await readTextOrNull(getUserConfigPath());

  if (raw === null) {
    return null;
  }

  const parsed = parseIniWithSections(raw);
  const thinking = readThinkingSettings(parsed.global);
  const timezone = readTimezone(parsed.global);
  const providers = loadProvidersFromSections(parsed.sections);

  const config: UserConfig = {
    defaultProviderId: parsed.global.default_provider_id?.trim() || null,
    imageModel: readImageModel(parsed.global),
    providers,
    thinkingEffort: thinking.effort,
    thinkingEnabled: thinking.enabled,
    transcriptionModel: readTranscriptionModel(parsed.global),
    visionModel: readVisionModel(parsed.global),
  };

  if (timezone) {
    config.timezone = timezone;
  }

  if (parsed.global.local_auth_token_hash?.trim()) {
    config.localAuthTokenHash = parsed.global.local_auth_token_hash.trim();
  }

  if (parsed.global.local_auth_token?.trim()) {
    config.localAuthToken = parsed.global.local_auth_token.trim();
  }

  return config;
}

export async function loadUserTimezone(): Promise<string> {
  const raw = await readTextOrNull(getUserConfigPath());

  if (raw === null) {
    return DEFAULT_TIMEZONE;
  }

  return readTimezone(parseIniWithSections(raw).global) ?? DEFAULT_TIMEZONE;
}

function readVisionModel(global: Record<string, string>): string | null {
  const trimmed = global.vision_model?.trim();

  return trimmed ? trimmed : null;
}

function readTranscriptionModel(global: Record<string, string>): string | null {
  const trimmed = global.transcription_model?.trim();

  return trimmed ? trimmed : null;
}

function readImageModel(global: Record<string, string>): string | null {
  const trimmed = global.image_model?.trim();

  return trimmed ? trimmed : null;
}

export async function loadUserVisionSettings(): Promise<VisionSettings> {
  const raw = await readTextOrNull(getUserConfigPath());

  if (raw === null) {
    return { model: null };
  }

  return { model: readVisionModel(parseIniWithSections(raw).global) };
}

export async function loadUserTranscriptionSettings(): Promise<TranscriptionSettings> {
  const raw = await readTextOrNull(getUserConfigPath());

  if (raw === null) {
    return { model: null };
  }

  return { model: readTranscriptionModel(parseIniWithSections(raw).global) };
}

export async function loadUserThinkingSettings(): Promise<ThinkingSettings> {
  const raw = await readTextOrNull(getUserConfigPath());

  if (raw === null) {
    return {
      effort: DEFAULT_THINKING_EFFORT,
      enabled: DEFAULT_THINKING_ENABLED,
    };
  }

  return readThinkingSettings(parseIniWithSections(raw).global);
}

export async function saveUserThinkingSettings(
  settings: ThinkingSettings
): Promise<void> {
  const effort = validateThinkingEffort(settings.effort);
  const enabled = settings.enabled;

  await withUserConfigSaveLock(async () => {
    const existing = await loadUserConfig();

    if (existing) {
      await writeUserConfig({
        ...existing,
        thinkingEffort: effort,
        thinkingEnabled: enabled,
      });

      return;
    }

    const raw = await readTextOrNull(getUserConfigPath());

    const parsed =
      raw === null ? { global: {}, sections: {} } : parseIniWithSections(raw);

    const lines = buildConfigIniLines(parsed.global, parsed.sections, {
      thinking: enabled ? "on" : "off",
      thinking_effort: effort,
    });

    await writeTextFile(getUserConfigPath(), lines.join("\n"), {
      ensureDir: getUserConfigDir(),
    });
  });
}

export function buildThinkingProviderOptions(
  config: Pick<UserConfig, "thinkingEnabled" | "thinkingEffort"> | null
): ProviderChatOptions["thinking"] | undefined {
  const enabled = config?.thinkingEnabled ?? DEFAULT_THINKING_ENABLED;

  if (!enabled) {
    return;
  }

  return {
    effort: config?.thinkingEffort ?? DEFAULT_THINKING_EFFORT,
    enabled: true,
  };
}

export async function saveUserTimezone(
  // Undefined, not just empty: request bodies reach this unvalidated, so an
  // absent field has to name itself here rather than throw a TypeError.
  timezone: string | undefined
): Promise<string> {
  const trimmed = timezone?.trim() ?? "";

  if (!trimmed) {
    throw new NakamaApiError("Timezone is required.", 400);
  }

  if (!isValidTimezone(trimmed)) {
    throw new NakamaApiError(`Invalid timezone: ${trimmed}`, 400);
  }

  return withUserConfigSaveLock(async () => {
    const existing = await loadUserConfig();

    if (existing) {
      await writeUserConfig({ ...existing, timezone: trimmed });

      return trimmed;
    }

    const raw = await readTextOrNull(getUserConfigPath());

    const parsed =
      raw === null ? { global: {}, sections: {} } : parseIniWithSections(raw);

    const lines = buildConfigIniLines(parsed.global, parsed.sections, {
      timezone: trimmed,
    });

    await writeTextFile(getUserConfigPath(), lines.join("\n"), {
      ensureDir: getUserConfigDir(),
    });

    return trimmed;
  });
}

function readWebPublicUrl(values: Record<string, string>): string | undefined {
  const trimmed = values.web_public_url?.trim();

  return trimmed && isValidBaseUrl(trimmed)
    ? normalizeBaseUrl(trimmed)
    : undefined;
}

export function readUserWebPublicUrlSync(): string | null {
  try {
    const raw = readFileSync(getUserConfigPath(), "utf8");

    return readWebPublicUrl(parseIniWithSections(raw).global) ?? null;
  } catch {
    return null;
  }
}

export async function loadUserWebPublicUrl(): Promise<string | null> {
  const raw = await readTextOrNull(getUserConfigPath());

  if (raw === null) {
    return null;
  }

  return readWebPublicUrl(parseIniWithSections(raw).global) ?? null;
}

export async function saveUserWebPublicUrl(
  webPublicUrl: string
): Promise<string> {
  const trimmed = webPublicUrl.trim();

  if (!(trimmed && isValidBaseUrl(trimmed))) {
    throw new Error("Public web URL must be a valid http or https URL.");
  }

  const normalized = normalizeBaseUrl(trimmed);

  return withUserConfigSaveLock(async () => {
    const existing = await loadUserConfig();

    if (existing) {
      const raw = await readTextOrNull(getUserConfigPath());

      const parsed =
        raw === null ? { global: {}, sections: {} } : parseIniWithSections(raw);

      await writeParsedConfigIni(parsed.global, parsed.sections, {
        web_public_url: normalized,
      });

      return normalized;
    }

    const raw = await readTextOrNull(getUserConfigPath());

    const parsed =
      raw === null ? { global: {}, sections: {} } : parseIniWithSections(raw);

    const lines = buildConfigIniLines(parsed.global, parsed.sections, {
      web_public_url: normalized,
    });

    await writeTextFile(getUserConfigPath(), lines.join("\n"), {
      ensureDir: getUserConfigDir(),
    });

    return normalized;
  });
}

const CODING_AGENT_SECTION_PREFIX = "coding_agent.";

/** A coding agent added as an AI provider, as the config file keeps it. */
export interface CodingAgentProviderRecord {
  agent: CodingAgentId;
  createdAt: string;
  /** The models the picker shows, in picker order. The rest stay off until an admin turns them on. */
  enabledModelIds: string[];
  /** The effort each model starts with, by model id. */
  modelEfforts: Record<string, string>;
  models: CodingAgentModel[];
}

const codingAgentModelsSchema = z.array(
  z.object({
    efforts: z
      .array(z.object({ id: z.string().min(1), name: z.string().min(1) }))
      .default([]),
    id: z.string().min(1),
    name: z.string().min(1),
  })
);

const codingAgentEffortsSchema = z.record(z.string(), z.string().min(1));

/** High for each model that offers it; a model without it keeps the agent's own default. */
export function defaultCodingAgentModelEfforts(
  models: CodingAgentModel[]
): Record<string, string> {
  return Object.fromEntries(
    models.flatMap((model) =>
      model.efforts.some((effort) => effort.id === "high")
        ? [[model.id, "high"]]
        : []
    )
  );
}

/** Only efforts the model offers; the rest fall back to the defaults. */
export function sanitizeCodingAgentModelEfforts(
  models: CodingAgentModel[],
  efforts: Record<string, string>
): Record<string, string> {
  const defaults = defaultCodingAgentModelEfforts(models);

  return Object.fromEntries(
    models.flatMap((model) => {
      const effort = efforts[model.id] ?? defaults[model.id];

      return effort && model.efforts.some((entry) => entry.id === effort)
        ? [[model.id, effort]]
        : [];
    })
  );
}

const codingAgentEnabledSchema = z.array(z.string().min(1));

/**
 * The newest model of each family, by the version in its name: "Opus 5" over
 * "Opus 4.8". A model with no version, such as "Default", stays. The agent's
 * order is kept.
 */
export function latestCodingAgentModelIds(
  models: Array<{ id: string; name: string }>
): string[] {
  const newest = new Map<string, { id: string; version: number[] }>();
  const latest = new Set<string>();

  for (const model of models) {
    const version = model.name.match(/\d+(?:\.\d+)*/)?.[0];

    if (!version) {
      latest.add(model.id);

      continue;
    }

    const family = model.name.replace(version, "").trim().toLowerCase();
    const parts = version.split(".").map(Number);
    const current = newest.get(family);

    if (!current || compareVersionParts(parts, current.version) > 0) {
      newest.set(family, { id: model.id, version: parts });
    }
  }

  for (const entry of newest.values()) {
    latest.add(entry.id);
  }

  return models.flatMap((model) => (latest.has(model.id) ? [model.id] : []));
}

/** More than this many newest models, and only the agent's own model starts on. */
const MAX_DEFAULT_CODING_AGENT_MODELS = 6;

/**
 * The models a new coding agent starts with: the newest of each family. An
 * agent whose names do not group into families, such as OpenCode with one
 * name per provider and model, starts with only the model it picks itself.
 */
export function defaultCodingAgentModelIds(
  models: Array<{ id: string; name: string }>,
  currentModelId: string | null
): string[] {
  const latest = latestCodingAgentModelIds(models);

  if (latest.length <= MAX_DEFAULT_CODING_AGENT_MODELS) {
    return latest;
  }

  const current = models.find((model) => model.id === currentModelId);

  return [current?.id ?? models[0]?.id].filter(
    (id): id is string => id !== undefined
  );
}

function compareVersionParts(left: number[], right: number[]): number {
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);

    if (difference !== 0) {
      return difference;
    }
  }

  return 0;
}

/** The coding agents added as AI providers. A section that does not parse is skipped. */
export async function loadCodingAgentProviders(): Promise<
  CodingAgentProviderRecord[]
> {
  const raw = await readTextOrNull(getUserConfigPath());

  if (raw === null) {
    return [];
  }

  const records: CodingAgentProviderRecord[] = [];

  for (const [sectionName, values] of Object.entries(
    parseIniWithSections(raw).sections
  )) {
    if (!sectionName.startsWith(CODING_AGENT_SECTION_PREFIX)) {
      continue;
    }

    const agent = CODING_AGENT_IDS.find(
      (id) => id === sectionName.slice(CODING_AGENT_SECTION_PREFIX.length)
    );

    const models = parseJsonValue(values.models_json, codingAgentModelsSchema);

    if (!(agent && models)) {
      continue;
    }

    // Only ids the agent still lists. None left: the newest models again.
    const enabled = (
      parseJsonValue(values.enabled_json, codingAgentEnabledSchema) ?? []
    ).filter((id) => models.some((model) => model.id === id));

    records.push({
      agent,
      createdAt: values.created_at ?? "",
      enabledModelIds:
        enabled.length > 0 ? enabled : defaultCodingAgentModelIds(models, null),
      modelEfforts: sanitizeCodingAgentModelEfforts(
        models,
        parseJsonValue(values.efforts_json, codingAgentEffortsSchema) ?? {}
      ),
      models,
    });
  }

  return records;
}

/** Adds or replaces one coding agent provider; `null` removes it. */
export function saveCodingAgentProvider(
  agent: CodingAgentId,
  record: CodingAgentProviderRecord | null
): Promise<void> {
  return withUserConfigSaveLock(async () => {
    const raw = await readTextOrNull(getUserConfigPath());

    const parsed =
      raw === null ? { global: {}, sections: {} } : parseIniWithSections(raw);

    const sectionName = `${CODING_AGENT_SECTION_PREFIX}${agent}`;

    if (record) {
      parsed.sections[sectionName] = {
        created_at: record.createdAt,
        efforts_json: JSON.stringify(record.modelEfforts),
        enabled_json: JSON.stringify(record.enabledModelIds),
        models_json: JSON.stringify(record.models),
      };
    } else {
      delete parsed.sections[sectionName];
    }

    await writeParsedConfigIni(parsed.global, parsed.sections);
  });
}

/** Null for JSON that does not parse or does not match: the caller skips or replaces it. */
function parseJsonValue<T>(
  value: string | undefined,
  schema: z.ZodType<T>
): T | null {
  try {
    const parsed = schema.safeParse(JSON.parse(value ?? ""));

    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

// Each save reads the whole file and writes it back. Without this, a save
// that started from an older read erases a provider saved after that read.
const userConfigSaveLock = createChatLock();

/** A holder only reads and writes local files, so an older lock is from a crash. */
const CONFIG_LOCK_STALE_MS = 10_000;

const CONFIG_LOCK_WAIT_MS = 15_000;

export function saveUserConfig(config: UserConfig): Promise<void> {
  return withUserConfigSaveLock(() => writeUserConfig(config));
}

/**
 * Runs a save that reads the config file and writes it back. The read has to
 * be inside `fn` too, or the lock covers nothing. Saves in this process run
 * in order, and a lock file keeps out the CLI and other processes that write
 * the same file. Do only file work in `fn`: each other save waits for it. The
 * lock is not re-entrant: `fn` must not call a locked save.
 */
export function withUserConfigSaveLock<T>(
  fn: () => Promise<T>,
  configPath = getUserConfigPath()
): Promise<T> {
  return userConfigSaveLock.withLock(configPath, () =>
    withLockFile(
      `${configPath}.lock`,
      {
        busy: () =>
          new NakamaApiError("The config file is busy. Try again.", 503),
        staleMs: CONFIG_LOCK_STALE_MS,
        waitMs: CONFIG_LOCK_WAIT_MS,
      },
      fn
    )
  );
}

async function writeUserConfig(config: UserConfig): Promise<void> {
  const raw = await readTextOrNull(getUserConfigPath());

  const existingParsed =
    raw === null ? { global: {}, sections: {} } : parseIniWithSections(raw);

  const thinking = readThinkingSettings({
    thinking: config.thinkingEnabled === false ? "off" : "on",
    thinking_effort: config.thinkingEffort ?? DEFAULT_THINKING_EFFORT,
  });

  const global: UserConfigGlobalValues = {
    ...existingParsed.global,
    default_provider_id: config.defaultProviderId ?? "",
    image_model: config.imageModel ?? "",
    // The token rotation owns the hash, so a config built with no hash must
    // not remove it.
    local_auth_token_hash:
      config.localAuthTokenHash ?? existingParsed.global.local_auth_token_hash,
    thinking: thinking.enabled ? "on" : "off",
    thinking_effort: thinking.effort,
    timezone: config.timezone,
    transcription_model: config.transcriptionModel ?? "",
    vision_model: config.visionModel ?? "",
  };

  const sections: Record<string, Record<string, string>> = {};

  for (const [sectionName, values] of Object.entries(existingParsed.sections)) {
    if (!sectionName.startsWith(PROVIDER_SECTION_PREFIX)) {
      sections[sectionName] = { ...values };
    }
  }

  const providers = config.providers.map((provider, index) => ({
    ...provider,
    label: normalizeProviderInstanceLabel(
      provider.type,
      provider.label,
      config.providers.slice(0, index)
    ),
  }));

  for (const provider of providers) {
    const sectionName = `${PROVIDER_SECTION_PREFIX}${provider.id}`;
    // Keep a legacy file key until the server migration moves it into the
    // secret store; the CLI can save the config before the server starts.
    const legacyApiKey = existingParsed.sections[sectionName]?.api_key;
    sections[sectionName] = legacyApiKey
      ? { ...buildProviderSectionValues(provider), api_key: legacyApiKey }
      : buildProviderSectionValues(provider);
  }

  await writeParsedConfigIni(global, sections);
}

export async function writeParsedConfigIni(
  global: Record<string, string | undefined>,
  sections: Record<string, Record<string, string>>,
  patch: Record<string, string | undefined> = {},
  targetPath = getUserConfigPath()
): Promise<void> {
  const lines = buildConfigIniLines(global, sections, patch);
  await writeTextFile(targetPath, lines.join("\n"), {
    ensureDir: dirname(targetPath),
  });
}

interface ParsedIniFile {
  global: Record<string, string>;
  sections: Record<string, Record<string, string>>;
}

export function parseIniWithSections(raw: string): ParsedIniFile {
  const global: Record<string, string> = {};
  const sections: Record<string, Record<string, string>> = {};
  let currentSection: string | null = null;
  let skipSection = false;

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith(";")) {
      continue;
    }

    const sectionMatch = trimmed.match(/^\[([^\]]+)\]$/);

    if (sectionMatch) {
      const name = sectionMatch[1]!.trim();
      // These names resolve to Object.prototype members, so writing keys
      // under them would pollute every object in the process.
      skipSection =
        name === "__proto__" || name === "constructor" || name === "prototype";
      currentSection = skipSection ? null : name;

      if (currentSection) {
        sections[currentSection] ??= {};
      }

      continue;
    }

    const separator = trimmed.indexOf("=");

    if (skipSection || separator <= 0) {
      continue;
    }

    const key = trimmed.slice(0, separator).trim();
    const value = trimmed.slice(separator + 1).trim();

    if (currentSection) {
      sections[currentSection]![key] = value;
    } else {
      global[key] = value;
    }
  }

  return { global, sections };
}

export function validateOpenRouterRoutingSettings<Value>(
  value: Value
): OpenRouterRoutingSettings {
  const parsed = OpenRouterRoutingSchema.safeParse(value);

  if (!parsed.success) {
    throw new NakamaApiError("OpenRouter routing must be an object.", 400);
  }

  const settings: OpenRouterRoutingSettings = {};

  for (const [key, entry] of Object.entries(parsed.data)) {
    if (entry === undefined) {
      continue;
    }

    const booleanSetting = z.boolean().safeParse(entry);
    const collectionSetting = z.enum(["allow", "deny"]).safeParse(entry);

    if (
      (key === "zdr" || key === "requireParameters") &&
      booleanSetting.success
    ) {
      settings[key] = booleanSetting.data;
    } else if (key === "dataCollection" && collectionSetting.success) {
      settings.dataCollection = collectionSetting.data;
    } else {
      throw new NakamaApiError(
        `Invalid OpenRouter routing setting: ${key}`,
        400
      );
    }
  }

  return settings;
}

function loadProvidersFromSections(
  sections: Record<string, Record<string, string>>
): ProviderInstance[] {
  const providers: ProviderInstance[] = [];

  for (const [sectionName, values] of Object.entries(sections)) {
    if (!sectionName.startsWith(PROVIDER_SECTION_PREFIX)) {
      continue;
    }

    const id = sectionName.slice(PROVIDER_SECTION_PREFIX.length).trim();
    const type = parseProviderName(values.type);

    if (!(id && type)) {
      continue;
    }

    const label = normalizeProviderInstanceLabel(type, values.label, providers);
    const apiKey = "";

    const baseUrl = values.base_url?.trim()
      ? normalizeBaseUrl(values.base_url)
      : undefined;

    // Writer persists models_json for every type that has a shortlist/catalog
    // override; load any present JSON so restarts keep shortlists.
    const customModels = parseCustomModelsJson(values.models_json);

    const hostMode =
      type === "ollama"
        ? (parseOllamaHostMode(values.host_mode) ?? undefined)
        : undefined;

    const wireApi =
      type === "openai_compatible" ? parseWireApi(values.wire_api) : undefined;

    const createdAt = values.created_at?.trim() || new Date(0).toISOString();

    const provider: ProviderInstance = {
      apiKey,
      createdAt,
      id,
      label,
      type,
    };

    if (values.xai_access_token?.trim()) {
      provider.xaiAccessToken = values.xai_access_token.trim();
    }

    if (values.chatgpt_access_token?.trim()) {
      provider.chatgptAccessToken = values.chatgpt_access_token.trim();
    }

    if (values.xai_refresh_token?.trim()) {
      provider.xaiRefreshToken = values.xai_refresh_token.trim();
    }

    if (values.chatgpt_refresh_token?.trim()) {
      provider.chatgptRefreshToken = values.chatgpt_refresh_token.trim();
    }

    if (values.chatgpt_account_id?.trim()) {
      provider.chatgptAccountId = values.chatgpt_account_id.trim();
    }

    if (values.xai_token_expires_at?.trim()) {
      provider.xaiTokenExpiresAt = values.xai_token_expires_at.trim();
    }

    if (values.chatgpt_token_expires_at?.trim()) {
      provider.chatgptTokenExpiresAt = values.chatgpt_token_expires_at.trim();
    }

    if (type === "nakama_cloud" && values.nakama_computer_id?.trim()) {
      provider.nakamaCloud = {
        account: values.nakama_account?.trim() ?? "",
        computerId: values.nakama_computer_id.trim(),
        orgId: values.nakama_org_id?.trim() ?? "",
        orgName: values.nakama_org_name?.trim() ?? "",
      };
    }

    if (baseUrl) {
      provider.baseUrl = baseUrl;
    }

    if (hostMode) {
      provider.hostMode = hostMode;
    }

    if (wireApi) {
      provider.wireApi = wireApi;
    }

    if (customModels) {
      provider.customModels = customModels;
    }

    if (type === "openrouter" && values.openrouter_routing_json) {
      provider.openRouterRouting = validateOpenRouterRoutingSettings(
        JSON.parse(values.openrouter_routing_json)
      );
    }

    providers.push(provider);
  }

  return providers.sort((left, right) =>
    left.createdAt.localeCompare(right.createdAt)
  );
}

function buildProviderSectionValues(
  provider: ProviderInstance
): ProviderSectionValues {
  const values: ProviderSectionValues = {
    created_at: provider.createdAt,
    label: normalizeProviderInstanceLabel(provider.type, provider.label, []),
    type: provider.type,
  };

  if (provider.baseUrl?.trim()) {
    values.base_url = normalizeBaseUrl(provider.baseUrl);
  }

  if (provider.type === "ollama" && provider.hostMode) {
    values.host_mode = provider.hostMode;
  }

  if (provider.type === "openai_compatible" && provider.wireApi) {
    values.wire_api = provider.wireApi;
  }

  if (provider.customModels?.length) {
    values.models_json = serializeCustomModels(provider.customModels);
  }

  if (provider.type === "openrouter" && provider.openRouterRouting) {
    values.openrouter_routing_json = JSON.stringify(
      validateOpenRouterRoutingSettings(provider.openRouterRouting)
    );
  }

  if (provider.xaiAccessToken?.trim()) {
    values.xai_access_token = provider.xaiAccessToken.trim();
  }

  if (provider.chatgptAccessToken?.trim()) {
    values.chatgpt_access_token = provider.chatgptAccessToken.trim();
  }

  if (provider.xaiRefreshToken?.trim()) {
    values.xai_refresh_token = provider.xaiRefreshToken.trim();
  }

  if (provider.chatgptRefreshToken?.trim()) {
    values.chatgpt_refresh_token = provider.chatgptRefreshToken.trim();
  }

  if (provider.chatgptAccountId?.trim()) {
    values.chatgpt_account_id = provider.chatgptAccountId.trim();
  }

  if (provider.xaiTokenExpiresAt?.trim()) {
    values.xai_token_expires_at = provider.xaiTokenExpiresAt.trim();
  }

  if (provider.chatgptTokenExpiresAt?.trim()) {
    values.chatgpt_token_expires_at = provider.chatgptTokenExpiresAt.trim();
  }

  if (provider.nakamaCloud) {
    values.nakama_account = provider.nakamaCloud.account;
    values.nakama_computer_id = provider.nakamaCloud.computerId;
    values.nakama_org_id = provider.nakamaCloud.orgId;
    values.nakama_org_name = provider.nakamaCloud.orgName;
  }

  return values;
}

function buildConfigIniLines(
  global: Record<string, string | undefined>,
  sections: Record<string, Record<string, string>>,
  patch: Record<string, string | undefined> = {}
): string[] {
  const mergedGlobal = { ...global, ...patch };
  const lines = ["# Nakama user config"];

  if (mergedGlobal.default_provider_id !== undefined) {
    lines.push(
      `default_provider_id=${mergedGlobal.default_provider_id.trim()}`
    );
  }

  if (mergedGlobal.image_model?.trim()) {
    lines.push(`image_model=${mergedGlobal.image_model.trim()}`);
  }

  if (mergedGlobal.transcription_model?.trim()) {
    lines.push(
      `transcription_model=${mergedGlobal.transcription_model.trim()}`
    );
  }

  if (mergedGlobal.vision_model?.trim()) {
    lines.push(`vision_model=${mergedGlobal.vision_model.trim()}`);
  }

  if (mergedGlobal.timezone?.trim()) {
    lines.push(`timezone=${mergedGlobal.timezone.trim()}`);
  }

  if (mergedGlobal.web_public_url?.trim()) {
    lines.push(`web_public_url=${mergedGlobal.web_public_url.trim()}`);
  }

  const thinkingEnabled =
    mergedGlobal.thinking === undefined
      ? DEFAULT_THINKING_ENABLED
      : mergedGlobal.thinking.trim().toLowerCase() !== "off";

  lines.push(`thinking=${thinkingEnabled ? "on" : "off"}`);

  const effort = validateThinkingEffort(mergedGlobal.thinking_effort?.trim());

  lines.push(`thinking_effort=${effort}`);

  if (mergedGlobal.local_auth_token_hash?.trim()) {
    lines.push(
      `local_auth_token_hash=${mergedGlobal.local_auth_token_hash.trim()}`
    );
  }

  lines.push("");

  for (const [sectionName, values] of Object.entries(sections)) {
    lines.push(`[${oneIniLine(sectionName)}]`);

    for (const [key, value] of Object.entries(values)) {
      lines.push(`${oneIniLine(key)}=${oneIniLine(value)}`);
    }

    lines.push("");
  }

  return lines;
}

/**
 * Section values can come from outside, such as an org name from Nakama
 * Cloud. A line break in one would start a new key or section in the file.
 */
function oneIniLine(value: string): string {
  return value.replace(/[\r\n]+/g, " ");
}

function readThinkingSettings(
  values: Record<string, string>
): ThinkingSettings {
  const raw = values.thinking?.trim().toLowerCase();

  return {
    effort: validateThinkingEffort(values.thinking_effort?.trim()),
    enabled: raw === undefined ? DEFAULT_THINKING_ENABLED : raw !== "off",
  };
}

function validateThinkingEffort(value: string | undefined): ThinkingEffort {
  return z.enum(THINKING_EFFORTS).catch(DEFAULT_THINKING_EFFORT).parse(value);
}

function readTimezone(values: Record<string, string>): string | undefined {
  const timezone = values.timezone?.trim();

  return timezone && isValidTimezone(timezone) ? timezone : undefined;
}

export function validateProviderInstanceLabel(
  label: string,
  type: UserProviderName
): string {
  const trimmed = label.trim();

  if (!trimmed) {
    if (type === "openai_compatible") {
      throw new Error("Provider name is required.");
    }

    throw new Error("Provider label is required.");
  }

  if (type === "openai_compatible") {
    return validateDisplayName(trimmed);
  }

  return trimmed;
}

interface ApiKeyFormatRule {
  minLength: number;
  prefix?: string;
}

// Self-hosted/opaque-format providers (ollama, openai_compatible, cloudflare,
// fireworks, opencode_go) are intentionally excluded: their key formats are
// either undocumented or vary by deployment, so a prefix/length check would
// just produce false rejections.
const API_KEY_FORMAT_RULES: Partial<
  Record<UserProviderName, ApiKeyFormatRule>
> = {
  anthropic: { minLength: 30, prefix: "sk-ant-" },
  cerebras: { minLength: 20, prefix: "csk-" },
  deepseek: { minLength: 30, prefix: "sk-" },
  openai: { minLength: 40, prefix: "sk-" },
  openrouter: { minLength: 20, prefix: "sk-or-" },
};

export function validateProviderApiKeyFormat(
  apiKey: string,
  type: UserProviderName
): string {
  const trimmed = apiKey.trim();
  const rule = API_KEY_FORMAT_RULES[type];

  if (!(trimmed && rule)) {
    return trimmed;
  }

  const hasWrongPrefix =
    rule.prefix !== undefined && !trimmed.startsWith(rule.prefix);

  const tooShort = trimmed.length < rule.minLength;

  if (hasWrongPrefix || tooShort) {
    const label = PROVIDER_TYPE_LABELS[type] ?? type;

    const reason = hasWrongPrefix
      ? ` (expected it to start with "${rule.prefix}")`
      : ` (expected at least ${rule.minLength} characters)`;

    throw new NakamaApiError(
      `That doesn't look like a valid ${label} API key${reason}.`,
      400
    );
  }

  return trimmed;
}

export function isChatgptProviderConnected(
  instance: ProviderInstance
): boolean {
  return (
    instance.type === "chatgpt" &&
    Boolean(instance.chatgptRefreshToken?.trim()) &&
    Boolean(instance.chatgptAccountId?.trim())
  );
}

export function readChatgptOAuthFromInstance(
  instance: ProviderInstance
): ChatgptOAuthCredentials | null {
  const refreshToken = instance.chatgptRefreshToken?.trim();
  const accessToken = instance.chatgptAccessToken?.trim();
  const accountId = instance.chatgptAccountId?.trim();
  const expiresAt = instance.chatgptTokenExpiresAt?.trim();

  if (!(refreshToken && accessToken && accountId && expiresAt)) {
    return null;
  }

  return {
    accessToken,
    accountId,
    expiresAt,
    refreshToken,
  };
}

export function applyChatgptOAuthToInstance(
  instance: ProviderInstance,
  oauth: ChatgptOAuthCredentials
): ProviderInstance {
  return {
    ...instance,
    apiKey: "",
    chatgptAccessToken: oauth.accessToken.trim(),
    chatgptAccountId: oauth.accountId.trim(),
    chatgptRefreshToken: oauth.refreshToken.trim(),
    chatgptTokenExpiresAt: oauth.expiresAt.trim(),
  };
}

export function chatgptOAuthNeedsRefresh(
  oauth: ChatgptOAuthCredentials,
  now = Date.now()
): boolean {
  const expiresAt = Date.parse(oauth.expiresAt);

  if (!Number.isFinite(expiresAt)) {
    return true;
  }

  return expiresAt - now <= 5 * 60 * 1000;
}

export function readXaiOAuthFromInstance(
  instance: ProviderInstance | null | undefined
): XaiOAuthCredentials | null {
  if (instance?.type !== "xai_oauth") {
    return null;
  }

  const accessToken = instance.xaiAccessToken?.trim();
  const refreshToken = instance.xaiRefreshToken?.trim();
  const expiresAt = instance.xaiTokenExpiresAt?.trim();

  return accessToken && refreshToken && expiresAt
    ? { accessToken, expiresAt, refreshToken }
    : null;
}

export function applyXaiOAuthToInstance(
  instance: ProviderInstance,
  oauth: XaiOAuthCredentials
): ProviderInstance {
  const credentials = XaiOAuthSchema.safeParse(oauth);

  if (
    !(
      credentials.success &&
      Number.isFinite(Date.parse(credentials.data.expiresAt))
    )
  ) {
    throw new Error("Invalid Grok OAuth credentials. Sign in again.");
  }

  return {
    ...instance,
    apiKey: "",
    xaiAccessToken: credentials.data.accessToken,
    xaiRefreshToken: credentials.data.refreshToken,
    xaiTokenExpiresAt: credentials.data.expiresAt,
  };
}
