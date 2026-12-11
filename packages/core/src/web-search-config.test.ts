import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTextOrNull } from "./fs";
import { REDACTED_SECRET_VALUE } from "./secret-mask";
import {
  createProviderInstanceId,
  getUserConfigPath,
  loadUserConfig,
  parseIniWithSections,
  saveUserConfig,
  withUserConfigSaveLock,
} from "./user-config";
import {
  isWebSearchConfigComplete,
  isWebSearchProvider,
  loadWebSearchConfig,
  loadWebSearchSettingsPublic,
  saveWebSearchConfig,
  WEB_SEARCH_PROVIDER_LABELS,
  WEB_SEARCH_SECTION,
} from "./web-search-config";

describe("web search config", () => {
  let configDir = "";

  afterEach(async () => {
    if (configDir) {
      await rm(configDir, { force: true, recursive: true });
      configDir = "";
    }

    delete process.env.NAKAMA_CONFIG_DIR;
    delete process.env.EXA_API_KEY;
    delete process.env.FIRECRAWL_API_KEY;
    delete process.env.SERPLY_API_KEY;
    delete process.env.KEENABLE_API_KEY;
    delete process.env.YDC_API_KEY;
  });

  async function useTempConfigDir(): Promise<void> {
    configDir = await mkdtemp(join(tmpdir(), "nakama-web-search-config-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;
  }

  test("reports built-in search when nothing is configured", async () => {
    await useTempConfigDir();

    expect(await loadWebSearchConfig()).toBeNull();
    expect(await loadWebSearchSettingsPublic()).toEqual({
      apiKeyMasked: null,
      configured: false,
      endpoint: null,
      provider: null,
    });
  });

  test("keeps a provider that is saved during a web search settings save", async () => {
    await useTempConfigDir();
    process.env.EXA_API_KEY = "exa-secret-key-1234";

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
      saveWebSearchConfig({ provider: "exa" }),
      saveUserConfig({ ...config, providers: [first, second] }),
    ]);

    const loaded = await loadUserConfig();
    expect(loaded!.providers.map((provider) => provider.id)).toEqual([
      first.id,
      second.id,
    ]);
    expect((await loadWebSearchConfig())?.provider).toBe("exa");
  });

  test("fills the vendor endpoint and masks the key", async () => {
    await useTempConfigDir();
    process.env.EXA_API_KEY = "exa-secret-key-1234";

    const saved = await saveWebSearchConfig({
      provider: "exa",
    });

    expect(saved.configured).toBe(true);
    expect(saved.endpoint).toBe("https://api.exa.ai/search");
    expect(saved.apiKeyMasked).not.toContain("secret");
    expect(saved.apiKeyMasked?.endsWith("1234")).toBe(true);

    expect(await loadWebSearchConfig()).toEqual({
      apiKey: "exa-secret-key-1234",
      endpoint: "https://api.exa.ai/search",
      provider: "exa",
    });
  });

  test("keeps the stored key when the masked placeholder is sent back", async () => {
    await useTempConfigDir();
    process.env.EXA_API_KEY = "exa-secret-key";
    await saveWebSearchConfig({ provider: "exa" });

    await saveWebSearchConfig({
      apiKey: REDACTED_SECRET_VALUE,
      provider: "exa",
    });

    const config = await loadWebSearchConfig();
    expect(config?.apiKey).toBe("exa-secret-key");
  });

  test("does not carry an endpoint or key across providers", async () => {
    await useTempConfigDir();
    process.env.EXA_API_KEY = "exa-secret-key";
    process.env.FIRECRAWL_API_KEY = "fc-key";
    await saveWebSearchConfig({ provider: "exa" });

    await saveWebSearchConfig({ provider: "firecrawl" });

    expect(await loadWebSearchConfig()).toEqual({
      apiKey: "fc-key",
      endpoint: "https://api.firecrawl.dev/v2/search",
      provider: "firecrawl",
    });
  });

  test("allows a hosted provider before key entry and rejects a bad endpoint", async () => {
    await useTempConfigDir();

    expect((await saveWebSearchConfig({ provider: "exa" })).configured).toBe(
      false
    );
    await expect(
      saveWebSearchConfig({
        endpoint: "not-a-url",
        provider: "exa",
      })
    ).rejects.toThrow("http or https");
  });

  test("clearing the provider removes the section and other config survives", async () => {
    await useTempConfigDir();
    process.env.EXA_API_KEY = "exa-secret-key";
    await saveWebSearchConfig({ provider: "exa" });

    const cleared = await saveWebSearchConfig({ provider: null });

    expect(cleared.configured).toBe(false);
    expect(await loadWebSearchConfig()).toBeNull();

    const raw = (await readTextOrNull(getUserConfigPath())) ?? "";
    expect(
      parseIniWithSections(raw).sections[WEB_SEARCH_SECTION]
    ).toBeUndefined();
    expect(raw).toContain("thinking=");
  });

  test("treats an incomplete config as not configured", () => {
    expect(isWebSearchConfigComplete(null)).toBe(false);
    expect(
      isWebSearchConfigComplete({
        apiKey: "",
        endpoint: "https://api.exa.ai/search",
        provider: "exa",
      })
    ).toBe(false);
  });

  test("knows Serply as a vendor with its own endpoint and label", async () => {
    await useTempConfigDir();
    process.env.SERPLY_API_KEY = "serply-secret-key-9876";

    const saved = await saveWebSearchConfig({ provider: "serply" });

    expect(isWebSearchProvider("serply")).toBe(true);
    expect(WEB_SEARCH_PROVIDER_LABELS.serply).toBe("Serply");
    expect(saved.endpoint).toBe("https://api.serply.io/v1/search");
    expect(saved.apiKeyMasked?.endsWith("9876")).toBe(true);
  });

  test("uses Keenable without a key and still needs one for the others", async () => {
    await useTempConfigDir();

    const saved = await saveWebSearchConfig({ provider: "keenable" });

    expect(saved.configured).toBe(true);
    expect(saved.endpoint).toBe("https://api.keenable.ai/v1/search");
    expect(WEB_SEARCH_PROVIDER_LABELS.keenable).toBe("Keenable");
    expect((await saveWebSearchConfig({ provider: "exa" })).configured).toBe(
      false
    );
  });

  test("needs a key for You.com", async () => {
    await useTempConfigDir();

    const saved = await saveWebSearchConfig({ provider: "youcom" });

    expect(saved.configured).toBe(false);
    expect(saved.endpoint).toBe("https://ydc-index.io/v1/search");

    process.env.YDC_API_KEY = "ydc-secret-key-1234";

    expect((await loadWebSearchSettingsPublic()).configured).toBe(true);
    expect(isWebSearchProvider("youcom")).toBe(true);
  });

  test("does not resurrect a cleared provider on concurrent save", async () => {
    await useTempConfigDir();
    await saveWebSearchConfig({ provider: "exa" });

    await Promise.allSettled([
      saveWebSearchConfig({ provider: null }),
      saveWebSearchConfig({ endpoint: "https://proxy.example/search" }),
    ]);

    expect(await loadWebSearchConfig()).toBeNull();
  });

  test("does not attach an endpoint to a provider the request did not name", async () => {
    await useTempConfigDir();
    await saveWebSearchConfig({ provider: "exa" });

    const [, endpointOnly] = await Promise.allSettled([
      saveWebSearchConfig({ provider: "firecrawl" }),
      saveWebSearchConfig({ endpoint: "https://exa-proxy.example/search" }),
    ]);

    expect(endpointOnly.status).toBe("rejected");
    expect(await loadWebSearchConfig()).toEqual({
      apiKey: "",
      endpoint: "https://api.firecrawl.dev/v2/search",
      provider: "firecrawl",
    });
  });

  test("rejects a bad request without a wait for the config lock", async () => {
    await useTempConfigDir();

    await withUserConfigSaveLock(async () => {
      await expect(
        saveWebSearchConfig({ endpoint: "not-a-url", provider: "exa" })
      ).rejects.toBeInstanceOf(Error);
      await expect(
        // SAFETY: request bodies arrive unvalidated, so an unknown provider can get here.
        saveWebSearchConfig({ provider: "bing" as never })
      ).rejects.toBeInstanceOf(Error);
    });

    expect(await loadWebSearchConfig()).toBeNull();
  });
});
