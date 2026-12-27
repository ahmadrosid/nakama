import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { unlink } from "node:fs/promises";
import { join } from "node:path";
import {
  apiKeyEnvVarForProvider,
  getComposioConfigPath,
  getUserConfigDir,
  getUserConfigPath,
  isWebSearchProvider,
  NakamaApiError,
  parseIni,
  parseIniWithSections,
  readEnvValue,
  readTextOrNull,
  type UserProviderName,
  WEB_SEARCH_PROVIDER_ENV_NAMES,
  withUserConfigSaveLock,
  writeParsedConfigIni,
} from "@nakama/core";
import { parseProviderName } from "@nakama/core/provider-resolution";
import type {
  DatabaseAdapter,
  StoredAutomationWebhookSecret,
  StoredManagedSecret,
} from "@nakama/db";
import { z } from "zod";

export type ManagedSecretSource = "environment" | "settings" | "missing";

/** The Kernel cloud browser key, saved in Settings or set as KERNEL_API_KEY. */
export const KERNEL_BROWSER_SECRET = "kernel-browser";

export const KERNEL_API_KEY_ENV = "KERNEL_API_KEY";

// Webhook secrets live in their own table; this scope binds each to its automation.
const WEBHOOK_SECRET_SCOPE = "automation-webhook";

type EncryptedSecret = Pick<
  StoredManagedSecret,
  "scope" | "name" | "encryptedValue"
>;

type EncryptedWebhookSecret = Pick<
  StoredAutomationWebhookSecret,
  "automationId" | "encryptedValue"
>;

export function providerSecretEnvNames(
  providerId: string,
  type: UserProviderName,
  baseUrl?: string | null
): string[] {
  const instanceName = `NAKAMA_PROVIDER_API_KEY_${providerId.replaceAll("-", "").toUpperCase()}`;
  const typeName = apiKeyEnvVarForProvider(type, baseUrl);

  return typeName ? [instanceName, typeName] : [instanceName];
}

export function toolSecretEnvName(orgId: string, toolId: string): string {
  const digest = createHash("sha256")
    .update(orgId)
    .update("\0")
    .update(toolId)
    .digest("hex")
    .toUpperCase();

  return `NAKAMA_TOOL_API_KEY_${digest}`;
}

export function decodeSecretsKey(encodedKey: string): Buffer {
  const key = Buffer.from(encodedKey, "base64");

  if (key.length !== 32 || key.toString("base64") !== encodedKey) {
    throw new Error("NAKAMA_SECRETS_KEY must be 32 random bytes in base64.");
  }

  return key;
}

export class ManagedSecrets {
  private readonly key: Buffer | null;

  constructor(
    private readonly db: DatabaseAdapter,
    encodedKey = process.env.NAKAMA_SECRETS_KEY
  ) {
    if (!encodedKey) {
      this.key = null;

      return;
    }

    this.key = decodeSecretsKey(encodedKey);
  }

  async checkIntegrity(): Promise<void> {
    for (const row of await this.db.listManagedSecrets()) {
      if (row.encryptedValue) {
        this.decrypt(row);
      }
    }

    for (const row of await this.db.listAutomationWebhookSecrets()) {
      this.decryptWebhookSecret(row);
    }
  }

  encryptWebhookSecret(automationId: string, value: string): string {
    return this.encrypt(WEBHOOK_SECRET_SCOPE, automationId, value);
  }

  decryptWebhookSecret(row: EncryptedWebhookSecret): string {
    return this.decrypt({
      encryptedValue: row.encryptedValue,
      name: row.automationId,
      scope: WEBHOOK_SECRET_SCOPE,
    });
  }

  async resolve(
    scope: string,
    name: string,
    envNames: string[] = [],
    env: Record<string, string | undefined> = process.env
  ): Promise<{
    source: ManagedSecretSource;
    value: string | null;
    version: number;
  }> {
    const override = envNames
      .map((key) => readEnvValue(env, key))
      .find(Boolean);

    const row = await this.db.getManagedSecret(scope, name);

    if (override) {
      if (row?.source !== "environment") {
        await this.db.putManagedSecret({
          encryptedValue: row?.encryptedValue ?? null,
          name,
          scope,
          source: "environment",
        });
      }

      return {
        source: "environment",
        value: override,
        version:
          row?.source === "environment" ? row.version : (row?.version ?? 0) + 1,
      };
    }

    if (row?.encryptedValue) {
      return {
        source: "settings",
        value: this.decrypt(row),
        version: row.version,
      };
    }

    return { source: "missing", value: null, version: row?.version ?? 0 };
  }

  async save(
    scope: string,
    name: string,
    value: string,
    envNames: string[] = [],
    maxLength = 8192
  ): Promise<void> {
    if (!value || /[\r\n\0]/.test(value) || value.length > maxLength) {
      throw new Error("Enter a valid secret.");
    }

    if (envNames.some((key) => readEnvValue(process.env, key))) {
      throw new Error("This secret is managed by the environment.");
    }

    await this.db.putManagedSecret({
      encryptedValue: this.encrypt(scope, name, value),
      name,
      scope,
      source: "settings",
    });
  }

  async migrate(
    scope: string,
    name: string,
    value: string,
    envNames: string[] = []
  ): Promise<void> {
    const current = await this.db.getManagedSecret(scope, name);

    if (current) {
      return;
    }

    const override = envNames
      .map((key) => readEnvValue(process.env, key))
      .find(Boolean);

    await this.db.putManagedSecret({
      encryptedValue: this.encrypt(scope, name, value),
      name,
      scope,
      source: override ? "environment" : "settings",
    });
    const stored = await this.db.getManagedSecret(scope, name);

    if (!stored?.encryptedValue || this.decrypt(stored) !== value) {
      throw new Error("Secret migration verification failed.");
    }
  }

  async useStored(
    scope: string,
    name: string,
    envNames: string[] = []
  ): Promise<void> {
    if (envNames.some((key) => readEnvValue(process.env, key))) {
      throw new NakamaApiError(
        "This secret is managed by the environment.",
        409
      );
    }

    const row = await this.db.getManagedSecret(scope, name);

    if (!row?.encryptedValue) {
      throw new NakamaApiError("No saved Settings secret is available.", 409);
    }

    this.decrypt(row);
    await this.db.putManagedSecret({
      encryptedValue: row.encryptedValue,
      name,
      scope,
      source: "settings",
    });
  }

  async status(
    scope: string,
    name: string,
    envNames: string[] = []
  ): Promise<{
    configured: boolean;
    envName: string | null;
    savedAvailable: boolean;
    source: ManagedSecretSource;
  }> {
    const resolved = await this.resolve(scope, name, envNames);
    const row = await this.db.getManagedSecret(scope, name);

    return {
      configured: Boolean(resolved.value),
      envName: envNames.find((key) => readEnvValue(process.env, key)) ?? null,
      savedAvailable: Boolean(row?.encryptedValue),
      source: resolved.source,
    };
  }

  async delete(scope: string, name: string): Promise<void> {
    await this.db.deleteManagedSecret(scope, name);
  }

  async fingerprint(): Promise<string> {
    const hash = createHash("sha256");
    const rows = await this.db.listManagedSecrets();

    for (const row of rows.sort((a, b) =>
      `${a.scope}:${a.name}`.localeCompare(`${b.scope}:${b.name}`)
    )) {
      hash.update(
        JSON.stringify([
          row.scope,
          row.name,
          row.source,
          row.version,
          row.encryptedValue,
        ])
      );
    }

    return hash.digest("hex");
  }

  async rotateKey(nextEncodedKey: string): Promise<void> {
    const next = new ManagedSecrets(this.db, nextEncodedKey);

    if (!next.key) {
      throw new Error("Set the new NAKAMA_SECRETS_KEY before rotation.");
    }

    const replacements: Array<
      Pick<StoredManagedSecret, "scope" | "name" | "encryptedValue">
    > = [];

    for (const row of await this.db.listManagedSecrets()) {
      if (!row.encryptedValue) {
        continue;
      }

      const plain = this.decrypt(row);
      const encryptedValue = next.encrypt(row.scope, row.name, plain);

      if (next.decrypt({ ...row, encryptedValue }) !== plain) {
        throw new Error("Secret key rotation verification failed.");
      }

      replacements.push({ encryptedValue, name: row.name, scope: row.scope });
    }

    const webhookReplacements: Array<
      EncryptedWebhookSecret & { previousEncryptedValue: string }
    > = [];

    for (const row of await this.db.listAutomationWebhookSecrets()) {
      const plain = this.decryptWebhookSecret(row);
      const encryptedValue = next.encryptWebhookSecret(row.automationId, plain);

      if (next.decryptWebhookSecret({ ...row, encryptedValue }) !== plain) {
        throw new Error("Secret key rotation verification failed.");
      }

      webhookReplacements.push({
        automationId: row.automationId,
        encryptedValue,
        previousEncryptedValue: row.encryptedValue,
      });
    }

    await this.db.replaceManagedSecrets(replacements, webhookReplacements);
  }

  async migrateLegacyFiles(rootDir = getUserConfigDir()): Promise<void> {
    await this.checkIntegrity();

    const configPath =
      rootDir === getUserConfigDir()
        ? getUserConfigPath()
        : join(rootDir, "config.ini");

    const raw = await readTextOrNull(configPath);

    if (raw !== null) {
      const parsed = parseIniWithSections(raw);
      let needsRewrite = false;

      for (const [section, values] of Object.entries(parsed.sections)) {
        needsRewrite ||=
          "api_key" in values ||
          "api_key_enc" in values ||
          (section === "email" && "password" in values);
        let apiKey = values.api_key?.trim();

        if (section.startsWith("tool-key.") && values.api_key_enc) {
          const [orgId] = z
            .tuple([z.string().min(1), z.string().min(1)])
            .parse(
              JSON.parse(
                Buffer.from(
                  section.slice("tool-key.".length),
                  "base64url"
                ).toString("utf8")
              )
            );

          const legacyKey = await readTextOrNull(
            join(rootDir, "tool-credentials.key")
          );

          if (!legacyKey) {
            throw new Error("The legacy tool credential key is missing.");
          }

          const encoded = Buffer.from(values.api_key_enc, "base64url");

          const decipher = createDecipheriv(
            "aes-256-gcm",
            Buffer.from(legacyKey.trim(), "base64url"),
            encoded.subarray(0, 12)
          );

          decipher.setAAD(Buffer.from(orgId, "utf8"));
          decipher.setAuthTag(encoded.subarray(12, 28));
          apiKey = Buffer.concat([
            decipher.update(encoded.subarray(28)),
            decipher.final(),
          ]).toString("utf8");
          delete values.api_key_enc;
        }

        if (apiKey) {
          if (section.startsWith("provider.")) {
            const providerId = section.slice("provider.".length);
            const providerType = parseProviderName(values.type);

            if (!(providerId && providerType)) {
              throw new Error(
                `Cannot migrate invalid provider section: ${section}`
              );
            }

            await this.migrate(
              "global",
              `provider:${providerId}`,
              apiKey,
              providerSecretEnvNames(providerId, providerType, values.base_url)
            );
          } else if (section === "web_search") {
            if (!isWebSearchProvider(values.provider)) {
              throw new Error("Cannot migrate an unknown web search provider.");
            }

            const envName = WEB_SEARCH_PROVIDER_ENV_NAMES[values.provider];

            await this.migrate(
              "global",
              `web-search:${values.provider}`,
              apiKey,
              [envName]
            );
          } else if (section.startsWith("tool-key.")) {
            const ids = z
              .tuple([z.string().min(1), z.string().min(1)])
              .safeParse(
                JSON.parse(
                  Buffer.from(
                    section.slice("tool-key.".length),
                    "base64url"
                  ).toString("utf8")
                )
              );

            if (!ids.success) {
              throw new Error(
                `Cannot migrate invalid tool key section: ${section}`
              );
            }

            await this.migrate(ids.data[0], `tool:${ids.data[1]}`, apiKey, [
              toolSecretEnvName(ids.data[0], ids.data[1]),
            ]);
          } else if (section === "agent_browser") {
            // The rewrite keeps `provider=kernel`; only the key moves.
            await this.migrate("global", KERNEL_BROWSER_SECRET, apiKey, [
              KERNEL_API_KEY_ENV,
            ]);
          } else {
            throw new Error(
              `Cannot migrate unknown API key section: ${section}`
            );
          }
        }

        if (section === "email" && values.password?.trim()) {
          await this.migrate("global", "email", values.password.trim(), [
            "NAKAMA_EMAIL_PASSWORD",
          ]);
        }

        delete values.api_key;

        if (section === "email") {
          delete values.password;
        }
      }

      if (needsRewrite) {
        const legacy = parseIniWithSections(raw).sections;

        // The secret store work above is slow, so a save can land after the
        // first read. Read again under the lock and remove only the values
        // that were moved.
        await withUserConfigSaveLock(async () => {
          const latestRaw = await readTextOrNull(configPath);

          if (latestRaw === null) {
            return;
          }

          const latest = parseIniWithSections(latestRaw);

          for (const [section, before] of Object.entries(legacy)) {
            const values = latest.sections[section];

            for (const key of Object.keys(before)) {
              if (
                values &&
                !(key in (parsed.sections[section] ?? {})) &&
                values[key] === before[key]
              ) {
                delete values[key];
              }
            }
          }

          await writeParsedConfigIni(
            latest.global,
            latest.sections,
            {},
            configPath
          );
        }, configPath);
      }
    }

    const composioPath =
      rootDir === getUserConfigDir()
        ? getComposioConfigPath()
        : join(rootDir, "composio", "config.ini");

    const composioRaw = await readTextOrNull(composioPath);

    if (composioRaw !== null) {
      const key = parseIni(composioRaw).api_key?.trim();

      if (key) {
        await this.migrate("global", "composio", key, ["COMPOSIO_API_KEY"]);
      }

      await unlink(composioPath);
    }
  }

  private encrypt(scope: string, name: string, value: string): string {
    if (!this.key) {
      throw new Error("Set NAKAMA_SECRETS_KEY before saving secrets.");
    }

    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, nonce);
    cipher.setAAD(Buffer.from(JSON.stringify([scope, name])));

    const encrypted = Buffer.concat([
      cipher.update(value, "utf8"),
      cipher.final(),
    ]);

    return [
      "v1",
      nonce.toString("base64url"),
      cipher.getAuthTag().toString("base64url"),
      encrypted.toString("base64url"),
    ].join(":");
  }

  private decrypt(row: EncryptedSecret): string {
    if (!this.key) {
      throw new Error("NAKAMA_SECRETS_KEY is required for saved secrets.");
    }

    const parts = row.encryptedValue?.split(":");

    if (parts?.length !== 4 || parts[0] !== "v1") {
      throw new Error("Saved secret format is invalid.");
    }

    try {
      const decipher = createDecipheriv(
        "aes-256-gcm",
        this.key,
        Buffer.from(parts[1]!, "base64url")
      );

      decipher.setAAD(Buffer.from(JSON.stringify([row.scope, row.name])));
      decipher.setAuthTag(Buffer.from(parts[2]!, "base64url"));

      return Buffer.concat([
        decipher.update(Buffer.from(parts[3]!, "base64url")),
        decipher.final(),
      ]).toString("utf8");
    } catch {
      throw new Error("Cannot decrypt saved secrets with NAKAMA_SECRETS_KEY.");
    }
  }
}
