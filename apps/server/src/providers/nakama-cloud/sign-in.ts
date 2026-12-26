import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
  randomUUID,
  sign,
  timingSafeEqual,
} from "node:crypto";
import { hostname } from "node:os";
import {
  type CustomModelEntry,
  log,
  type NakamaCloudAccount,
} from "@nakama/core";
import { desktopConnectCode } from "@nakama/core/contract";
import { z } from "zod";
import type { ManagedSecrets } from "../../services/managed-secrets";
import { NakamaCloudPasses } from "./passes";

export const NAKAMA_CLOUD_PROVIDER_ID = "nakama-cloud";

/** The provider a token pack signs in to. It is of the netra type. */
export const NAKAMA_TOKENS_PROVIDER_ID = "nakama-tokens";

const TOKEN_KEY_PATH = "/api/desktop/token-key";

const TOKEN_KEY_TIMEOUT_MS = 15_000;

const SECRET_SCOPE = "global";

const DEVICE_KEY_SECRET = "nakama-cloud-device-key";

/** Keys the site has not ended yet, kept so the next try can end them. */
const ENDING_KEYS_SECRET = "nakama-tokens-ending-keys";

/** Far more than anyone signs out of offline; it keeps the secret small. */
const MAX_ENDING_KEYS = 20;

const INSTALL_ID_SECRET = "nakama-cloud-install-id";

/**
 * A sign-in link that is not used stops working after this long: enough to
 * buy tokens on the way.
 */
const SIGN_IN_WINDOW_MS = 30 * 60 * 1000;

/** A limit the cloud sends; a bad value is dropped, not a failed sign-in. */
const tokenCount = z.number().int().positive().optional().catch(undefined);

const flag = z.boolean().optional().catch(undefined);

const modelsSchema = z.object({
  models: z.array(
    z.object({
      contextWindow: tokenCount,
      default: z.boolean().optional(),
      id: z.string(),
      maxOutputTokens: tokenCount,
      name: z.string(),
      providerId: z.string().optional(),
      supportsThinking: flag,
      supportsVision: flag,
    })
  ),
});

export interface NakamaCloudConnection {
  account: NakamaCloudAccount;
  cloudUrl: string;
  models: CustomModelEntry[];
}

/** This computer's own key for the person's token pack. */
export interface NakamaTokensConnection {
  account: string;
  apiKey: string;
  cloudUrl: string;
}

const tokenKeySchema = z.object({
  account: z.string(),
  apiKey: z.string().startsWith("nk_code_"),
});

const endingKeysSchema = z.array(
  z.object({ apiKey: z.string(), cloudUrl: z.string() })
);

type EndingKey = z.infer<typeof endingKeysSchema>[number];

interface DeviceKey {
  installId: string;
  privateKey: KeyObject;
  publicKey: string;
}

/**
 * The callback pages close their connection: after the listener stops, a
 * kept-alive socket would still reach the handler.
 */
const PAGE_HEADERS = {
  connection: "close",
  "content-type": "text/html; charset=utf-8",
};

const CALLBACK_PAGE = `<!doctype html><meta charset="utf-8"><title>Nakama</title>
<body style="font:16px system-ui;display:grid;place-items:center;height:90vh">
<p>Nakama Desktop is connected. You can close this tab.</p></body>`;

const RETRY_PAGE = `<!doctype html><meta charset="utf-8"><title>Nakama</title>
<body style="font:16px system-ui;display:grid;place-items:center;height:90vh">
<p>Nakama Desktop could not finish. Reload this page to try again.</p></body>`;

const FAILED_PAGE = `<!doctype html><meta charset="utf-8"><title>Nakama</title>
<body style="font:16px system-ui;display:grid;place-items:center;height:90vh">
<p>This sign-in link is not valid. Start again from Nakama Desktop.</p></body>`;

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);

  return left.length === right.length && timingSafeEqual(left, right);
}

const IP_HOST = /^(\d+\.){3}\d+$|^\[/;

/**
 * The server that answered the Connect. withnakama.com sends the Connect page
 * on to the workspace the person picks, and that workspace names itself in
 * `cloud`. Only a subdomain of the start address, on the same scheme and port,
 * is trusted. Null refuses the callback.
 */
function answeringCloud(startUrl: string, named: string | null): string | null {
  if (!named) {
    return startUrl;
  }

  let url: URL;

  try {
    url = new URL(named);
  } catch {
    return null;
  }

  const start = new URL(startUrl);

  if (url.href !== `${url.origin}/` || url.username || url.password) {
    return null;
  }

  if (url.origin === start.origin) {
    return startUrl;
  }

  const subdomain =
    !IP_HOST.test(start.hostname) &&
    url.hostname.endsWith(`.${start.hostname}`);

  return subdomain && url.protocol === start.protocol && url.port === start.port
    ? url.origin
    : null;
}

/**
 * Signs this computer in to Nakama Cloud in the person's own browser. The
 * Connect page sends the result back to a one-time 127.0.0.1 address
 * (RFC 8252), with a state value only this computer knows.
 */
export class NakamaCloudSignIn {
  /** One at a time, so two sign-outs do not lose each other's key. */
  private ending: Promise<void> = Promise.resolve();
  private key: Promise<DeviceKey> | null = null;
  private listener: { stop: (force?: boolean) => void } | null = null;
  private readonly passes = new Map<string, NakamaCloudPasses>();

  constructor(
    private readonly secrets: ManagedSecrets,
    private readonly onConnected: (
      connection: NakamaCloudConnection
    ) => Promise<void>,
    private readonly onTokens: (
      connection: NakamaTokensConnection
    ) => Promise<void>,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  /** The device key, made one time and kept in the encrypted secrets store. */
  private deviceKey(): Promise<DeviceKey> {
    this.key ??= this.loadOrCreateKey().catch((error: Error) => {
      this.key = null;
      throw error;
    });

    return this.key;
  }

  private async loadOrCreateKey(): Promise<DeviceKey> {
    const stored = await this.secrets.resolve(SECRET_SCOPE, DEVICE_KEY_SECRET);
    const install = await this.secrets.resolve(SECRET_SCOPE, INSTALL_ID_SECRET);

    if (stored.value && install.value) {
      const privateKey = createPrivateKey({
        format: "der",
        key: Buffer.from(stored.value, "base64"),
        type: "pkcs8",
      });

      return {
        installId: install.value,
        privateKey,
        publicKey: rawPublicKey(privateKey),
      };
    }

    const { privateKey } = generateKeyPairSync("ed25519");
    const installId = `install_${randomUUID()}`;

    await this.secrets.save(
      SECRET_SCOPE,
      DEVICE_KEY_SECRET,
      privateKey.export({ format: "der", type: "pkcs8" }).toString("base64")
    );
    await this.secrets.save(SECRET_SCOPE, INSTALL_ID_SECRET, installId);

    return { installId, privateKey, publicKey: rawPublicKey(privateKey) };
  }

  /**
   * Trades the code the browser brought for this computer's own key. The
   * code is signed with the device key, so nobody else can use it. Null when
   * the site refuses it: only a new sign-in helps.
   */
  private async tokenKey(
    cloudUrl: string,
    code: string
  ): Promise<NakamaTokensConnection | null> {
    const { privateKey } = await this.deviceKey();

    const signature = sign(
      null,
      Buffer.from(`nakama-desktop-tokens\n${code}`),
      privateKey
    ).toString("base64");

    const response = await this.fetchImpl(`${cloudUrl}${TOKEN_KEY_PATH}`, {
      body: JSON.stringify({ code, signature }),
      headers: { "content-type": "application/json" },
      method: "POST",
      signal: AbortSignal.timeout(TOKEN_KEY_TIMEOUT_MS),
    });

    if (response.status >= 400 && response.status < 500) {
      return null;
    }

    if (!response.ok) {
      throw new Error(`Nakama Tokens: HTTP ${response.status}`);
    }

    return { ...tokenKeySchema.parse(await response.json()), cloudUrl };
  }

  /**
   * Ends this computer's Nakama Tokens key, and any key an earlier try could
   * not end. A key the site did not end is kept for the next sign-out or
   * start. Never throws: the local sign-out goes on.
   */
  endTokenKeys(ended?: EndingKey): Promise<void> {
    this.ending = this.ending
      .then(() => this.endKeys(ended))
      .catch((error) => {
        log("warn", "nakama_cloud.tokens_keys_not_ended", {
          error: error instanceof Error ? error.message : String(error),
        });
      });

    return this.ending;
  }

  private async endKeys(ended?: EndingKey): Promise<void> {
    const waiting = await this.endingKeys();
    const keys = ended ? [...waiting, ended] : waiting;

    if (keys.length === 0) {
      return;
    }

    const live = (
      await Promise.all(
        keys.map(async (key) => ((await this.endKey(key)) ? [] : [key]))
      )
    ).flat();

    if (live.length > 0) {
      await this.secrets.save(
        SECRET_SCOPE,
        ENDING_KEYS_SECRET,
        JSON.stringify(live.slice(-MAX_ENDING_KEYS))
      );
    } else if (waiting.length > 0) {
      await this.secrets.delete(SECRET_SCOPE, ENDING_KEYS_SECRET);
    }
  }

  private async endingKeys(): Promise<EndingKey[]> {
    try {
      const { value } = await this.secrets.resolve(
        SECRET_SCOPE,
        ENDING_KEYS_SECRET
      );

      return value ? endingKeysSchema.parse(JSON.parse(value)) : [];
    } catch (error) {
      // An unreadable list must not stop the key that ends now.
      log("warn", "nakama_cloud.tokens_ending_keys_unreadable", {
        error: error instanceof Error ? error.message : String(error),
      });

      return [];
    }
  }

  /** True when the key no longer works; 401 means it had already ended. */
  private async endKey({ apiKey, cloudUrl }: EndingKey): Promise<boolean> {
    try {
      const { ok, status } = await this.fetchImpl(
        `${cloudUrl}${TOKEN_KEY_PATH}`,
        {
          headers: { authorization: `Bearer ${apiKey}` },
          method: "DELETE",
          signal: AbortSignal.timeout(TOKEN_KEY_TIMEOUT_MS),
        }
      );

      if (ok || status === 401) {
        return true;
      }

      throw new Error(`HTTP ${status}`);
    } catch (error) {
      log("warn", "nakama_cloud.tokens_key_not_ended", {
        cloudUrl,
        error: error instanceof Error ? error.message : String(error),
      });

      return false;
    }
  }

  /** Passes for a signed-in Nakama Cloud instance, one cache per computer. */
  passesFor(cloudUrl: string, computerId: string): NakamaCloudPasses {
    const cacheKey = `${cloudUrl} ${computerId}`;
    const cached = this.passes.get(cacheKey);

    if (cached) {
      return cached;
    }

    const passes = new NakamaCloudPasses({
      baseUrl: cloudUrl,
      computerId,
      fetch: this.fetchImpl,
      sign: async (payload) =>
        sign(null, payload, (await this.deviceKey()).privateKey).toString(
          "base64"
        ),
    });

    this.passes.set(cacheKey, passes);

    return passes;
  }

  /**
   * Opens the one-time listener and returns the Connect page address to open
   * in the browser. A new start replaces an unfinished one.
   */
  async start(input: {
    cloudUrl: string;
    computerName?: string;
  }): Promise<{ code: string; connectUrl: string }> {
    this.stop();

    const key = await this.deviceKey();
    const state = randomBytes(24).toString("base64url");
    const startUrl = new URL(input.cloudUrl).origin;

    // A code works one time, so a reload after a failed save uses this key.
    let tokens: NakamaTokensConnection | null = null;

    const server = Bun.serve({
      fetch: async (request) => {
        const url = new URL(request.url);

        if (url.pathname !== "/callback") {
          return new Response("Not found", { status: 404 });
        }

        const params = url.searchParams;
        const computerId = params.get("computerId")?.trim() ?? "";
        const confirmCode = params.get("confirmCode")?.trim() ?? "";
        const tokenCode = params.get("tokenCode")?.trim() ?? "";
        const cloudUrl = answeringCloud(startUrl, params.get("cloud"));

        // A cancelled or replaced sign-in (a request on a kept-open
        // connection) must not use the code: that would activate the computer.
        const current =
          this.listener === server &&
          sameText(params.get("state") ?? "", state);

        if (current && tokenCode) {
          try {
            // Always the site this computer opened, never one the link names.
            tokens ??= await this.tokenKey(startUrl, tokenCode);

            if (tokens && this.listener !== server) {
              await this.endTokenKeys({
                apiKey: tokens.apiKey,
                cloudUrl: startUrl,
              });
              tokens = null;
            }

            if (!tokens) {
              return new Response(FAILED_PAGE, {
                headers: PAGE_HEADERS,
                status: 400,
              });
            }

            await this.onTokens(tokens);
          } catch (error) {
            log("warn", "nakama_cloud.tokens_sign_in_failed", {
              cloudUrl: startUrl,
              error: error instanceof Error ? error.message : String(error),
            });

            return new Response(RETRY_PAGE, {
              headers: PAGE_HEADERS,
              status: 502,
            });
          }

          this.stop();

          return new Response(CALLBACK_PAGE, { headers: PAGE_HEADERS });
        }

        if (!(current && computerId && confirmCode && cloudUrl)) {
          return new Response(FAILED_PAGE, {
            headers: PAGE_HEADERS,
            status: 400,
          });
        }

        // The listener stays open on a failure, so a reload of this page retries.
        try {
          this.passesFor(cloudUrl, computerId).confirmWith(confirmCode);
          const models = await this.cloudModels(cloudUrl, computerId);

          // Cancelled or replaced while the models loaded: the computer is
          // active in the cloud now, so remove it there and do not sign in.
          if (this.listener !== server) {
            await this.revoke(cloudUrl, computerId);

            return new Response(FAILED_PAGE, {
              headers: PAGE_HEADERS,
              status: 400,
            });
          }

          await this.onConnected({
            account: {
              account: params.get("account")?.trim() ?? "",
              computerId,
              orgId: params.get("orgId")?.trim() ?? "",
              orgName: params.get("orgName")?.trim() ?? "",
            },
            cloudUrl,
            models,
          });
        } catch (error) {
          // The page asks for a reload; the log says why it failed.
          log("warn", "nakama_cloud.sign_in_failed", {
            cloudUrl,
            computerId,
            error: error instanceof Error ? error.message : String(error),
          });

          return new Response(RETRY_PAGE, {
            headers: PAGE_HEADERS,
            status: 502,
          });
        }

        this.stop();

        return new Response(CALLBACK_PAGE, {
          headers: PAGE_HEADERS,
        });
      },
      hostname: "127.0.0.1",
      port: 0,
    });

    this.listener = server;
    setTimeout(() => {
      if (this.listener === server) {
        this.stop();
      }
    }, SIGN_IN_WINDOW_MS).unref();

    const connectUrl = new URL("/desktop/connect", startUrl);
    connectUrl.searchParams.set("install", key.installId);
    connectUrl.searchParams.set("key", key.publicKey);
    connectUrl.searchParams.set(
      "name",
      input.computerName?.trim() || hostname().replace(/\.local$/i, "")
    );
    connectUrl.searchParams.set(
      "return",
      `http://127.0.0.1:${server.port}/callback`
    );
    connectUrl.searchParams.set("state", state);
    // This version can also use a token pack. An older page ignores it.
    connectUrl.searchParams.set("tokens", "1");

    return {
      code: await desktopConnectCode(state),
      connectUrl: connectUrl.toString(),
    };
  }

  /** Sign out: this computer removes itself in the cloud. Best effort. */
  async revoke(cloudUrl: string, computerId: string): Promise<void> {
    const passes = this.passesFor(cloudUrl, computerId);

    try {
      const pass = await passes.get();

      await this.fetchImpl(`${cloudUrl}/v1/llm/computer`, {
        headers: { authorization: `Bearer ${pass}` },
        method: "DELETE",
      });
    } catch {
      // Offline or already removed: the local sign-out still happens.
    }

    this.passes.delete(`${cloudUrl} ${computerId}`);
  }

  stop(): void {
    // Not forced: the callback response still has to reach the browser.
    this.listener?.stop();
    this.listener = null;
  }

  /** The team's models, as model entries of the Nakama Cloud provider. */
  async cloudModels(
    cloudUrl: string,
    computerId: string
  ): Promise<CustomModelEntry[]> {
    const pass = await this.passesFor(cloudUrl, computerId).get();

    const response = await this.fetchImpl(`${cloudUrl}/v1/llm/models`, {
      headers: { authorization: `Bearer ${pass}` },
    });

    // No models is no sign-in: the callback shows the retry page instead.
    if (!response.ok) {
      throw new Error(`Nakama Cloud models: HTTP ${response.status}`);
    }

    let hasDefault = false;

    return modelsSchema.parse(await response.json()).models.map((model) => {
      // The cloud resolves "<its provider>::<model>" back to its own provider.
      const entry: CustomModelEntry = {
        id: model.providerId ? `${model.providerId}::${model.id}` : model.id,
        name: model.name,
      };

      // Saved config takes one default and JSON values only (no undefined
      // fields). An older cloud marks one default per provider.
      if (model.default && !hasDefault) {
        entry.default = true;
        hasDefault = true;
      }

      // The model's limits and abilities, so the desktop compacts and sends
      // images as the model allows, not by a default.
      if (model.contextWindow !== undefined) {
        entry.contextWindow = model.contextWindow;
      }

      if (model.maxOutputTokens !== undefined) {
        entry.maxOutputTokens = model.maxOutputTokens;
      }

      if (model.supportsThinking !== undefined) {
        entry.supportsThinking = model.supportsThinking;
      }

      if (model.supportsVision !== undefined) {
        entry.supportsVision = model.supportsVision;
      }

      return entry;
    });
  }
}

/** The server's one sign-in, so every provider factory call finds its passes. */
let active: NakamaCloudSignIn | null = null;

export function useNakamaCloudSignIn(signIn: NakamaCloudSignIn | null): void {
  active = signIn;
}

export function activeNakamaCloudPasses(instance: {
  baseUrl?: string;
  nakamaCloud?: NakamaCloudAccount;
}): NakamaCloudPasses | null {
  return active && instance.baseUrl && instance.nakamaCloud
    ? active.passesFor(instance.baseUrl, instance.nakamaCloud.computerId)
    : null;
}

function rawPublicKey(privateKey: KeyObject): string {
  return createPublicKey(privateKey)
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("base64");
}
