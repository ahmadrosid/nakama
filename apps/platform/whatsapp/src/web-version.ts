import {
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  type WAVersion,
} from "@whiskeysockets/baileys";

const VERSION_LOOKUP_TIMEOUT_MS = 10_000;

// WhatsApp Web moves on while a host runs for weeks; a fallback retries sooner.
const VERSION_CACHE_MS = 6 * 60 * 60 * 1000;

const VERSION_RETRY_MS = 5 * 60 * 1000;

// Every channel in the host reconnects on its own, so refusals share one lookup.
const VERSION_REFUSED_RETRY_MS = 60 * 1000;

const MAX_REFUSED_WEB_VERSIONS = 32;

interface WebVersionEntry {
  expiresAt: number;
  startedAt: number;
  version: Promise<WAVersion | undefined>;
}

let cachedWebVersion: WebVersionEntry | undefined;

const refusedWebVersions = new Set<string>();

// Newer than any fallback when a later lookup fails.
let lastLiveWebVersion: WAVersion | undefined;

function versionKey(version: WAVersion): string {
  return version.join(".");
}

function isSameVersion(a: WAVersion, b: WAVersion | undefined): boolean {
  return versionKey(a) === (b ? versionKey(b) : undefined);
}

async function tryVersionSource(
  source: string,
  lookup: () => ReturnType<typeof fetchLatestBaileysVersion>
): Promise<WAVersion | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const result = await Promise.race([
      lookup(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error(`timed out after ${VERSION_LOOKUP_TIMEOUT_MS}ms`)),
          VERSION_LOOKUP_TIMEOUT_MS
        );
      }),
    ]);

    if (result.error) {
      throw result.error;
    }

    if (refusedWebVersions.has(versionKey(result.version))) {
      throw new Error("WhatsApp refused this version");
    }

    return result.version;
  } catch (error) {
    // Baileys reports some failures as a plain object with a message.
    const message =
      error instanceof Object && "message" in error ? error.message : error;

    console.warn(`WhatsApp Web version lookup (${source}) failed: ${message}`);

    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * WhatsApp refuses a stale client version. Its own site names the current one;
 * the number in the Baileys repository can be months old, so it comes last.
 * Resolves to undefined to keep Baileys' default.
 */
export function getWhatsAppWebVersion(): WebVersionEntry {
  if (cachedWebVersion && Date.now() < cachedWebVersion.expiresAt) {
    return cachedWebVersion;
  }

  const lookup = async () => {
    const live = await tryVersionSource("WhatsApp", () =>
      fetchLatestWaWebVersion()
    );

    lastLiveWebVersion = live ?? lastLiveWebVersion;

    const version =
      lastLiveWebVersion ??
      (await tryVersionSource("Baileys", () => fetchLatestBaileysVersion()));

    entry.expiresAt = Date.now() + (live ? VERSION_CACHE_MS : VERSION_RETRY_MS);

    return version;
  };

  const entry: WebVersionEntry = {
    expiresAt: Number.POSITIVE_INFINITY,
    startedAt: Date.now(),
    version: Promise.resolve(undefined),
  };

  cachedWebVersion = entry;
  entry.version = lookup();

  return entry;
}

/** Makes the next start look up another version, at most once a minute. */
export function refuseWhatsAppWebVersion(
  version: WAVersion,
  entry: WebVersionEntry
): void {
  // Another channel may already have replaced the version this socket used.
  if (entry !== cachedWebVersion) {
    return;
  }

  const key = versionKey(version);

  if (
    !refusedWebVersions.has(key) &&
    refusedWebVersions.size >= MAX_REFUSED_WEB_VERSIONS
  ) {
    const oldest = refusedWebVersions.values().next().value;

    if (oldest !== undefined) {
      refusedWebVersions.delete(oldest);
    }
  }

  refusedWebVersions.add(key);

  if (isSameVersion(version, lastLiveWebVersion)) {
    lastLiveWebVersion = undefined;
  }

  entry.expiresAt = Math.min(
    entry.expiresAt,
    entry.startedAt + VERSION_REFUSED_RETRY_MS
  );
}

export function resetWhatsAppWebVersionForTests(): void {
  cachedWebVersion = undefined;
  refusedWebVersions.clear();
  lastLiveWebVersion = undefined;
}
