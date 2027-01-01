import { sign as cryptoSign, generateKeyPairSync } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createInMemoryDatabaseAdapter,
  type DatabaseAdapter,
  type StoredOrganizationRecord,
} from "@nakama/db";
import { AuthService } from "./auth-service";
import { type OidcConfig, OidcService } from "./oidc-service";
import { OrgService } from "./org-service";

export const ISSUER = "https://pocketid.example.com";

export const CLIENT_ID = "nakama-web";

export const WEB_ORIGIN = "http://localhost:4310";

function baseConfig(overrides: Partial<OidcConfig> = {}): OidcConfig {
  return {
    adminGroups: [],
    allowedDomains: [],
    autoProvision: true,
    clientId: CLIENT_ID,
    clientSecret: "secret-value",
    disablePasswordLogin: false,
    groupsClaim: "groups",
    issuerUrl: ISSUER,
    providerName: "Pocket ID",
    requireEmailVerified: true,
    scopes: "openid email profile",
    ...overrides,
  };
}

interface TestClaims {
  aud?: string | string[];
  azp?: string;
  email?: string;
  email_verified?: boolean | string;
  exp?: number;
  groups?: string[];
  iss?: string;
  name?: string;
  nonce?: string;
  sub?: string;
}

/**
 * A minimal OIDC provider: serves discovery + JWKS, signs id_tokens with a
 * throwaway RSA key, and records every token exchange so a test can assert
 * the PKCE verifier reached the provider.
 */
export function fakeProvider(issuer = ISSUER, userInfo?: TestClaims) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });

  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "test-key" };
  const tokenRequests: URLSearchParams[] = [];
  const authorizations: string[] = [];
  const signals: (AbortSignal | null | undefined)[] = [];

  const fetchImpl = async (
    input: string | URL,
    init?: RequestInit
  ): Promise<Response> => {
    const url = String(input);
    signals.push(init?.signal);

    if (url === `${issuer}/.well-known/openid-configuration`) {
      return Response.json({
        authorization_endpoint: `${issuer}/authorize`,
        issuer,
        jwks_uri: `${issuer}/jwks`,
        token_endpoint: `${issuer}/token`,
        ...(userInfo && { userinfo_endpoint: `${issuer}/userinfo` }),
      });
    }

    if (url === `${issuer}/jwks`) {
      return Response.json({ keys: [jwk] });
    }

    if (url === `${issuer}/userinfo`) {
      return new Headers(init?.headers).get("authorization") === "Bearer at"
        ? Response.json(userInfo)
        : new Response(null, { status: 401 });
    }

    if (url === `${issuer}/token`) {
      authorizations.push(new Headers(init?.headers).get("authorization")!);
      tokenRequests.push(new URLSearchParams(String(init?.body ?? "")));

      return Response.json({ access_token: "at", id_token: currentIdToken });
    }

    return new Response("not found", { status: 404 });
  };

  let currentIdToken = "";

  const signIdToken = (claims: TestClaims): string => {
    const header = Buffer.from(
      JSON.stringify({ alg: "RS256", kid: "test-key", typ: "JWT" })
    ).toString("base64url");

    const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");

    const signature = cryptoSign(
      "RSA-SHA256",
      Buffer.from(`${header}.${payload}`),
      privateKey
    ).toString("base64url");

    currentIdToken = `${header}.${payload}.${signature}`;

    return currentIdToken;
  };

  return { authorizations, fetchImpl, signIdToken, signals, tokenRequests };
}

export function validClaims(
  subject: string,
  nonce: string,
  overrides: TestClaims = {}
) {
  return {
    aud: CLIENT_ID,
    email: `${subject}@example.com`,
    email_verified: true,
    exp: Math.floor(Date.now() / 1000) + 300,
    iss: ISSUER,
    name: `User ${subject}`,
    nonce,
    sub: subject,
    ...overrides,
  };
}

export async function seedUser(
  databaseAdapter: DatabaseAdapter,
  id: string,
  email: string,
  isPlatformAdmin = false
): Promise<void> {
  const now = new Date().toISOString();
  await databaseAdapter.createUser({
    createdAt: now,
    email,
    id,
    isPlatformAdmin,
    name: email,
    passwordHash: "x",
    updatedAt: now,
  });
}

export async function seedOrg(
  databaseAdapter: DatabaseAdapter,
  slug: string,
  overrides: Partial<StoredOrganizationRecord> = {}
): Promise<void> {
  const now = new Date().toISOString();
  await databaseAdapter.upsertOrganization({
    createdAt: now,
    id: `org_${slug}`,
    name: slug,
    slug,
    updatedAt: now,
    ...overrides,
  });
}

export async function seedInvite(
  databaseAdapter: DatabaseAdapter,
  slug: string,
  email: string
): Promise<void> {
  await databaseAdapter.createOrgInvite({
    acceptedAt: null,
    createdAt: new Date().toISOString(),
    email,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    id: `invite_${slug}`,
    invitedByUserId: "user_founder",
    orgId: `org_${slug}`,
    revokedAt: null,
    role: "member",
    tokenHash: `hash_${slug}`,
  });
}

export async function createService(
  configOverrides: Partial<OidcConfig> = {},
  provider = fakeProvider()
) {
  process.env.NAKAMA_CONFIG_DIR = await mkdtemp(
    join(tmpdir(), "nakama-oidc-service-")
  );

  const databaseAdapter = createInMemoryDatabaseAdapter();
  const authService = new AuthService();
  const orgService = new OrgService(databaseAdapter, authService);
  const config = baseConfig(configOverrides);

  const service = new OidcService(
    { authService, databaseAdapter, fetch: provider.fetchImpl, orgService },
    config
  );

  return { authService, databaseAdapter, orgService, provider, service };
}

/**
 * Drive one authorize → callback round-trip: the service parks the state, the
 * fake provider signs an id_token carrying that state's nonce, and
 * completeLogin does the exchange and verification.
 */
export async function loginOnce(
  service: OidcService,
  provider: ReturnType<typeof fakeProvider>,
  databaseAdapter: DatabaseAdapter,
  overrides: {
    claims?: TestClaims;
    subject?: string;
  } = {}
) {
  const subject = overrides.subject ?? "subject-1";
  const authorizeUrl = new URL(await service.beginLogin(WEB_ORIGIN));
  const state = authorizeUrl.searchParams.get("state")!;
  const nonce = authorizeUrl.searchParams.get("nonce")!;

  provider.signIdToken(validClaims(subject, nonce, overrides.claims ?? {}));

  const result = await service.completeLogin({ code: "auth-code", state });

  return { ...result, authorizeUrl, nonce, subject };
}
