// SPDX-License-Identifier: Elastic-2.0
import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { signLicense } from "../../scripts/license-key";
import {
  ORG_ID,
  PASSWORD,
  setupCustomRoles,
} from "../http/routes/custom-roles-test-fixtures";
import { loginUserSession, seedOrgAdmin } from "../http/test-session-helpers";
import { updateMfaPolicy } from "../services/mfa-config";
import { setupTestConfigDir } from "../test-config-dir";
import {
  hasEnterpriseLicense,
  readLicense,
  saveLicenseKey,
} from "./license-key";

setupTestConfigDir("nakama-license-test-");

const NOW = Date.parse("2026-06-01T00:00:00.000Z");

const LICENSE = { customer: "Acme", expiresAt: "2026-12-31T23:59:59.999Z" };

function makeKeys() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");

  return {
    privateKey,
    publicKey: publicKey
      .export({ format: "der", type: "spki" })
      .toString("base64"),
  };
}

describe("license key", () => {
  test("is valid until it ends", () => {
    const { privateKey, publicKey } = makeKeys();
    const key = signLicense(LICENSE, privateKey);

    expect(readLicense(` ${key}\n`, publicKey, NOW)).toEqual({
      license: LICENSE,
      status: "valid",
    });
    expect(
      readLicense(key, publicKey, Date.parse(LICENSE.expiresAt)).status
    ).toBe("expired");
  });

  test("is refused when changed, signed by another key, or not a license", () => {
    const { privateKey, publicKey } = makeKeys();
    const key = signLicense(LICENSE, privateKey);
    const [payload, signature] = key.split(".");

    const longer = Buffer.from(
      JSON.stringify({ ...LICENSE, expiresAt: "2099-12-31T23:59:59.999Z" })
    ).toString("base64url");

    for (const bad of [
      `${longer}.${signature}`,
      `${payload}.`,
      payload!,
      `${key}.x`,
      "not-a-key",
      signLicense(LICENSE, makeKeys().privateKey),
      signLicense({ ...LICENSE, expiresAt: "never" }, privateKey),
    ]) {
      expect([bad, readLicense(bad, publicKey, NOW).status]).toEqual([
        bad,
        "invalid",
      ]);
    }

    // A build with no public key accepts nothing.
    expect(readLicense(key, "", NOW).status).toBe("invalid");
    expect(readLicense("", publicKey, NOW).status).toBe("missing");
  });
});

describe("saving a key", () => {
  const save = "/v1/settings/license";

  test("turns the license on at once and survives other settings", async () => {
    const { privateKey, publicKey } = makeKeys();
    const live = { ...LICENSE, expiresAt: "2999-12-31T23:59:59.999Z" };

    expect(await hasEnterpriseLicense(publicKey)).toBe(false);
    expect(
      await saveLicenseKey(` ${signLicense(live, privateKey)}\n`, publicKey)
    ).toEqual(live);
    await updateMfaPolicy({ enabled: false });
    expect(await hasEnterpriseLicense(publicKey)).toBe(true);

    // A key that is refused leaves the saved one in place.
    const ended = { ...LICENSE, expiresAt: "2020-01-01T00:00:00.000Z" };

    for (const bad of ["nope", signLicense(ended, privateKey)]) {
      await expect(saveLicenseKey(bad, publicKey)).rejects.toMatchObject({
        status: 400,
      });
    }

    expect(await hasEnterpriseLicense(publicKey)).toBe(true);
  });

  test("is for platform admins only", async () => {
    const { admin, app, authService, call, db } = await setupCustomRoles();
    expect((await call(admin, "PUT", save, { key: "nope" })).status).toBe(403);

    await seedOrgAdmin(db, {
      authService,
      email: "owner@example.com",
      isPlatformAdmin: true,
      orgId: ORG_ID,
      userId: "user_owner",
    });

    const owner = await loginUserSession(
      app,
      "owner@example.com",
      PASSWORD,
      ORG_ID
    );

    expect((await call(owner, "PUT", save, { key: "nope" })).status).toBe(400);
  });
});

describe("custom roles without a license", () => {
  const roles = `/v1/orgs/${ORG_ID}/roles`;
  const pat = `/v1/orgs/${ORG_ID}/members/user_pat`;

  test("cannot be made or given", async () => {
    const { addRole, admin, call, db } = await setupCustomRoles(undefined, () =>
      hasEnterpriseLicense()
    );

    await addRole("role_auditor", ["audit.read"]);

    for (const [method, path, body] of [
      ["POST", roles, { name: "New", permissions: [] }],
      ["PATCH", `${roles}/role_auditor`, { name: "New", permissions: [] }],
      ["PATCH", pat, { customRoleId: "role_auditor" }],
      [
        "POST",
        `/v1/orgs/${ORG_ID}/invites`,
        { customRoleId: "role_auditor", email: "a@x.test", role: "member" },
      ],
      [
        "POST",
        `/v1/orgs/${ORG_ID}/members`,
        {
          customRoleId: "role_auditor",
          email: "a@x.test",
          name: "A",
          role: "member",
        },
      ],
    ] as const) {
      expect([
        method,
        path,
        (await call(admin, method, path, body)).status,
      ]).toEqual([method, path, 403]);
    }

    expect(await (await call(admin, "GET", roles)).json()).toEqual({
      licensed: false,
      roles: [
        {
          id: "role_auditor",
          name: "role_auditor",
          permissions: ["audit.read"],
        },
      ],
    });
    expect((await db.getOrgMember(ORG_ID, "user_pat"))?.customRoleId).toBe(
      null
    );
  });

  test("keep their limits when a license ends, and can be removed", async () => {
    let licensed = true;

    const {
      admin,
      call,
      db,
      pat: session,
    } = await setupCustomRoles(["audit.read"], async () => licensed);

    licensed = false;

    const audit = `/v1/orgs/${ORG_ID}/audit-events`;
    const create = { name: "New" };
    expect((await call(session, "GET", audit)).status).toBe(200);
    expect((await call(session, "POST", "/v1/profiles", create)).status).toBe(
      403
    );

    // The edit form sends the unchanged role with a new name.
    expect(
      (
        await call(admin, "PATCH", pat, {
          customRoleId: "role_pat",
          name: "Pat",
          role: "member",
        })
      ).status
    ).toBe(200);
    expect((await db.getOrgMember(ORG_ID, "user_pat"))?.customRoleId).toBe(
      "role_pat"
    );

    expect(
      (await call(admin, "PATCH", pat, { customRoleId: null, role: "member" }))
        .status
    ).toBe(200);
    expect((await call(admin, "DELETE", `${roles}/role_pat`)).status).toBe(204);
    expect((await call(session, "GET", audit)).status).toBe(403);
  });
});
