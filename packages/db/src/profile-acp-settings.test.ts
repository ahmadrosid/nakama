import { describe, expect, test } from "bun:test";
import { createInMemoryDatabaseAdapter } from "./index";

describe("profile ACP settings", () => {
  test("reads a profile without saved settings as null", async () => {
    const db = createInMemoryDatabaseAdapter();
    const now = new Date().toISOString();

    await db.upsertProfile({
      createdAt: now,
      id: "profile_no_settings",
      isSuper: false,
      model: null,
      name: "Plain",
      orgId: "org_a",
      systemPrompt: "",
      updatedAt: now,
    });

    const saved = await db.getProfileForOrg("profile_no_settings", "org_a");
    expect(saved?.acpSettings).toBeNull();
  });
});
