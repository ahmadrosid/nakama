import { lookup as dnsLookup } from "node:dns/promises";
import { addAbortListener } from "node:events";
import { BlockList, isIP } from "node:net";
import { NodeHtmlMarkdown } from "node-html-markdown";
import robotsParser from "robots-parser";
import { z } from "zod";
import { NakamaApiError } from "../api-error";
import type { ImageAttachment, JsonSchema, ToolDefinition } from "../contract";
import { type BunFetchInit, withDisabledFetchIdle } from "../fetch-idle";
import { MAX_IMAGE_BYTES } from "../message-content";

export const WEB_FETCH_TOOL_NAME = "web_fetch";

export interface WebFetchInput {
  imageMetadata?: boolean;
  raw?: boolean;
  url: string;
}

const HTTP_S_URL_REGEX = /^https?:\/\/.+$/i;

export const webFetchInputSchema = z
  .object({
    imageMetadata: z
      .boolean()
      .optional()
      .describe(
        "When true, verify the fetched page's og:image URL and attach the image for visual inspection, if suitable."
      ),
    raw: z
      .boolean()
      .optional()
      .describe(
        "When true, return the raw response body without Markdown conversion. Defaults to false."
      ),
    url: z
      .string()
      .min(1)
      .url()
      .regex(HTTP_S_URL_REGEX, "url must use http: or https:")
      .describe("Absolute http: or https: URL to fetch."),
  })
  .strict();

export function webFetchParameters(): JsonSchema {
  const { $schema, ...schema } = webFetchInputSchema.toJSONSchema();

  // SAFETY: Zod generated this JSON Schema from the public web-fetch input schema.
  return schema as JsonSchema;
}

export interface WebFetchOutput {
  bytes: number;
  content: string;
  contentType: string;
  finalUrl: string;
  images?: ImageAttachment[];
  imageUrl?: string | null;
  status: number;
  truncated: boolean;
  url: string;
}

const MAX_BODY_BYTES = 1024 * 1024;

/**
 * MAX_BODY_BYTES bounds the transfer; this bounds what reaches the model. Without
 * it a single fetch can spend a megabyte of context: one call in a local session
 * pulled a 913 KB OpenAPI spec, which then rides along in history on every later
 * turn. Number, marker and the subtraction below all follow
 * `truncateComposioToolResult` in apps/server/src/services/composio-tool-bridge.ts,
 * which answered the same question for Composio results.
 */
const MAX_CONTENT_CHARS = 16_000;

const TRUNCATION_MARKER = "\n...[truncated]";

const REQUEST_TIMEOUT_MS = 30_000;

const MAX_REDIRECTS = 5;

const USER_AGENT =
  "nakama-web_fetch/1.0 (+https://github.com/ahmadrosid/nakama)";

const NON_PUBLIC_IPV6_RANGES = new BlockList();

for (const [network, prefix] of [
  ["::", 96], // Unspecified, loopback, and deprecated IPv4-compatible.
  ["::ffff:0:0", 96], // IPv4-mapped.
  ["64:ff9b::", 96], // Well-known NAT64 prefix.
  ["64:ff9b:1::", 48], // Local-use NAT64.
  ["100::", 64], // Discard-only.
  ["100:0:0:1::", 64], // Dummy IPv6 prefix.
  ["2001::", 23], // IETF special-purpose assignments.
  ["2001:db8::", 32], // Documentation range.
  ["2002::", 16], // 6to4 can embed private IPv4 destinations.
  ["3fff::", 20], // Documentation range.
  ["5f00::", 16], // Segment Routing SIDs, not globally reachable.
  ["fc00::", 7], // Unique-local.
  ["fe80::", 10], // Link-local.
  ["fec0::", 10], // Deprecated site-local.
  ["ff00::", 8], // Multicast.
] as const) {
  NON_PUBLIC_IPV6_RANGES.addSubnet(network, prefix, "ipv6");
}

/**
 * Private / reserved IPv4 ranges blocked for SSRF (loopback, RFC1918, CGNAT,
 * link-local, docs/test nets, 6to4 anycast, benchmarking, multicast, reserved).
 */
function isPrivateIpv4(ip: string): boolean {
  const octets = ip.split(".").map((part) => Number(part));

  if (
    octets.length !== 4 ||
    octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
  ) {
    return true;
  }

  const [a, b, c] = octets;

  // 0.0.0.0/8 — "this" network
  if (a === 0) {
    return true;
  }

  // 10.0.0.0/8 — RFC1918
  if (a === 10) {
    return true;
  }

  // 100.64.0.0/10 — CGNAT
  if (a === 100 && b >= 64 && b <= 127) {
    return true;
  }

  // 127.0.0.0/8 — loopback
  if (a === 127) {
    return true;
  }

  // 169.254.0.0/16 — link-local
  if (a === 169 && b === 254) {
    return true;
  }

  // 172.16.0.0/12 — RFC1918
  if (a === 172 && b >= 16 && b <= 31) {
    return true;
  }

  // 192.0.0.0/24 — IETF protocol assignments
  if (a === 192 && b === 0 && c === 0) {
    return true;
  }

  // 192.0.2.0/24 — TEST-NET-1
  if (a === 192 && b === 0 && c === 2) {
    return true;
  }

  // 192.88.99.0/24 — 6to4 relay anycast
  if (a === 192 && b === 88 && c === 99) {
    return true;
  }

  // 192.168.0.0/16 — RFC1918
  if (a === 192 && b === 168) {
    return true;
  }

  // 198.18.0.0/15 — benchmarking
  if (a === 198 && (b === 18 || b === 19)) {
    return true;
  }

  // 198.51.100.0/24 — TEST-NET-2
  if (a === 198 && b === 51 && c === 100) {
    return true;
  }

  // 203.0.113.0/24 — TEST-NET-3
  if (a === 203 && b === 0 && c === 113) {
    return true;
  }

  // 224.0.0.0/4 — multicast; 240.0.0.0/4 — reserved
  if (a >= 224) {
    return true;
  }

  return false;
}

function isPrivateIpv6(ip: string): boolean {
  return NON_PUBLIC_IPV6_RANGES.check(ip, "ipv6");
}

function isPrivateIp(ip: string): boolean {
  const family = isIP(ip);

  if (family === 4) {
    return isPrivateIpv4(ip);
  }

  if (family === 6) {
    return isPrivateIpv6(ip);
  }

  return true;
}

/**
 * Resolve `hostname` once and return every public address it answers with.
 *
 * Returning the addresses is the point: checking a hostname and then handing the
 * hostname to `fetch` lets the name resolve a second time, so a DNS answer that
 * is public during the check can be private during the connection. Callers pin
 * these addresses instead, which closes that window.
 *
 * All of them, in resolver order, because pinning a single address would drop
 * the fallback `fetch` does today. Most public names answer with an IPv6 record
 * first, so pinning only the first would break every fetch from an IPv4-only
 * host.
 */
async function resolvePublicAddresses(
  hostname: string,
  signal?: AbortSignal
): Promise<string[]> {
  signal?.throwIfAborted();
  const bare = hostname.replace(/^\[|\]$/g, "");

  if (isIP(bare)) {
    if (isPrivateIp(bare)) {
      throw new Error(
        `web_fetch blocked: address ${bare} is private or reserved.`
      );
    }

    return [bare];
  }

  let records: { address: string }[];

  try {
    const lookup = Promise.withResolvers<{ address: string }[]>();

    using _listener = signal
      ? addAbortListener(signal, () => lookup.reject(signal.reason))
      : undefined;

    dnsLookup(bare, { all: true }).then(lookup.resolve, lookup.reject);
    records = await lookup.promise;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`web_fetch failed to resolve hostname ${bare}: ${detail}`);
  }

  if (records.length === 0) {
    throw new Error(
      `web_fetch failed to resolve hostname ${bare}: no records.`
    );
  }

  let privateAddress: string | null = null;
  const publicAddresses: string[] = [];

  for (const record of records) {
    if (isPrivateIp(record.address)) {
      privateAddress ??= record.address;
      continue;
    }

    publicAddresses.push(record.address);
  }

  if (publicAddresses.length === 0) {
    throw new Error(
      `web_fetch blocked: hostname ${bare} resolves to private address ${privateAddress}.`
    );
  }

  return publicAddresses;
}

function parseUrl(rawUrl: string): URL {
  let url: URL;

  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("web_fetch: url must be a valid absolute URL.");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(
      `web_fetch: unsupported protocol ${url.protocol} (use http or https).`
    );
  }

  if (!url.hostname) {
    throw new Error("web_fetch: url is missing a hostname.");
  }

  return url;
}

function contentTypeIsHtml(contentType: string): boolean {
  return /text\/html|application\/xhtml\+xml/i.test(contentType ?? "");
}

/** Bun's fetch takes a TLS override; the DOM `RequestInit` type does not model it. */
type PinnedFetchInit = BunFetchInit & { tls?: { serverName: string } };

interface PinnedRequest {
  init: PinnedFetchInit;
  input: URL;
}

interface DeclaredImageMetadata {
  value: string | null;
}

/**
 * Same request, aimed at `address` instead of re-resolving the hostname.
 * The logical URL still supplies the path, the `Host` header and the TLS
 * server name, so virtual hosts and certificate checks behave as before.
 */
function pinnedRequest(
  logical: URL,
  address: string,
  signal: AbortSignal
): PinnedRequest {
  const input = new URL(logical.toString());
  input.hostname = isIP(address) === 6 ? `[${address}]` : address;

  const init: PinnedFetchInit = withDisabledFetchIdle({
    headers: {
      accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5",
      host: logical.host,
      "user-agent": USER_AGENT,
    },
    redirect: "manual",
    signal,
  });

  if (logical.protocol === "https:") {
    init.tls = { serverName: logical.hostname };
  }

  return { init, input };
}

/**
 * Try each verified address in turn, keeping the fallback `fetch` would do.
 * Only a connect-level throw moves on; an HTTP error is a real answer, and an
 * aborted signal means the caller gave up.
 */
async function fetchFirstReachable(
  logical: URL,
  addresses: string[],
  signal: AbortSignal
): Promise<Response> {
  let lastError: unknown;

  for (const address of addresses) {
    const { input, init } = pinnedRequest(logical, address, signal);

    try {
      return await fetch(input, init);
    } catch (error) {
      if (signal.aborted) {
        throw error;
      }

      lastError = error;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(`web_fetch failed to reach ${logical.hostname}.`);
}

async function fetchWithRedirects(
  url: URL,
  addresses: string[],
  signal: AbortSignal,
  validateUrl?: (url: URL) => void
): Promise<{ response: Response; finalUrl: string }> {
  let current = url;
  let currentAddresses = addresses;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetchFirstReachable(
      current,
      currentAddresses,
      signal
    );

    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      const location = response.headers.get("location");

      if (!location) {
        throw new Error(
          `web_fetch: redirect ${response.status} without Location header.`
        );
      }

      const nextUrl = new URL(location, current);

      if (nextUrl.protocol !== "http:" && nextUrl.protocol !== "https:") {
        throw new Error(
          `web_fetch: redirect to unsupported protocol ${nextUrl.protocol}.`
        );
      }

      validateUrl?.(nextUrl);
      currentAddresses = await resolvePublicAddresses(nextUrl.hostname, signal);
      current = nextUrl;
      continue;
    }

    return { finalUrl: current.toString(), response };
  }

  throw new Error(`web_fetch: exceeded ${MAX_REDIRECTS} redirects.`);
}

/**
 * Read a response body, stopping at `maxBytes`. `response.text()` and
 * `response.json()` buffer whatever the upstream sends, so one oversized
 * answer from a configured endpoint can push the server past its memory.
 */
export async function readBoundedBody(
  response: Response,
  maxBytes: number
): Promise<Buffer<ArrayBuffer>> {
  // If length is known and oversized, reject up-front.
  const contentLength = response.headers.get("content-length");

  if (contentLength) {
    const declared = Number(contentLength);

    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel();
      throw new NakamaApiError(
        `Upstream response body exceeds ${maxBytes} bytes (Content-Length: ${declared}).`,
        502
      );
    }
  }

  const reader = response.body?.getReader();

  if (!reader) {
    return Buffer.alloc(0);
  }

  const chunks: Uint8Array[] = [];
  let received = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();

      if (done) {
        return Buffer.concat(chunks, received);
      }

      received += value.byteLength;

      if (received > maxBytes) {
        throw new NakamaApiError(
          `Upstream response body exceeds ${maxBytes} bytes.`,
          502
        );
      }

      chunks.push(value);
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}

function validateHttpsUrl(url: URL): void {
  if (url.protocol !== "https:" || url.username || url.password || url.port) {
    throw new Error(
      "Remote files require HTTPS on port 443 without credentials."
    );
  }
}

/**
 * GET a public HTTPS file, for downloads from presigned storage URLs that
 * can live on any host. Shares web_fetch's DNS pinning and redirect checks,
 * so the URL cannot reach a private or loopback address.
 */
export async function fetchPublicHttps(
  rawUrl: string,
  signal: AbortSignal
): Promise<Response> {
  const url = parseUrl(rawUrl);
  validateHttpsUrl(url);
  const addresses = await resolvePublicAddresses(url.hostname, signal);

  const { response } = await fetchWithRedirects(
    url,
    addresses,
    signal,
    validateHttpsUrl
  );

  return response;
}

/** Public raster images only; shares web_fetch's DNS pinning and redirect checks. */
export async function fetchRemoteImage(
  rawUrl: string,
  signal: AbortSignal,
  validateRedirect?: (url: URL) => void
) {
  const url = parseUrl(rawUrl);
  validateHttpsUrl(url);
  const addresses = await resolvePublicAddresses(url.hostname, signal);

  const { response } = await fetchWithRedirects(
    url,
    addresses,
    signal,
    (next) => {
      validateHttpsUrl(next);
      validateRedirect?.(next);
    }
  );

  const contentType =
    response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() ??
    "";

  if (
    !(
      response.ok &&
      ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(
        contentType
      )
    )
  ) {
    await response.body?.cancel();
    throw new Error("Upstream did not return a supported image.");
  }

  const bytes = await readBoundedBody(response, MAX_IMAGE_BYTES);
  const signature = bytes.subarray(0, 12).toString("hex");

  const valid =
    (contentType === "image/png" && signature.startsWith("89504e470d0a1a0a")) ||
    (contentType === "image/jpeg" && signature.startsWith("ffd8ff")) ||
    (contentType === "image/gif" &&
      /^(474946383761|474946383961)/.test(signature)) ||
    (contentType === "image/webp" &&
      signature.startsWith("52494646") &&
      signature.slice(16) === "57454250");

  if (!valid) {
    throw new Error("Image bytes do not match the declared type.");
  }

  return { bytes, contentType };
}

export async function convertHtmlToMarkdown(html: string): Promise<string> {
  const removeCommentNoise = (value: string) => {
    let current = value;
    let previous: string;

    // Repeat until stable, so a removal cannot join a new marker.
    do {
      previous = current;
      current = previous.replace(/<!--(?:\[--|\]--|\[|\])?-->/g, "");
    } while (current !== previous);

    return current;
  };

  // Strip whole comments before parsing: Word's conditional comments
  // (`<!--[if gte mso 9]>…<![endif]-->`) otherwise survive as visible text.
  // A scan, not a lazy regex, so an unclosed `<!--` stays linear; that text
  // is kept, as before. Repeat while a removal joins pieces into a new `<!--`.
  let cleanedHtml = html;

  for (;;) {
    let out = "";
    let cursor = 0;

    for (;;) {
      const open = cleanedHtml.indexOf("<!--", cursor);
      const close = open === -1 ? -1 : cleanedHtml.indexOf("-->", open + 4);

      if (close === -1) {
        out += cleanedHtml.slice(cursor);
        break;
      }

      out += cleanedHtml.slice(cursor, open);
      cursor = close + 3;
    }

    if (out === cleanedHtml) {
      break;
    }

    cleanedHtml = out;
  }

  const markdown = NodeHtmlMarkdown.translate(cleanedHtml, {
    bulletMarker: "-",
    codeBlockStyle: "fenced",
  });

  return removeCommentNoise(markdown)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const webFetchTool: ToolDefinition<WebFetchInput, WebFetchOutput> = {
  description:
    "Fetch a single public HTTP(S) URL and return its content. HTML pages are converted to Markdown. " +
    "Set imageMetadata=true to return imageUrl only when the page declares a same-site HTTPS og:image permitted by robots.txt and its bytes verify as a raster image; otherwise null. The verified image is attached for visual inspection. Inspect it before claiming what it depicts; the URL alone is not proof. " +
    `Content is capped at ${MAX_CONTENT_CHARS} characters; when truncated is true the tail was dropped, ` +
    "so fetch a more specific URL rather than assuming you have the whole document. " +
    "Use for retrieving a known URL; use web_search when you need to discover sources.",
  name: WEB_FETCH_TOOL_NAME,
  parallelSafe: true,
  parameters: webFetchParameters(),
  async run(input, context) {
    context?.signal?.throwIfAborted();

    let parsed: WebFetchInput;

    try {
      parsed = webFetchInputSchema.parse(input);
    } catch (err) {
      if (err instanceof z.ZodError) {
        const issue = err.issues[0];

        const at =
          issue.path && issue.path.length > 0
            ? ` at ${issue.path.join(".")}`
            : "";

        throw new Error(`web_fetch: invalid parameter${at}: ${issue.message}`);
      }

      throw err instanceof Error ? err : new Error(String(err));
    }

    const raw = Boolean(parsed.raw);
    const url = parseUrl(parsed.url);

    if (parsed.imageMetadata) {
      validateHttpsUrl(url);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const stop = context?.signal;

    // A stopped turn waits for its running tools, so the fetch must end too.
    using _stopListener = stop
      ? addAbortListener(stop, () => controller.abort(stop.reason))
      : undefined;

    try {
      const addresses = await resolvePublicAddresses(
        url.hostname,
        controller.signal
      );

      let checkAllowed: ((candidate: URL) => void) | undefined;

      if (parsed.imageMetadata) {
        const robotsUrl = new URL("/robots.txt", url);

        const { response: robotsResponse } = await fetchWithRedirects(
          robotsUrl,
          addresses,
          controller.signal,
          (next) => {
            if (next.origin !== url.origin) {
              throw new Error("web_fetch: robots redirect left the site.");
            }
          }
        );

        if (robotsResponse.status !== 200 && robotsResponse.status !== 404) {
          await robotsResponse.body?.cancel();
          throw new Error("web_fetch: robots policy is unavailable.");
        }

        if (
          robotsResponse.status === 200 &&
          !/^text\/plain\b/i.test(
            robotsResponse.headers.get("content-type") ?? ""
          )
        ) {
          await robotsResponse.body?.cancel();
          throw new Error("web_fetch: robots policy is not plain text.");
        }

        const rulesText =
          robotsResponse.status === 200
            ? new TextDecoder().decode(
                await readBoundedBody(robotsResponse, 512 * 1024)
              )
            : "";

        if (robotsResponse.status === 404) {
          await robotsResponse.body?.cancel();
        }

        const rules = robotsParser(robotsUrl.toString(), rulesText);
        checkAllowed = (candidate) => {
          if (
            candidate.origin !== url.origin ||
            rules.isAllowed(candidate.toString(), USER_AGENT) !== true
          ) {
            throw new Error("web_fetch: robots policy disallows this URL.");
          }
        };

        checkAllowed(url);
      }

      const { response, finalUrl } = await fetchWithRedirects(
        url,
        addresses,
        controller.signal,
        checkAllowed
      );

      if (response.status < 200 || response.status >= 300) {
        throw new Error(
          `web_fetch failed: HTTP ${response.status} ${response.statusText}.`
        );
      }

      const contentType = response.headers.get("content-type") ?? "";

      const body = new TextDecoder().decode(
        await readBoundedBody(response, MAX_BODY_BYTES)
      );

      const bytes = Buffer.byteLength(body, "utf8");

      let imageUrl: string | null = null;
      let images: ImageAttachment[] | undefined;
      const page = new URL(finalUrl);

      if (
        parsed.imageMetadata &&
        contentTypeIsHtml(contentType) &&
        page.protocol === "https:" &&
        page.hostname === url.hostname
      ) {
        const declared: DeclaredImageMetadata = { value: null };

        // Bun provides HTMLRewriter globally; Biome's default globals omit it.
        // biome-ignore lint/correctness/noUndeclaredVariables: Bun runtime global
        const rewriter = new HTMLRewriter().on("meta", {
          element(element) {
            if (
              element.getAttribute("property")?.toLowerCase() === "og:image"
            ) {
              declared.value ??= element.getAttribute("content");
            }
          },
        });

        await rewriter.transform(new Response(body)).text();

        if (declared.value) {
          try {
            // Bun's HTMLRewriter returns attribute entities verbatim. Decode the
            // ampersand spellings found in image query strings; reject any other
            // undecoded entity rather than returning a different URL.
            const reference = declared.value.replace(
              /&(?:amp|#0*38|#x0*26);/gi,
              "&"
            );

            if (/&(?:#|[a-z]+);/i.test(reference)) {
              throw new Error("Undecoded image URL entity");
            }

            const image = new URL(reference, page);

            if (
              image.protocol === "https:" &&
              image.origin === page.origin &&
              !(image.username || image.password || image.port) &&
              /\.(?:jpe?g|png|gif|webp)$/i.test(image.pathname)
            ) {
              checkAllowed?.(image);

              const verifiedImage = await fetchRemoteImage(
                image.toString(),
                controller.signal,
                () => {
                  throw new Error("og:image must be a direct image URL.");
                }
              );

              images = [
                {
                  data: verifiedImage.bytes.toString("base64"),
                  mediaType: verifiedImage.contentType,
                },
              ];
              imageUrl = image.toString();
            }
          } catch {
            // An invalid, blocked, or unreadable image is not verified.
          }
        }
      }

      let content = body;

      const shouldConvert =
        !raw &&
        contentTypeIsHtml(contentType) &&
        body.trimStart().startsWith("<");

      if (shouldConvert) {
        content = await convertHtmlToMarkdown(body);
      }

      // After conversion, so the cap applies to what the model actually reads
      // rather than to the markup it never sees.
      const truncated = content.length > MAX_CONTENT_CHARS;

      if (truncated) {
        let keep = Math.max(0, MAX_CONTENT_CHARS - TRUNCATION_MARKER.length);
        const last = content.charCodeAt(keep - 1);

        // A lone high surrogate makes the tool result invalid UTF-16 for the provider.
        if (last >= 0xd8_00 && last <= 0xdb_ff) {
          keep -= 1;
        }

        content = `${content.slice(0, keep)}${TRUNCATION_MARKER}`;
      }

      const result: WebFetchOutput = {
        bytes,
        content,
        contentType,
        finalUrl,
        status: response.status,
        truncated,
        url: url.toString(),
      };

      if (parsed.imageMetadata) {
        result.imageUrl = imageUrl;
      }

      if (images) {
        result.images = images;
      }

      return result;
    } catch (err) {
      if (stop?.aborted) {
        throw stop.reason;
      }

      if (err instanceof Error && err.name === "AbortError") {
        throw new Error(`web_fetch timed out after ${REQUEST_TIMEOUT_MS}ms.`);
      }

      throw err instanceof Error ? err : new Error(String(err));
    } finally {
      clearTimeout(timer);
    }
  },
};
