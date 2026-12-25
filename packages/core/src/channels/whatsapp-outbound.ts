import { loadWhatsAppConfigFile } from "../whatsapp-config";
import type { ChannelSendResult, WhatsAppOutboundAdapter } from "./types";

const DEFAULT_OUTBOUND_PORT = 4312;

export const WHATSAPP_OUTBOUND_TOKEN_HEADER = "x-nakama-token";

export interface WhatsAppOutboundOptions {
  fetchImpl?: typeof fetch;
}

export function resolveWhatsAppOutboundPort(
  config: { outboundPort?: string | null } | null
): number {
  const raw = config?.outboundPort?.trim();

  if (!raw) {
    return DEFAULT_OUTBOUND_PORT;
  }

  const parsed = Number(raw);

  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65_535) {
    return DEFAULT_OUTBOUND_PORT;
  }

  return parsed;
}

export function createWhatsAppOutboundAdapter(
  options: WhatsAppOutboundOptions = {}
): WhatsAppOutboundAdapter {
  const fetchImpl = options.fetchImpl ?? fetch;

  return {
    async send(input): Promise<ChannelSendResult> {
      try {
        if (!(input.orgId && input.profileId)) {
          return {
            error: "Choose an agent connection before sending.",
            ok: false,
          };
        }

        const owner = { orgId: input.orgId, profileId: input.profileId };
        const config = await loadWhatsAppConfigFile(owner);

        if (!config?.pairedJid) {
          return { error: "WhatsApp is not paired.", ok: false };
        }

        if (!(config.outboundPort && config.outboundToken)) {
          return { error: "WhatsApp worker is not connected.", ok: false };
        }

        const port = resolveWhatsAppOutboundPort(config);
        const headers = new Headers({ "Content-Type": "application/json" });

        if (config.outboundToken) {
          headers.set(WHATSAPP_OUTBOUND_TOKEN_HEADER, config.outboundToken);
        }

        let response: Response;

        try {
          response = await fetchImpl(`http://127.0.0.1:${port}/send`, {
            body: JSON.stringify({ text: input.text }),
            headers,
            method: "POST",
          });
        } catch (error) {
          // The worker is down or restarting: a later try can reach it.
          const message =
            error instanceof Error ? error.message : String(error);

          return { error: message, ok: false, transient: true };
        }

        if (!response.ok) {
          const body = await response.text();

          return {
            error: `WhatsApp worker error (${response.status}): ${body.slice(0, 200)}`,
            ok: false,
            transient: response.status === 429 || response.status >= 500,
          };
        }

        return { ok: true };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);

        return { error: message, ok: false };
      }
    },
  };
}
