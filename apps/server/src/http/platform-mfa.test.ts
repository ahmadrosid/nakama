import { expect, spyOn, test } from "bun:test";
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
} from "node:crypto";
import { DEMO_LOGIN_HOST } from "@nakama/core/demo-login";
import * as webauthn from "@simplewebauthn/server";
import { getMfaEncryptionKey } from "../services/mfa-config";
import {
  createTotpCode,
  encryptTotpSecret,
  generateTotpSecret,
  hashBackupCode,
} from "../services/mfa-crypto";
import { setupTestConfigDir } from "../test-config-dir";
import { createMinimalHonoApp } from "./test-app-helpers";
import {
  browserSessionFromResponse,
  loginPlatformAdminSession,
  seedOrgAdmin,
  setupFreshInstallSession,
} from "./test-session-helpers";

setupTestConfigDir("nakama-platform-mfa-test-");

test("platform admin configures MFA and login requires the user's TOTP", async () => {
  const { app, authService, databaseAdapter } = createMinimalHonoApp();

  const session = await setupFreshInstallSession(app, databaseAdapter);

  const policyResponse = await app.fetch(
    new Request("http://localhost:4310/v1/settings/mfa", {
      body: JSON.stringify({ enabled: true, required: true }),
      headers: session.headers({
        "Content-Type": "application/json",
        "X-CSRF-Token": session.csrfToken,
      }),
      method: "PUT",
    })
  );

  expect(policyResponse.status).toBe(200);
  expect(await policyResponse.json()).toMatchObject({
    enabled: true,
    enforcedRoles: ["admin", "member"],
    keyConfigured: true,
    required: true,
  });

  const demoPolicyResponse = await app.fetch(
    new Request(`http://${DEMO_LOGIN_HOST}/v1/settings/mfa`, {
      body: JSON.stringify({ enabled: false }),
      headers: session.headers({
        "Content-Type": "application/json",
        "X-CSRF-Token": session.csrfToken,
      }),
      method: "PUT",
    })
  );

  expect(demoPolicyResponse.status).toBe(403);

  const user = await databaseAdapter.getUserByEmail("admin@example.com");

  if (!user) {
    throw new Error("Expected setup user");
  }

  const unenrolledLogin = await app.fetch(
    new Request("http://localhost:4310/v1/auth/login", {
      body: JSON.stringify({
        email: "admin@example.com",
        password: "password123",
      }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    })
  );

  expect(unenrolledLogin.status).toBe(200);
  expect(await unenrolledLogin.json()).toMatchObject({
    mfaEnrolled: false,
    mfaRequired: true,
  });

  const platformSession = await loginPlatformAdminSession(
    app,
    authService,
    databaseAdapter
  );

  // Required policy covers the platform-admin flag itself, so enroll the
  // platform admin before it is used to administer the policy below.
  const platformUser = await databaseAdapter.getUserByEmail(
    "platform@example.com"
  );

  if (!platformUser) {
    throw new Error("Expected platform admin user");
  }

  await databaseAdapter.updateUserMfa(
    platformUser.id,
    {
      enabled: true,
      mfaTotpLastStep: null,
      pendingTotpSecretEnc: null,
      totpSecretEnc: encryptTotpSecret(generateTotpSecret()),
    },
    new Date().toISOString()
  );

  const memberOnlyPolicy = await app.fetch(
    new Request("http://localhost:4310/v1/settings/mfa", {
      body: JSON.stringify({ enforcedRoles: ["member"] }),
      headers: platformSession.headers(
        {
          "Content-Type": "application/json",
          "X-CSRF-Token": platformSession.csrfToken,
        },
        session.orgId
      ),
      method: "PUT",
    })
  );

  expect(memberOnlyPolicy.status).toBe(200);

  if (!session.orgId) {
    throw new Error("Expected setup organization");
  }

  await seedOrgAdmin(databaseAdapter, {
    authService,
    email: "member@example.com",
    orgId: session.orgId,
    role: "member",
    userId: "user_mfa_secondaryMember",
  });

  const secondaryMemberLogin = await app.fetch(
    new Request("http://localhost:4310/v1/auth/login", {
      body: JSON.stringify({
        email: "member@example.com",
        password: "password123",
      }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    })
  );

  expect(await secondaryMemberLogin.json()).toMatchObject({
    mfaRequired: true,
  });

  // The setup user is a platform admin, so the required policy covers it even
  // though its "admin" org role is not in enforcedRoles.
  const memberOnlyLogin = await app.fetch(
    new Request("http://localhost:4310/v1/auth/login", {
      body: JSON.stringify({
        email: "admin@example.com",
        password: "password123",
      }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    })
  );

  expect(await memberOnlyLogin.json()).toMatchObject({
    mfaRequired: true,
  });

  const adminOnlyPolicy = await app.fetch(
    new Request("http://localhost:4310/v1/settings/mfa", {
      body: JSON.stringify({ enforcedRoles: ["admin"] }),
      headers: platformSession.headers(
        {
          "Content-Type": "application/json",
          "X-CSRF-Token": platformSession.csrfToken,
        },
        session.orgId
      ),
      method: "PUT",
    })
  );

  expect(adminOnlyPolicy.status).toBe(200);
  const secret = generateTotpSecret();

  await databaseAdapter.updateUserMfa(
    user.id,
    {
      enabled: true,
      mfaTotpLastStep: null,
      pendingTotpSecretEnc: null,
      totpSecretEnc: encryptTotpSecret(secret),
    },
    new Date().toISOString()
  );
  const mfaEncryptionKey = getMfaEncryptionKey();
  await databaseAdapter.createMfaBackupCode({
    codeHash: hashBackupCode("BACKUP-123", mfaEncryptionKey),
    createdAt: new Date().toISOString(),
    id: "backup-123",
    usedAt: null,
    userId: user.id,
  });

  const missingCode = await app.fetch(
    new Request("http://localhost:4310/v1/auth/login", {
      body: JSON.stringify({
        email: "admin@example.com",
        password: "password123",
      }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    })
  );

  expect(missingCode.status).toBe(401);

  // One code for both logins: a new one is valid when the 30 s step changes.
  const mfaCode = createTotpCode(secret);

  const validCode = await app.fetch(
    new Request("http://localhost:4310/v1/auth/login", {
      body: JSON.stringify({
        email: "admin@example.com",
        mfaCode,
        password: "password123",
      }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    })
  );

  expect(validCode.status).toBe(200);

  const replayedCode = await app.fetch(
    new Request("http://localhost:4310/v1/auth/login", {
      body: JSON.stringify({
        email: "admin@example.com",
        mfaCode,
        password: "password123",
      }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    })
  );

  expect(replayedCode.status).toBe(401);

  const backupLogin = await app.fetch(
    new Request("http://localhost:4310/v1/auth/login", {
      body: JSON.stringify({
        backupCode: "BACKUP-123",
        email: "admin@example.com",
        password: "password123",
      }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    })
  );

  expect(backupLogin.status).toBe(200);

  const reusedBackupLogin = await app.fetch(
    new Request("http://localhost:4310/v1/auth/login", {
      body: JSON.stringify({
        backupCode: "BACKUP-123",
        email: "admin@example.com",
        password: "password123",
      }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    })
  );

  expect(reusedBackupLogin.status).toBe(401);
  expect(await reusedBackupLogin.json()).toMatchObject({
    error: "Backup code is invalid or has already been used.",
  });
  await databaseAdapter.createMfaBackupCode({
    codeHash: hashBackupCode("DISABLE-BACKUP", mfaEncryptionKey),
    createdAt: new Date().toISOString(),
    id: "disable-backup",
    usedAt: null,
    userId: user.id,
  });
  await databaseAdapter.createMfaBackupCode({
    codeHash: hashBackupCode("STALE-BACKUP", mfaEncryptionKey),
    createdAt: new Date().toISOString(),
    id: "stale-backup",
    usedAt: null,
    userId: user.id,
  });

  const disableResponse = await app.fetch(
    new Request("http://localhost:4310/v1/auth/mfa/disable", {
      body: JSON.stringify({ backupCode: "DISABLE-BACKUP" }),
      headers: session.headers({
        "Content-Type": "application/json",
        "X-CSRF-Token": session.csrfToken,
      }),
      method: "POST",
    })
  );

  expect(disableResponse.status).toBe(200);
  expect(
    await databaseAdapter.consumeMfaBackupCode(
      user.id,
      hashBackupCode("STALE-BACKUP", mfaEncryptionKey),
      new Date().toISOString()
    )
  ).toBe(false);

  const startResponse = await app.fetch(
    new Request("http://localhost:4310/v1/auth/mfa/totp/start", {
      headers: session.headers({ "X-CSRF-Token": session.csrfToken }),
      method: "POST",
    })
  );

  expect(startResponse.status).toBe(200);
  // SAFETY: The test checks this response against the endpoint contract asserted below.
  const startBody = (await startResponse.json()) as { secret: string };
  const pendingUser = await databaseAdapter.getUserById(user.id);
  expect(pendingUser?.mfaTotpSecretEnc).toBeNull();
  expect(pendingUser?.mfaTotpPendingSecretEnc).toBeTruthy();

  const verifyResponse = await app.fetch(
    new Request("http://localhost:4310/v1/auth/mfa/totp/verify", {
      body: JSON.stringify({ code: createTotpCode(startBody.secret) }),
      headers: session.headers({
        "Content-Type": "application/json",
        "X-CSRF-Token": session.csrfToken,
      }),
      method: "POST",
    })
  );

  expect(verifyResponse.status).toBe(200);
  const enrolledUser = await databaseAdapter.getUserById(user.id);
  expect(enrolledUser?.mfaTotpSecretEnc).toBeTruthy();
  expect(enrolledUser?.mfaTotpPendingSecretEnc).toBeNull();
  // SAFETY: The test checks this response against the endpoint contract asserted below.
  const verifyBody = (await verifyResponse.json()) as { backupCodes: string[] };

  const staleBackupLogin = await app.fetch(
    new Request("http://localhost:4310/v1/auth/login", {
      body: JSON.stringify({
        backupCode: "STALE-BACKUP",
        email: "admin@example.com",
        password: "password123",
      }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    })
  );

  expect(staleBackupLogin.status).toBe(401);
  expect(await staleBackupLogin.json()).toMatchObject({
    error: "Backup code is invalid or has already been used.",
  });

  const disableWithBackupResponse = await app.fetch(
    new Request("http://localhost:4310/v1/auth/mfa/disable", {
      body: JSON.stringify({ backupCode: verifyBody.backupCodes[0] }),
      headers: session.headers({
        "Content-Type": "application/json",
        "X-CSRF-Token": session.csrfToken,
      }),
      method: "POST",
    })
  );

  expect(disableWithBackupResponse.status).toBe(200);
});

test("blocks a platform admin without an organization until MFA is enrolled", async () => {
  const { app, authService, databaseAdapter } = createMinimalHonoApp();

  const setupSession = await setupFreshInstallSession(app, databaseAdapter);

  const policyResponse = await app.fetch(
    new Request("http://localhost:4310/v1/settings/mfa", {
      body: JSON.stringify({ enabled: true, required: true }),
      headers: setupSession.headers({
        "Content-Type": "application/json",
        "X-CSRF-Token": setupSession.csrfToken,
      }),
      method: "PUT",
    })
  );

  expect(policyResponse.status).toBe(200);

  // No organization membership at all: the platform-admin flag is the only
  // authority this session carries.
  const platformSession = await loginPlatformAdminSession(
    app,
    authService,
    databaseAdapter
  );

  const platformUser = await databaseAdapter.getUserByEmail(
    "platform@example.com"
  );

  if (!platformUser) {
    throw new Error("Expected platform admin user");
  }

  expect(
    await databaseAdapter.listUserOrganizations(platformUser.id)
  ).toHaveLength(0);

  const blockedOrgs = await app.fetch(
    new Request("http://localhost:4310/v1/platform/orgs", {
      headers: platformSession.headers(),
    })
  );

  expect(blockedOrgs.status).toBe(403);
  expect(await blockedOrgs.json()).toMatchObject({
    error: "Complete MFA enrollment before accessing this resource.",
  });

  const blockedOrgCreate = await app.fetch(
    new Request("http://localhost:4310/v1/platform/orgs", {
      body: JSON.stringify({ name: "Should Not Exist", slug: "nope" }),
      headers: platformSession.headers({
        "Content-Type": "application/json",
        "X-CSRF-Token": platformSession.csrfToken,
      }),
      method: "POST",
    })
  );

  expect(blockedOrgCreate.status).toBe(403);

  const startResponse = await app.fetch(
    new Request("http://localhost:4310/v1/auth/mfa/totp/start", {
      headers: platformSession.headers({
        "X-CSRF-Token": platformSession.csrfToken,
      }),
      method: "POST",
    })
  );

  expect(startResponse.status).toBe(200);
  // SAFETY: The test checks this response against the endpoint contract asserted below.
  const startBody = (await startResponse.json()) as { secret: string };

  const verifyResponse = await app.fetch(
    new Request("http://localhost:4310/v1/auth/mfa/totp/verify", {
      body: JSON.stringify({ code: createTotpCode(startBody.secret) }),
      headers: platformSession.headers({
        "Content-Type": "application/json",
        "X-CSRF-Token": platformSession.csrfToken,
      }),
      method: "POST",
    })
  );

  expect(verifyResponse.status).toBe(200);

  const allowedOrgs = await app.fetch(
    new Request("http://localhost:4310/v1/platform/orgs", {
      headers: platformSession.headers(),
    })
  );

  expect(allowedOrgs.status).toBe(200);
  // SAFETY: The test checks this response against the endpoint contract asserted below.
  expect(
    (await allowedOrgs.json()) as { organizations: unknown[] }
  ).toMatchObject({
    organizations: expect.any(Array),
  });
});

test("MFA enrollment and disable revoke other browser sessions", async () => {
  const { app, databaseAdapter } = createMinimalHonoApp();

  const current = await setupFreshInstallSession(app, databaseAdapter);

  const policyResponse = await app.fetch(
    new Request("http://localhost:4310/v1/settings/mfa", {
      body: JSON.stringify({ enabled: true }),
      headers: current.headers({
        "Content-Type": "application/json",
        "X-CSRF-Token": current.csrfToken,
      }),
      method: "PUT",
    })
  );

  expect(policyResponse.status).toBe(200);

  const enrollmentStart = await app.fetch(
    new Request("http://localhost:4310/v1/auth/mfa/totp/start", {
      headers: current.headers({ "X-CSRF-Token": current.csrfToken }),
      method: "POST",
    })
  );

  expect(enrollmentStart.status).toBe(200);
  // SAFETY: The test checks this response against the endpoint contract asserted below.
  const enrollmentBody = (await enrollmentStart.json()) as { secret: string };

  const oldSessionResponse = await app.fetch(
    new Request("http://localhost:4310/v1/auth/login", {
      body: JSON.stringify({
        email: "admin@example.com",
        password: "password123",
      }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    })
  );

  expect(oldSessionResponse.status).toBe(200);
  const oldSession = browserSessionFromResponse(oldSessionResponse);

  const enrollment = await app.fetch(
    new Request("http://localhost:4310/v1/auth/mfa/totp/verify", {
      body: JSON.stringify({ code: createTotpCode(enrollmentBody.secret) }),
      headers: current.headers({
        "Content-Type": "application/json",
        "X-CSRF-Token": current.csrfToken,
      }),
      method: "POST",
    })
  );

  expect(enrollment.status).toBe(200);

  // SAFETY: The test checks this response against the endpoint contract asserted below.
  const enrollmentResult = (await enrollment.json()) as {
    backupCodes: string[];
  };

  expect(
    (
      await app.fetch(
        new Request("http://localhost:4310/v1/auth/me", {
          headers: oldSession.headers(),
        })
      )
    ).status
  ).toBe(401);
  expect(
    (
      await app.fetch(
        new Request("http://localhost:4310/v1/auth/me", {
          headers: current.headers(),
        })
      )
    ).status
  ).toBe(200);

  const sessionAfterEnrollment = await app.fetch(
    new Request("http://localhost:4310/v1/auth/login", {
      body: JSON.stringify({
        backupCode: enrollmentResult.backupCodes[0],
        email: "admin@example.com",
        password: "password123",
      }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    })
  );

  expect(sessionAfterEnrollment.status).toBe(200);
  const sessionToRevoke = browserSessionFromResponse(sessionAfterEnrollment);

  const disable = await app.fetch(
    new Request("http://localhost:4310/v1/auth/mfa/disable", {
      body: JSON.stringify({ backupCode: enrollmentResult.backupCodes[1] }),
      headers: current.headers({
        "Content-Type": "application/json",
        "X-CSRF-Token": current.csrfToken,
      }),
      method: "POST",
    })
  );

  expect(disable.status).toBe(200);
  expect(
    (
      await app.fetch(
        new Request("http://localhost:4310/v1/auth/me", {
          headers: sessionToRevoke.headers(),
        })
      )
    ).status
  ).toBe(401);
  expect(
    (
      await app.fetch(
        new Request("http://localhost:4310/v1/auth/me", {
          headers: current.headers(),
        })
      )
    ).status
  ).toBe(200);
});

test("malformed passkey credentials cannot change authentication factors", async () => {
  const { app, databaseAdapter } = createMinimalHonoApp();
  const session = await setupFreshInstallSession(app, databaseAdapter);
  const user = await databaseAdapter.getUserByEmail("admin@example.com");

  if (!user) {
    throw new Error("Expected setup user");
  }

  const before = await databaseAdapter.listPasskeys(user.id);

  for (const credential of [
    {},
    { id: 7 },
    {
      clientExtensionResults: {},
      id: "fake",
      rawId: "fake",
      response: { clientDataJSON: 7 },
      type: "public-key",
    },
  ]) {
    const login = await app.fetch(
      new Request("http://localhost:4310/v1/auth/login", {
        body: JSON.stringify({
          email: user.email,
          passkey: credential,
          passkeyChallenge: "fake",
        }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      })
    );

    expect(login.status).toBe(400);

    const enrollment = await app.fetch(
      new Request("http://localhost:4310/v1/auth/mfa/passkey/verify", {
        body: JSON.stringify({ challenge: "fake", credential }),
        headers: session.headers({
          "Content-Type": "application/json",
          "X-CSRF-Token": session.csrfToken,
        }),
        method: "POST",
      })
    );

    expect(enrollment.status).toBe(400);

    const removal = await app.fetch(
      new Request("http://localhost:4310/v1/auth/mfa/passkey/disable", {
        body: JSON.stringify({ challenge: "fake", credential }),
        headers: session.headers({
          "Content-Type": "application/json",
          "X-CSRF-Token": session.csrfToken,
        }),
        method: "POST",
      })
    );

    expect(removal.status).toBe(400);
  }

  expect(await databaseAdapter.listPasskeys(user.id)).toEqual(before);
  expect((await databaseAdapter.getUserById(user.id))?.mfaEnabled).toBe(false);

  const unknownCredential = await app.fetch(
    new Request("http://localhost:4310/v1/auth/login", {
      body: JSON.stringify({
        email: user.email,
        passkey: {
          clientExtensionResults: { credProps: { rk: true } },
          id: "fake",
          rawId: "fake",
          response: {
            authenticatorData: "fake",
            clientDataJSON: "fake",
            signature: "fake",
          },
          type: "public-key",
        },
        passkeyChallenge: "fake",
      }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    })
  );

  expect(unknownCredential.status).toBe(401);
});

test("an enrolled TOTP is not replaced without disabling it first", async () => {
  const { app, databaseAdapter } = createMinimalHonoApp();
  const current = await setupFreshInstallSession(app, databaseAdapter);

  const post = (
    path: string,
    body?: { code?: string; enabled?: boolean },
    method = "POST"
  ) =>
    app.fetch(
      new Request(`http://localhost:4310${path}`, {
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: current.headers({
          "Content-Type": "application/json",
          "X-CSRF-Token": current.csrfToken,
        }),
        method,
      })
    );

  expect(
    (await post("/v1/settings/mfa", { enabled: true }, "PUT")).status
  ).toBe(200);

  const start = await post("/v1/auth/mfa/totp/start");
  expect(start.status).toBe(200);
  // SAFETY: The test checks this response against the endpoint contract asserted below.
  const { secret } = (await start.json()) as { secret: string };
  expect(
    (await post("/v1/auth/mfa/totp/verify", { code: createTotpCode(secret) }))
      .status
  ).toBe(200);

  const user = await databaseAdapter.getUserByEmail("admin@example.com");
  expect(user?.mfaEnabled).toBe(true);

  expect((await post("/v1/auth/mfa/totp/start")).status).toBe(409);

  // A pending secret left on an enrolled user still cannot be activated.
  const now = new Date().toISOString();
  const other = encryptTotpSecret(generateTotpSecret());
  await databaseAdapter.setPendingMfaSecret(user!.id, other, now);
  expect(await databaseAdapter.activateUserMfa(user!.id, other, 1, now)).toBe(
    false
  );
  expect((await databaseAdapter.getUserById(user!.id))?.mfaTotpSecretEnc).toBe(
    user?.mfaTotpSecretEnc
  );
});

/** A passkey made in software: attestation "none", P-256. */
function createSoftwarePasskey(origin: string) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });

  const jwk = publicKey.export({ format: "jwk" });
  const rawId = randomBytes(32);
  const id = rawId.toString("base64url");

  const sha256 = (data: Buffer | string) =>
    createHash("sha256").update(data).digest();

  const rpIdHash = sha256(new URL(origin).hostname);

  const clientData = (type: string, challenge: string) =>
    Buffer.from(JSON.stringify({ challenge, origin, type }));

  const credential = (response: Record<string, Buffer>) => ({
    clientExtensionResults: {},
    id,
    rawId: id,
    response: Object.fromEntries(
      Object.entries(response).map(([key, value]) => [
        key,
        value.toString("base64url"),
      ])
    ),
    type: "public-key",
  });

  return {
    authenticate: (challenge: string, counter: number) => {
      const clientDataJSON = clientData("webauthn.get", challenge);

      const authenticatorData = Buffer.concat([
        rpIdHash,
        Buffer.from([0x05, 0, 0, 0, counter]),
      ]);

      return credential({
        authenticatorData,
        clientDataJSON,
        signature: sign(
          "sha256",
          Buffer.concat([authenticatorData, sha256(clientDataJSON)]),
          privateKey
        ),
      });
    },
    register: (challenge: string) => {
      const authData = Buffer.concat([
        rpIdHash,
        Buffer.from([0x45, 0, 0, 0, 0]),
        Buffer.alloc(16),
        Buffer.from([0, rawId.length]),
        rawId,
        // COSE key: EC2, ES256, P-256, x, y
        Buffer.from("a5010203262001215820", "hex"),
        Buffer.from(jwk.x ?? "", "base64url"),
        Buffer.from("225820", "hex"),
        Buffer.from(jwk.y ?? "", "base64url"),
      ]);

      return credential({
        attestationObject: Buffer.concat([
          Buffer.from("\u00a3cfmtdnonegattStmt\u00a0hauthData", "latin1"),
          Buffer.from([0x58, authData.length]),
          authData,
        ]),
        clientDataJSON: clientData("webauthn.create", challenge),
      });
    },
  };
}

type SoftwareCredential = ReturnType<
  ReturnType<typeof createSoftwarePasskey>["register"]
>;

type MfaRequestBody = {
  backupCode?: string;
  challenge?: string;
  code?: string;
  credential?: SoftwareCredential;
  enabled?: boolean;
  mfaCode?: string;
  passkey?: SoftwareCredential;
  passkeyChallenge?: string;
};

test("adding a passkey to an enrolled account needs an existing factor", async () => {
  const origin = "http://localhost:4310";
  const { app, databaseAdapter } = createMinimalHonoApp();
  const current = await setupFreshInstallSession(app, databaseAdapter);

  const send = (path: string, body?: MfaRequestBody, method = "POST") =>
    app.fetch(
      new Request(`${origin}${path}`, {
        body: body && JSON.stringify(body),
        headers: current.headers({
          "Content-Type": "application/json",
          "X-CSRF-Token": current.csrfToken,
        }),
        method,
      })
    );

  const startPasskey = (body?: MfaRequestBody) =>
    send("/v1/auth/mfa/passkey/start", body);

  await send("/v1/settings/mfa", { enabled: true }, "PUT");

  // No factor yet: nothing to prove, and an old client sends no body.
  const early = await startPasskey();
  expect(early.status).toBe(200);
  // SAFETY: The test checks this response against the endpoint contract asserted below.
  const earlySetup = (await early.json()) as { challenge: string };

  const start = await send("/v1/auth/mfa/totp/start");
  // SAFETY: The test checks this response against the endpoint contract asserted below.
  const { secret } = (await start.json()) as { secret: string };

  const enrolled = await send("/v1/auth/mfa/totp/verify", {
    code: createTotpCode(secret),
  });

  expect(enrolled.status).toBe(200);
  // SAFETY: The test checks this response against the endpoint contract asserted below.
  const { backupCodes } = (await enrolled.json()) as { backupCodes: string[] };

  // The passkey setup from before the TOTP is void.
  expect(
    (
      await send("/v1/auth/mfa/passkey/verify", {
        challenge: earlySetup.challenge,
        credential: createSoftwarePasskey(origin).register(
          earlySetup.challenge
        ),
      })
    ).status
  ).toBe(400);

  expect((await startPasskey({})).status).toBe(401);
  expect((await startPasskey({ mfaCode: "000000" })).status).toBe(401);
  expect((await startPasskey({ backupCode: "wrong" })).status).toBe(401);

  const withBackupCode = { backupCode: backupCodes[0] };
  expect((await startPasskey(withBackupCode)).status).toBe(200);
  expect((await startPasskey(withBackupCode)).status).toBe(401);

  // The next step, because enrollment used the current one.
  const withTotp = await startPasskey({
    mfaCode: createTotpCode(secret, Date.now() + 30_000),
  });

  expect(withTotp.status).toBe(200);

  const passkey = createSoftwarePasskey(origin);
  // SAFETY: The test checks this response against the endpoint contract asserted below.
  const registration = (await withTotp.json()) as { challenge: string };
  expect(
    (
      await send("/v1/auth/mfa/passkey/verify", {
        challenge: registration.challenge,
        credential: passkey.register(registration.challenge),
      })
    ).status
  ).toBe(200);

  // With the passkey as the only factor, a new one still needs it.
  expect(
    (await send("/v1/auth/mfa/disable", { backupCode: backupCodes[1] })).status
  ).toBe(200);
  expect((await startPasskey({})).status).toBe(401);

  const options = await send("/v1/auth/passkey/login/options", {});
  // SAFETY: The test checks this response against the endpoint contract asserted below.
  const { challenge } = (await options.json()) as { challenge: string };
  expect(
    (
      await startPasskey({
        passkey: passkey.authenticate(challenge, 1),
        passkeyChallenge: challenge,
      })
    ).status
  ).toBe(200);

  // Adding a TOTP asks for the passkey or a backup code too.
  const startTotp = (body: MfaRequestBody) =>
    send("/v1/auth/mfa/totp/start", body);

  expect((await startTotp({})).status).toBe(401);
  expect((await startTotp({ backupCode: "wrong" })).status).toBe(401);
  expect((await startTotp({ backupCode: backupCodes[2] })).status).toBe(200);

  const totpOptions = await send("/v1/auth/passkey/login/options", {});
  // SAFETY: The test checks this response against the endpoint contract asserted below.
  const totpProof = (await totpOptions.json()) as { challenge: string };
  expect(
    (
      await startTotp({
        passkey: passkey.authenticate(totpProof.challenge, 2),
        passkeyChallenge: totpProof.challenge,
      })
    ).status
  ).toBe(200);
});

test("a TOTP turned on while a passkey setup starts must be proved", async () => {
  const { app, databaseAdapter } = createMinimalHonoApp();
  const current = await setupFreshInstallSession(app, databaseAdapter);

  const send = (path: string, body: MfaRequestBody, method = "POST") =>
    app.fetch(
      new Request(`http://localhost:4310${path}`, {
        body: JSON.stringify(body),
        headers: current.headers({
          "Content-Type": "application/json",
          "X-CSRF-Token": current.csrfToken,
        }),
        method,
      })
    );

  await send("/v1/settings/mfa", { enabled: true }, "PUT");

  const totp = await send("/v1/auth/mfa/totp/start", {});
  // SAFETY: The test checks this response against the endpoint contract asserted below.
  const { secret } = (await totp.json()) as { secret: string };

  // Turns TOTP on while passkey/start builds its options.
  const buildOptions = webauthn.generateRegistrationOptions;
  let enrolled: Response | undefined;

  const spy = spyOn(webauthn, "generateRegistrationOptions").mockImplementation(
    async (options) => {
      enrolled = await send("/v1/auth/mfa/totp/verify", {
        code: createTotpCode(secret),
      });

      return buildOptions(options);
    }
  );

  try {
    const start = await send("/v1/auth/mfa/passkey/start", {});
    expect(enrolled?.status).toBe(200);
    expect(start.status).toBe(401);
  } finally {
    spy.mockRestore();
  }
});

test("other setups from before the first passkey are void", async () => {
  const origin = "http://localhost:4310";
  const { app, databaseAdapter } = createMinimalHonoApp();
  const current = await setupFreshInstallSession(app, databaseAdapter);

  const send = (path: string, body: MfaRequestBody, method = "POST") =>
    app.fetch(
      new Request(`${origin}${path}`, {
        body: JSON.stringify(body),
        headers: current.headers({
          "Content-Type": "application/json",
          "X-CSRF-Token": current.csrfToken,
        }),
        method,
      })
    );

  await send("/v1/settings/mfa", { enabled: true }, "PUT");

  const totp = await send("/v1/auth/mfa/totp/start", {});
  // SAFETY: The test checks this response against the endpoint contract asserted below.
  const { secret } = (await totp.json()) as { secret: string };
  const other = await send("/v1/auth/mfa/passkey/start", {});
  // SAFETY: The test checks this response against the endpoint contract asserted below.
  const otherSetup = (await other.json()) as { challenge: string };
  const start = await send("/v1/auth/mfa/passkey/start", {});
  // SAFETY: The test checks this response against the endpoint contract asserted below.
  const { challenge } = (await start.json()) as { challenge: string };
  expect(
    (
      await send("/v1/auth/mfa/passkey/verify", {
        challenge,
        credential: createSoftwarePasskey(origin).register(challenge),
      })
    ).status
  ).toBe(200);

  expect(
    (await send("/v1/auth/mfa/totp/verify", { code: createTotpCode(secret) }))
      .status
  ).toBe(400);
  expect(
    (
      await send("/v1/auth/mfa/passkey/verify", {
        challenge: otherSetup.challenge,
        credential: createSoftwarePasskey(origin).register(
          otherSetup.challenge
        ),
      })
    ).status
  ).toBe(400);
});
