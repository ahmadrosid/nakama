import type { LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { NakamaApiError } from "@nakama/core";

const DNS_TIMEOUT_MS = 5000;

/**
 * 169.254.0.0/16 and fe80::/10 hold the cloud metadata endpoints, which no MCP
 * server lives on. Loopback and private ranges stay reachable: local MCP
 * servers and mesh addresses are normal setups.
 */
const LINK_LOCAL_IPV4_IN_IPV6 = new BlockList();

// URL parsing rewrites [::ffff:169.254.169.254] to [::ffff:a9fe:a9fe].
for (const network of [
  "::ffff:a9fe:0", // IPv4-mapped.
  "::a9fe:0", // IPv4-compatible (deprecated).
  "64:ff9b::a9fe:0", // Well-known NAT64 prefix.
]) {
  LINK_LOCAL_IPV4_IN_IPV6.addSubnet(network, 112, "ipv6");
}

function isLinkLocal(address: string): boolean {
  if (isIP(address) === 4) {
    return address.startsWith("169.254.");
  }

  // The regex also matches scoped addresses (fe80::1%en0), which BlockList misses.
  return (
    /^fe[89ab][0-9a-f]:/i.test(address) ||
    LINK_LOCAL_IPV4_IN_IPV6.check(address, "ipv6")
  );
}

export async function assertNotLinkLocal(
  hostname: string,
  signal?: AbortSignal
): Promise<void> {
  signal?.throwIfAborted();
  const bare = hostname.replace(/^\[|\]$/g, "");
  let addresses: string[];

  if (isIP(bare)) {
    addresses = [bare];
  } else {
    const deadline = AbortSignal.timeout(DNS_TIMEOUT_MS);
    const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
    stop.throwIfAborted();
    const result = Promise.withResolvers<LookupAddress[]>();
    const onAbort = () => result.reject(stop.reason);
    stop.addEventListener("abort", onAbort, { once: true });

    try {
      // The OS lookup can finish later; only this wait is cancellable.
      lookup(bare, { all: true }).then(result.resolve, result.reject);
      addresses = (await result.promise).map((record) => record.address);
    } catch (error) {
      // A caller's abort keeps its own reason; a bare timeout names no cause.
      if (deadline.aborted && !signal?.aborted) {
        throw new Error(`DNS lookup for ${bare} timed out.`, { cause: error });
      }

      throw error;
    } finally {
      stop.removeEventListener("abort", onAbort);
    }
  }

  if (addresses.some(isLinkLocal)) {
    throw new NakamaApiError(
      `${hostname} resolves to a link-local address, which is not allowed.`,
      400
    );
  }
}

const MAX_REDIRECTS = 5;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * `fetch` for URLs an admin sets: MCP HTTP transports, OAuth discovery,
 * provider base URLs. Each redirect hop is checked again, so a public host
 * cannot bounce the request to the metadata address.
 */
export async function fetchNotLinkLocal(
  input: string | URL | Request,
  init?: RequestInit
): Promise<Response> {
  const signal =
    init?.signal === undefined && input instanceof Request
      ? input.signal
      : (init?.signal ?? undefined);

  // A caller that handles redirects itself gets only the first hop checked.
  if (init?.redirect !== undefined && init.redirect !== "follow") {
    const url = new URL(input instanceof Request ? input.url : input);
    await assertNotLinkLocal(url.hostname, signal);
    signal?.throwIfAborted();

    return fetch(input, init);
  }

  let url = input instanceof Request ? input.url : input.toString();
  let options: RequestInit = { ...init };

  if (input instanceof Request) {
    // Buffer the body once so a 307/308 can send it again.
    options = {
      body: input.body ? await input.arrayBuffer() : undefined,
      headers: input.headers,
      method: input.method,
      ...init,
    };
  }

  for (let hop = 0; ; hop += 1) {
    await assertNotLinkLocal(new URL(url).hostname, signal);
    signal?.throwIfAborted();

    const response = await fetch(url, {
      ...options,
      redirect: "manual",
      signal,
    });

    const location = response.headers.get("location");

    if (!(REDIRECT_STATUSES.has(response.status) && location)) {
      return response;
    }

    await response.body?.cancel();

    if (hop >= MAX_REDIRECTS) {
      throw new Error(`Too many redirects from ${new URL(url).host}.`);
    }

    const next = new URL(location, url);
    const method = (options.method ?? "GET").toUpperCase();
    const headers = new Headers(options.headers);

    // Same as fetch: credentials do not follow a cross-origin redirect.
    if (next.origin !== new URL(url).origin) {
      headers.delete("authorization");
      headers.delete("cookie");
    }

    const toGet =
      (response.status === 303 && method !== "HEAD") ||
      ((response.status === 301 || response.status === 302) &&
        method === "POST");

    if (toGet) {
      headers.delete("content-type");
      headers.delete("content-length");
    } else if (options.body instanceof ReadableStream) {
      throw new Error(`Cannot resend a streamed body to ${next.host}.`);
    }

    url = next.toString();
    options = {
      ...options,
      body: toGet ? undefined : options.body,
      headers,
      method: toGet ? "GET" : method,
    };
  }
}
