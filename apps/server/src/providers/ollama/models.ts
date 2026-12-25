import {
  type CustomModelEntry,
  isValidBaseUrl,
  NakamaApiError,
  normalizeBaseUrl,
} from "@nakama/core";
import { fetchNotLinkLocal } from "../../services/mcp-fetch";
import { fetchRemoteOpenAIModels } from "../compatible-models";

interface OllamaTagsResponse {
  models?: Array<{ name?: string; model?: string }>;
}

function ollamaTagsUrl(baseUrl: string): string {
  const normalized = normalizeBaseUrl(baseUrl);

  if (!isValidBaseUrl(normalized)) {
    throw new NakamaApiError(
      "Ollama base URL must start with http:// or https://.",
      400
    );
  }

  const url = new URL(normalized);

  // Keep a reverse-proxy prefix only before a final /v1. Other paths use the root.
  const prefix = url.pathname.endsWith("/v1") ? url.pathname.slice(0, -3) : "";

  return `${url.origin}${prefix}/api/tags`;
}

async function fetchOllamaTagsModels(
  baseUrl: string,
  apiKey: string
): Promise<CustomModelEntry[]> {
  const headers = new Headers({ Accept: "application/json" });

  if (apiKey.trim()) {
    headers.set("Authorization", `Bearer ${apiKey.trim()}`);
  }

  const tagsUrl = ollamaTagsUrl(baseUrl);
  let response: Response;

  try {
    response = await fetchNotLinkLocal(tagsUrl, {
      headers,
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    // The link-local guard says why; "cannot reach" would be wrong.
    if (error instanceof NakamaApiError) {
      throw error;
    }

    throw new NakamaApiError(
      `Cannot reach Ollama at ${new URL(tagsUrl).host}. Start Ollama, then refresh.`,
      502
    );
  }

  if (!response.ok) {
    await response.body?.cancel();

    throw new Error(
      `Could not fetch Ollama models from ${new URL(tagsUrl).pathname} (${response.status}).`
    );
  }

  // SAFETY: The upstream payload is validated or constructed by the provider adapter before this conversion.
  const payload = (await response.json()) as OllamaTagsResponse;

  const ids = (payload.models ?? [])
    .map((entry) => entry.name?.trim() || entry.model?.trim())
    .filter((id): id is string => Boolean(id));

  if (ids.length === 0) {
    throw new Error(
      "Ollama /api/tags response did not include any model names."
    );
  }

  return [...new Set(ids)]
    .sort((left, right) => left.localeCompare(right))
    .map((id) => ({ id, name: id }));
}

export async function fetchOllamaModels(
  baseUrl: string,
  apiKey = ""
): Promise<CustomModelEntry[]> {
  const normalizedBaseUrl = normalizeBaseUrl(baseUrl);

  try {
    const remote = await fetchRemoteOpenAIModels(normalizedBaseUrl, apiKey);

    if (remote.length > 0) {
      return remote;
    }
  } catch {
    // Fall through to native /api/tags.
  }

  return fetchOllamaTagsModels(normalizedBaseUrl, apiKey);
}
