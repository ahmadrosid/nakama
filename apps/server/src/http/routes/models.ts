import { createRoute, z } from "@hono/zod-openapi";
import {
  type AgentBrowserStatusResponse,
  type CheckProviderResponse,
  CODING_AGENT_IDS,
  type CodingAgentModelsResponse,
  type CodingAgentProviderSummary,
  type ComposioSettingsResponse,
  type ConfigureProviderResponse,
  type CreateProviderResponse,
  type DeleteProviderResponse,
  type DiscordSettingsResponse,
  type EmailSettingsResponse,
  type ErrorTrackingSettingsResponse,
  formatServerError,
  type GenerateImageResponse,
  type ImageGenerationSettingsResponse,
  type ListCodingAgentProvidersResponse,
  type ListProvidersResponse,
  type ListTimezonesResponse,
  type ListWhatsAppConversationsResponse,
  type ModelsResponse,
  NakamaApiError,
  type ProviderInstanceSummary,
  reportError,
  resetWhatsAppSessionForReconnect,
  type SendEmailTestRequest,
  type SendEmailTestResponse,
  type SendErrorTrackingTestResponse,
  type SlackSettingsResponse,
  type TelegramAccessRequestsResponse,
  type TelegramPairingStartResponse,
  type TelegramPairingStatusResponse,
  type TelegramSettingsResponse,
  type ThinkingSettingsResponse,
  type TimezoneSettingsResponse,
  type TranscribeAudioResponse,
  type TranscriptionSettingsResponse,
  type UpdateProviderResponse,
  type UpdateSlackSettingsRequest,
  type VideoGenerationSettingsResponse,
  type VisionSettingsResponse,
  WEB_SEARCH_PROVIDERS,
  type WebSearchProvider,
  type WebSearchSettingsResponse,
  type WhatsAppSettingsResponse,
} from "@nakama/core";
import { ChannelConfigBusyError } from "@nakama/core/channel-config-shared";
import { USER_PROVIDER_NAMES } from "@nakama/core/provider-resolution";
import {
  checkSlackTokensMatch,
  checkSlackWorkspaceAccess,
  loadSlackConfigFile,
  loadSlackSettingsPublic,
  regenerateSlackHandshake,
  saveSlackConfig,
  validateSlackTokens,
} from "@nakama/core/slack-config";
import { TELEGRAM_AGENT_GROUP_GONE } from "@nakama/core/telegram-config";
import { THINKING_EFFORTS } from "@nakama/core/thinking-effort";
import type { Context, MiddlewareHandler } from "hono";
import {
  completeChatgptOAuthDeviceSession,
  fetchChatgptCodexModels,
  startChatgptOAuthDeviceSession,
} from "../../providers/chatgpt/oauth";
import {
  completeXaiOAuthDeviceSession,
  fetchXaiOAuthModels,
  startXaiOAuthDeviceSession,
} from "../../providers/xai-oauth/oauth";
import { installAgentBrowser } from "../../services/agent-browser-service";
import { getGroupSession } from "../../services/agent-group-store";
import {
  getExternalModelCatalog,
  isExternalModelCatalogId,
} from "../../services/external-model-catalog-service";
import { getTimezoneCatalog } from "../../services/timezone-catalog-service";
import { resolveChannelOwner } from "../channel-owner";
import { streamAgentBrowserInstall } from "../coding-harness-install-stream";
import type { ServerOptions } from "../context";
import { errorResponses, errorSchema } from "../openapi";
import {
  requireActiveOrgIdFromContext,
  requireOrgAdminFromContext,
  requireOrgAdminOrPlatformAdminFromContext,
  requireOrgMemberFromContext,
  requirePlatformAdminFromContext,
} from "../org-guards";
import {
  errorResponse,
  getRequestAuth,
  json,
  readJson,
  readOptionalJson,
} from "../shared";
import type { AppEnv, HonoApp } from "../types";
import { GROUP_MESSAGE_CHARS } from "./agent-groups";

function providerIdentity(provider: ProviderInstanceSummary) {
  return {
    createdAt: provider.createdAt,
    id: provider.id,
    label: provider.label,
    modelCount: provider.modelCount,
    type: provider.type,
  };
}

/** Longest time one Telegram message may keep a group run going. */
const TELEGRAM_GROUP_RUN_MS = 15 * 60_000;

export function registerModelRoutes(
  app: HonoApp,
  options: ServerOptions
): void {
  const { agent, workerManager } = options;

  const xaiOAuthSchema = z.object({
    accessToken: z.string(),
    refreshToken: z.string(),
    expiresAt: z.string(),
  });

  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      path: "/v1/xai-oauth/device/start",
      operationId: "startXaiOAuthDevice",
      tags: ["Models"],
      summary: "Start Grok subscription sign-in",
      responses: {
        200: {
          description: "Device sign-in code",
          content: {
            "application/json": {
              schema: z.object({
                sessionId: z.string(),
                userCode: z.string(),
                verificationUri: z.string(),
                intervalSeconds: z.number(),
              }),
            },
          },
        },
        400: {
          description: "Sign-in failed",
          content: { "application/json": { schema: errorSchema } },
        },
      },
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      path: "/v1/xai-oauth/device/complete",
      operationId: "completeXaiOAuthDevice",
      tags: ["Models"],
      summary: "Complete Grok subscription sign-in",
      request: {
        body: {
          required: true,
          content: {
            "application/json": { schema: z.object({ sessionId: z.string() }) },
          },
        },
      },
      responses: {
        200: {
          description: "Grok credentials and language models",
          content: {
            "application/json": {
              schema: z.object({
                xaiOAuth: xaiOAuthSchema,
                models: z.array(
                  z.object({ id: z.string(), name: z.string().optional() })
                ),
              }),
            },
          },
        },
        400: {
          description: "Sign-in failed",
          content: { "application/json": { schema: errorSchema } },
        },
      },
    })
  );

  const providerIdParam = z.object({
    providerId: z
      .string()
      .openapi({ param: { in: "path", name: "providerId" } }),
  });

  const modelsResponseSchema = z
    .object({ models: z.array(z.object({}).passthrough()) })
    .passthrough()
    .openapi("ModelsResponse");

  const providersResponseSchema = z
    .object({ providers: z.array(z.object({}).passthrough()) })
    .passthrough()
    .openapi("ListProvidersResponse");

  const createProviderResponseSchema = z
    .object({})
    .passthrough()
    .openapi("CreateProviderResponse");

  const updateProviderResponseSchema = z
    .object({})
    .passthrough()
    .openapi("UpdateProviderResponse");

  const deleteProviderResponseSchema = z
    .object({})
    .passthrough()
    .openapi("DeleteProviderResponse");

  const configureProviderResponseSchema = z
    .object({})
    .passthrough()
    .openapi("ConfigureProviderResponse");

  const timezonesResponseSchema = z
    .object({ timezones: z.array(z.object({}).passthrough()) })
    .passthrough()
    .openapi("ListTimezonesResponse");

  const timezoneSettingsSchema = z
    .object({ timezone: z.string() })
    .openapi("TimezoneSettingsResponse");

  const thinkingSettingsSchema = z
    .object({})
    .passthrough()
    .openapi("ThinkingSettingsResponse");

  const visionSettingsSchema = z
    .object({})
    .passthrough()
    .openapi("VisionSettingsResponse");

  const transcriptionSettingsSchema = z
    .object({})
    .passthrough()
    .openapi("TranscriptionSettingsResponse");

  const imageGenerationSettingsSchema = z
    .object({})
    .passthrough()
    .openapi("ImageGenerationSettingsResponse");

  const videoGenerationSettingsSchema = z
    .object({})
    .passthrough()
    .openapi("VideoGenerationSettingsResponse");

  const generateImageRequestSchema = z
    .object({ prompt: z.string(), size: z.string().optional() })
    .passthrough()
    .openapi("GenerateImageRequest");

  const generateImageResponseSchema = z
    .object({})
    .passthrough()
    .openapi("GenerateImageResponse");

  const transcribeAudioRequestSchema = z
    .object({
      data: z.string(),
      filename: z.string().optional(),
      mediaType: z.string(),
    })
    .passthrough()
    .openapi("TranscribeAudioRequest");

  const transcribeAudioResponseSchema = z
    .object({})
    .passthrough()
    .openapi("TranscribeAudioResponse");

  const telegramSettingsSchema = z
    .object({})
    .passthrough()
    .openapi("TelegramSettingsResponse");

  const telegramPairingStartSchema = z
    .object({})
    .passthrough()
    .openapi("TelegramPairingStartResponse");

  const telegramPairingStatusSchema = z
    .object({})
    .passthrough()
    .openapi("TelegramPairingStatusResponse");

  const startTelegramPairingSchema = z
    .object({ profileId: z.string() })
    .openapi("StartTelegramPairingRequest");

  const applyTelegramPairingSchema = z
    .object({ profileId: z.string() })
    .openapi("ApplyTelegramPairingRequest");

  const discordSettingsSchema = z
    .object({})
    .passthrough()
    .openapi("DiscordSettingsResponse");

  const slackMemberIds = z
    .array(z.string())
    .openapi({ example: ["U01ABCDEF"] });

  const slackSettingsSchema = z
    .object({
      allowedUserIds: slackMemberIds.describe(
        "Member IDs allowed without pairing."
      ),
      allowWorkspace: z
        .boolean()
        .describe(
          "Every full member of the workspace may chat. Guests and people from other orgs still need pairing."
        ),
      appTokenMasked: z
        .string()
        .nullable()
        .describe("Last characters of the saved app token (xapp-)."),
      botTokenMasked: z
        .string()
        .nullable()
        .describe("Last characters of the saved bot token (xoxb-)."),
      configured: z.boolean().describe("True once both tokens are saved."),
      handshakeCode: z
        .string()
        .nullable()
        .describe(
          "Pairing code to send to the app in Slack, if one is active."
        ),
      pairedUserIds: slackMemberIds.describe("Members linked by pairing."),
      profileId: z.string().describe("Agent this connection belongs to."),
    })
    .openapi("SlackSettingsResponse");

  const updateSlackRequestSchema = z
    .object({
      allowedUserIds: z
        .string()
        .optional()
        .describe("Comma separated member IDs. Replaces the saved list."),
      allowWorkspace: z
        .boolean()
        .optional()
        .describe("Turning it on requires the users:read bot scope."),
      appToken: z
        .string()
        .optional()
        .describe("App-level token with connections:write. Omit to keep."),
      botToken: z
        .string()
        .optional()
        .describe("Bot User OAuth Token. Omit to keep the saved one."),
    })
    .openapi("UpdateSlackSettingsRequest");

  const composioSettingsSchema = z
    .object({})
    .passthrough()
    .openapi("ComposioSettingsResponse");

  const errorTrackingSettingsSchema = z
    .object({})
    .passthrough()
    .openapi("ErrorTrackingSettingsResponse");

  const updateErrorTrackingRequestSchema = z
    .object({
      dsn: z.string().optional(),
      nakamaReports: z.boolean().optional(),
    })
    .passthrough()
    .openapi("UpdateErrorTrackingSettingsRequest");

  const reportClientErrorSchema = z
    .object({
      message: z.string().max(4000),
      name: z.string().max(200),
      stack: z.string().max(16_000).optional(),
    })
    .openapi("ReportClientErrorRequest");

  const clientErrorWindow = { count: 0, startedAt: 0 };

  const sendErrorTrackingTestSchema = z
    .object({})
    .passthrough()
    .openapi("SendErrorTrackingTestResponse");

  const emailSettingsSchema = z
    .object({})
    .passthrough()
    .openapi("EmailSettingsResponse");

  const webSearchSettingsSchema = z
    .object({})
    .passthrough()
    .openapi("WebSearchSettingsResponse");

  const updateWebSearchRequestSchema = z
    .object({
      apiKey: z.string().optional(),
      endpoint: z.string().optional(),
      // Derived from the vendor list so a back-end the tool supports cannot be
      // refused here.
      provider: z.enum(WEB_SEARCH_PROVIDERS).nullable().optional(),
    })
    .openapi("UpdateWebSearchSettingsRequest");

  const agentBrowserStatusSchema = z
    .object({})
    .passthrough()
    .openapi("AgentBrowserStatusResponse");

  const updateAgentBrowserRequestSchema = z
    .object({
      apiKey: z.string().optional(),
      provider: z.enum(["kernel"]).nullable().optional(),
    })
    .openapi("UpdateAgentBrowserSettingsRequest");

  const agentBrowserInstallEventSchema = z
    .object({})
    .passthrough()
    .openapi("AgentBrowserInstallEvent");

  const sendEmailTestRequestSchema = z
    .object({ to: z.string().optional() })
    .openapi("SendEmailTestRequest");

  const sendEmailTestResponseSchema = z
    .object({ messageId: z.string(), ok: z.literal(true), to: z.string() })
    .openapi("SendEmailTestResponse");

  const updateEmailRequestSchema = z
    .object({})
    .passthrough()
    .openapi("UpdateEmailSettingsRequest");

  const whatsappSettingsSchema = z
    .object({})
    .passthrough()
    .openapi("WhatsAppSettingsResponse");

  const discoverModelsRequestSchema = z
    .object({
      apiKey: z.string().optional(),
      baseUrl: z.string().optional(),
      hostMode: z.enum(["local", "cloud"]).optional(),
      provider: z
        .enum([
          "ollama",
          "openai_compatible",
          "fireworks",
          "netra",
          "cloudflare",
        ])
        .optional(),
      providerId: z.string().optional(),
    })
    .openapi("DiscoverModelsRequest");

  const createProviderRequestSchema = z
    .object({
      apiKey: z.string().default(""),
      type: z.enum(USER_PROVIDER_NAMES),
    })
    .passthrough()
    .openapi("CreateProviderRequest");

  const createCodingAgentProviderRequestSchema = z
    .object({
      agent: z.enum(CODING_AGENT_IDS),
      enabledModelIds: z.array(z.string().min(1)).max(500).optional(),
      modelEfforts: z.record(z.string(), z.string().min(1)).optional(),
    })
    .openapi("CreateCodingAgentProviderRequest");

  const updateCodingAgentProviderRequestSchema = z
    .object({
      enabledModelIds: z.array(z.string().min(1)).max(500),
      modelEfforts: z.record(z.string(), z.string().min(1)).optional(),
    })
    .openapi("UpdateCodingAgentProviderRequest");

  const checkProviderKeyRequestSchema = z
    .object({
      apiKey: z.string().max(4096),
      baseUrl: z.string().max(2048).optional(),
      type: z.enum(USER_PROVIDER_NAMES),
    })
    .openapi("CheckProviderKeyRequest");

  const updateProviderRequestSchema = z
    .object({})
    .passthrough()
    .openapi("UpdateProviderRequest");

  const configureProviderRequestSchema = z
    .object({
      apiKey: z.string().default(""),
      provider: z.enum(USER_PROVIDER_NAMES),
    })
    .passthrough()
    .openapi("ConfigureProviderRequest");

  const updateTimezoneRequestSchema = z
    .object({ timezone: z.string() })
    .openapi("UpdateTimezoneRequest");

  const updateThinkingRequestSchema = z
    .object({
      enabled: z.boolean(),
      effort: z.enum(THINKING_EFFORTS).optional(),
    })
    .passthrough()
    .openapi("UpdateThinkingRequest");

  const updateVisionRequestSchema = z
    .object({ model: z.string().nullable() })
    .openapi("UpdateVisionRequest");

  const updateTelegramRequestSchema = z
    .object({})
    .passthrough()
    .openapi("UpdateTelegramSettingsRequest");

  const updateDiscordRequestSchema = z
    .object({})
    .passthrough()
    .openapi("UpdateDiscordSettingsRequest");

  const updateComposioRequestSchema = z
    .object({})
    .passthrough()
    .openapi("UpdateComposioSettingsRequest");

  const updateWhatsappRequestSchema = z
    .object({})
    .passthrough()
    .openapi("UpdateWhatsAppSettingsRequest");

  const modelQuerySchema = z.object({
    source: z.enum(["catalog", "remote"]).optional(),
  });

  const externalModelCatalogParam = z.object({
    catalogId: z.string().openapi({ param: { in: "path", name: "catalogId" } }),
  });

  const externalModelCatalogResponseSchema = z
    .object({})
    .passthrough()
    .openapi("ExternalModelCatalogResponse");

  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "getExternalModelCatalog",
      path: "/v1/model-catalogs/{catalogId}",
      request: { params: externalModelCatalogParam },
      responses: {
        200: {
          content: {
            "application/json": { schema: externalModelCatalogResponseSchema },
          },
          description: "Upstream model catalog payload",
        },
        ...errorResponses(400),
        410: {
          content: { "application/json": { schema: errorSchema } },
          description: "Removed catalog",
        },
        502: {
          content: { "application/json": { schema: errorSchema } },
          description: "Upstream error",
        },
      },
      summary: "Fetch a public upstream model catalog",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "listModels",
      path: "/v1/models",
      request: { query: modelQuerySchema },
      responses: {
        200: {
          content: { "application/json": { schema: modelsResponseSchema } },
          description: "Model catalog",
        },
      },
      summary: "List available models",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "discoverModels",
      path: "/v1/models/discover",
      request: {
        body: {
          content: {
            "application/json": { schema: discoverModelsRequestSchema },
          },
          required: true,
        },
      },
      responses: {
        200: {
          content: { "application/json": { schema: modelsResponseSchema } },
          description: "Model catalog",
        },
      },
      summary: "Discover models from a provider base URL",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "listProviders",
      path: "/v1/providers",
      responses: {
        200: {
          content: { "application/json": { schema: providersResponseSchema } },
          description: "Provider instances",
        },
      },
      summary: "List configured provider instances",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "createProvider",
      path: "/v1/providers",
      request: {
        body: {
          content: {
            "application/json": { schema: createProviderRequestSchema },
          },
          required: true,
        },
      },
      responses: {
        200: {
          content: {
            "application/json": { schema: createProviderResponseSchema },
          },
          description: "Provider created",
        },
        ...errorResponses(500),
      },
      summary: "Add a provider instance",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "patch",
      operationId: "updateProvider",
      path: "/v1/providers/{providerId}",
      request: {
        body: {
          content: {
            "application/json": { schema: updateProviderRequestSchema },
          },
          required: true,
        },
        params: providerIdParam,
      },
      responses: {
        200: {
          content: {
            "application/json": { schema: updateProviderResponseSchema },
          },
          description: "Provider updated",
        },
        ...errorResponses(500),
      },
      summary: "Update a provider instance",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "checkProviderKey",
      path: "/v1/providers/check-key",
      request: {
        body: {
          content: {
            "application/json": { schema: checkProviderKeyRequestSchema },
          },
          required: true,
        },
      },
      responses: {
        200: {
          content: {
            "application/json": {
              schema: z.object({ status: z.string() }),
            },
          },
          description: "What a live check of the typed key found",
        },
      },
      summary: "Check a key before saving it",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "setDefaultProvider",
      path: "/v1/providers/{providerId}/default",
      request: { params: providerIdParam },
      responses: {
        200: {
          content: {
            "application/json": { schema: deleteProviderResponseSchema },
          },
          description: "The new default provider",
        },
      },
      summary: "Make a provider the default",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "checkProvider",
      path: "/v1/providers/{providerId}/check",
      request: { params: providerIdParam },
      responses: {
        200: {
          content: {
            "application/json": {
              schema: z
                .object({
                  status: z.enum([
                    "ok",
                    "rejected",
                    "needs-key",
                    "unreachable",
                    "unchecked",
                  ]),
                })
                .openapi("CheckProviderResponse"),
            },
          },
          description: "What a live check of the saved key found",
        },
      },
      summary: "Check a provider's saved key",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "delete",
      operationId: "deleteProvider",
      path: "/v1/providers/{providerId}",
      request: { params: providerIdParam },
      responses: {
        200: {
          content: {
            "application/json": { schema: deleteProviderResponseSchema },
          },
          description: "Provider removed",
        },
        ...errorResponses(500),
      },
      summary: "Remove a provider instance",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "put",
      operationId: "setProviderSecret",
      path: "/v1/providers/{providerId}/secret",
      request: {
        params: providerIdParam,
        body: {
          content: {
            "application/json": { schema: z.object({ apiKey: z.string() }) },
          },
          required: true,
        },
      },
      responses: {
        200: {
          content: {
            "application/json": { schema: updateProviderResponseSchema },
          },
          description: "Provider key saved",
        },
      },
      summary: "Save a provider API key",
      tags: ["Models"],
    })
  );

  for (const [method, suffix, operationId] of [
    ["delete", "", "clearProviderSecret"],
    ["post", "/use-stored", "useStoredProviderSecret"],
  ] as const) {
    app.openAPIRegistry.registerPath(
      createRoute({
        method,
        operationId,
        path: `/v1/providers/{providerId}/secret${suffix}`,
        request: { params: providerIdParam },
        responses: {
          200: {
            content: {
              "application/json": { schema: updateProviderResponseSchema },
            },
            description: "Provider key status",
          },
        },
        tags: ["Models"],
      })
    );
  }

  app.openAPIRegistry.registerPath(
    createRoute({
      method: "put",
      operationId: "configureProvider",
      path: "/v1/settings/provider",
      request: {
        body: {
          content: {
            "application/json": { schema: configureProviderRequestSchema },
          },
          required: true,
        },
      },
      responses: {
        200: {
          content: {
            "application/json": { schema: configureProviderResponseSchema },
          },
          description: "Provider configured",
        },
        ...errorResponses(500),
      },
      summary: "Configure the LLM provider and API key",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "listTimezones",
      path: "/v1/timezones",
      responses: {
        200: {
          content: { "application/json": { schema: timezonesResponseSchema } },
          description: "Timezone catalog",
        },
        ...errorResponses(500),
      },
      summary: "List available timezones",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "getTimezone",
      path: "/v1/settings/timezone",
      responses: {
        200: {
          content: { "application/json": { schema: timezoneSettingsSchema } },
          description: "Timezone settings",
        },
        ...errorResponses(500),
      },
      summary: "Get the user timezone",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "put",
      operationId: "setTimezone",
      path: "/v1/settings/timezone",
      request: {
        body: {
          content: {
            "application/json": { schema: updateTimezoneRequestSchema },
          },
          required: true,
        },
      },
      responses: {
        200: {
          content: { "application/json": { schema: timezoneSettingsSchema } },
          description: "Timezone settings",
        },
        ...errorResponses(500),
      },
      summary: "Update the user timezone",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "getThinkingSettings",
      path: "/v1/settings/thinking",
      responses: {
        200: {
          content: { "application/json": { schema: thinkingSettingsSchema } },
          description: "Thinking settings",
        },
      },
      summary: "Get thinking settings",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "put",
      operationId: "setThinkingSettings",
      path: "/v1/settings/thinking",
      request: {
        body: {
          content: {
            "application/json": { schema: updateThinkingRequestSchema },
          },
          required: true,
        },
      },
      responses: {
        200: {
          content: { "application/json": { schema: thinkingSettingsSchema } },
          description: "Thinking settings",
        },
      },
      summary: "Update thinking settings",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "getVisionSettings",
      path: "/v1/settings/vision",
      responses: {
        200: {
          content: { "application/json": { schema: visionSettingsSchema } },
          description: "Vision settings",
        },
      },
      summary: "Get vision settings",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "put",
      operationId: "setVisionSettings",
      path: "/v1/settings/vision",
      request: {
        body: {
          content: {
            "application/json": { schema: updateVisionRequestSchema },
          },
          required: true,
        },
      },
      responses: {
        200: {
          content: { "application/json": { schema: visionSettingsSchema } },
          description: "Vision settings",
        },
        ...errorResponses(400),
      },
      summary: "Update vision settings",
      tags: ["Models"],
    })
  );

  const updateTranscriptionRequestSchema = z
    .object({ model: z.string().nullable() })
    .openapi("UpdateTranscriptionRequest");

  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "getTranscriptionSettings",
      path: "/v1/settings/transcription",
      responses: {
        200: {
          content: {
            "application/json": { schema: transcriptionSettingsSchema },
          },
          description: "Transcription settings",
        },
      },
      summary: "Get transcription settings",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "put",
      operationId: "setTranscriptionSettings",
      path: "/v1/settings/transcription",
      request: {
        body: {
          content: {
            "application/json": { schema: updateTranscriptionRequestSchema },
          },
          required: true,
        },
      },
      responses: {
        200: {
          content: {
            "application/json": { schema: transcriptionSettingsSchema },
          },
          description: "Transcription settings",
        },
        ...errorResponses(400),
      },
      summary: "Update transcription settings",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "transcribeAudio",
      path: "/v1/audio/transcribe",
      request: {
        body: {
          content: {
            "application/json": { schema: transcribeAudioRequestSchema },
          },
          required: true,
        },
      },
      responses: {
        200: {
          content: {
            "application/json": { schema: transcribeAudioResponseSchema },
          },
          description: "Transcription result",
        },
        ...errorResponses(400),
        502: {
          content: { "application/json": { schema: errorSchema } },
          description: "Upstream error",
        },
      },
      summary: "Transcribe audio with configured Whisper model",
      tags: ["Models"],
    })
  );

  const updateVideoGenerationRequestSchema = z
    .object({ model: z.string().nullable() })
    .openapi("UpdateVideoGenerationRequest");

  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "getVideoGenerationSettings",
      path: "/v1/settings/video-generation",
      responses: {
        200: {
          content: {
            "application/json": { schema: videoGenerationSettingsSchema },
          },
          description: "Video generation settings",
        },
      },
      summary: "Get video generation settings",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "put",
      operationId: "setVideoGenerationSettings",
      path: "/v1/settings/video-generation",
      request: {
        body: {
          content: {
            "application/json": { schema: updateVideoGenerationRequestSchema },
          },
          required: true,
        },
      },
      responses: {
        200: {
          content: {
            "application/json": { schema: videoGenerationSettingsSchema },
          },
          description: "Video generation settings",
        },
        ...errorResponses(400),
      },
      summary: "Update video generation settings",
      tags: ["Models"],
    })
  );

  const updateImageGenerationRequestSchema = z
    .object({ model: z.string().nullable() })
    .openapi("UpdateImageGenerationRequest");

  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "getImageGenerationSettings",
      path: "/v1/settings/image-generation",
      responses: {
        200: {
          content: {
            "application/json": { schema: imageGenerationSettingsSchema },
          },
          description: "Image generation settings",
        },
      },
      summary: "Get image generation settings",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "put",
      operationId: "setImageGenerationSettings",
      path: "/v1/settings/image-generation",
      request: {
        body: {
          content: {
            "application/json": { schema: updateImageGenerationRequestSchema },
          },
          required: true,
        },
      },
      responses: {
        200: {
          content: {
            "application/json": { schema: imageGenerationSettingsSchema },
          },
          description: "Image generation settings",
        },
        ...errorResponses(400),
      },
      summary: "Update image generation settings",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "generateImage",
      path: "/v1/images/generate",
      request: {
        body: {
          content: {
            "application/json": { schema: generateImageRequestSchema },
          },
          required: true,
        },
      },
      responses: {
        200: {
          content: {
            "application/json": { schema: generateImageResponseSchema },
          },
          description: "Generated image",
        },
        ...errorResponses(400),
        502: {
          content: { "application/json": { schema: errorSchema } },
          description: "Upstream error",
        },
      },
      summary: "Generate an image with configured gpt-image-2 model",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "getTelegramSettings",
      path: "/v1/settings/telegram",
      request: { query: z.object({ profileId: z.string().min(1) }) },
      responses: {
        200: {
          content: { "application/json": { schema: telegramSettingsSchema } },
          description: "Telegram settings",
        },
      },
      summary: "Get Telegram settings",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "put",
      operationId: "setTelegramSettings",
      path: "/v1/settings/telegram",
      request: {
        query: z.object({ profileId: z.string().min(1) }),
        body: {
          content: {
            "application/json": { schema: updateTelegramRequestSchema },
          },
          required: true,
        },
      },
      responses: {
        200: {
          content: { "application/json": { schema: telegramSettingsSchema } },
          description: "Telegram settings",
        },
        ...errorResponses(400),
      },
      summary: "Update Telegram settings",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "regenerateTelegramHandshake",
      path: "/v1/settings/telegram/handshake",
      request: { query: z.object({ profileId: z.string().min(1) }) },
      responses: {
        200: {
          content: { "application/json": { schema: telegramSettingsSchema } },
          description: "Telegram settings",
        },
        ...errorResponses(400),
      },
      summary: "Regenerate Telegram handshake",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "startTelegramPairing",
      path: "/v1/settings/telegram/pairing",
      request: {
        query: z.object({ profileId: z.string().min(1) }),
        body: {
          content: {
            "application/json": { schema: startTelegramPairingSchema },
          },
          required: true,
        },
      },
      responses: {
        200: {
          content: {
            "application/json": { schema: telegramPairingStartSchema },
          },
          description: "Telegram pairing",
        },
      },
      summary: "Start Telegram QR pairing",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "getTelegramPairingStatus",
      path: "/v1/settings/telegram/pairing/{pairingId}",
      request: {
        query: z.object({ profileId: z.string().min(1) }),
        params: z.object({ pairingId: z.string() }),
      },
      responses: {
        200: {
          content: {
            "application/json": { schema: telegramPairingStatusSchema },
          },
          description: "Telegram pairing status",
        },
      },
      summary: "Get Telegram QR pairing status",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "cancelTelegramPairing",
      path: "/v1/settings/telegram/pairing/{pairingId}/cancel",
      request: {
        query: z.object({ profileId: z.string().min(1) }),
        params: z.object({ pairingId: z.string() }),
      },
      responses: {
        200: {
          content: {
            "application/json": { schema: telegramPairingStatusSchema },
          },
          description: "Telegram pairing status",
        },
      },
      summary: "Cancel Telegram QR pairing",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "applyTelegramPairing",
      path: "/v1/settings/telegram/pairing/{pairingId}/apply",
      request: {
        query: z.object({ profileId: z.string().min(1) }),
        params: z.object({ pairingId: z.string() }),
        body: {
          content: {
            "application/json": { schema: applyTelegramPairingSchema },
          },
          required: true,
        },
      },
      responses: {
        200: {
          content: {
            "application/json": { schema: telegramPairingStatusSchema },
          },
          description: "Telegram pairing status",
        },
        ...errorResponses(400),
      },
      summary: "Apply Telegram QR pairing",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "getDiscordSettings",
      path: "/v1/settings/discord",
      request: { query: z.object({ profileId: z.string().min(1) }) },
      responses: {
        200: {
          content: { "application/json": { schema: discordSettingsSchema } },
          description: "Discord settings",
        },
      },
      summary: "Get Discord settings",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "put",
      operationId: "setDiscordSettings",
      path: "/v1/settings/discord",
      request: {
        query: z.object({ profileId: z.string().min(1) }),
        body: {
          content: {
            "application/json": { schema: updateDiscordRequestSchema },
          },
          required: true,
        },
      },
      responses: {
        200: {
          content: { "application/json": { schema: discordSettingsSchema } },
          description: "Discord settings",
        },
        ...errorResponses(400),
      },
      summary: "Update Discord settings",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "regenerateDiscordHandshake",
      path: "/v1/settings/discord/handshake",
      request: { query: z.object({ profileId: z.string().min(1) }) },
      responses: {
        200: {
          content: { "application/json": { schema: discordSettingsSchema } },
          description: "Discord settings",
        },
        ...errorResponses(400),
      },
      summary: "Regenerate Discord handshake",
      tags: ["Models"],
    })
  );

  const slackResponses = {
    200: {
      content: { "application/json": { schema: slackSettingsSchema } },
      description: "Slack settings",
    },
    400: {
      content: { "application/json": { schema: errorSchema } },
      description: "Invalid token, member ID, or Slack error",
    },
  };

  app.openAPIRegistry.registerPath(
    createRoute({
      description:
        "Saved Slack bridge settings. Tokens come back masked; the pairing code is included.",
      method: "get",
      operationId: "getSlackSettings",
      path: "/v1/settings/slack",
      responses: slackResponses,
      summary: "Get Slack settings",
      tags: ["Slack"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      description:
        "Checks new tokens with Slack (auth.test, apps.connections.open) before saving. The first save issues a pairing code. Restart the Slack worker after changing a token.",
      method: "put",
      operationId: "setSlackSettings",
      path: "/v1/settings/slack",
      request: {
        body: {
          content: {
            "application/json": { schema: updateSlackRequestSchema },
          },
          required: true,
        },
      },
      responses: slackResponses,
      summary: "Update Slack settings",
      tags: ["Slack"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      description:
        "Issues a new pairing code. Send it to the app's Messages tab in Slack to link a member.",
      method: "post",
      operationId: "regenerateSlackHandshake",
      path: "/v1/settings/slack/handshake",
      responses: slackResponses,
      summary: "New Slack pairing code",
      tags: ["Slack"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "getComposioSettings",
      path: "/v1/settings/composio",
      responses: {
        200: {
          content: { "application/json": { schema: composioSettingsSchema } },
          description: "Composio settings",
        },
      },
      summary: "Get Composio settings",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "getErrorTrackingSettings",
      path: "/v1/settings/error-tracking",
      responses: {
        200: {
          content: {
            "application/json": { schema: errorTrackingSettingsSchema },
          },
          description: "Error tracking settings",
        },
      },
      summary: "Get error tracking settings",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "put",
      operationId: "setErrorTrackingSettings",
      path: "/v1/settings/error-tracking",
      request: {
        body: {
          content: {
            "application/json": { schema: updateErrorTrackingRequestSchema },
          },
          required: true,
        },
      },
      responses: {
        200: {
          content: {
            "application/json": { schema: errorTrackingSettingsSchema },
          },
          description: "Error tracking settings",
        },
      },
      summary: "Set error tracking settings",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "reportClientError",
      path: "/v1/client-errors",
      request: {
        body: {
          content: { "application/json": { schema: reportClientErrorSchema } },
          required: true,
        },
      },
      responses: { 204: { description: "Report accepted" } },
      summary: "Report a web UI crash of the desktop app",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "sendErrorTrackingTest",
      path: "/v1/settings/error-tracking/test",
      responses: {
        200: {
          content: {
            "application/json": { schema: sendErrorTrackingTestSchema },
          },
          description: "Test event result",
        },
      },
      summary: "Send a test event",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "put",
      operationId: "setComposioSettings",
      path: "/v1/settings/composio",
      request: {
        body: {
          content: {
            "application/json": { schema: updateComposioRequestSchema },
          },
          required: true,
        },
      },
      responses: {
        200: {
          content: { "application/json": { schema: composioSettingsSchema } },
          description: "Composio settings",
        },
        ...errorResponses(400),
      },
      summary: "Update Composio settings",
      tags: ["Models"],
    })
  );

  for (const [kind, requestSchema, responseSchema] of [
    ["email", z.object({ password: z.string() }), emailSettingsSchema],
    [
      "web-search",
      z.object({ provider: z.enum(WEB_SEARCH_PROVIDERS), apiKey: z.string() }),
      webSearchSettingsSchema,
    ],
    ["composio", z.object({ apiKey: z.string() }), composioSettingsSchema],
  ] as const) {
    app.openAPIRegistry.registerPath(
      createRoute({
        method: "put",
        operationId: `set${kind.replace("-", "")}Secret`,
        path: `/v1/settings/${kind}/secret`,
        request: {
          body: {
            content: { "application/json": { schema: requestSchema } },
            required: true,
          },
        },
        responses: {
          200: {
            content: { "application/json": { schema: responseSchema } },
            description: "Secret status",
          },
        },
        tags: ["Models"],
      })
    );
  }

  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "getEmailSettings",
      path: "/v1/settings/email",
      responses: {
        200: {
          content: { "application/json": { schema: emailSettingsSchema } },
          description: "Email settings",
        },
        403: {
          content: { "application/json": { schema: errorSchema } },
          description: "Forbidden",
        },
      },
      summary: "Get email settings",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "put",
      operationId: "setEmailSettings",
      path: "/v1/settings/email",
      request: {
        body: {
          content: { "application/json": { schema: updateEmailRequestSchema } },
          required: true,
        },
      },
      responses: {
        200: {
          content: { "application/json": { schema: emailSettingsSchema } },
          description: "Email settings",
        },
        ...errorResponses(400),
        403: {
          content: { "application/json": { schema: errorSchema } },
          description: "Forbidden",
        },
      },
      summary: "Update email settings",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "sendEmailTest",
      path: "/v1/settings/email/test",
      request: {
        body: {
          content: {
            "application/json": { schema: sendEmailTestRequestSchema },
          },
          required: false,
        },
      },
      responses: {
        200: {
          content: {
            "application/json": { schema: sendEmailTestResponseSchema },
          },
          description: "Test email sent",
        },
        ...errorResponses(400),
        403: {
          content: { "application/json": { schema: errorSchema } },
          description: "Forbidden",
        },
      },
      summary: "Send test email",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "getWebSearchSettings",
      path: "/v1/settings/web-search",
      responses: {
        200: {
          content: { "application/json": { schema: webSearchSettingsSchema } },
          description: "Web search settings",
        },
        403: {
          content: { "application/json": { schema: errorSchema } },
          description: "Forbidden",
        },
      },
      summary: "Get web search settings",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "put",
      operationId: "setWebSearchSettings",
      path: "/v1/settings/web-search",
      request: {
        body: {
          content: {
            "application/json": { schema: updateWebSearchRequestSchema },
          },
          required: true,
        },
      },
      responses: {
        200: {
          content: { "application/json": { schema: webSearchSettingsSchema } },
          description: "Web search settings",
        },
        ...errorResponses(400),
        403: {
          content: { "application/json": { schema: errorSchema } },
          description: "Forbidden",
        },
      },
      summary: "Update web search settings",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "getAgentBrowserStatus",
      path: "/v1/settings/agent-browser",
      responses: {
        200: {
          content: { "application/json": { schema: agentBrowserStatusSchema } },
          description: "Agent-browser status",
        },
        403: {
          content: { "application/json": { schema: errorSchema } },
          description: "Forbidden",
        },
      },
      summary: "Get agent-browser readiness",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "put",
      operationId: "setAgentBrowserSettings",
      path: "/v1/settings/agent-browser",
      request: {
        body: {
          content: {
            "application/json": { schema: updateAgentBrowserRequestSchema },
          },
          required: true,
        },
      },
      responses: {
        200: {
          content: { "application/json": { schema: agentBrowserStatusSchema } },
          description: "Agent-browser status",
        },
        ...errorResponses(400),
        403: {
          content: { "application/json": { schema: errorSchema } },
          description: "Forbidden",
        },
      },
      summary: "Set the agent-browser runtime",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "installAgentBrowser",
      path: "/v1/settings/agent-browser/install",
      responses: {
        200: {
          content: {
            "application/json": { schema: agentBrowserInstallEventSchema },
          },
          description: "Agent-browser install stream",
        },
        ...errorResponses(400),
        403: {
          content: { "application/json": { schema: errorSchema } },
          description: "Forbidden",
        },
      },
      summary: "Install agent-browser CLI and Chrome",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "getWhatsAppSettings",
      path: "/v1/settings/whatsapp",
      request: { query: z.object({ profileId: z.string().min(1) }) },
      responses: {
        200: {
          content: { "application/json": { schema: whatsappSettingsSchema } },
          description: "WhatsApp settings",
        },
      },
      summary: "Get WhatsApp settings",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "put",
      operationId: "setWhatsAppSettings",
      path: "/v1/settings/whatsapp",
      request: {
        query: z.object({ profileId: z.string().min(1) }),
        body: {
          content: {
            "application/json": { schema: updateWhatsappRequestSchema },
          },
          required: true,
        },
      },
      responses: {
        200: {
          content: { "application/json": { schema: whatsappSettingsSchema } },
          description: "WhatsApp settings",
        },
        ...errorResponses(400),
      },
      summary: "Update WhatsApp settings",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "regenerateWhatsAppPairingCode",
      path: "/v1/settings/whatsapp/pairing-code",
      request: { query: z.object({ profileId: z.string().min(1) }) },
      responses: {
        200: {
          content: { "application/json": { schema: whatsappSettingsSchema } },
          description: "WhatsApp settings",
        },
        ...errorResponses(400),
      },
      summary: "Regenerate WhatsApp pairing code",
      tags: ["Models"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "reconnectWhatsApp",
      path: "/v1/settings/whatsapp/reconnect",
      request: { query: z.object({ profileId: z.string().min(1) }) },
      responses: {
        200: {
          content: { "application/json": { schema: whatsappSettingsSchema } },
          description: "WhatsApp settings",
        },
        ...errorResponses(400),
      },
      summary: "Reconnect WhatsApp session",
      tags: ["Models"],
    })
  );

  app.get("/v1/model-catalogs/:catalogId", async (c) => {
    getRequestAuth(c);
    const catalogId = decodeURIComponent(c.req.param("catalogId"));

    // A web page opened before the upgrade can still ask for this one.
    if (catalogId === "models-dev") {
      return errorResponse(
        "This model catalog was removed. Reload the page.",
        410
      );
    }

    if (!isExternalModelCatalogId(catalogId)) {
      return errorResponse("Unknown model catalog.", 400);
    }

    try {
      return json(await getExternalModelCatalog(catalogId));
    } catch (error) {
      void reportError(error, { kind: "http", source: "server" });

      return errorResponse(formatServerError(error), 502);
    }
  });

  app.get("/v1/models", async (c) => {
    const auth = getRequestAuth(c);
    const source = c.req.query("source");

    const modelsSource =
      source === "remote" ? ("remote" as const) : ("catalog" as const);

    const result = await agent.getModels({ source: modelsSource });

    if (auth.isPlatformAdmin) {
      return json<ModelsResponse>(result);
    }

    // Same redaction as GET /v1/providers: the model picker only needs the
    // identifying fields, not the endpoint, key status or custom inventory.
    const { baseUrl: _baseUrl, customModels: _customModels, ...rest } = result;

    return json<ModelsResponse>({
      ...rest,
      providers: result.providers.map(providerIdentity),
    });
  });

  app.post("/v1/models/discover", async (c) => {
    const auth = requireOrgAdminOrPlatformAdminFromContext(c);
    const body = await readJson(c.req.raw, discoverModelsRequestSchema);

    // Saving a provider is platform-admin-only, and a caller-chosen base URL is
    // the same outbound authority. Org admins keep providerId discovery, which
    // fetches a stored URL.
    if (body.baseUrl?.trim() && !auth.isPlatformAdmin) {
      throw new NakamaApiError("Forbidden", 403);
    }

    const result = await agent.discoverModels(body);

    return json<ModelsResponse>(result);
  });

  app.get("/v1/providers", async (c) => {
    const auth = getRequestAuth(c);

    const result = await agent.listProviders();

    // The sibling provider endpoints are platform-admin-only. Non-admin
    // callers still see the provider list in the UI, so they get the
    // identifying fields only — no baseUrl, key status, custom model
    // inventory, or routing details.
    const providers = auth.isPlatformAdmin
      ? result.providers
      : result.providers.map(providerIdentity);

    return json<ListProvidersResponse>({
      defaultProviderId: result.defaultProviderId,
      providers,
    });
  });

  app.post("/v1/providers", async (c) => {
    requirePlatformAdminFromContext(c);
    const body = await readJson(c.req.raw, createProviderRequestSchema);

    try {
      return json<CreateProviderResponse>(await agent.createProvider(body));
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });

  app.patch("/v1/providers/:providerId", async (c) => {
    requirePlatformAdminFromContext(c);
    const body = await readJson(c.req.raw, updateProviderRequestSchema);

    try {
      return json<UpdateProviderResponse>(
        await agent.updateProvider(
          decodeURIComponent(c.req.param("providerId")),
          body
        )
      );
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });

  app.post("/v1/providers/check-key", async (c) => {
    requirePlatformAdminFromContext(c);
    const body = await readJson(c.req.raw, checkProviderKeyRequestSchema);

    return json<CheckProviderResponse>(await agent.checkProviderKey(body));
  });

  app.post("/v1/providers/:providerId/default", async (c) => {
    requirePlatformAdminFromContext(c);

    try {
      return json<DeleteProviderResponse>(
        await agent.setDefaultProvider(
          decodeURIComponent(c.req.param("providerId"))
        )
      );
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      throw error;
    }
  });

  app.post("/v1/providers/:providerId/check", async (c) => {
    requirePlatformAdminFromContext(c);

    try {
      return json<CheckProviderResponse>(
        await agent.checkProvider(decodeURIComponent(c.req.param("providerId")))
      );
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      throw error;
    }
  });

  app.delete("/v1/providers/:providerId", async (c) => {
    requirePlatformAdminFromContext(c);

    return json<DeleteProviderResponse>(
      await agent.deleteProvider(decodeURIComponent(c.req.param("providerId")))
    );
  });

  // Coding agents run on the server's computer, so only a platform admin
  // sees or changes them.
  app.get("/v1/coding-agent-providers", async (c) => {
    requirePlatformAdminFromContext(c);

    return json<ListCodingAgentProvidersResponse>(
      await agent.listCodingAgentProviders()
    );
  });

  app.post("/v1/coding-agent-providers", async (c) => {
    requirePlatformAdminFromContext(c);

    const body = await readJson(
      c.req.raw,
      createCodingAgentProviderRequestSchema
    );

    try {
      return json<CodingAgentProviderSummary>(
        await agent.createCodingAgentProvider(body.agent, {
          enabledModelIds: body.enabledModelIds,
          modelEfforts: body.modelEfforts,
        })
      );
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      throw error;
    }
  });

  // The Add provider dialog opened: gets the models ready before a pick.
  app.post("/v1/coding-agent-providers/warm", (c) => {
    requirePlatformAdminFromContext(c);

    void agent
      .warmCodingAgentModels()
      .catch((error: Error) =>
        console.warn("Could not warm the coding agents:", error)
      );

    return new Response(null, { status: 204 });
  });

  // Starts the agent to list its models for the Add provider form. Saves nothing.
  // `?efforts=false` answers before the efforts of the older models are known.
  app.post("/v1/coding-agent-providers/:agent/models", async (c) => {
    requirePlatformAdminFromContext(c);
    const parsed = z.enum(CODING_AGENT_IDS).safeParse(c.req.param("agent"));

    if (!parsed.success) {
      return errorResponse("Unknown coding agent.", 404);
    }

    try {
      const { enabledModelIds, modelEfforts, models } = await (c.req.query(
        "efforts"
      ) === "false"
        ? agent.previewCodingAgentModels(parsed.data)
        : agent.readCodingAgentModels(parsed.data, { reuseRecent: true }));

      return json<CodingAgentModelsResponse>({
        enabledModelIds,
        modelEfforts,
        models,
      });
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      throw error;
    }
  });

  // Starts the agent to read its models again, and saves them.
  app.post("/v1/coding-agent-providers/:agent/refresh", async (c) => {
    requirePlatformAdminFromContext(c);
    const parsed = z.enum(CODING_AGENT_IDS).safeParse(c.req.param("agent"));

    if (!parsed.success) {
      return errorResponse("Unknown coding agent.", 404);
    }

    try {
      return json<CodingAgentProviderSummary>(
        await agent.refreshCodingAgentProvider(parsed.data)
      );
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      throw error;
    }
  });

  app.patch("/v1/coding-agent-providers/:agent", async (c) => {
    requirePlatformAdminFromContext(c);
    const parsed = z.enum(CODING_AGENT_IDS).safeParse(c.req.param("agent"));

    if (!parsed.success) {
      return errorResponse("Unknown coding agent.", 404);
    }

    const body = await readJson(
      c.req.raw,
      updateCodingAgentProviderRequestSchema
    );

    try {
      return json<CodingAgentProviderSummary>(
        await agent.updateCodingAgentProvider(parsed.data, {
          enabledModelIds: body.enabledModelIds,
          modelEfforts: body.modelEfforts,
        })
      );
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      throw error;
    }
  });

  app.delete("/v1/coding-agent-providers/:agent", async (c) => {
    requirePlatformAdminFromContext(c);
    const parsed = z.enum(CODING_AGENT_IDS).safeParse(c.req.param("agent"));

    if (!parsed.success) {
      return errorResponse("Unknown coding agent.", 404);
    }

    await agent.deleteCodingAgentProvider(parsed.data);

    return new Response(null, { status: 204 });
  });

  app.put("/v1/providers/:providerId/secret", async (c) => {
    requirePlatformAdminFromContext(c);
    const body = await readJson<{ apiKey: string }>(c.req.raw);

    try {
      return json<UpdateProviderResponse>(
        await agent.setProviderSecret(
          decodeURIComponent(c.req.param("providerId")),
          body.apiKey
        )
      );
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      return errorResponse(
        error instanceof Error ? error.message : String(error),
        400
      );
    }
  });

  for (const [method, suffix, action] of [
    ["delete", "", "clear"],
    ["post", "/use-stored", "use-stored"],
  ] as const) {
    app[method](`/v1/providers/:providerId/secret${suffix}`, async (c) => {
      requirePlatformAdminFromContext(c);

      return json<UpdateProviderResponse>(
        await agent.manageProviderSecret(c.req.param("providerId"), action)
      );
    });
  }

  app.post("/v1/xai-oauth/device/start", async (c) => {
    const auth = requirePlatformAdminFromContext(c);
    const owner = JSON.stringify([auth.user.id, auth.activeOrgId]);

    try {
      return json(await startXaiOAuthDeviceSession(owner));
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });

  app.post("/v1/xai-oauth/device/complete", async (c) => {
    const auth = requirePlatformAdminFromContext(c);
    const owner = JSON.stringify([auth.user.id, auth.activeOrgId]);

    const body = await readJson(
      c.req.raw,
      z.object({ sessionId: z.string().optional() })
    );

    const sessionId = body.sessionId?.trim() ?? "";

    if (!sessionId) {
      return errorResponse("sessionId is required.", 400);
    }

    try {
      const xaiOAuth = await completeXaiOAuthDeviceSession(
        sessionId,
        owner,
        c.req.raw.signal
      );

      const models = await fetchXaiOAuthModels(xaiOAuth).catch(() => []);

      return json(
        { xaiOAuth, models },
        200,
        new Headers({ "Cache-Control": "no-store" })
      );
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });

  app.post("/v1/chatgpt-oauth/device/start", async (c) => {
    requirePlatformAdminFromContext(c);

    try {
      return json(await startChatgptOAuthDeviceSession());
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });

  app.post("/v1/chatgpt-oauth/device/complete", async (c) => {
    requirePlatformAdminFromContext(c);

    const body = await readJson(
      c.req.raw,
      z.object({ sessionId: z.string().optional() })
    );

    const sessionId = body.sessionId?.trim();

    if (!sessionId) {
      return errorResponse("sessionId is required.", 400);
    }

    try {
      const chatgptOAuth = await completeChatgptOAuthDeviceSession(sessionId);

      const models = await fetchChatgptCodexModels(chatgptOAuth).catch(
        () => []
      );

      return json({ chatgptOAuth, models });
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });

  app.put("/v1/settings/provider", async (c) => {
    requirePlatformAdminFromContext(c);
    const body = await readJson(c.req.raw, configureProviderRequestSchema);

    try {
      return json<ConfigureProviderResponse>(
        await agent.configureProvider(body)
      );
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });

  app.get("/v1/timezones", async (c) => {
    getRequestAuth(c);

    return json<ListTimezonesResponse>(await getTimezoneCatalog());
  });

  app.put("/v1/settings/timezone", async (c) => {
    requirePlatformAdminFromContext(c);
    const body = await readJson(c.req.raw, updateTimezoneRequestSchema);
    const timezone = await agent.setUserTimezone(body.timezone);

    return json<TimezoneSettingsResponse>({ timezone });
  });

  app.get("/v1/settings/thinking", async (c) => {
    getRequestAuth(c);

    return json<ThinkingSettingsResponse>(await agent.getThinkingSettings());
  });

  app.put("/v1/settings/thinking", async (c) => {
    requirePlatformAdminFromContext(c);
    const body = await readJson(c.req.raw, updateThinkingRequestSchema);

    return json<ThinkingSettingsResponse>(
      await agent.setThinkingSettings(body)
    );
  });

  app.get("/v1/settings/vision", async (c) => {
    getRequestAuth(c);

    return json<VisionSettingsResponse>(await agent.getVisionSettings());
  });

  app.put("/v1/settings/vision", async (c) => {
    requirePlatformAdminFromContext(c);
    const body = await readJson(c.req.raw, updateVisionRequestSchema);

    try {
      return json<VisionSettingsResponse>(await agent.setVisionSettings(body));
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });

  app.get("/v1/settings/transcription", async (c) => {
    getRequestAuth(c);

    return json<TranscriptionSettingsResponse>(
      await agent.getTranscriptionSettings()
    );
  });

  app.put("/v1/settings/transcription", async (c) => {
    requirePlatformAdminFromContext(c);
    const body = await readJson(c.req.raw, updateTranscriptionRequestSchema);

    try {
      return json<TranscriptionSettingsResponse>(
        await agent.setTranscriptionSettings(body)
      );
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });

  app.post("/v1/audio/transcribe", async (c) => {
    requireOrgMemberFromContext(c);
    const body = await readJson(c.req.raw, transcribeAudioRequestSchema);

    try {
      return json<TranscribeAudioResponse>(await agent.transcribeAudio(body));
    } catch (error) {
      return mediaErrorResponse(error instanceof Error ? error : String(error));
    }
  });

  app.get("/v1/settings/video-generation", async (c) => {
    getRequestAuth(c);

    return json<VideoGenerationSettingsResponse>(
      await agent.getVideoGenerationSettings()
    );
  });

  app.put("/v1/settings/video-generation", async (c) => {
    requirePlatformAdminFromContext(c);
    const body = await readJson(c.req.raw, updateVideoGenerationRequestSchema);

    try {
      return json<VideoGenerationSettingsResponse>(
        await agent.setVideoGenerationSettings(body)
      );
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      throw error;
    }
  });

  app.get("/v1/settings/image-generation", async (c) => {
    getRequestAuth(c);

    return json<ImageGenerationSettingsResponse>(
      await agent.getImageGenerationSettings()
    );
  });

  app.put("/v1/settings/image-generation", async (c) => {
    requirePlatformAdminFromContext(c);
    const body = await readJson(c.req.raw, updateImageGenerationRequestSchema);

    try {
      return json<ImageGenerationSettingsResponse>(
        await agent.setImageGenerationSettings(body)
      );
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });

  app.post("/v1/images/generate", async (c) => {
    requireOrgMemberFromContext(c);
    const body = await readJson(c.req.raw, generateImageRequestSchema);

    const auth = getRequestAuth(c);

    try {
      return json<GenerateImageResponse>(
        await agent.generateImage(body, auth.activeOrgId ?? null, auth.user.id)
      );
    } catch (error) {
      return mediaErrorResponse(error instanceof Error ? error : String(error));
    }
  });

  app.get("/v1/settings/email", async (c) => {
    requireOrgAdminFromContext(c);

    return json<EmailSettingsResponse>(await agent.getEmailSettings());
  });

  app.put("/v1/settings/email", async (c) => {
    requirePlatformAdminFromContext(c);
    const body = await readJson(c.req.raw, updateEmailRequestSchema);

    try {
      return json<EmailSettingsResponse>(await agent.setEmailSettings(body));
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });

  app.put("/v1/settings/email/secret", async (c) => {
    requirePlatformAdminFromContext(c);
    const body = await readJson<{ password: string }>(c.req.raw);

    try {
      return json<EmailSettingsResponse>(
        await agent.setEmailSecret(body.password)
      );
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      return errorResponse(
        error instanceof Error ? error.message : String(error),
        400
      );
    }
  });

  app.post("/v1/settings/email/test", async (c) => {
    const auth = requirePlatformAdminFromContext(c);
    const body = await readOptionalJson<SendEmailTestRequest>(c.req.raw, {});

    try {
      return json<SendEmailTestResponse>(
        await agent.sendEmailTest(body.to?.trim() || auth.user.email)
      );
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });

  app.get("/v1/settings/web-search", async (c) => {
    requirePlatformAdminFromContext(c);

    return json<WebSearchSettingsResponse>(await agent.getWebSearchSettings());
  });

  app.put("/v1/settings/web-search", async (c) => {
    requirePlatformAdminFromContext(c);
    const body = await readJson(c.req.raw, updateWebSearchRequestSchema);

    try {
      return json<WebSearchSettingsResponse>(
        await agent.setWebSearchSettings(body)
      );
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });

  app.put("/v1/settings/web-search/secret", async (c) => {
    requirePlatformAdminFromContext(c);

    const body = await readJson<{
      provider: WebSearchProvider;
      apiKey: string;
    }>(c.req.raw);

    try {
      return json<WebSearchSettingsResponse>(
        await agent.setWebSearchSecret(body.provider, body.apiKey)
      );
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      return errorResponse(
        error instanceof Error ? error.message : String(error),
        400
      );
    }
  });

  app.get("/v1/settings/agent-browser", async (c) => {
    requireOrgAdminFromContext(c);

    return json<AgentBrowserStatusResponse>(
      await agent.getAgentBrowserStatus()
    );
  });

  app.put("/v1/settings/agent-browser", async (c) => {
    requirePlatformAdminFromContext(c);
    const body = await readJson(c.req.raw, updateAgentBrowserRequestSchema);

    try {
      return json<AgentBrowserStatusResponse>(
        await agent.saveAgentBrowserSettings(body)
      );
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      throw error;
    }
  });

  app.post("/v1/settings/agent-browser/install", async (c) => {
    requirePlatformAdminFromContext(c);

    return streamAgentBrowserInstall(
      async (send, signal) => {
        const status = await installAgentBrowser(
          (progress) => {
            send({
              message: progress.message,
              type: "progress",
            });
          },
          { signal }
        );

        send({
          status,
          type: "done",
        });
      },
      {
        timeoutMessage:
          "Install timed out while waiting for the agent-browser installer.",
      }
    );
  });

  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      path: "/v1/settings/channel-legacy",
      operationId: "listLegacyChannels",
      responses: {
        200: {
          description: "Connections awaiting an owner",
          content: {
            "application/json": {
              schema: z.array(
                z.object({
                  platform: z.enum(["telegram", "discord", "whatsapp"]),
                  global: z.boolean(),
                })
              ),
            },
          },
        },
      },
      tags: ["Workers"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      path: "/v1/settings/channel-legacy/claim",
      operationId: "claimLegacyChannel",
      request: {
        query: z.object({ profileId: z.string().min(1) }),
        body: {
          required: true,
          content: {
            "application/json": {
              schema: z.object({
                platform: z.enum(["telegram", "discord", "whatsapp"]),
                global: z.boolean().optional(),
              }),
            },
          },
        },
      },
      responses: {
        200: {
          description: "Connection assigned",
          content: {
            "application/json": { schema: z.object({ ok: z.boolean() }) },
          },
        },
      },
      tags: ["Workers"],
    })
  );
  app.get("/v1/settings/channel-legacy", async (c) => {
    requireOrgAdminOrPlatformAdminFromContext(c);

    return json(
      await workerManager.legacyChannels(
        requireActiveOrgIdFromContext(c),
        getRequestAuth(c).isPlatformAdmin === true
      )
    );
  });
  app.post("/v1/settings/channel-legacy/claim", async (c) => {
    const owner = await channelOwner(c);

    const body = await readJson(
      c.req.raw,
      z
        .object({
          platform: z.enum(["telegram", "discord", "whatsapp"]),
          global: z.boolean().optional(),
        })
        .strict()
    );

    if (!["telegram", "discord", "whatsapp"].includes(body.platform)) {
      throw new NakamaApiError("Unknown channel", 400);
    }

    if (body.global) {
      requirePlatformAdminFromContext(c);
    }

    if (!options.databaseAdapter) {
      throw new NakamaApiError("Database unavailable", 503);
    }

    await workerManager.claimLegacyChannel(
      // SAFETY: The validated value satisfies the contract checked by this assertion.
      body.platform as "telegram" | "discord" | "whatsapp",
      body.global ? null : owner.orgId,
      owner,
      options.databaseAdapter
    );

    return json({ ok: true });
  });

  const channelOwner = (c: Context<AppEnv>) => resolveChannelOwner(c, agent);

  // Check access before any handler reads a body or catches errors into a 400.
  for (const channel of ["telegram", "discord", "whatsapp", "slack"]) {
    const requireChannelAccess: MiddlewareHandler<AppEnv> = async (c, next) => {
      await channelOwner(c);
      await next();
    };

    app.use(`/v1/settings/${channel}`, requireChannelAccess);
    app.use(`/v1/settings/${channel}/*`, requireChannelAccess);
  }

  app.get("/v1/settings/telegram", async (c) =>
    json<TelegramSettingsResponse>(
      await agent.getTelegramSettings(await channelOwner(c))
    )
  );

  app.put("/v1/settings/telegram", async (c) => {
    const orgId = await channelOwner(c);
    const body = await readJson(c.req.raw, updateTelegramRequestSchema);

    try {
      return json<TelegramSettingsResponse>(
        await agent.setTelegramSettings(orgId, body)
      );
    } catch (error) {
      if (error instanceof ChannelConfigBusyError) {
        return errorResponse("Telegram settings are busy. Try again.", 503);
      }

      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });

  app.post("/v1/settings/telegram/handshake", async (c) => {
    const orgId = await channelOwner(c);

    try {
      return json<TelegramSettingsResponse>(
        await agent.regenerateTelegramHandshake(orgId)
      );
    } catch (error) {
      if (error instanceof ChannelConfigBusyError) {
        return errorResponse("Telegram settings are busy. Try again.", 503);
      }

      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });
  app.get("/v1/settings/telegram/agent-group", async (c) =>
    json({
      groupId:
        (await agent.telegramAgentGroupTarget(await channelOwner(c)))
          ?.groupId ?? null,
    })
  );

  app.put("/v1/settings/telegram/agent-group", async (c) => {
    const owner = await channelOwner(c);

    const { groupId } = await readJson(
      c.req.raw,
      z.object({ groupId: z.string().min(1).nullable() })
    );

    return json(
      await agent.setTelegramAgentGroup(
        owner,
        getRequestAuth(c).user.id,
        groupId
      )
    );
  });

  // A Telegram bot that answers for an Agent Group (#2509) posts to the two
  // routes below. The group and the user it runs as come from the saved
  // target, never from the request, so the worker cannot pick another group.
  const telegramGroupBotSchema = z.object({
    orgId: z.string().min(1),
    profileId: z.string().min(1),
  });

  /** The body and the bot's target, or the response that refuses the worker. */
  const readTelegramGroupPost = async <
    T extends z.infer<typeof telegramGroupBotSchema>,
  >(
    c: Context<AppEnv>,
    schema: z.ZodType<T>
  ) => {
    const auth = c.get("auth");

    if (!auth || auth.mode !== "local-token") {
      return errorResponse("Authentication required", 401);
    }

    const body = await readJson(c.req.raw, schema);
    const target = await agent.telegramAgentGroupTarget(body);

    return target
      ? { body, target }
      : errorResponse("This bot does not answer for an Agent Group.", 409, {
          code: TELEGRAM_AGENT_GROUP_GONE,
        });
  };

  // The worker keeps the session id before the run, so a restart or a failed
  // turn continues the same group chat.
  app.post("/v1/internal/telegram/agent-group-sessions", async (c) => {
    const post = await readTelegramGroupPost(
      c,
      telegramGroupBotSchema.extend({
        sessionId: z.string().min(1).nullable(),
        title: z.string().max(GROUP_MESSAGE_CHARS),
      })
    );

    if (post instanceof Response) {
      return post;
    }

    const { orgId, sessionId, title } = post.body;
    const { groupId, ownerUserId } = post.target;

    const known = sessionId
      ? getGroupSession(orgId, ownerUserId, groupId, sessionId)
      : null;

    const session =
      known ?? agent.groups.open(orgId, ownerUserId, groupId, title);

    return json({ sessionId: session.id });
  });

  app.post("/v1/internal/telegram/agent-group-messages", async (c) => {
    const post = await readTelegramGroupPost(
      c,
      telegramGroupBotSchema.extend({
        content: z.string().trim().min(1).max(GROUP_MESSAGE_CHARS),
        sessionId: z.string().min(1),
      })
    );

    if (post instanceof Response) {
      return post;
    }

    const { content, orgId, sessionId } = post.body;
    const { groupId, ownerUserId } = post.target;

    // A disconnect (the worker's /stop, its deadline or a restart) and the
    // deadline here both stop the run.
    const { failed, replies } = await agent.groups.converse(
      orgId,
      ownerUserId,
      groupId,
      sessionId,
      content,
      AbortSignal.any([
        c.req.raw.signal,
        AbortSignal.timeout(TELEGRAM_GROUP_RUN_MS),
      ])
    );

    // The handle, since that is also how the chat addresses a member.
    const { handles } = agent.groups.get(orgId, ownerUserId, groupId);

    return json({
      failed,
      replies: replies.map((reply) => ({
        author: `@${handles[reply.profileId] ?? "agent"}`,
        content: reply.content,
      })),
    });
  });

  app.get("/v1/settings/telegram/requests", async (c) =>
    json<TelegramAccessRequestsResponse>(
      await agent.getTelegramAccessRequests(await channelOwner(c))
    )
  );

  app.post("/v1/settings/telegram/requests/:userId/approve", async (c) => {
    const userId = Number(c.req.param("userId"));

    if (!Number.isInteger(userId) || userId <= 0) {
      return errorResponse("Invalid Telegram user ID.", 400);
    }

    try {
      return json<TelegramSettingsResponse>(
        await agent.approveTelegramAccessRequest(await channelOwner(c), userId)
      );
    } catch (error) {
      if (error instanceof ChannelConfigBusyError) {
        return errorResponse("Telegram settings are busy. Try again.", 503);
      }

      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });

  app.post("/v1/settings/telegram/requests/:userId/deny", async (c) => {
    const userId = Number(c.req.param("userId"));

    if (!Number.isInteger(userId) || userId <= 0) {
      return errorResponse("Invalid Telegram user ID.", 400);
    }

    return json<TelegramAccessRequestsResponse>(
      await agent.denyTelegramAccessRequest(await channelOwner(c), userId)
    );
  });

  app.post("/v1/settings/telegram/pairing", async (c) => {
    const owner = await channelOwner(c);
    const orgId = owner.orgId;
    const body = await readJson(c.req.raw, startTelegramPairingSchema);

    try {
      return json<TelegramPairingStartResponse>(
        await agent.startTelegramPairing(orgId, getRequestAuth(c).user.id, {
          ...body,
          profileId: owner.profileId,
        })
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });

  app.get("/v1/settings/telegram/pairing/:pairingId", async (c) => {
    try {
      return json<TelegramPairingStatusResponse>(
        await agent.getTelegramPairingStatus(
          requireActiveOrgIdFromContext(c),
          getRequestAuth(c).user.id,
          c.req.param("pairingId"),
          (await channelOwner(c)).profileId
        )
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });

  app.post("/v1/settings/telegram/pairing/:pairingId/cancel", async (c) => {
    try {
      return json<TelegramPairingStatusResponse>(
        await agent.cancelTelegramPairing(
          requireActiveOrgIdFromContext(c),
          getRequestAuth(c).user.id,
          c.req.param("pairingId"),
          (await channelOwner(c)).profileId
        )
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });

  app.post("/v1/settings/telegram/pairing/:pairingId/apply", async (c) => {
    const body = await readJson(c.req.raw, applyTelegramPairingSchema);

    try {
      return json<TelegramPairingStatusResponse>(
        await agent.applyTelegramPairing(
          requireActiveOrgIdFromContext(c),
          getRequestAuth(c).user.id,
          c.req.param("pairingId"),
          { ...body, profileId: (await channelOwner(c)).profileId }
        )
      );
    } catch (error) {
      if (error instanceof ChannelConfigBusyError) {
        return errorResponse("Telegram settings are busy. Try again.", 503);
      }

      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });

  app.get("/v1/settings/discord", async (c) => {
    getRequestAuth(c);

    return json<DiscordSettingsResponse>(
      await agent.getDiscordSettings(await channelOwner(c))
    );
  });

  app.put("/v1/settings/discord", async (c) => {
    const owner = await channelOwner(c);
    const body = await readJson(c.req.raw, updateDiscordRequestSchema);

    try {
      return json<DiscordSettingsResponse>(
        await agent.setDiscordSettings(body, owner)
      );
    } catch (error) {
      if (error instanceof ChannelConfigBusyError) {
        return errorResponse("Discord settings are busy. Try again.", 503);
      }

      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });

  app.post("/v1/settings/discord/handshake", async (c) => {
    try {
      return json<DiscordSettingsResponse>(
        await agent.regenerateDiscordHandshake(await channelOwner(c))
      );
    } catch (error) {
      if (error instanceof ChannelConfigBusyError) {
        return errorResponse("Discord settings are busy. Try again.", 503);
      }

      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });

  // Slack settings belong to one agent connection, like Discord's.
  app.get("/v1/settings/slack", async (c) =>
    json<SlackSettingsResponse>(
      await loadSlackSettingsPublic(await channelOwner(c))
    )
  );

  app.put("/v1/settings/slack", async (c) => {
    const owner = await channelOwner(c);

    // Typed at the boundary: a string "false" must never read as a yes.
    const parsed = updateSlackRequestSchema.safeParse(
      await readJson(c.req.raw, z.unknown())
    );

    if (!parsed.success) {
      return errorResponse("Invalid Slack settings.", 400);
    }

    const body: UpdateSlackSettingsRequest = parsed.data;
    const botToken = body.botToken?.trim() || undefined;
    const appToken = body.appToken?.trim() || undefined;

    try {
      await validateSlackTokens({ appToken, botToken });
      const saved = await loadSlackConfigFile(owner);

      const pair = {
        appToken: appToken ?? saved?.appToken,
        botToken: botToken ?? saved?.botToken,
      };

      if ((appToken || botToken) && pair.appToken && pair.botToken) {
        await checkSlackTokensMatch({
          appToken: pair.appToken,
          botToken: pair.botToken,
        });
      }

      if (body.allowWorkspace === true && pair.botToken) {
        await checkSlackWorkspaceAccess(pair.botToken);
      }

      return json<SlackSettingsResponse>(
        await saveSlackConfig(owner, { ...body, appToken, botToken })
      );
    } catch (error) {
      if (error instanceof ChannelConfigBusyError) {
        return errorResponse("Slack settings are busy. Try again.", 503);
      }

      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });

  app.post("/v1/settings/slack/handshake", async (c) => {
    const owner = await channelOwner(c);

    try {
      return json<SlackSettingsResponse>(await regenerateSlackHandshake(owner));
    } catch (error) {
      if (error instanceof ChannelConfigBusyError) {
        return errorResponse("Slack settings are busy. Try again.", 503);
      }

      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });

  app.get("/v1/settings/composio", async (c) => {
    getRequestAuth(c);

    return json<ComposioSettingsResponse>(await agent.getComposioSettings());
  });

  app.put("/v1/settings/composio", async (c) => {
    requirePlatformAdminFromContext(c);
    const body = await readJson(c.req.raw, updateComposioRequestSchema);

    try {
      return json<ComposioSettingsResponse>(
        await agent.setComposioSettings(body)
      );
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });
  app.put("/v1/settings/composio/secret", async (c) => {
    requirePlatformAdminFromContext(c);
    const body = await readJson<{ apiKey: string }>(c.req.raw);

    try {
      return json<ComposioSettingsResponse>(
        await agent.setComposioSecret(body.apiKey)
      );
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      return errorResponse(
        error instanceof Error ? error.message : String(error),
        400
      );
    }
  });

  for (const kind of ["email", "web-search", "composio"] as const) {
    for (const [method, suffix, action] of [
      ["delete", "", "clear"],
      ["post", "/use-stored", "use-stored"],
    ] as const) {
      app.openAPIRegistry.registerPath(
        createRoute({
          method,
          operationId: `${action === "clear" ? "clear" : "useStored"}${kind.replace("-", "")}Secret`,
          path: `/v1/settings/${kind}/secret${suffix}`,
          responses: { 200: { description: "Secret status" } },
          tags: ["Settings"],
        })
      );
      app[method](`/v1/settings/${kind}/secret${suffix}`, async (c) => {
        requirePlatformAdminFromContext(c);

        return json(await agent.manageSettingSecret(kind, action));
      });
    }
  }

  app.get("/v1/settings/error-tracking", async (c) => {
    getRequestAuth(c);

    return json<ErrorTrackingSettingsResponse>(
      await agent.getErrorTrackingSettings()
    );
  });

  app.put("/v1/settings/error-tracking", async (c) => {
    // Workspace-global config, so there is no org to scope it to and a role guard is
    // the only thing standing between an org member and the whole install's error routing.
    requirePlatformAdminFromContext(c);
    const body = await readJson(c.req.raw, updateErrorTrackingRequestSchema);

    try {
      return json<ErrorTrackingSettingsResponse>(
        await agent.setErrorTrackingSettings(body)
      );
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });

  app.post("/v1/client-errors", async (c) => {
    getRequestAuth(c);

    // Only the desktop app reports its own web UI. Other installs stay as they are.
    if (process.env.NAKAMA_DESKTOP !== "1") {
      return errorResponse("Not found", 404);
    }

    if (Number(c.req.header("content-length") ?? Infinity) > 32_768) {
      return errorResponse("Report is too large.", 413);
    }

    const now = Date.now();

    if (now - clientErrorWindow.startedAt > 60_000) {
      clientErrorWindow.startedAt = now;
      clientErrorWindow.count = 0;
    }

    clientErrorWindow.count += 1;

    if (clientErrorWindow.count > 10) {
      return errorResponse("Too many reports.", 429);
    }

    const body = await readJson(c.req.raw, reportClientErrorSchema);
    const error = new Error(body.message);
    error.name = body.name;
    error.stack = body.stack ?? "";
    void reportError(error, { source: "web" });

    return c.body(null, 204);
  });

  app.post("/v1/settings/error-tracking/test", async (c) => {
    requirePlatformAdminFromContext(c);

    try {
      return json<SendErrorTrackingTestResponse>(
        await agent.sendErrorTrackingTest()
      );
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });

  app.get("/v1/settings/whatsapp", async (c) => {
    getRequestAuth(c);

    return json<WhatsAppSettingsResponse>(
      await agent.getWhatsAppSettings(await channelOwner(c))
    );
  });

  app.get("/v1/settings/whatsapp/conversations", async (c) => {
    const auth = getRequestAuth(c);

    return json<ListWhatsAppConversationsResponse>(
      await agent.listWhatsAppConversations(await channelOwner(c), auth)
    );
  });

  app.put("/v1/settings/whatsapp", async (c) => {
    const owner = await channelOwner(c);
    const body = await readJson(c.req.raw, updateWhatsappRequestSchema);

    try {
      return json<WhatsAppSettingsResponse>(
        await agent.setWhatsAppSettings(owner, body)
      );
    } catch (error) {
      if (error instanceof ChannelConfigBusyError) {
        return errorResponse("WhatsApp settings are busy. Try again.", 503);
      }

      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });

  app.post("/v1/settings/whatsapp/pairing-code", async (c) => {
    try {
      return json<WhatsAppSettingsResponse>(
        await agent.regenerateWhatsAppPairingCode(await channelOwner(c))
      );
    } catch (error) {
      if (error instanceof ChannelConfigBusyError) {
        return errorResponse("WhatsApp settings are busy. Try again.", 503);
      }

      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });

  app.post("/v1/settings/whatsapp/reconnect", async (c) => {
    try {
      const orgId = await channelOwner(c);

      const settings = await workerManager.saveChannelConfig(
        "whatsapp",
        orgId,
        () => resetWhatsAppSessionForReconnect(orgId),
        true
      );

      return json<WhatsAppSettingsResponse>(settings);
    } catch (error) {
      if (error instanceof ChannelConfigBusyError) {
        return errorResponse("WhatsApp settings are busy. Try again.", 503);
      }

      const message = error instanceof Error ? error.message : String(error);

      return errorResponse(message, 400);
    }
  });
}

/** API errors keep their status (5xx reported); any other failure is a 400. */
function mediaErrorResponse(error: Error | string): Response {
  if (error instanceof NakamaApiError) {
    if (error.status >= 500) {
      void reportError(error, { kind: "http", source: "server" });
    }

    return errorResponse(error.message, error.status);
  }

  return errorResponse(error instanceof Error ? error.message : error, 400);
}
