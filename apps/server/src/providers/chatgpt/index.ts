import type {
  ChatCompletionResult,
  GenerateChatInput,
  GenerateTextInput,
  GenerateTextResult,
  ProviderClient,
  StreamChatHandlers,
} from "@nakama/core";
import {
  type ChatgptOAuthCredentials,
  chatgptOAuthNeedsRefresh,
} from "@nakama/core";
import { generateOpenAIResponsesChat } from "../openai/responses";
import { ProviderHttpError } from "../shared";
import {
  CHATGPT_CODEX_BASE_URL,
  refreshChatgptOAuthToken,
  signInExpiredError,
} from "./oauth";

export interface ChatgptProviderOptions {
  getOAuth: () => ChatgptOAuthCredentials | null;
  model: string;
  onTokenRefresh?: (oauth: ChatgptOAuthCredentials) => Promise<void>;
}

async function resolveAccessToken(
  options: ChatgptProviderOptions
): Promise<ChatgptOAuthCredentials> {
  const current = options.getOAuth();

  if (!current) {
    throw signInExpiredError(
      "ChatGPT is not connected. A platform admin must connect it in Settings → AI Providers (/settings/providers)."
    );
  }

  if (!chatgptOAuthNeedsRefresh(current)) {
    return current;
  }

  const refreshed = await refreshChatgptOAuthToken(current.refreshToken);
  await options.onTokenRefresh?.(refreshed);

  return refreshed;
}

/**
 * The upstream can reject a token before its stored expiry. Gives the token to
 * send again, or throws when the sign-in is dead.
 */
async function replaceRejectedToken(
  options: ChatgptProviderOptions,
  rejected: ChatgptOAuthCredentials
): Promise<ChatgptOAuthCredentials> {
  // Another call may have rotated the tokens after this one read them. Its
  // refresh token is then spent, so use the saved tokens instead.
  const latest = options.getOAuth() ?? rejected;

  if (
    latest.refreshToken !== rejected.refreshToken &&
    !chatgptOAuthNeedsRefresh(latest)
  ) {
    return latest;
  }

  const refreshed = await refreshChatgptOAuthToken(latest.refreshToken);
  await options.onTokenRefresh?.(refreshed);

  return refreshed;
}

export function createChatgptProvider(
  options: ChatgptProviderOptions
): ProviderClient {
  const model = options.model;

  async function runChat(
    input: GenerateChatInput,
    handlers?: StreamChatHandlers
  ): Promise<ChatCompletionResult> {
    const send = (oauth: ChatgptOAuthCredentials) => {
      const request: Parameters<typeof generateOpenAIResponsesChat>[0] = {
        apiKey: oauth.accessToken,
        baseUrl: CHATGPT_CODEX_BASE_URL,
        extraHeaders: {
          "ChatGPT-Account-ID": oauth.accountId,
          "OpenAI-Beta": "responses=v1",
          originator: "nakama",
          version: "1.0.0",
        },
        input,
        label: "ChatGPT",
        model,
        provider: "chatgpt",
        // Codex rejects non-streaming /responses calls.
        stream: true,
        supportsThinking: true,
      };

      if (handlers) {
        request.handlers = handlers;
      }

      return generateOpenAIResponsesChat(request);
    };

    const oauth = await resolveAccessToken(options);

    try {
      return await send(oauth);
    } catch (error) {
      // A 401 comes before any output, so the request is safe to send again.
      if (
        !(error instanceof ProviderHttpError && error.upstreamStatus === 401)
      ) {
        throw error;
      }
    }

    const replaced = await replaceRejectedToken(options, oauth);

    try {
      return await send(replaced);
    } catch (error) {
      throw error instanceof ProviderHttpError && error.upstreamStatus === 401
        ? signInExpiredError()
        : error;
    }
  }

  return {
    generateChat(input) {
      return runChat(input);
    },
    async generateText(input: GenerateTextInput): Promise<GenerateTextResult> {
      const useJson = (input.format ?? "json") === "json";

      const system = useJson
        ? `${input.system}\n\nRespond with valid JSON only.`
        : `${input.system}\n\nReturn only the requested text. No JSON, labels, or markdown fences.`;

      const result = await runChat({
        messages: [{ content: input.prompt, role: "user" }],
        system,
      });

      const content = result.content.trim();

      if (!content) {
        throw new Error("ChatGPT returned an empty response.");
      }

      const textResult: GenerateTextResult = { content };

      if (result.usage) {
        textResult.usage = result.usage;
      }

      return textResult;
    },
    name: "chatgpt",
    streamChat(input, handlers) {
      return runChat(input, handlers);
    },
  };
}
