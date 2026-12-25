import { timingSafeEqual } from "node:crypto";
import {
  discoverOAuthProtectedResourceMetadata,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
} from "@modelcontextprotocol/sdk/client/auth.js";
import type {
  OAuthClientInformationFull,
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import {
  OAuthClientInformationFullSchema,
  OAuthTokensSchema,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import type { McpHttpConfig } from "@nakama/core";
import { nanoid } from "@nakama/core";
import type { StoredMcpServerRecord } from "@nakama/db";
import { z } from "zod";
import { fetchNotLinkLocal } from "./mcp-fetch";

/**
 * OAuth grant for one HTTP MCP server. It lives inside the server's config
 * blob, which `redactMcpConfig` narrows to `url` and `headers`, so tokens never
 * reach an API response.
 */
export interface McpOAuthGrant {
  authorizationStartedAt?: number;
  authorizationUrl?: string;
  /** The token exchange repeats the redirect URI used to start this flow. */
  callbackBaseUrl?: string;
  clientInformation?: OAuthClientInformationFull;
  codeVerifier?: string;
  state?: string;
  tokens?: OAuthTokens;
}

export type StoredMcpHttpConfig = McpHttpConfig & { oauth?: McpOAuthGrant };

const StoredOAuthConfigSchema = z.object({
  oauth: z
    .object({
      authorizationStartedAt: z.number().int().nonnegative().optional(),
      authorizationUrl: z.url().optional(),
      callbackBaseUrl: z.string().optional(),
      clientInformation: OAuthClientInformationFullSchema.optional(),
      codeVerifier: z.string().optional(),
      state: z.string().optional(),
      tokens: OAuthTokensSchema.optional(),
    })
    .optional(),
});

export function readMcpOAuthGrant(
  config: StoredMcpServerRecord["config"]
): McpOAuthGrant | undefined {
  const parsed = StoredOAuthConfigSchema.safeParse(config);

  return parsed.success ? parsed.data.oauth : undefined;
}

/** Serves the client metadata document of an install with a public HTTPS URL. */
export const MCP_OAUTH_CLIENT_METADATA_PATH = "/v1/mcp/oauth/client";

/** One callback for every server, so one metadata document can list it. */
export const MCP_OAUTH_SHARED_CALLBACK_PATH = "/v1/mcp/oauth/client/callback";

/**
 * A provider cannot fetch a document from a local install, so those share the
 * one published from `docs/website/public/oauth/client-metadata.json`.
 */
const LOCAL_CLIENT_METADATA_URL =
  "https://ahmadrosid.github.io/nakama/oauth/client-metadata.json";

/** Hosts the published document lists. */
const LOCAL_CLIENT_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The URL that is Nakama's `client_id` at a provider which reads client
 * metadata documents instead of registering clients. Undefined when no
 * document covers this origin.
 */
function clientMetadataUrlFor(callbackBaseUrl: string): string | undefined {
  const { hostname, protocol } = new URL(callbackBaseUrl);

  if (LOCAL_CLIENT_HOSTS.has(hostname)) {
    return protocol === "http:" ? LOCAL_CLIENT_METADATA_URL : undefined;
  }

  return protocol === "https:"
    ? joinBaseUrl(callbackBaseUrl, MCP_OAUTH_CLIENT_METADATA_PATH)
    : undefined;
}

/** The document this install serves, if it is the one its `client_id` names. */
export function mcpOAuthClientMetadataDocument(
  callbackBaseUrl: string
): (OAuthClientMetadata & { client_id: string }) | undefined {
  // A client_id is always https, but a proxy that ends TLS without sending
  // X-Forwarded-Proto makes the request that reads it look like http.
  const publicBaseUrl = callbackBaseUrl.replace(/^http:/i, "https:");
  const clientId = clientMetadataUrlFor(publicBaseUrl);

  if (!clientId) {
    return;
  }

  return {
    ...clientMetadataFor(
      joinBaseUrl(publicBaseUrl, MCP_OAUTH_SHARED_CALLBACK_PATH)
    ),
    client_id: clientId,
    token_endpoint_auth_method: "none",
  };
}

function clientMetadataFor(redirectUrl: string): OAuthClientMetadata {
  return {
    client_name: "Nakama",
    grant_types: ["authorization_code", "refresh_token"],
    redirect_uris: [redirectUrl],
    response_types: ["code"],
  };
}

function joinBaseUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/$/, "")}${path}`;
}

/** The shared callback has no server id in its path, so the state carries it. */
export function serverIdFromOAuthState(state: string): string | undefined {
  return state.slice(0, Math.max(0, state.lastIndexOf("."))) || undefined;
}

/** A stalled well-known endpoint must not hold a Test connection open (#326). */
const OAUTH_PROBE_TIMEOUT_MS = 5000;

/** How long a repeated Sign in hands back the same link. */
const OAUTH_FLOW_TTL_MS = 10 * 60_000;

/** Consent can outlast the link reuse window, so the callback gets longer. */
const OAUTH_CALLBACK_TTL_MS = 30 * 60_000;

/**
 * Whether a server that refused us speaks OAuth, decided by the RFC 9728
 * metadata the MCP authorization spec requires it to publish. Reading it off
 * the error text instead would call every 401 an OAuth server, including a
 * plain bad API key.
 */
export async function serverAdvertisesOAuth(url: string): Promise<boolean> {
  try {
    await discoverOAuthProtectedResourceMetadata(
      url,
      undefined,
      (input, init) =>
        fetchNotLinkLocal(input, {
          ...init,
          signal: AbortSignal.timeout(OAUTH_PROBE_TIMEOUT_MS),
        })
    );

    return true;
  } catch {
    return false;
  }
}

/**
 * The client half of the MCP authorization spec, persisted per server record.
 *
 * Nakama is not the user agent, so `redirectToAuthorization` records the URL
 * instead of following it: the operator opens it in their own browser and the
 * provider lands back on the callback route.
 */
export class McpServerOAuthProvider implements OAuthClientProvider {
  /** Set when the flow needs consent instead of returning tokens. */
  authorizationUrl: string | undefined;

  private grant: McpOAuthGrant;

  private canRegister = false;

  constructor(
    private readonly serverId: string,
    private readonly callbackBaseUrl: string,
    grant: McpOAuthGrant | undefined,
    private readonly persist: (grant: McpOAuthGrant) => Promise<void>
  ) {
    this.grant = { ...grant };
  }

  /** The SDK reports what it discovered before it picks a client. */
  saveDiscoveryState(state: OAuthDiscoveryState): void {
    this.canRegister = Boolean(
      state.authorizationServerMetadata?.registration_endpoint
    );
  }

  /**
   * The SDK prefers this over registration, but registration also works for an
   * install the provider cannot reach and for any local port.
   */
  get clientMetadataUrl(): string | undefined {
    return this.canRegister
      ? undefined
      : clientMetadataUrlFor(this.callbackBaseUrl);
  }

  /** Follows the stored client: only a metadata document uses the shared one. */
  get redirectUrl(): string {
    const clientId = this.grant.clientInformation?.client_id;

    return clientId !== undefined &&
      clientId === clientMetadataUrlFor(this.callbackBaseUrl)
      ? this.sharedRedirectUrl
      : joinBaseUrl(
          this.callbackBaseUrl,
          `/v1/mcp/oauth/callback/${encodeURIComponent(this.serverId)}`
        );
  }

  private get sharedRedirectUrl(): string {
    return joinBaseUrl(this.callbackBaseUrl, MCP_OAUTH_SHARED_CALLBACK_PATH);
  }

  get clientMetadata(): OAuthClientMetadata {
    return clientMetadataFor(this.redirectUrl);
  }

  /**
   * A client registered for another callback origin cannot authorize this
   * one, so a new sign-in registers again (#2620). A live grant keeps its
   * client: the refresh token belongs to it.
   */
  clientInformation(): OAuthClientInformationFull | undefined {
    const client = this.grant.clientInformation;

    if (
      client &&
      !this.grant.tokens &&
      Array.isArray(client.redirect_uris) &&
      !client.redirect_uris.includes(this.redirectUrl)
    ) {
      return;
    }

    return client;
  }

  async saveClientInformation(
    clientInformation: OAuthClientInformationMixed
  ): Promise<void> {
    // A metadata document client comes without `redirect_uris`, and a grant
    // stored without them does not parse when it is read back.
    await this.update({
      clientInformation: {
        redirect_uris: [this.sharedRedirectUrl],
        ...clientInformation,
      },
    });
  }

  tokens(): OAuthTokens | undefined {
    return this.grant.tokens;
  }

  async saveTokens(tokens: OAuthTokens): Promise<void> {
    // The grant is live now, so the one-shot authorization leftovers go.
    await this.update({
      authorizationStartedAt: undefined,
      authorizationUrl: undefined,
      codeVerifier: undefined,
      state: undefined,
      tokens,
    });
  }

  async state(): Promise<string> {
    const state = `${this.serverId}.${nanoid(32)}`;
    await this.update({
      authorizationStartedAt: Date.now(),
      authorizationUrl: undefined,
      callbackBaseUrl: this.callbackBaseUrl,
      codeVerifier: undefined,
      state,
    });

    return state;
  }

  async saveCodeVerifier(codeVerifier: string): Promise<void> {
    await this.update({ codeVerifier });
  }

  codeVerifier(): string {
    const verifier = this.grant.codeVerifier;

    if (!verifier) {
      throw new Error("No MCP authorization is in progress for this server.");
    }

    return verifier;
  }

  async redirectToAuthorization(authorizationUrl: URL): Promise<void> {
    await this.update({ authorizationUrl: authorizationUrl.toString() });
    this.authorizationUrl = authorizationUrl.toString();
  }

  /** Age of a complete browser flow started for this origin, if one is stored. */
  private pendingFlowAge(): number | undefined {
    const startedAt = this.grant.authorizationStartedAt;

    if (
      startedAt === undefined ||
      !this.grant.authorizationUrl ||
      !this.grant.state ||
      !this.grant.codeVerifier ||
      !this.grant.clientInformation ||
      this.grant.callbackBaseUrl?.replace(/\/$/, "") !==
        this.callbackBaseUrl.replace(/\/$/, "")
    ) {
      return;
    }

    const age = Date.now() - startedAt;

    return age < 0 ? undefined : age;
  }

  pendingAuthorizationUrl(): string | undefined {
    const age = this.pendingFlowAge();

    if (age === undefined || age >= OAUTH_FLOW_TTL_MS) {
      return;
    }

    return this.grant.authorizationUrl;
  }

  /**
   * Called by the SDK when the server rejects what we hold. Without it a dead
   * refresh token would fail every later connect with no way back.
   */
  async invalidateCredentials(
    scope: "all" | "client" | "tokens" | "verifier" | "discovery"
  ): Promise<void> {
    if (scope === "discovery") {
      return;
    }

    const all = scope === "all";

    const patch: Partial<McpOAuthGrant> = {
      authorizationStartedAt: undefined,
      authorizationUrl: undefined,
      codeVerifier: undefined,
      state: undefined,
    };

    if (all || scope === "client") {
      patch.clientInformation = undefined;
    }

    if (all || scope === "tokens") {
      patch.tokens = undefined;
    }

    await this.update(patch);
  }

  /** True once the provider has issued something worth refreshing. */
  hasTokens(): boolean {
    return Boolean(this.grant.tokens);
  }

  /** The stored `state` is single use: it is spent by the callback. */
  matchesPendingState(state: string): boolean {
    const pending = Buffer.from(this.grant.state ?? "");
    const given = Buffer.from(state);

    // Pre-upgrade tabs have no URL or start time, but their paired grant is still single use.
    const legacyPending =
      this.grant.authorizationStartedAt === undefined &&
      this.grant.authorizationUrl === undefined &&
      Boolean(this.grant.codeVerifier && this.grant.clientInformation);

    const age = this.pendingFlowAge();

    return (
      ((age !== undefined && age < OAUTH_CALLBACK_TTL_MS) || legacyPending) &&
      pending.length > 0 &&
      pending.length === given.length &&
      timingSafeEqual(pending, given)
    );
  }

  private async update(patch: Partial<McpOAuthGrant>): Promise<void> {
    this.grant = { ...this.grant, ...patch };
    await this.persist(this.grant);
  }
}
