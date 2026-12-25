import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EMAIL_SECTION,
  loadEmailConfig,
  loadEmailSettingsPublic,
  REDACTED_SECRET_VALUE,
  resolveFromHeader,
  saveEmailConfig,
  toEmailSettingsPublic,
} from "./email-config";
import { readTextOrNull } from "./fs";
import {
  createProviderInstanceId,
  getUserConfigPath,
  loadUserConfig,
  parseIniWithSections,
  saveUserConfig,
} from "./user-config";

describe("email config", () => {
  let configDir = "";

  afterEach(async () => {
    if (configDir) {
      await rm(configDir, { force: true, recursive: true });
      configDir = "";
    }

    delete process.env.NAKAMA_CONFIG_DIR;
    delete process.env.NAKAMA_EMAIL_PASSWORD;
  });

  test("formats from header with optional display name", () => {
    expect(
      resolveFromHeader({
        from: "user@example.com",
        fromName: "",
        username: "user@example.com",
      })
    ).toBe("user@example.com");

    expect(
      resolveFromHeader({
        from: "user@example.com",
        fromName: "Acme Support",
        username: "user@example.com",
      })
    ).toBe('"Acme Support" <user@example.com>');
  });

  test("keeps a provider that is saved during an email settings save", async () => {
    configDir = await mkdtemp(join(tmpdir(), "nakama-email-config-save-race-"));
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
      saveEmailConfig({
        smtpHost: "smtp.example.com",
        smtpPort: 587,
        username: "user@example.com",
      }),
      saveUserConfig({ ...config, providers: [first, second] }),
    ]);

    const loaded = await loadUserConfig();
    expect(loaded!.providers.map((provider) => provider.id)).toEqual([
      first.id,
      second.id,
    ]);
    expect((await loadEmailConfig())?.username).toBe("user@example.com");
  });

  test("round-trips email settings without exposing password publicly", async () => {
    configDir = await mkdtemp(join(tmpdir(), "nakama-email-config-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;
    process.env.NAKAMA_EMAIL_PASSWORD = "super-secret-password";

    const saved = await saveEmailConfig({
      from: "user@example.com",
      fromName: "Support Team",
      imapHost: "imap.example.com",
      imapPort: 993,
      imapSecure: true,
      smtpHost: "smtp.example.com",
      smtpPort: 587,
      smtpSecure: false,
      username: "user@example.com",
    });

    expect(saved.fromName).toBe("Support Team");

    const loaded = await loadEmailConfig();
    expect(saved.configured).toBe(true);
    expect(saved.passwordMasked).not.toBe("super-secret-password");
    expect(saved.passwordMasked).toContain("word");
    expect(loaded?.fromName).toBe("Support Team");
    expect(loaded?.password).toBe("super-secret-password");

    const publicSettings = await loadEmailSettingsPublic();
    expect(publicSettings.configured).toBe(true);
    expect("password" in publicSettings).toBe(false);
  });

  test("keeps existing password when update omits it", async () => {
    configDir = await mkdtemp(join(tmpdir(), "nakama-email-config-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;
    process.env.NAKAMA_EMAIL_PASSWORD = "keep-me";

    await saveEmailConfig({
      from: "user@example.com",
      imapHost: "imap.example.com",
      smtpHost: "smtp.example.com",
      username: "user@example.com",
    });

    await saveEmailConfig({
      smtpHost: "smtp2.example.com",
    });

    const loaded = await loadEmailConfig();
    expect(loaded?.password).toBe("keep-me");
    expect(loaded?.smtpHost).toBe("smtp2.example.com");
  });

  test("keeps existing password when update sends redacted placeholder", async () => {
    configDir = await mkdtemp(join(tmpdir(), "nakama-email-config-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;
    process.env.NAKAMA_EMAIL_PASSWORD = "keep-me-too";

    await saveEmailConfig({
      from: "user@example.com",
      imapHost: "imap.example.com",
      smtpHost: "smtp.example.com",
      username: "user@example.com",
    });

    await saveEmailConfig({
      password: REDACTED_SECRET_VALUE,
      username: "other@example.com",
    });

    const loaded = await loadEmailConfig();
    expect(loaded?.password).toBe("keep-me-too");
    expect(loaded?.username).toBe("other@example.com");
  });

  test("reports configured false when required fields are missing", () => {
    expect(
      toEmailSettingsPublic({
        from: "user@example.com",
        fromName: "",
        imapHost: "imap.example.com",
        imapPort: 993,
        imapSecure: true,
        password: "secret",
        smtpHost: "",
        smtpPort: 587,
        smtpSecure: false,
        username: "user@example.com",
      }).configured
    ).toBe(false);
  });

  test("saveUserConfig preserves email section", async () => {
    configDir = await mkdtemp(join(tmpdir(), "nakama-email-config-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;
    process.env.NAKAMA_EMAIL_PASSWORD = "secret";

    await saveEmailConfig({
      from: "user@example.com",
      imapHost: "imap.example.com",
      smtpHost: "smtp.example.com",
      username: "user@example.com",
    });

    const providerId = createProviderInstanceId();
    await saveUserConfig({
      defaultProviderId: providerId,
      providers: [
        {
          apiKey: "sk-test",
          createdAt: "2026-06-21T00:00:00.000Z",
          id: providerId,
          label: "OpenAI",
          type: "openai",
        },
      ],
    });

    const raw = await readTextOrNull(getUserConfigPath());
    expect(raw).toContain(`[${EMAIL_SECTION}]`);
    expect(raw).toContain("imap_host=imap.example.com");

    const parsed = parseIniWithSections(raw ?? "");
    expect(parsed.sections[EMAIL_SECTION]?.password).toBeUndefined();
  });

  test("preserves concurrent partial email updates", async () => {
    configDir = await mkdtemp(join(tmpdir(), "nakama-email-config-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;

    await saveEmailConfig({
      from: "user@example.com",
      imapHost: "imap1.example.com",
      smtpHost: "smtp1.example.com",
      username: "user@example.com",
    });

    await Promise.all([
      saveEmailConfig({ imapHost: "imap2.example.com" }),
      saveEmailConfig({ smtpHost: "smtp2.example.com" }),
    ]);

    const loaded = await loadEmailConfig();
    expect(loaded?.imapHost).toBe("imap2.example.com");
    expect(loaded?.smtpHost).toBe("smtp2.example.com");
  });

  test("keeps a from name saved before any host or username", async () => {
    configDir = await mkdtemp(join(tmpdir(), "nakama-email-config-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;

    const first = await saveEmailConfig({ fromName: "Acme Support" });
    expect(first.fromName).toBe("Acme Support");
    expect(first.configured).toBe(false);

    const second = await saveEmailConfig({ imapHost: "imap.example.com" });
    expect(second.fromName).toBe("Acme Support");
    expect(second.imapHost).toBe("imap.example.com");
  });
});
