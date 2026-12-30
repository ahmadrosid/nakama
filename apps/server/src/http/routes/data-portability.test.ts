import { describe, expect, spyOn, test } from "bun:test";
import * as fsPromises from "node:fs/promises";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getKnowledgeBaseDir,
  getOrgKnowledgeBaseDir,
  getProfileArtifactsDir,
  getUserConfigDir,
  NakamaApiError,
  saveAttachmentBytes,
} from "@nakama/core";
import { unzipSync, zipSync } from "fflate";
import {
  acpMcpServerFor,
  clearAcpToolAccess,
  setAcpToolAccess,
} from "../../providers/acp/acp-mcp-tools";
import {
  createNakamaDataExport,
  MAX_IMPORT_ARCHIVE_BYTES,
  MAX_IMPORT_ENTRIES,
  NAKAMA_ORG_EXPORT_MANIFEST,
  NAKAMA_USER_EXPORT_MANIFEST,
} from "../../services/data-portability";
import {
  encryptBackup,
  startScheduledBackups,
} from "../../services/scheduled-backup";
import { setupTestConfigDir } from "../../test-config-dir";
import { createMinimalHonoApp } from "../test-app-helpers";
import {
  browserSessionFromResponse,
  loginPlatformAdminSession,
} from "../test-session-helpers";

setupTestConfigDir("nakama-data-portability-routes-test-");

function createApp() {
  return createMinimalHonoApp({
    agent: {
      profiles: {
        listProfiles: async () => ({ profiles: [{ id: "default" }] }),
      },
      providerConfigured: true,
    },
  });
}

/** The app with a platform admin signed in. */
async function createAdminApp() {
  const created = createApp();

  const session = await loginPlatformAdminSession(
    created.app,
    created.authService,
    created.databaseAdapter
  );

  return { ...created, session };
}

async function createArchiveOverEntryLimit(): Promise<Buffer> {
  const archive = (
    await createNakamaDataExport({ rootDir: getUserConfigDir() })
  ).data;

  const entries = unzipSync(archive);

  for (let index = 0; index < MAX_IMPORT_ENTRIES; index += 1) {
    entries[`empty-${index}.txt`] = new Uint8Array();
  }

  return Buffer.from(zipSync(entries, { level: 0 }));
}

describe("data portability routes", () => {
  test("platform export returns 413 instead of downloading an unrestorable ZIP", async () => {
    const { app, session } = await createAdminApp();

    const previousCap = process.env.NAKAMA_DATA_IMPORT_MAX_ARCHIVE_BYTES;
    process.env.NAKAMA_DATA_IMPORT_MAX_ARCHIVE_BYTES = "100";

    try {
      const response = await app.fetch(
        new Request("http://localhost:4310/v1/platform/data/export", {
          headers: session.headers(),
        })
      );

      expect(response.status).toBe(413);
      expect(response.headers.get("content-disposition")).toBeNull();
      expect((await response.json()).error).toEqual(expect.any(String));
    } finally {
      if (previousCap === undefined) {
        delete process.env.NAKAMA_DATA_IMPORT_MAX_ARCHIVE_BYTES;
      } else {
        process.env.NAKAMA_DATA_IMPORT_MAX_ARCHIVE_BYTES = previousCap;
      }
    }
  });

  test("platform export returns 409 naming a file the server cannot read", async () => {
    const { app, session } = await createAdminApp();

    const blocked = join(getUserConfigDir(), "SOUL.md.bak-0101");
    await writeFile(blocked, "soul");
    const realOpen = fsPromises.open;

    const openMock = spyOn(fsPromises, "open").mockImplementation(
      // SAFETY: the wrapper forwards its arguments to the real open unchanged.
      (async (...args: Parameters<typeof realOpen>) => {
        if (args[0] === blocked) {
          throw Object.assign(new Error("denied"), { code: "EACCES" });
        }

        return await realOpen(...args);
      }) as typeof realOpen
    );

    try {
      const response = await app.fetch(
        new Request("http://localhost:4310/v1/platform/data/export", {
          headers: session.headers(),
        })
      );

      expect(response.status).toBe(409);
      expect((await response.json()).error).toContain("SOUL.md.bak-0101");
    } finally {
      openMock.mockRestore();
    }
  });

  test("platform admin can download a Nakama export ZIP", async () => {
    const { app, session } = await createAdminApp();

    await writeFile(join(getUserConfigDir(), "config.ini"), "provider=openai");

    const response = await app.fetch(
      new Request("http://localhost:4310/v1/platform/data/export", {
        headers: session.headers(),
      })
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("content-disposition")).toContain(
      "nakama-export-"
    );
    const archive = unzipSync(new Uint8Array(await response.arrayBuffer()));

    expect(Buffer.from(archive["config.ini"]!).toString("utf8")).toBe(
      "provider=openai"
    );
  });

  test("platform admin reads the last failed scheduled backup", async () => {
    const { app, session } = await createAdminApp();

    const status = () =>
      app.fetch(
        new Request("http://localhost:4310/v1/platform/data/backup-status", {
          headers: session.headers(),
        })
      );

    const lastError = async () => {
      const response = await status();
      expect(response.status).toBe(200);

      return (await response.json()).lastError;
    };

    const previousDir = process.env.NAKAMA_BACKUP_DIR;
    const dir = await mkdtemp(join(tmpdir(), "nakama-backup-status-"));

    const blocked = new NakamaApiError(
      "the server cannot read config.ini",
      409
    );

    try {
      delete process.env.NAKAMA_BACKUP_DIR;
      expect(await lastError()).toBeNull();

      process.env.NAKAMA_BACKUP_DIR = dir;
      expect(await lastError()).toBeNull();

      let started = () => {};

      const running = new Promise<void>((resolve) => {
        started = resolve;
      });

      // An empty backup dir runs the first backup at once.
      const stop = await startScheduledBackups({
        dir,
        exportFile: () => {
          started();

          return Promise.reject(blocked);
        },
        key: Buffer.alloc(32, 4),
      });

      await running;
      await stop();

      expect(await lastError()).toEqual({
        at: expect.any(String),
        message: blocked.message,
      });

      // A record it cannot read is an error, not "no failure"
      await writeFile(join(dir, "scheduled-backup-error.json"), "not json");
      expect((await status()).status).toBe(500);
    } finally {
      if (previousDir === undefined) {
        delete process.env.NAKAMA_BACKUP_DIR;
      } else {
        process.env.NAKAMA_BACKUP_DIR = previousDir;
      }

      await rm(dir, { force: true, recursive: true });
    }
  });

  test("platform admin exports one user's data without secrets or other users", async () => {
    const { app, authService, databaseAdapter, orgService, session } =
      await createAdminApp();

    const targetOrg = await orgService.createOrganization({
      name: "Target Org",
      slug: "target-org",
    });

    const otherOrg = await orgService.createOrganization({
      name: "Other Org",
      slug: "other-org",
    });

    const [targetProfile] = await databaseAdapter.listProfilesForOrg(
      targetOrg.organization.id
    );

    const [otherProfile] = await databaseAdapter.listProfilesForOrg(
      otherOrg.organization.id
    );

    expect(targetProfile).toBeDefined();
    expect(otherProfile).toBeDefined();

    const now = new Date().toISOString();
    await databaseAdapter.createUser({
      createdAt: now,
      email: "target@example.com",
      id: "user_dsar_target",
      name: "Target User",
      passwordHash: await authService.hashPassword("target-password"),
      phone: "+628111111111",
      updatedAt: now,
    });
    await databaseAdapter.upsertOrgMember({
      createdAt: now,
      orgId: targetOrg.organization.id,
      role: "member",
      userContext: "prefers concise replies",
      userId: "user_dsar_target",
    });
    await databaseAdapter.createUser({
      createdAt: now,
      email: "other@example.com",
      id: "user_dsar_other",
      passwordHash: await authService.hashPassword("other-password"),
      updatedAt: now,
    });
    await databaseAdapter.upsertOrgMember({
      createdAt: now,
      orgId: otherOrg.organization.id,
      role: "member",
      userId: "user_dsar_other",
    });
    await databaseAdapter.upsertSession({
      agentQuestionnaire: null,
      agentTodos: [],
      channel: "web",
      createdAt: now,
      id: "session_dsar_target",
      model: null,
      orgId: targetOrg.organization.id,
      profileId: targetProfile!.id,
      title: "Target chat",
      userId: "user_dsar_target",
    });
    await databaseAdapter.appendMessagesForSession("session_dsar_target", [
      {
        createdAt: now,
        id: "message_dsar_target",
        payload: { content: "portable message", role: "user" },
        seq: 0,
        sessionId: "session_dsar_target",
      },
    ]);

    const attachmentPath = await saveAttachmentBytes(
      targetOrg.organization.id,
      targetProfile!.id,
      "attachment_dsar_target",
      Buffer.from("portable attachment")
    );

    await databaseAdapter.insertAttachment({
      channel: "web",
      createdAt: now,
      ephemeral: false,
      filename: "note.txt",
      id: "attachment_dsar_target",
      kind: "document",
      mediaType: "text/plain",
      orgId: targetOrg.organization.id,
      profileId: targetProfile!.id,
      sessionId: "session_dsar_target",
      sizeBytes: 19,
      storagePath: attachmentPath,
    });
    await databaseAdapter.upsertSession({
      agentQuestionnaire: null,
      agentTodos: [],
      channel: "web",
      createdAt: now,
      id: "session_dsar_other",
      model: null,
      orgId: otherOrg.organization.id,
      profileId: otherProfile!.id,
      title: "Other chat",
      userId: "user_dsar_other",
    });
    await databaseAdapter.appendMessagesForSession("session_dsar_other", [
      {
        createdAt: now,
        id: "message_dsar_other",
        payload: { content: "other-tenant-secret", role: "user" },
        seq: 0,
        sessionId: "session_dsar_other",
      },
    ]);
    await writeFile(
      join(getUserConfigDir(), "config.ini"),
      "api_key=provider-secret"
    );

    const response = await app.fetch(
      new Request(
        "http://localhost:4310/v1/platform/users/user_dsar_target/data/export",
        { headers: session.headers() }
      )
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("content-disposition")).toContain(
      "nakama-user-export-"
    );
    const archive = unzipSync(new Uint8Array(await response.arrayBuffer()));
    expect(Object.keys(archive).sort()).toEqual([
      "attachments/attachment_dsar_target",
      NAKAMA_USER_EXPORT_MANIFEST,
    ]);

    // SAFETY: This test controls the fixture shape at this boundary.
    const manifest = JSON.parse(
      Buffer.from(archive[NAKAMA_USER_EXPORT_MANIFEST]!).toString("utf8")
    ) as {
      memberships: unknown[];
      sessions: Array<{
        attachments: Array<{ path: string }>;
        messages: Array<{ payload: { content: string } }>;
      }>;
      user: { email: string; id: string };
    };

    expect(manifest.user).toMatchObject({
      email: "target@example.com",
      id: "user_dsar_target",
    });
    expect(manifest.memberships).toHaveLength(1);
    expect(manifest.sessions).toHaveLength(1);
    expect(manifest.sessions[0]!.messages[0]!.payload.content).toBe(
      "portable message"
    );
    expect(manifest.sessions[0]!.attachments[0]!.path).toBe(
      "attachments/attachment_dsar_target"
    );

    const exportedText = Object.values(archive)
      .map((entry) => Buffer.from(entry).toString("utf8"))
      .join("\n");

    expect(exportedText).not.toContain("passwordHash");
    expect(exportedText).not.toContain("provider-secret");
    expect(exportedText).not.toContain("other-tenant-secret");

    const missingResponse = await app.fetch(
      new Request(
        "http://localhost:4310/v1/platform/users/user_missing/data/export",
        { headers: session.headers() }
      )
    );

    expect(missingResponse.status).toBe(404);
  });

  test("platform admin exports one organization's data without secrets or other tenants", async () => {
    const { app, authService, databaseAdapter, orgService, session } =
      await createAdminApp();

    const targetOrg = await orgService.createOrganization({
      name: "Target Export Org",
      slug: "target-export-org",
    });

    const otherOrg = await orgService.createOrganization({
      name: "Other Export Org",
      slug: "other-export-org",
    });

    const [targetProfile] = await databaseAdapter.listProfilesForOrg(
      targetOrg.organization.id
    );

    const [otherProfile] = await databaseAdapter.listProfilesForOrg(
      otherOrg.organization.id
    );

    expect(targetProfile).toBeDefined();
    expect(otherProfile).toBeDefined();

    const now = new Date().toISOString();
    await databaseAdapter.createUser({
      createdAt: now,
      email: "org-export-member@example.com",
      id: "user_org_export",
      name: "Org Export Member",
      passwordHash: await authService.hashPassword("target-password"),
      updatedAt: now,
    });
    await databaseAdapter.upsertOrgMember({
      createdAt: now,
      orgId: targetOrg.organization.id,
      role: "member",
      userId: "user_org_export",
    });
    await databaseAdapter.upsertSession({
      agentQuestionnaire: null,
      agentTodos: [],
      channel: "web",
      createdAt: now,
      id: "session_org_export",
      model: null,
      orgId: targetOrg.organization.id,
      profileId: targetProfile!.id,
      title: "Portable org chat",
      userId: "user_org_export",
    });
    await databaseAdapter.appendMessagesForSession("session_org_export", [
      {
        createdAt: now,
        id: "message_org_export",
        payload: { content: "portable org message", role: "user" },
        seq: 0,
        sessionId: "session_org_export",
      },
    ]);

    const attachmentPath = await saveAttachmentBytes(
      targetOrg.organization.id,
      targetProfile!.id,
      "attachment_org_export",
      Buffer.from("portable org attachment")
    );

    await databaseAdapter.insertAttachment({
      channel: "web",
      createdAt: now,
      ephemeral: false,
      filename: "org-note.txt",
      id: "attachment_org_export",
      kind: "document",
      mediaType: "text/plain",
      orgId: targetOrg.organization.id,
      profileId: targetProfile!.id,
      sessionId: "session_org_export",
      sizeBytes: 23,
      storagePath: attachmentPath,
    });
    await databaseAdapter.upsertAutomation({
      createdAt: now,
      definition: { prompt: "portable org automation" },
      enabled: true,
      id: "automation_org_export",
      name: "Portable automation",
      orgId: targetOrg.organization.id,
      profileId: targetProfile!.id,
      updatedAt: now,
      version: 1,
    });
    await databaseAdapter.insertAutomationRun({
      automationId: "automation_org_export",
      completedAt: now,
      error: null,
      id: "automation_run_org_export",
      output: "portable automation result",
      startedAt: now,
      status: "completed",
    });

    const artifactDir = getProfileArtifactsDir(
      targetOrg.organization.id,
      targetProfile!.id
    );

    const profileKnowledgeBaseDir = getKnowledgeBaseDir(
      targetOrg.organization.id,
      targetProfile!.id
    );

    const orgKnowledgeBaseDir = getOrgKnowledgeBaseDir(
      targetOrg.organization.id
    );

    await mkdir(artifactDir, { recursive: true });
    await mkdir(profileKnowledgeBaseDir, { recursive: true });
    await mkdir(orgKnowledgeBaseDir, { recursive: true });
    await writeFile(join(artifactDir, "report.txt"), "portable artifact");
    await writeFile(
      join(profileKnowledgeBaseDir, "profile-note.md"),
      "portable profile knowledge"
    );
    await writeFile(
      join(orgKnowledgeBaseDir, "org-note.md"),
      "portable organization knowledge"
    );

    await databaseAdapter.upsertSession({
      agentQuestionnaire: null,
      agentTodos: [],
      channel: "web",
      createdAt: now,
      id: "session_other_org_export",
      model: null,
      orgId: otherOrg.organization.id,
      profileId: otherProfile!.id,
      title: "Other tenant chat",
    });
    await databaseAdapter.appendMessagesForSession("session_other_org_export", [
      {
        createdAt: now,
        id: "message_other_org_export",
        payload: { content: "other-tenant-secret", role: "user" },
        seq: 0,
        sessionId: "session_other_org_export",
      },
    ]);
    await writeFile(
      join(getUserConfigDir(), "config.ini"),
      "api_key=provider-secret"
    );

    const response = await app.fetch(
      new Request(
        `http://localhost:4310/v1/platform/orgs/${targetOrg.organization.id}/data/export`,
        { headers: session.headers() }
      )
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("content-disposition")).toContain(
      "nakama-org-export-target-export-org-"
    );
    const archive = unzipSync(new Uint8Array(await response.arrayBuffer()));
    expect(Object.keys(archive)).toContain(NAKAMA_ORG_EXPORT_MANIFEST);
    expect(Object.keys(archive)).toContain(
      `profiles/${targetProfile!.id}/artifacts/report.txt`
    );
    expect(Object.keys(archive)).toContain(
      `profiles/${targetProfile!.id}/knowledge-base/profile-note.md`
    );
    expect(Object.keys(archive)).toContain(
      "organization/knowledge-base/org-note.md"
    );
    expect(Object.keys(archive)).toContain("attachments/attachment_org_export");

    // SAFETY: This test controls the fixture shape at this boundary.
    const manifest = JSON.parse(
      Buffer.from(archive[NAKAMA_ORG_EXPORT_MANIFEST]!).toString("utf8")
    ) as {
      automations: Array<{ id: string; runs: Array<{ id: string }> }>;
      members: Array<{ user: { email?: string; id: string } }>;
      organization: { id: string };
      profiles: Array<{ id: string }>;
      sessions: Array<{
        id: string;
        messages: Array<{ payload: { content: string } }>;
      }>;
    };

    expect(manifest.organization.id).toBe(targetOrg.organization.id);
    expect(manifest.members).toContainEqual(
      expect.objectContaining({
        user: expect.objectContaining({
          email: "org-export-member@example.com",
          id: "user_org_export",
        }),
      })
    );
    expect(manifest.profiles.map((profile) => profile.id)).toContain(
      targetProfile!.id
    );
    expect(manifest.automations).toContainEqual(
      expect.objectContaining({
        id: "automation_org_export",
        runs: [expect.objectContaining({ id: "automation_run_org_export" })],
      })
    );
    expect(manifest.sessions).toHaveLength(1);
    expect(manifest.sessions[0]!.messages[0]!.payload.content).toBe(
      "portable org message"
    );

    const exportedText = Object.values(archive)
      .map((entry) => Buffer.from(entry).toString("utf8"))
      .join("\n");

    expect(exportedText).not.toContain("passwordHash");
    expect(exportedText).not.toContain("provider-secret");
    expect(exportedText).not.toContain("other-tenant-secret");

    const missingResponse = await app.fetch(
      new Request(
        "http://localhost:4310/v1/platform/orgs/org_missing/data/export",
        { headers: session.headers() }
      )
    );

    expect(missingResponse.status).toBe(404);
  });

  test("platform admin can preview import without mutating local data", async () => {
    const { app, session } = await createAdminApp();

    await writeFile(join(getUserConfigDir(), "config.ini"), "original");

    const exportResponse = await app.fetch(
      new Request("http://localhost:4310/v1/platform/data/export", {
        headers: session.headers(),
      })
    );

    const archive = Buffer.from(await exportResponse.arrayBuffer());
    await writeFile(join(getUserConfigDir(), "config.ini"), "changed");

    const response = await app.fetch(
      new Request("http://localhost:4310/v1/platform/data/import/preview", {
        body: JSON.stringify({ data: archive.toString("base64") }),
        headers: session.headers({
          "Content-Type": "application/json",
          "X-CSRF-Token": session.csrfToken,
        }),
        method: "POST",
      })
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      archiveFileCount: 1,
      willReplaceRoot: true,
    });
    await expect(
      readFile(join(getUserConfigDir(), "config.ini"), "utf8")
    ).resolves.toBe("changed");
  });

  test("platform admin can restore import only with confirmation", async () => {
    const { app, session } = await createAdminApp();

    await writeFile(join(getUserConfigDir(), "config.ini"), "original");

    const exportResponse = await app.fetch(
      new Request("http://localhost:4310/v1/platform/data/export", {
        headers: session.headers(),
      })
    );

    const archive = Buffer.from(await exportResponse.arrayBuffer());
    await writeFile(join(getUserConfigDir(), "config.ini"), "changed");

    const rejected = await app.fetch(
      new Request("http://localhost:4310/v1/platform/data/import/restore", {
        body: JSON.stringify({
          confirm: false,
          data: archive.toString("base64"),
        }),
        headers: session.headers({
          "Content-Type": "application/json",
          "X-CSRF-Token": session.csrfToken,
        }),
        method: "POST",
      })
    );

    expect(rejected.status).toBe(400);

    const response = await app.fetch(
      new Request("http://localhost:4310/v1/platform/data/import/restore", {
        body: JSON.stringify({
          confirm: true,
          data: archive.toString("base64"),
        }),
        headers: session.headers({
          "Content-Type": "application/json",
          "X-CSRF-Token": session.csrfToken,
        }),
        method: "POST",
      })
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      restoredFileCount: 1,
    });
    await expect(
      readFile(join(getUserConfigDir(), "config.ini"), "utf8")
    ).resolves.toBe("original");
  });

  test("platform admin can preview and restore a raw ZIP body", async () => {
    const { app, session } = await createAdminApp();

    await writeFile(join(getUserConfigDir(), "config.ini"), "original");

    const exportResponse = await app.fetch(
      new Request("http://localhost:4310/v1/platform/data/export", {
        headers: session.headers(),
      })
    );

    const archive = Buffer.from(await exportResponse.arrayBuffer());
    await writeFile(join(getUserConfigDir(), "config.ini"), "changed");

    const send = (path: string, body: Buffer = archive) =>
      app.fetch(
        new Request(`http://localhost:4310/v1/platform/data/import/${path}`, {
          body,
          headers: session.headers({
            "Content-Type": "application/zip",
            "X-CSRF-Token": session.csrfToken,
          }),
          method: "POST",
        })
      );

    const preview = await send("preview");
    expect(preview.status).toBe(200);
    await expect(preview.json()).resolves.toMatchObject({
      archiveFileCount: 1,
    });

    expect((await send("restore")).status).toBe(400);

    const previousCap = process.env.NAKAMA_DATA_IMPORT_MAX_ARCHIVE_BYTES;
    process.env.NAKAMA_DATA_IMPORT_MAX_ARCHIVE_BYTES = String(
      MAX_IMPORT_ARCHIVE_BYTES
    );

    try {
      expect(
        (await send("preview", Buffer.alloc(MAX_IMPORT_ARCHIVE_BYTES + 1)))
          .status
      ).toBe(413);
    } finally {
      if (previousCap === undefined) {
        delete process.env.NAKAMA_DATA_IMPORT_MAX_ARCHIVE_BYTES;
      } else {
        process.env.NAKAMA_DATA_IMPORT_MAX_ARCHIVE_BYTES = previousCap;
      }
    }

    await expect(
      readFile(join(getUserConfigDir(), "config.ini"), "utf8")
    ).resolves.toBe("changed");

    expect((await send("restore?confirm=true")).status).toBe(200);
    await expect(
      readFile(join(getUserConfigDir(), "config.ini"), "utf8")
    ).resolves.toBe("original");
  });

  test("platform admin can restore an encrypted backup sent as a raw ZIP", async () => {
    const previousKey = process.env.NAKAMA_SECRETS_KEY;
    const key = Buffer.alloc(32, 4);
    process.env.NAKAMA_SECRETS_KEY = key.toString("base64");

    try {
      const { app, session } = await createAdminApp();

      await writeFile(join(getUserConfigDir(), "config.ini"), "original");

      const encrypted = encryptBackup(
        (await createNakamaDataExport({ rootDir: getUserConfigDir() })).data,
        key
      );

      await writeFile(join(getUserConfigDir(), "config.ini"), "changed");

      const send = (path: string) =>
        app.fetch(
          new Request(`http://localhost:4310/v1/platform/data/import/${path}`, {
            body: encrypted,
            headers: session.headers({
              "Content-Type": "application/zip",
              "X-CSRF-Token": session.csrfToken,
            }),
            method: "POST",
          })
        );

      expect((await send("preview")).status).toBe(200);
      expect((await send("restore?confirm=true")).status).toBe(200);
      await expect(
        readFile(join(getUserConfigDir(), "config.ini"), "utf8")
      ).resolves.toBe("original");
    } finally {
      if (previousKey === undefined) {
        delete process.env.NAKAMA_SECRETS_KEY;
      } else {
        process.env.NAKAMA_SECRETS_KEY = previousKey;
      }
    }
  });

  test("a restore upload cut off mid-body does not lock later restores", async () => {
    const { app, session } = await createAdminApp();

    const headers = session.headers({
      "Content-Type": "application/json",
      "X-CSRF-Token": session.csrfToken,
    });

    const server = Bun.serve({ fetch: app.fetch, port: 0 });
    const path = "/v1/platform/data/import/restore";

    try {
      const lines = [...new Headers(headers)].map(
        ([name, value]) => `${name}: ${value}`
      );

      const socket = await Bun.connect({
        hostname: "127.0.0.1",
        port: server.port,
        socket: { data() {} },
      });

      // Promises more bytes than it sends, then hangs up like a closed tab.
      socket.write(
        `POST ${path} HTTP/1.1\r\nHost: localhost\r\n${lines.join("\r\n")}\r\nContent-Length: 5000000\r\n\r\n{"data":"AAAA`
      );
      await Bun.sleep(200);
      socket.terminate();
      await Bun.sleep(200);

      const next = await fetch(`http://127.0.0.1:${server.port}${path}`, {
        body: JSON.stringify({ confirm: false, data: "AQID" }),
        headers,
        method: "POST",
      });

      expect(await next.json()).not.toEqual({
        error: "A data restore is already in progress.",
      });
    } finally {
      server.stop(true);
    }
  });

  test("a raw ZIP restore cut off mid-body does not lock later restores", async () => {
    const { app, session } = await createAdminApp();

    const headers = session.headers({
      "Content-Type": "application/zip",
      "X-CSRF-Token": session.csrfToken,
    });

    const server = Bun.serve({ fetch: app.fetch, port: 0 });
    const path = "/v1/platform/data/import/restore";

    try {
      const lines = [...new Headers(headers)].map(
        ([name, value]) => `${name}: ${value}`
      );

      const socket = await Bun.connect({
        hostname: "127.0.0.1",
        port: server.port,
        socket: { data() {} },
      });

      // Promises more bytes than it sends, then hangs up like a closed tab.
      socket.write(
        `POST ${path} HTTP/1.1\r\nHost: localhost\r\n${lines.join("\r\n")}\r\nContent-Length: 5000000\r\n\r\nPK\x03\x04`
      );
      await Bun.sleep(200);
      socket.terminate();
      await Bun.sleep(200);

      const next = await fetch(`http://127.0.0.1:${server.port}${path}`, {
        body: new Uint8Array([1, 2, 3]),
        headers,
        method: "POST",
      });

      expect(await next.json()).not.toEqual({
        error: "A data restore is already in progress.",
      });
    } finally {
      server.stop(true);
    }
  });

  test("non-platform users cannot export or import data", async () => {
    const { app, authService, databaseAdapter } = createApp();

    const platformSession = await loginPlatformAdminSession(
      app,
      authService,
      databaseAdapter
    );

    const createResponse = await app.fetch(
      new Request("http://localhost:4310/v1/platform/orgs", {
        body: JSON.stringify({
          admin: {
            email: "admin@acme.test",
            name: "Acme Admin",
            phone: "+628123456789",
          },
          name: "Acme",
          slug: "acme",
        }),
        headers: platformSession.headers({
          "Content-Type": "application/json",
          "X-CSRF-Token": platformSession.csrfToken,
        }),
        method: "POST",
      })
    );

    // SAFETY: This test controls the fixture shape at this boundary.
    const created = (await createResponse.json()) as {
      organization: { id: string };
      adminMember: { temporaryPassword: string };
    };

    const loginResponse = await app.fetch(
      new Request("http://localhost:4310/v1/auth/login", {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "admin@acme.test",
          password: created.adminMember.temporaryPassword,
        }),
        method: "POST",
      })
    );

    const orgSession = browserSessionFromResponse(
      loginResponse,
      created.organization.id
    );

    const exportResponse = await app.fetch(
      new Request("http://localhost:4310/v1/platform/data/export", {
        headers: orgSession.headers(),
      })
    );

    const userExportResponse = await app.fetch(
      new Request(
        "http://localhost:4310/v1/platform/users/user_missing/data/export",
        { headers: orgSession.headers() }
      )
    );

    const orgExportResponse = await app.fetch(
      new Request(
        `http://localhost:4310/v1/platform/orgs/${created.organization.id}/data/export`,
        { headers: orgSession.headers() }
      )
    );

    const previewResponse = await app.fetch(
      new Request("http://localhost:4310/v1/platform/data/import/preview", {
        body: JSON.stringify({ data: Buffer.from("bad").toString("base64") }),
        headers: orgSession.headers({
          "Content-Type": "application/json",
          "X-CSRF-Token": orgSession.csrfToken,
        }),
        method: "POST",
      })
    );

    const backupStatusResponse = await app.fetch(
      new Request("http://localhost:4310/v1/platform/data/backup-status", {
        headers: orgSession.headers(),
      })
    );

    expect(exportResponse.status).toBe(403);
    expect(backupStatusResponse.status).toBe(403);
    expect(userExportResponse.status).toBe(403);
    expect(orgExportResponse.status).toBe(403);
    expect(previewResponse.status).toBe(403);
  });

  test("invalid import archive is rejected and preserves current files", async () => {
    const { app, session } = await createAdminApp();

    await mkdir(getUserConfigDir(), { recursive: true });
    await writeFile(join(getUserConfigDir(), "config.ini"), "keep");

    const response = await app.fetch(
      new Request("http://localhost:4310/v1/platform/data/import/preview", {
        body: JSON.stringify({
          data: Buffer.from("not a zip").toString("base64"),
        }),
        headers: session.headers({
          "Content-Type": "application/json",
          "X-CSRF-Token": session.csrfToken,
        }),
        method: "POST",
      })
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Invalid ZIP archive.",
    });
    await expect(
      readFile(join(getUserConfigDir(), "config.ini"), "utf8")
    ).resolves.toBe("keep");
  });

  test("platform restore releases the database before files move and reopens after", async () => {
    const calls: string[] = [];

    const { app, authService, databaseAdapter } = createMinimalHonoApp({
      agent: {
        profiles: {
          listProfiles: async () => ({ profiles: [{ id: "default" }] }),
        },
        providerConfigured: true,
      },
      onBeforeDataRestore: async () => {
        const live = await readFile(
          join(getUserConfigDir(), "config.ini"),
          "utf8"
        );

        calls.push(`release:${live}`);
      },
      onDataRestored: async () => {
        calls.push("reopen");
      },
    });

    const session = await loginPlatformAdminSession(
      app,
      authService,
      databaseAdapter
    );

    await writeFile(join(getUserConfigDir(), "config.ini"), "original");

    const archive = (
      await createNakamaDataExport({ rootDir: getUserConfigDir() })
    ).data;

    await writeFile(join(getUserConfigDir(), "config.ini"), "changed");

    const response = await app.fetch(
      new Request("http://localhost:4310/v1/platform/data/import/restore", {
        body: JSON.stringify({
          confirm: true,
          data: archive.toString("base64"),
        }),
        headers: session.headers({
          "Content-Type": "application/json",
          "X-CSRF-Token": session.csrfToken,
        }),
        method: "POST",
      })
    );

    expect(response.status).toBe(200);
    expect(calls).toEqual(["release:changed", "reopen"]);
  });

  test("a restore does not wait for an ACP agent's open tools request", async () => {
    const { app, session } = await createAdminApp();
    await writeFile(join(getUserConfigDir(), "config.ini"), "original");

    const archive = (
      await createNakamaDataExport({ rootDir: getUserConfigDir() })
    ).data;

    const chat = "org_test:restore-chat";
    setAcpToolAccess(chat, [], {});
    const url = acpMcpServerFor(chat).env[0]?.value ?? "";

    const ask = async (method: string, params = {}) => {
      const response = await app.fetch(
        new Request(url, {
          body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, params }),
          headers: { "Content-Type": "application/json" },
          method: "POST",
        })
      );

      return response.json();
    };

    try {
      const list = await ask("tools/list");

      const wait = ask("nakama/tools_change", {
        listed: list.result._meta.toolsMark,
      });

      const response = await app.fetch(
        new Request("http://localhost:4310/v1/platform/data/import/restore", {
          body: JSON.stringify({
            confirm: true,
            data: archive.toString("base64"),
          }),
          headers: session.headers({
            "Content-Type": "application/json",
            "X-CSRF-Token": session.csrfToken,
          }),
          method: "POST",
        })
      );

      expect(response.status).toBe(200);
      expect((await wait).result).toEqual({ changed: null });
    } finally {
      clearAcpToolAccess(chat);
    }
  });

  test("platform restore reopens a released database when clearing plugin workers fails", async () => {
    const calls: string[] = [];

    const { app, authService, databaseAdapter } = createMinimalHonoApp({
      agent: {
        profiles: {
          listProfiles: async () => ({ profiles: [{ id: "default" }] }),
        },
        providerConfigured: true,
      },
      onBeforeDataRestore: () => {
        calls.push("release");
      },
      onDataRestored: async () => {
        calls.push("reopen");
      },
      workerManager: {
        clearPluginWorkers: async () => {
          throw new Error("pm2 unavailable");
        },
      },
    });

    const session = await loginPlatformAdminSession(
      app,
      authService,
      databaseAdapter
    );

    await writeFile(join(getUserConfigDir(), "config.ini"), "original");

    const archive = (
      await createNakamaDataExport({ rootDir: getUserConfigDir() })
    ).data;

    const response = await app.fetch(
      new Request("http://localhost:4310/v1/platform/data/import/restore", {
        body: JSON.stringify({
          confirm: true,
          data: archive.toString("base64"),
        }),
        headers: session.headers({
          "Content-Type": "application/json",
          "X-CSRF-Token": session.csrfToken,
        }),
        method: "POST",
      })
    );

    expect(response.status).toBe(400);
    expect(calls).toEqual(["release", "reopen"]);
  });

  test("platform preview and restore reject archives over the entry limit", async () => {
    const { app, session } = await createAdminApp();

    const configPath = join(getUserConfigDir(), "config.ini");
    await writeFile(configPath, "keep");
    const archive = await createArchiveOverEntryLimit();
    const data = archive.toString("base64");

    const previewResponse = await app.fetch(
      new Request("http://localhost:4310/v1/platform/data/import/preview", {
        body: JSON.stringify({ data }),
        headers: session.headers({
          "Content-Type": "application/json",
          "X-CSRF-Token": session.csrfToken,
        }),
        method: "POST",
      })
    );

    expect(previewResponse.status).toBe(400);

    const restoreResponse = await app.fetch(
      new Request("http://localhost:4310/v1/platform/data/import/restore", {
        body: JSON.stringify({ confirm: true, data }),
        headers: session.headers({
          "Content-Type": "application/json",
          "X-CSRF-Token": session.csrfToken,
        }),
        method: "POST",
      })
    );

    expect(restoreResponse.status).toBe(400);
    await expect(readFile(configPath, "utf8")).resolves.toBe("keep");
  }, 30_000);
});
