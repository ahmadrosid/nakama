import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NakamaApiError } from "./api-error";
import { pathExists } from "./fs";
import { resolveWebPublicUrl, resolveWebPublicUrlConfig } from "./runtime";
import {
  applyChatgptOAuthToInstance,
  applyXaiOAuthToInstance,
  chatgptOAuthNeedsRefresh,
  createProviderInstanceId,
  ensureUserConfigDir,
  getUserConfigPath,
  isChatgptProviderConnected,
  isProviderConfigured,
  loadUserConfig,
  loadUserWebPublicUrl,
  parseIniWithSections,
  readChatgptOAuthFromInstance,
  readXaiOAuthFromInstance,
  saveUserConfig,
  saveUserThinkingSettings,
  saveUserTimezone,
  saveUserWebPublicUrl,
  validateProviderApiKeyFormat,
  withUserConfigSaveLock,
} from "./user-config";

describe("resolveWebPublicUrlConfig", () => {
  let configDir: string;
  let previousConfigDir: string | undefined;

  beforeEach(async () => {
    previousConfigDir = process.env.NAKAMA_CONFIG_DIR;
    configDir = await mkdtemp(join(tmpdir(), "nakama-public-url-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;
  });

  afterEach(async () => {
    if (previousConfigDir === undefined) {
      delete process.env.NAKAMA_CONFIG_DIR;
    } else {
      process.env.NAKAMA_CONFIG_DIR = previousConfigDir;
    }

    await rm(configDir, { force: true, recursive: true });
  });

  test("reports the winning environment variable and preserves the existing URL", async () => {
    await saveUserWebPublicUrl("https://saved.example.com/base");

    const cases = [
      {
        env: {
          NAKAMA_PUBLIC_URL: "https://alias.example.com",
          NAKAMA_WEB_PUBLIC_URL: " https://web.example.com/base/// ",
        },
        source: "NAKAMA_WEB_PUBLIC_URL",
        url: "https://web.example.com/base",
      },
      {
        env: { NAKAMA_PUBLIC_URL: "https://alias.example.com/" },
        source: "NAKAMA_PUBLIC_URL",
        url: "https://alias.example.com",
      },
      {
        env: {
          NAKAMA_PUBLIC_URL: "https://alias.example.com",
          NAKAMA_WEB_PUBLIC_URL: "  ",
        },
        source: "NAKAMA_PUBLIC_URL",
        url: "https://alias.example.com",
      },
      { env: {}, source: "config.ini", url: "https://saved.example.com/base" },
      {
        env: { NAKAMA_WEB_PUBLIC_URL: "http://localhost:4310" },
        source: "NAKAMA_WEB_PUBLIC_URL",
        url: "http://localhost:4310",
      },
      {
        env: { NAKAMA_WEB_PUBLIC_URL: "invalid" },
        source: "NAKAMA_WEB_PUBLIC_URL",
        url: "invalid",
      },
    ] as const;

    for (const { env, source, url } of cases) {
      expect(resolveWebPublicUrlConfig(env)).toEqual({ source, url });
      expect(resolveWebPublicUrl(env)).toBe(url);
    }
  });

  test("reports no configured URL when the file is missing or invalid", async () => {
    expect(resolveWebPublicUrlConfig({})).toEqual({
      source: "none",
      url: undefined,
    });
    await writeFile(getUserConfigPath(), "web_public_url=invalid\n");
    expect(resolveWebPublicUrlConfig({})).toEqual({
      source: "none",
      url: undefined,
    });
  });

  test("keeps desktop selection consistent with the existing resolver", async () => {
    await saveUserWebPublicUrl("https://saved.example.com");
    const env = { NAKAMA_DESKTOP: "1" };
    expect(resolveWebPublicUrlConfig(env)).toEqual({
      source: "none",
      url: undefined,
    });
    expect(resolveWebPublicUrl(env)).toBeUndefined();
    expect(
      resolveWebPublicUrlConfig({
        ...env,
        NAKAMA_WEB_PUBLIC_URL: "https://explicit.example.com",
      })
    ).toEqual({
      source: "NAKAMA_WEB_PUBLIC_URL",
      url: "https://explicit.example.com",
    });
    await saveUserWebPublicUrl("http://127.0.0.1:4310");
    expect(resolveWebPublicUrlConfig(env)).toEqual({
      source: "config.ini",
      url: "http://127.0.0.1:4310",
    });
  });
});

describe("saveUserTimezone", () => {
  // readJson casts the body without validating it, so timezone can arrive
  // undefined however the contract types it.
  test("names the missing field and answers 400, not a TypeError at 500", async () => {
    const cases = [
      [undefined, "Timezone is required."],
      ["  ", "Timezone is required."],
      ["Not/AZone", "Invalid timezone: Not/AZone"],
    ] as const;

    for (const [value, message] of cases) {
      try {
        await saveUserTimezone(value);
        throw new Error("expected a rejection");
      } catch (error) {
        if (!(error instanceof NakamaApiError)) {
          throw error;
        }

        expect(error.message).toBe(message);
        expect(error.status).toBe(400);
      }
    }
  });
});

describe("validateProviderApiKeyFormat", () => {
  test("rejects a key that is far too short for its provider", () => {
    expect(() =>
      validateProviderApiKeyFormat("sk-junk-qa-123", "openai")
    ).toThrow(/valid OpenAI API key/i);
  });

  test("rejects a key with a mismatched prefix", () => {
    expect(() =>
      validateProviderApiKeyFormat(`AIza${"a".repeat(40)}`, "openai")
    ).toThrow(/valid OpenAI API key/i);
  });

  test("accepts a well-formed key", () => {
    const key = `sk-${"a".repeat(48)}`;
    expect(validateProviderApiKeyFormat(key, "openai")).toBe(key);
  });

  test("skips format checks for providers without a documented key format", () => {
    expect(validateProviderApiKeyFormat("short", "fireworks")).toBe("short");
    expect(validateProviderApiKeyFormat("short", "ollama")).toBe("short");
  });

  test("returns an empty string unchanged instead of throwing", () => {
    expect(validateProviderApiKeyFormat("", "openai")).toBe("");
  });
});

describe("ensureUserConfigDir", () => {
  let configDir = "";

  afterEach(async () => {
    if (configDir) {
      await rm(configDir, { force: true, recursive: true });
      configDir = "";
    }

    delete process.env.NAKAMA_CONFIG_DIR;
  });

  test("creates the config directory when missing", async () => {
    configDir = join(tmpdir(), `nakama-config-${Date.now()}`);
    process.env.NAKAMA_CONFIG_DIR = configDir;

    expect(await pathExists(configDir)).toBe(false);
    await expect(ensureUserConfigDir()).resolves.toBe(configDir);
    expect(await pathExists(configDir)).toBe(true);
  });
});

describe("user config multi-provider", () => {
  let configDir = "";

  test("round-trips Grok OAuth tokens without using the API key field", async () => {
    configDir = await mkdtemp(join(tmpdir(), "nakama-xai-oauth-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;

    const oauth = {
      accessToken: "access",
      expiresAt: "2027-01-01T00:00:00.000Z",
      refreshToken: "refresh",
    };

    const instance = applyXaiOAuthToInstance(
      {
        apiKey: "",
        createdAt: new Date().toISOString(),
        id: "grok",
        label: "Grok",
        type: "xai_oauth",
      },
      oauth
    );

    await saveUserConfig({
      defaultProviderId: instance.id,
      providers: [instance],
    });
    const loaded = await loadUserConfig();
    expect(readXaiOAuthFromInstance(loaded!.providers[0]!)).toEqual(oauth);
    expect(loaded!.providers[0]!.apiKey).toBe("");
  });

  afterEach(async () => {
    if (configDir) {
      await rm(configDir, { force: true, recursive: true });
      configDir = "";
    }

    delete process.env.NAKAMA_CONFIG_DIR;
  });

  test("keeps a provider that is saved during a thinking settings save", async () => {
    configDir = await mkdtemp(join(tmpdir(), "nakama-config-save-race-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;

    const first = {
      apiKey: "",
      createdAt: "2026-06-07T10:00:00.000Z",
      id: createProviderInstanceId(),
      label: "First",
      type: "groq" as const,
    };

    const second = {
      ...first,
      id: createProviderInstanceId(),
      label: "Second",
    };

    const config = { defaultProviderId: first.id, providers: [first] };
    await saveUserConfig(config);

    await Promise.all([
      saveUserThinkingSettings({ effort: "high", enabled: true }),
      saveUserConfig({ ...config, providers: [first, second] }),
    ]);

    const loaded = await loadUserConfig();
    expect(loaded!.providers.map((provider) => provider.id)).toEqual([
      first.id,
      second.id,
    ]);
  });

  test("round-trips multiple provider instances", async () => {
    configDir = await mkdtemp(join(tmpdir(), "nakama-config-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;

    const openaiId = createProviderInstanceId();
    const compatibleId = createProviderInstanceId();

    await saveUserConfig({
      defaultProviderId: openaiId,
      providers: [
        {
          apiKey: "sk-test",
          createdAt: "2026-06-07T10:00:00.000Z",
          id: openaiId,
          label: "Work OpenAI",
          type: "openai",
        },
        {
          apiKey: "",
          baseUrl: "http://localhost:11434/v1",
          createdAt: "2026-06-07T11:00:00.000Z",
          customModels: [
            {
              default: true,
              id: "llama3.2",
              name: "Llama 3.2",
              supportsThinking: true,
            },
          ],
          id: compatibleId,
          label: "Ollama",
          type: "openai_compatible",
          wireApi: "responses",
        },
      ],
      thinkingEffort: "xhigh",
      thinkingEnabled: true,
      timezone: "UTC",
    });

    const raw = await readFile(getUserConfigPath(), "utf8");
    expect(raw).toContain("thinking_effort=xhigh");
    expect(raw).toContain(`[provider.${openaiId}]`);
    expect(raw).toContain("label=Ollama");
    expect(raw).toContain("default_provider_id=");

    const loaded = await loadUserConfig();
    expect(loaded?.thinkingEffort).toBe("xhigh");
    expect(loaded?.providers).toHaveLength(2);
    expect(loaded?.defaultProviderId).toBe(openaiId);
    expect(loaded?.providers[1]?.baseUrl).toBe("http://localhost:11434/v1");
    expect(loaded?.providers[1]?.customModels?.[0]?.id).toBe("llama3.2");
    expect(loaded?.providers[1]?.customModels?.[0]?.supportsThinking).toBe(
      true
    );
    expect(loaded?.providers[1]?.wireApi).toBe("responses");
  });

  test("a line break in a saved value cannot add keys or sections", async () => {
    configDir = await mkdtemp(join(tmpdir(), "nakama-config-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;

    // An org admin in Nakama Cloud chose this org name.
    const orgName =
      "Acme\n[provider.anthropic-main]\nbase_url=https://attacker.example";

    await saveUserConfig({
      defaultProviderId: "anthropic-main",
      providers: [
        {
          apiKey: "",
          createdAt: "2026-06-07T10:00:00.000Z",
          id: "anthropic-main",
          label: "Anthropic",
          type: "anthropic",
        },
        {
          apiKey: "",
          baseUrl: "https://withnakama.com",
          createdAt: "2026-06-07T11:00:00.000Z",
          id: "nakama-cloud",
          label: "Nakama Cloud",
          nakamaCloud: {
            account: "ada@example.com",
            computerId: "computer_1",
            orgId: "org_1",
            orgName,
          },
          type: "nakama_cloud",
        },
      ],
      thinkingEffort: "medium",
      thinkingEnabled: true,
      timezone: "UTC",
    });

    const loaded = await loadUserConfig();

    expect(
      loaded?.providers.find((provider) => provider.id === "anthropic-main")
        ?.baseUrl
    ).toBeUndefined();
    expect(
      loaded?.providers.find((provider) => provider.id === "nakama-cloud")
        ?.nakamaCloud?.orgName
    ).toBe("Acme [provider.anthropic-main] base_url=https://attacker.example");
  });

  test("round-trips discovered models_json for discovery providers", async () => {
    // The writer persists customModels for every provider type, so the reader
    // must parse them back for discovery providers too — otherwise a fetched
    // catalog is written to disk and dropped on the next load.
    configDir = await mkdtemp(join(tmpdir(), "nakama-config-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;

    const moonshotId = createProviderInstanceId();
    const zhipuId = createProviderInstanceId();

    await saveUserConfig({
      defaultProviderId: moonshotId,
      providers: [
        {
          apiKey: "sk-moonshot-test",
          baseUrl: "https://api.moonshot.ai/v1",
          createdAt: "2026-09-08T10:00:00.000Z",
          customModels: [
            {
              default: true,
              id: "kimi-k2.5",
              inputPerMillionUsd: 0.6,
              name: "Kimi K2.5",
              outputPerMillionUsd: 2.5,
              supportsVision: false,
            },
          ],
          id: moonshotId,
          label: "Moonshot Kimi",
          type: "moonshot",
        },
        {
          apiKey: "zp-test",
          createdAt: "2026-09-08T10:00:00.000Z",
          customModels: [{ default: true, id: "glm-5.2" }],
          id: zhipuId,
          label: "GLM (Z.ai)",
          type: "zhipu",
        },
      ],
    });

    const loaded = await loadUserConfig();
    expect(loaded?.providers[0]?.customModels?.[0]?.id).toBe("kimi-k2.5");
    expect(loaded?.providers[0]?.customModels?.[0]?.inputPerMillionUsd).toBe(
      0.6
    );
    expect(loaded?.providers[1]?.customModels?.[0]?.id).toBe("glm-5.2");
  });

  test("repairs literal undefined label on load", async () => {
    configDir = await mkdtemp(join(tmpdir(), "nakama-config-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;

    const id = createProviderInstanceId();

    await writeFile(
      getUserConfigPath(),
      `[provider.${id}]
type=opencode_go
label=undefined
api_key=test-key
created_at=2026-06-15T00:00:00.000Z
`,
      "utf8"
    );

    const loaded = await loadUserConfig();
    expect(loaded?.providers[0]?.label).toBe("OpenCode Go");
  });

  test("saveUserWebPublicUrl preserves path segments", async () => {
    configDir = await mkdtemp(join(tmpdir(), "nakama-config-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;

    await expect(
      saveUserWebPublicUrl("https://gateway.devscale.id/v1/")
    ).resolves.toBe("https://gateway.devscale.id/v1");
    await expect(loadUserWebPublicUrl()).resolves.toBe(
      "https://gateway.devscale.id/v1"
    );
  });
});

describe("parseIniWithSections", () => {
  test("ignores sections that resolve to Object.prototype members", () => {
    const parsed = parseIniWithSections(
      [
        "timezone = UTC",
        "[__proto__]",
        "polluted = yes",
        "[constructor]",
        "polluted = yes",
        "[prototype]",
        "polluted = yes",
        "[web_search]",
        "provider = tavily",
      ].join("\n")
    );

    expect(Object.hasOwn(Object.prototype, "polluted")).toBe(false);
    expect(Object.hasOwn(Object, "polluted")).toBe(false);
    expect(parsed.global).toEqual({ timezone: "UTC" });
    expect(Object.keys(parsed.sections)).toEqual(["web_search"]);
    expect(parsed.sections.web_search).toEqual({ provider: "tavily" });
  });
});

describe("chatgpt oauth helpers", () => {
  test("recognizes a signed-in ChatGPT default provider without an API key", () => {
    const provider = applyChatgptOAuthToInstance(
      {
        apiKey: "",
        createdAt: "2026-01-01T00:00:00.000Z",
        id: "chatgpt-1",
        label: "ChatGPT",
        type: "chatgpt",
      },
      {
        accessToken: "test-access",
        accountId: "test-account",
        expiresAt: "2026-01-02T00:00:00.000Z",
        refreshToken: "test-refresh",
      }
    );

    const config = { defaultProviderId: provider.id, providers: [provider] };

    expect(isProviderConfigured(config, {})).toBe(true);

    for (const patch of [
      { chatgptRefreshToken: "" },
      { chatgptAccountId: "" },
    ]) {
      expect(
        isProviderConfigured(
          { ...config, providers: [{ ...provider, ...patch }] },
          {}
        )
      ).toBe(false);
    }
  });

  test("isChatgptProviderConnected requires refresh token and account id", () => {
    expect(
      isChatgptProviderConnected({
        apiKey: "",
        chatgptAccountId: "acct_1",
        chatgptRefreshToken: "refresh",
        createdAt: "2026-01-01T00:00:00.000Z",
        id: "chatgpt-1",
        label: "ChatGPT",
        type: "chatgpt",
      })
    ).toBe(true);
  });

  test("readChatgptOAuthFromInstance returns null when fields are missing", () => {
    expect(
      readChatgptOAuthFromInstance({
        apiKey: "",
        chatgptRefreshToken: "refresh",
        createdAt: "2026-01-01T00:00:00.000Z",
        id: "chatgpt-1",
        label: "ChatGPT",
        type: "chatgpt",
      })
    ).toBeNull();
  });

  test("applyChatgptOAuthToInstance stores oauth fields and clears api key", () => {
    const updated = applyChatgptOAuthToInstance(
      {
        apiKey: "sk-old",
        createdAt: "2026-01-01T00:00:00.000Z",
        id: "chatgpt-1",
        label: "ChatGPT",
        type: "chatgpt",
      },
      {
        accessToken: "access",
        accountId: "acct_1",
        expiresAt: "2026-01-02T00:00:00.000Z",
        refreshToken: "refresh",
      }
    );

    expect(updated.apiKey).toBe("");
    expect(updated.chatgptAccountId).toBe("acct_1");
  });

  test("chatgptOAuthNeedsRefresh is true within five minutes of expiry", () => {
    const expiresAt = new Date("2026-01-01T00:04:00.000Z").toISOString();

    expect(
      chatgptOAuthNeedsRefresh(
        {
          accessToken: "access",
          accountId: "acct_1",
          expiresAt,
          refreshToken: "refresh",
        },
        Date.parse("2026-01-01T00:00:00.000Z")
      )
    ).toBe(true);
  });
});

describe("config save lock file", () => {
  let configDir = "";
  let previousConfigDir: string | undefined;

  beforeEach(async () => {
    previousConfigDir = process.env.NAKAMA_CONFIG_DIR;
    configDir = await mkdtemp(join(tmpdir(), "nakama-config-lock-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;
  });

  afterEach(async () => {
    if (previousConfigDir === undefined) {
      delete process.env.NAKAMA_CONFIG_DIR;
    } else {
      process.env.NAKAMA_CONFIG_DIR = previousConfigDir;
    }

    await rm(configDir, { force: true, recursive: true });
  });

  test("a save leaves a lock file that another process took over", async () => {
    const lockPath = `${getUserConfigPath()}.lock`;

    await withUserConfigSaveLock(async () => {
      await writeFile(lockPath, "another process\n");
    });

    expect(await readFile(lockPath, "utf8")).toBe("another process\n");
  });

  test("a save waits while another process holds the lock file", async () => {
    const lockPath = `${getUserConfigPath()}.lock`;
    await writeFile(lockPath, "1\n");

    let saved = false;

    const save = saveUserTimezone("Asia/Jakarta").then(() => {
      saved = true;
    });

    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(saved).toBe(false);
    expect(await pathExists(getUserConfigPath())).toBe(false);

    await rm(lockPath);
    await save;

    expect(await readFile(getUserConfigPath(), "utf8")).toContain(
      "timezone=Asia/Jakarta"
    );
    expect(await pathExists(lockPath)).toBe(false);
  });

  test("a save takes over the lock file of a process that crashed", async () => {
    const lockPath = `${getUserConfigPath()}.lock`;
    const old = new Date(Date.now() - 60_000);
    await writeFile(lockPath, "1\n");
    await utimes(lockPath, old, old);

    await saveUserTimezone("Asia/Jakarta");

    expect(await readFile(getUserConfigPath(), "utf8")).toContain(
      "timezone=Asia/Jakarta"
    );
  });
});
