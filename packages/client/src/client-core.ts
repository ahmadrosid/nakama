import {
  NakamaAuthExpiredError,
  readApiErrorMessage,
} from "@nakama/core/api-error";
import {
  HOST_BOUND_BROWSER_SESSION_COOKIE_NAMES,
  PLAIN_BROWSER_SESSION_COOKIE_NAMES,
} from "@nakama/core/browser-session-cookies";
import type { AuthUserResponse } from "@nakama/core/contract";
import { withDisabledFetchIdle } from "@nakama/core/fetch-idle";
import { resolveServerUrl } from "@nakama/core/runtime";
import { readCookie } from "./browser";
import { createApiError, isMutatingMethod } from "./client-helpers";
import type { NakamaClientOptions } from "./types";

/** Connection state and the request plumbing every domain method uses. */
export class NakamaClientCore {
  readonly baseUrl: string;
  protected readonly fetchImpl: NonNullable<NakamaClientOptions["fetch"]>;
  protected readonly credentials: RequestCredentials;
  protected readonly clientOrigin: string | null;
  protected readonly reloadAuthToken: NakamaClientOptions["reloadAuthToken"];
  protected authToken: string | null;
  protected orgId: string | null;
  protected orgScopeRevision = 0;
  protected activeOrgRequestRevision = 0;

  constructor(options: NakamaClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? resolveServerUrl()).replace(/\/$/, "");
    const fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.fetchImpl = fetchFn;
    this.credentials = options.credentials ?? "include";
    this.clientOrigin = options.clientOrigin?.trim().replace(/\/$/, "") || null;
    this.authToken = options.authToken ?? null;
    this.orgId = options.orgId ?? null;
    this.reloadAuthToken = options.reloadAuthToken;
  }

  setAuthToken(token: string | null): void {
    this.authToken = token;
  }

  getOrgId(): string | null {
    return this.orgId;
  }

  setOrgId(orgId: string | null): void {
    this.orgScopeRevision += 1;
    this.orgId = orgId?.trim() || null;
  }

  protected applyAuthUserResponse(response: AuthUserResponse): void {
    const activeOrgId = response.activeOrgId ?? response.orgId ?? null;
    this.setOrgId(activeOrgId);
  }

  protected async request<T>(
    path: string,
    init?: RequestInit,
    retried = false,
    fetchImpl: NakamaClientOptions["fetch"] = this.fetchImpl
  ): Promise<T> {
    const sentToken = this.authToken;
    const method = (init?.method ?? "GET").toUpperCase();

    const headers = this.buildHeaders(method, init?.headers, {
      hasBody: init?.body != null,
    });

    const response = await fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      credentials: this.credentials,
      headers,
    });

    if (!response.ok) {
      if (
        response.status === 401 &&
        this.authToken &&
        (retried || path !== "/v1/auth/local-token/rotate")
      ) {
        let reloadError: Error | undefined;

        if (!retried && this.reloadAuthToken) {
          try {
            const freshToken = await this.reloadAuthToken();

            if (
              freshToken &&
              freshToken !== sentToken &&
              this.authToken === sentToken
            ) {
              this.authToken = freshToken;
            }
          } catch (error) {
            reloadError =
              error instanceof Error ? error : new Error(String(error));
          }

          if (this.authToken && this.authToken !== sentToken) {
            return this.request(path, init, true, fetchImpl);
          }
        }

        throw await createAuthExpiredError(response, path, reloadError);
      }

      throw await createApiError(response, path);
    }

    if (response.status === 204) {
      // SAFETY: This request's declared response type describes the empty 204 success contract.
      return undefined as T;
    }

    // SAFETY: The typed request caller owns the JSON response contract for this endpoint.
    return (await response.json()) as T;
  }

  protected fetchStream(path: string, init: RequestInit): Promise<Response> {
    return this.fetchRaw(path, withDisabledFetchIdle(init));
  }

  protected async fetchRaw(
    path: string,
    init?: RequestInit
  ): Promise<Response> {
    const { reloadAuthToken } = this;
    const sentToken = this.authToken;
    const method = (init?.method ?? "GET").toUpperCase();

    const headers = this.buildHeaders(method, init?.headers, {
      hasBody: false,
    });

    const fetchResponse = (requestHeaders: HeadersInit) =>
      this.fetchImpl(`${this.baseUrl}${path}`, {
        ...init,
        credentials: this.credentials,
        headers: requestHeaders,
      });

    let response = await fetchResponse(headers);

    if (
      response.status === 401 &&
      sentToken &&
      this.authToken &&
      reloadAuthToken &&
      path !== "/v1/auth/local-token/rotate"
    ) {
      const signal = init?.signal;
      const aborted = Promise.withResolvers<never>();
      const onAbort = () => aborted.reject(signal?.reason);
      let freshToken: string | null = null;
      let reloadError: Error | undefined;

      signal?.throwIfAborted();
      signal?.addEventListener("abort", onAbort, { once: true });

      try {
        freshToken = await Promise.race([reloadAuthToken(), aborted.promise]);
      } catch (error) {
        signal?.throwIfAborted();
        reloadError = error instanceof Error ? error : new Error(String(error));
      } finally {
        signal?.removeEventListener("abort", onAbort);
      }

      signal?.throwIfAborted();

      if (
        freshToken &&
        freshToken !== sentToken &&
        this.authToken === sentToken
      ) {
        this.authToken = freshToken;
      }

      // Another request may already hold a newer token; retry with it.
      const retryToken = this.authToken;

      if (retryToken && retryToken !== sentToken) {
        response = await fetchResponse({
          ...headers,
          authorization: `Bearer ${retryToken}`,
        });
      }

      if (response.status === 401) {
        throw await createAuthExpiredError(response, path, reloadError);
      }
    }

    if (!response.ok) {
      throw await createApiError(response, path);
    }

    return response;
  }

  protected buildHeaders(
    method: string,
    headers?: HeadersInit,
    options: { hasBody?: boolean } = {}
  ): Record<string, string> {
    const merged = new Headers(headers);

    if (options.hasBody && !merged.has("Content-Type")) {
      merged.set("Content-Type", "application/json");
    }

    if (this.authToken) {
      merged.set("Authorization", `Bearer ${this.authToken}`);
    }

    if (this.orgId && !merged.has("X-Org-Id")) {
      merged.set("X-Org-Id", this.orgId);
    }

    if (isMutatingMethod(method)) {
      // HTTPS deployments issue the host-bound cookie; plain HTTP uses the
      // unprefixed one. A cookie planted by a sibling host is never read on
      // HTTPS because the server only trusts the prefixed name there.
      const csrfToken =
        readCookie(HOST_BOUND_BROWSER_SESSION_COOKIE_NAMES.csrf) ??
        readCookie(PLAIN_BROWSER_SESSION_COOKIE_NAMES.csrf);

      if (csrfToken) {
        merged.set("X-CSRF-Token", csrfToken);
      }
    }

    return Object.fromEntries(merged.entries());
  }
}

async function createAuthExpiredError(
  response: Response,
  path: string,
  reloadError: Error | undefined
): Promise<NakamaAuthExpiredError> {
  const error = new NakamaAuthExpiredError(
    await readApiErrorMessage(response),
    path
  );

  if (reloadError !== undefined) {
    // Keep why the token could not be reloaded for whoever logs the 401.
    error.cause = reloadError;
  }

  return error;
}
