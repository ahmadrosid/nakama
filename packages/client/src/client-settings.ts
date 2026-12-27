import type {
  AgentBrowserStatusResponse,
  CodingAgentId,
  CodingAgentModelsResponse,
  CodingAgentProviderSummary,
  ComposioSettingsResponse,
  CreateCodingAgentProviderRequest,
  EmailSettingsResponse,
  ErrorTrackingSettingsResponse,
  ImageGenerationSettings,
  ImageGenerationSettingsResponse,
  LicenseResponse,
  ListCodingAgentProvidersResponse,
  ListTimezonesResponse,
  ReportClientErrorRequest,
  SaveLicenseRequest,
  SendEmailTestRequest,
  SendEmailTestResponse,
  SendErrorTrackingTestResponse,
  ThinkingSettings,
  ThinkingSettingsResponse,
  TimezoneSettingsResponse,
  TranscribeAudioRequest,
  TranscribeAudioResponse,
  TranscriptionSettings,
  TranscriptionSettingsResponse,
  UpdateAgentBrowserSettingsRequest,
  UpdateCodingAgentProviderRequest,
  UpdateEmailSettingsRequest,
  UpdateErrorTrackingSettingsRequest,
  UpdateImageGenerationRequest,
  UpdateThinkingRequest,
  UpdateTimezoneRequest,
  UpdateTranscriptionRequest,
  UpdateVideoGenerationRequest,
  UpdateVisionRequest,
  UpdateWebSearchSettingsRequest,
  VideoGenerationSettings,
  VideoGenerationSettingsResponse,
  VisionSettings,
  VisionSettingsResponse,
  WebSearchProvider,
  WebSearchSettingsResponse,
} from "@nakama/core/contract";
import { SystemClient } from "./client-system";
import { readAgentBrowserInstallStream } from "./stream";

/** Workspace settings: timezone, thinking, vision, speech, images, search, email, error tracking, browser, coding agents. */
export class SettingsClient extends SystemClient {
  async listCodingAgentProviders(): Promise<ListCodingAgentProvidersResponse> {
    return this.request<ListCodingAgentProvidersResponse>(
      "/v1/coding-agent-providers"
    );
  }

  async createCodingAgentProvider(
    request: CreateCodingAgentProviderRequest
  ): Promise<CodingAgentProviderSummary> {
    return this.request<CodingAgentProviderSummary>(
      "/v1/coding-agent-providers",
      { body: JSON.stringify(request), method: "POST" }
    );
  }

  /** Gets the models of the agents not added yet ready on the server. */
  async warmCodingAgentModels(): Promise<void> {
    await this.request<void>("/v1/coding-agent-providers/warm", {
      method: "POST",
    });
  }

  /**
   * Starts the agent on the server to list its models. Saves nothing. Without
   * `efforts` it answers seconds earlier, before the older models have theirs.
   * Both calls share one agent start.
   */
  async readCodingAgentModels(
    agent: CodingAgentId,
    { efforts = true }: { efforts?: boolean } = {}
  ): Promise<CodingAgentModelsResponse> {
    return this.request<CodingAgentModelsResponse>(
      `/v1/coding-agent-providers/${encodeURIComponent(agent)}/models${efforts ? "" : "?efforts=false"}`,
      { method: "POST" }
    );
  }

  /** Starts the agent on the server to read its models again, and saves them. */
  async refreshCodingAgentProvider(
    agent: CodingAgentId
  ): Promise<CodingAgentProviderSummary> {
    return this.request<CodingAgentProviderSummary>(
      `/v1/coding-agent-providers/${encodeURIComponent(agent)}/refresh`,
      { method: "POST" }
    );
  }

  async updateCodingAgentProvider(
    agent: CodingAgentId,
    request: UpdateCodingAgentProviderRequest
  ): Promise<CodingAgentProviderSummary> {
    return this.request<CodingAgentProviderSummary>(
      `/v1/coding-agent-providers/${encodeURIComponent(agent)}`,
      { body: JSON.stringify(request), method: "PATCH" }
    );
  }

  async deleteCodingAgentProvider(agent: CodingAgentId): Promise<void> {
    await this.request<void>(
      `/v1/coding-agent-providers/${encodeURIComponent(agent)}`,
      { method: "DELETE" }
    );
  }

  async getTimezone(): Promise<string> {
    const response = await this.request<TimezoneSettingsResponse>(
      "/v1/settings/timezone"
    );

    return response.timezone;
  }

  async setTimezone(timezone: string): Promise<string> {
    const response = await this.request<TimezoneSettingsResponse>(
      "/v1/settings/timezone",
      {
        body: JSON.stringify({ timezone } satisfies UpdateTimezoneRequest),
        method: "PUT",
      }
    );

    return response.timezone;
  }

  async getThinkingSettings(): Promise<ThinkingSettings> {
    const response = await this.request<ThinkingSettingsResponse>(
      "/v1/settings/thinking"
    );

    return response.thinking;
  }

  async setThinkingSettings(
    settings: UpdateThinkingRequest
  ): Promise<ThinkingSettings> {
    const response = await this.request<ThinkingSettingsResponse>(
      "/v1/settings/thinking",
      {
        body: JSON.stringify(settings satisfies UpdateThinkingRequest),
        method: "PUT",
      }
    );

    return response.thinking;
  }

  async getVisionSettings(): Promise<VisionSettings> {
    const response = await this.request<VisionSettingsResponse>(
      "/v1/settings/vision"
    );

    return response.vision;
  }

  async setVisionSettings(model: string | null): Promise<VisionSettings> {
    const response = await this.request<VisionSettingsResponse>(
      "/v1/settings/vision",
      {
        body: JSON.stringify({ model } satisfies UpdateVisionRequest),
        method: "PUT",
      }
    );

    return response.vision;
  }

  async getTranscriptionSettings(): Promise<TranscriptionSettings> {
    const response = await this.request<TranscriptionSettingsResponse>(
      "/v1/settings/transcription"
    );

    return response.transcription;
  }

  async setTranscriptionSettings(
    model: string | null
  ): Promise<TranscriptionSettings> {
    const response = await this.request<TranscriptionSettingsResponse>(
      "/v1/settings/transcription",
      {
        body: JSON.stringify({ model } satisfies UpdateTranscriptionRequest),
        method: "PUT",
      }
    );

    return response.transcription;
  }

  async transcribeAudio(
    input: TranscribeAudioRequest
  ): Promise<TranscribeAudioResponse> {
    return this.request<TranscribeAudioResponse>("/v1/audio/transcribe", {
      body: JSON.stringify(input satisfies TranscribeAudioRequest),
      method: "POST",
    });
  }

  async getImageGenerationSettings(): Promise<ImageGenerationSettings> {
    const response = await this.request<ImageGenerationSettingsResponse>(
      "/v1/settings/image-generation"
    );

    return response.imageGeneration;
  }

  async setImageGenerationSettings(
    model: string | null
  ): Promise<ImageGenerationSettings> {
    const response = await this.request<ImageGenerationSettingsResponse>(
      "/v1/settings/image-generation",
      {
        body: JSON.stringify({ model } satisfies UpdateImageGenerationRequest),
        method: "PUT",
      }
    );

    return response.imageGeneration;
  }

  async getVideoGenerationSettings(): Promise<VideoGenerationSettings> {
    const response = await this.request<VideoGenerationSettingsResponse>(
      "/v1/settings/video-generation"
    );

    return response.videoGeneration;
  }

  async setVideoGenerationSettings(
    model: string | null
  ): Promise<VideoGenerationSettings> {
    const response = await this.request<VideoGenerationSettingsResponse>(
      "/v1/settings/video-generation",
      {
        body: JSON.stringify({ model } satisfies UpdateVideoGenerationRequest),
        method: "PUT",
      }
    );

    return response.videoGeneration;
  }

  async saveLicense(request: SaveLicenseRequest): Promise<LicenseResponse> {
    return this.request<LicenseResponse>("/v1/settings/license", {
      body: JSON.stringify(request),
      method: "PUT",
    });
  }

  async getErrorTrackingSettings(): Promise<ErrorTrackingSettingsResponse> {
    return this.request<ErrorTrackingSettingsResponse>(
      "/v1/settings/error-tracking"
    );
  }

  async setErrorTrackingSettings(
    request: UpdateErrorTrackingSettingsRequest
  ): Promise<ErrorTrackingSettingsResponse> {
    return this.request<ErrorTrackingSettingsResponse>(
      "/v1/settings/error-tracking",
      { body: JSON.stringify(request), method: "PUT" }
    );
  }

  async reportClientError(request: ReportClientErrorRequest): Promise<void> {
    await this.request<void>("/v1/client-errors", {
      body: JSON.stringify(request),
      method: "POST",
    });
  }

  async sendErrorTrackingTest(): Promise<SendErrorTrackingTestResponse> {
    return this.request<SendErrorTrackingTestResponse>(
      "/v1/settings/error-tracking/test",
      { method: "POST" }
    );
  }

  async getWebSearchSettings(): Promise<WebSearchSettingsResponse> {
    return this.request<WebSearchSettingsResponse>("/v1/settings/web-search");
  }

  async setWebSearchSettings(
    request: UpdateWebSearchSettingsRequest
  ): Promise<WebSearchSettingsResponse> {
    return this.request<WebSearchSettingsResponse>("/v1/settings/web-search", {
      body: JSON.stringify(request),
      method: "PUT",
    });
  }

  async setWebSearchSecret(
    provider: WebSearchProvider,
    apiKey: string
  ): Promise<WebSearchSettingsResponse> {
    return this.request<WebSearchSettingsResponse>(
      "/v1/settings/web-search/secret",
      {
        body: JSON.stringify({ apiKey, provider }),
        method: "PUT",
      }
    );
  }

  async manageSettingSecret<T extends "email" | "web-search" | "composio">(
    kind: T,
    action: "clear" | "use-stored"
  ): Promise<
    T extends "email"
      ? EmailSettingsResponse
      : T extends "web-search"
        ? WebSearchSettingsResponse
        : ComposioSettingsResponse
  > {
    return this.request(
      `/v1/settings/${kind}/secret${action === "use-stored" ? "/use-stored" : ""}`,
      { method: action === "clear" ? "DELETE" : "POST" }
    );
  }

  async getEmailSettings(): Promise<EmailSettingsResponse> {
    return this.request<EmailSettingsResponse>("/v1/settings/email");
  }

  async setEmailSettings(
    request: UpdateEmailSettingsRequest
  ): Promise<EmailSettingsResponse> {
    return this.request<EmailSettingsResponse>("/v1/settings/email", {
      body: JSON.stringify(request),
      method: "PUT",
    });
  }

  async setEmailSecret(password: string): Promise<EmailSettingsResponse> {
    return this.request<EmailSettingsResponse>("/v1/settings/email/secret", {
      body: JSON.stringify({ password }),
      method: "PUT",
    });
  }

  async sendEmailTest(
    request: SendEmailTestRequest = {}
  ): Promise<SendEmailTestResponse> {
    return this.request<SendEmailTestResponse>("/v1/settings/email/test", {
      body: JSON.stringify(request),
      method: "POST",
    });
  }

  async getAgentBrowserStatus(): Promise<AgentBrowserStatusResponse> {
    return this.request<AgentBrowserStatusResponse>(
      "/v1/settings/agent-browser"
    );
  }

  async setAgentBrowserSettings(
    request: UpdateAgentBrowserSettingsRequest
  ): Promise<AgentBrowserStatusResponse> {
    return this.request<AgentBrowserStatusResponse>(
      "/v1/settings/agent-browser",
      {
        body: JSON.stringify(request),
        method: "PUT",
      }
    );
  }

  async installAgentBrowser(
    handlers: {
      onProgress?: (message: string) => void;
      onDone?: (status: AgentBrowserStatusResponse) => void;
    } = {},
    options?: { signal?: AbortSignal }
  ): Promise<AgentBrowserStatusResponse> {
    const response = await this.fetchStream(
      "/v1/settings/agent-browser/install",
      {
        headers: { Accept: "text/event-stream" },
        method: "POST",
        signal: options?.signal,
      }
    );

    if (!response.body) {
      throw new Error("Server returned an empty stream.");
    }

    return readAgentBrowserInstallStream(
      response.body,
      handlers,
      options?.signal
    );
  }

  async listTimezones(): Promise<ListTimezonesResponse> {
    return this.request<ListTimezonesResponse>("/v1/timezones");
  }

  async getPushPublicKey(): Promise<string> {
    const response = await this.request<{ publicKey: string }>(
      "/v1/push/public-key"
    );

    return response.publicKey;
  }

  async savePushSubscription(subscription: WebPushSubscription): Promise<void> {
    await this.request<void>("/v1/push/subscription", {
      body: JSON.stringify(subscription),
      method: "PUT",
    });
  }

  async deletePushSubscription(endpoint: string): Promise<void> {
    await this.request<void>("/v1/push/subscription", {
      body: JSON.stringify({ endpoint }),
      method: "DELETE",
    });
  }

  /** `keepalive` so the "gone" report still lands while the page is hiding. */
  async setPushPresence(clientId: string, visible: boolean): Promise<void> {
    await this.request<void>("/v1/push/presence", {
      body: JSON.stringify({ clientId, visible }),
      keepalive: true,
      method: "PUT",
    });
  }
}

/** A browser `PushSubscription.toJSON()`, as the server stores it. */
interface WebPushSubscription {
  endpoint: string;
  keys: { auth: string; p256dh: string };
}
