import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "./types";

/**
 * A minute is long enough that a burst of dashboard traffic does not trip the
 * limit, and short enough that a locked-out client recovers without support.
 */
const DEFAULT_WINDOW_MS = 60_000;

/**
 * Generous on purpose. One open dashboard already polls several endpoints, and
 * a whole office can share one address behind NAT, so this is sized to stop a
 * flood rather than to shape normal use.
 */
const DEFAULT_MAX = 600;

/**
 * The credential routes get their own, much smaller budget: bcrypt at cost 10
 * is the only thing slowing an online guess today.
 */
const DEFAULT_AUTH_MAX = 10;

/**
 * The most budgets kept at once (about 2 MB). A client that rotates addresses would
 * otherwise grow the map without end. When every slot holds a live budget, the
 * oldest one is dropped. A shared overflow budget would let a flood of addresses
 * lock every new client out of login, and a client that rotates addresses gets
 * past a per-address budget either way.
 */
const DEFAULT_MAX_KEYS = 10_000;

/**
 * Credential routes, where a wrong guess is cheap for the caller and expensive
 * for us. Kept as exact paths: a prefix would also catch `/v1/auth/me`, which
 * the dashboard calls on every load.
 */
const AUTH_PATHS = new Set([
  "/v1/auth/login",
  "/v1/auth/oidc/callback",
  "/v1/auth/accept-invite",
  "/v1/auth/password-reset/request",
  "/v1/auth/password-reset/complete",
  "/v1/auth/setup",
  "/v1/auth/passkey/login/options",
  "/v1/auth/mfa/backup-codes",
  "/v1/auth/mfa/disable",
  "/v1/auth/mfa/totp/verify",
  "/v1/auth/mfa/passkey/start",
  "/v1/auth/mfa/passkey/verify",
]);

export interface RateLimitOptions {
  /** Requests per window for the auth paths, counted separately. */
  authMax?: number;
  /** Requests per window for everything outside the auth paths. */
  max?: number;
  /** Most budgets kept at once. Injected by tests so the cap is reachable. */
  maxKeys?: number;
  /** Injected by tests so a window can elapse without waiting for one. */
  now?: () => number;
  /**
   * Read the client address from `X-Forwarded-For`. Off by default: the header
   * is client-settable, so trusting it without a proxy in front turns the
   * limiter into a formality.
   */
  trustProxy?: boolean;
  windowMs?: number;
}

interface Budget {
  count: number;
  resetAt: number;
}

export function clientAddress(
  c: Parameters<MiddlewareHandler<AppEnv>>[0],
  trustProxy: boolean
): string | null {
  if (trustProxy) {
    // The proxy appends the address it saw, so only the last hop is
    // trustworthy. Earlier hops come from the client and can be rotated.
    const forwarded = c.req
      .header("x-forwarded-for")
      ?.split(",")
      .at(-1)
      ?.trim();

    if (forwarded) {
      return forwarded;
    }
  }

  return c.env?.server?.requestIP?.(c.req.raw)?.address ?? null;
}

export function readPositiveEnv(name: string): number | undefined {
  const parsed = Number(process.env[name]);

  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

export function createRateLimitMiddleware(
  options: RateLimitOptions = {}
): MiddlewareHandler<AppEnv> {
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
  const max = options.max ?? DEFAULT_MAX;
  const authMax = options.authMax ?? DEFAULT_AUTH_MAX;
  const trustProxy = options.trustProxy ?? false;
  // Monotonic, so a wall-clock step back cannot stretch a window or break the
  // resetAt order that sweepExpired relies on.
  const now = options.now ?? (() => performance.now());
  const maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
  // Insertion order is resetAt order: a budget is only ever added at the end, with
  // resetAt = now + windowMs. So expired budgets are at the front.
  const budgets = new Map<string, Budget>();

  const sweepExpired = (at: number) => {
    for (const [key, budget] of budgets) {
      if (budget.resetAt > at) {
        return;
      }

      budgets.delete(key);
    }
  };

  const liveBudget = (key: string, at: number) => {
    const budget = budgets.get(key);

    if (budget && budget.resetAt <= at) {
      // Deleted, not reset in place, so a fresh budget goes to the end of the order.
      budgets.delete(key);

      return null;
    }

    return budget ?? null;
  };

  return async (c, next) => {
    const address = clientAddress(c, trustProxy);

    // Bun hands us no address for a socket it cannot describe. Counting those
    // together would let one such caller lock out every other one, so they are
    // not counted at all.
    if (!address) {
      await next();

      return;
    }

    const isAuthPath = AUTH_PATHS.has(c.req.path);
    const limit = isAuthPath ? authMax : max;
    const scope = isAuthPath ? "auth" : "general";
    const at = now();
    const key = `${scope}:${address}`;
    const live = liveBudget(key, at);

    if (!live && budgets.size >= maxKeys) {
      sweepExpired(at);

      // Full of live budgets: drop the oldest, which is the first in the map.
      for (const oldest of budgets.keys()) {
        if (budgets.size < maxKeys) {
          break;
        }

        budgets.delete(oldest);
      }
    }

    if (!live) {
      budgets.set(key, { count: 1, resetAt: at + windowMs });
      await next();

      return;
    }

    live.count += 1;

    if (live.count > limit) {
      const retryAfter = Math.max(1, Math.ceil((live.resetAt - at) / 1000));
      c.res = Response.json(
        { error: "Too many requests." },
        { headers: { "Retry-After": String(retryAfter) }, status: 429 }
      );

      return;
    }

    await next();
  };
}
