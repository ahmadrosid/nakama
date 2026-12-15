import type {
  AuditChainVerificationResult,
  AuditEventStats,
  AuditPrunableResult,
  AuditPruneResult,
  AuditRetentionResponse,
  AutomationWorkerSettingsResponse,
  BackupStatusResponse,
  ChatgptOAuthDeviceCompleteRequest,
  ChatgptOAuthDeviceCompleteResponse,
  ChatgptOAuthDeviceStartResponse,
  CheckProviderResponse,
  CodeProjectResponse,
  CodeProjectsResponse,
  CodePullRequestsResponse,
  CodeSessionChangesResponse,
  CodeSessionDiffResponse,
  CodingHarnessSettingsResponse,
  ConfigureProviderRequest,
  ConfigureProviderResponse,
  CreateCodeSessionResponse,
  CreateProviderRequest,
  CreateProviderResponse,
  DataImportPreviewResponse,
  DeleteProviderResponse,
  GithubAccountResponse,
  GithubRepositoriesResponse,
  HealthResponse,
  ListAuditEventsParams,
  ListAuditEventsResponse,
  ListCodePullRequestsParams,
  ListProvidersResponse,
  ListSessionsResponse,
  ModelsResponse,
  NakamaUpgradeResponse,
  NakamaVersionResponse,
  PluginWorkerStatus,
  ProfilePackImportRequest,
  ProfilePackImportResponse,
  ProfilePackPreviewResponse,
  RestoreDataImportResponse,
  SetupRestoreDataImportResponse,
  SystemStatusResponse,
  UpdateAuditRetentionRequest,
  UpdateAutomationWorkerSettingsRequest,
  UpdateProviderRequest,
  UpdateProviderResponse,
  UpdateWebPublicUrlRequest,
  WebPublicUrlSettingsResponse,
  WorkerLogsResponse,
  XaiOAuthDeviceCompleteRequest,
  XaiOAuthDeviceCompleteResponse,
  XaiOAuthDeviceStartResponse,
} from "@nakama/core/contract";
import { NakamaClientCore } from "./client-core";
import type { JsonValue } from "./client-helpers";
import {
  createUploadFetch,
  encodeArchiveData,
  readContentDispositionFilename,
} from "./client-helpers";
import type { TransferProgress } from "./types";

/** Server status, data import and export, workers, models, and providers. */
export class SystemClient extends NakamaClientCore {
  async health(): Promise<HealthResponse> {
    return this.request<HealthResponse>("/health");
  }

  async getSystemStatus(profileId?: string): Promise<SystemStatusResponse> {
    return this.request<SystemStatusResponse>(
      `/v1/system/status?profileId=${encodeURIComponent(profileId ?? "")}`
    );
  }

  async getAutomationWorkerSettings(): Promise<AutomationWorkerSettingsResponse> {
    return this.request<AutomationWorkerSettingsResponse>(
      "/v1/settings/automation-worker"
    );
  }

  async setAutomationWorkerSettings(
    pollIntervalMinutes: number
  ): Promise<AutomationWorkerSettingsResponse> {
    return this.request<AutomationWorkerSettingsResponse>(
      "/v1/settings/automation-worker",
      {
        body: JSON.stringify({
          pollIntervalMinutes,
        } satisfies UpdateAutomationWorkerSettingsRequest),
        method: "PUT",
      }
    );
  }

  async getCodingHarnessSettings(): Promise<CodingHarnessSettingsResponse> {
    return this.request<CodingHarnessSettingsResponse>(
      "/v1/settings/coding-harnesses"
    );
  }

  async setCodingHarnessSettings(
    providerPassthroughEnabled: boolean
  ): Promise<CodingHarnessSettingsResponse> {
    return this.request<CodingHarnessSettingsResponse>(
      "/v1/settings/coding-harnesses",
      {
        body: JSON.stringify({ providerPassthroughEnabled }),
        method: "PUT",
      }
    );
  }

  async listGithubRepositories(): Promise<GithubRepositoriesResponse> {
    return this.request<GithubRepositoriesResponse>(
      "/v1/code/github/repositories"
    );
  }

  async getGithubAccount(): Promise<GithubAccountResponse> {
    return this.request<GithubAccountResponse>("/v1/code/github/account");
  }

  async listCodePullRequests(
    params: ListCodePullRequestsParams,
    signal?: AbortSignal
  ): Promise<CodePullRequestsResponse> {
    const query = new URLSearchParams();

    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) {
        query.set(key, String(value));
      }
    }

    return this.request<CodePullRequestsResponse>(
      `/v1/code/github/pull-requests?${query}`,
      { signal }
    );
  }

  async listCodeProjects(): Promise<CodeProjectsResponse> {
    return this.request<CodeProjectsResponse>("/v1/code/projects");
  }

  async addCodeProject(path: string): Promise<CodeProjectResponse> {
    return this.request<CodeProjectResponse>("/v1/code/projects", {
      body: JSON.stringify({ path }),
      method: "POST",
    });
  }

  async removeCodeProject(absolutePath: string): Promise<void> {
    return this.request<void>(
      `/v1/code/projects?path=${encodeURIComponent(absolutePath)}`,
      { method: "DELETE" }
    );
  }

  async cloneGithubRepository(
    url: string,
    signal?: AbortSignal
  ): Promise<CodeProjectResponse> {
    return this.request<CodeProjectResponse>("/v1/code/github/clone", {
      body: JSON.stringify({ url }),
      method: "POST",
      signal,
    });
  }

  async createCodeSession(
    projectPath: string,
    model?: string
  ): Promise<CreateCodeSessionResponse> {
    return this.request<CreateCodeSessionResponse>("/v1/code/sessions", {
      body: JSON.stringify({ model, projectPath }),
      method: "POST",
    });
  }

  async listCodeSessions(
    projectPath: string,
    options: { cursor?: string | null; query?: string } = {}
  ): Promise<ListSessionsResponse> {
    const params = new URLSearchParams({ projectPath });

    if (options.cursor) {
      params.set("cursor", options.cursor);
    }

    if (options.query) {
      params.set("q", options.query);
    }

    return this.request<ListSessionsResponse>(`/v1/code/sessions?${params}`);
  }

  async getCodeSessionChanges(
    sessionId: string
  ): Promise<CodeSessionChangesResponse> {
    return this.request<CodeSessionChangesResponse>(
      `/v1/code/sessions/${encodeURIComponent(sessionId)}/changes`
    );
  }

  async getCodeSessionDiff(
    sessionId: string,
    filePath: string
  ): Promise<CodeSessionDiffResponse> {
    return this.request<CodeSessionDiffResponse>(
      `/v1/code/sessions/${encodeURIComponent(sessionId)}/changes/diff?path=${encodeURIComponent(filePath)}`
    );
  }

  async getNakamaVersion(): Promise<NakamaVersionResponse> {
    return this.request<NakamaVersionResponse>("/v1/system/version");
  }

  async getNakamaUpgrade(): Promise<NakamaUpgradeResponse> {
    return this.request<NakamaUpgradeResponse>("/v1/system/upgrade");
  }

  async startNakamaUpgrade(
    version: string,
    rollback = false
  ): Promise<NakamaUpgradeResponse> {
    return this.request<NakamaUpgradeResponse>("/v1/system/upgrade", {
      body: JSON.stringify({ rollback, version }),
      method: "POST",
    });
  }

  async getWebPublicUrl(): Promise<WebPublicUrlSettingsResponse> {
    return this.request<WebPublicUrlSettingsResponse>(
      "/v1/system/web-public-url"
    );
  }

  async updateWebPublicUrl(
    webPublicUrl: string
  ): Promise<{ webPublicUrl: string }> {
    return this.request<{ webPublicUrl: string }>("/v1/system/web-public-url", {
      body: JSON.stringify({
        webPublicUrl,
      } satisfies UpdateWebPublicUrlRequest),
      method: "PUT",
    });
  }

  async getBackupStatus(): Promise<BackupStatusResponse> {
    return this.request<BackupStatusResponse>(
      "/v1/platform/data/backup-status"
    );
  }

  exportDataResponse(): Promise<Response> {
    return this.fetchRaw("/v1/platform/data/export");
  }

  async listAuditEvents(
    params: ListAuditEventsParams & { orgId?: string } = {}
  ): Promise<ListAuditEventsResponse> {
    const query = new URLSearchParams();

    for (const key of [
      "action",
      "category",
      "limit",
      "offset",
      "orgId",
      "outcome",
      "search",
    ] as const) {
      const value = params[key];

      if (value !== undefined) {
        query.set(key, String(value));
      }
    }

    return this.request<ListAuditEventsResponse>(
      `/v1/platform/audit-events?${query}`
    );
  }

  async listAuditEventCategories(orgId?: string): Promise<AuditEventStats> {
    const query = new URLSearchParams();

    if (orgId) {
      query.set("orgId", orgId);
    }

    return this.request<AuditEventStats>(
      `/v1/platform/audit-events/stats${query.size > 0 ? `?${query}` : ""}`
    );
  }

  async verifyAuditChain(): Promise<AuditChainVerificationResult> {
    return this.request<AuditChainVerificationResult>(
      "/v1/platform/audit-events/verify",
      { method: "POST" }
    );
  }

  exportAuditEventsResponse(): Promise<Response> {
    return this.fetchRaw("/v1/platform/audit-events/export");
  }

  async updateAuditRetention(
    retentionDays: number
  ): Promise<AuditRetentionResponse> {
    return this.request<AuditRetentionResponse>(
      "/v1/platform/audit-events/retention",
      {
        body: JSON.stringify({
          retentionDays,
        } satisfies UpdateAuditRetentionRequest),
        method: "PUT",
      }
    );
  }

  async countPrunableAuditEvents(days?: number): Promise<AuditPrunableResult> {
    const query = days === undefined ? "" : `?days=${encodeURIComponent(days)}`;

    return this.request<AuditPrunableResult>(
      `/v1/platform/audit-events/prunable${query}`
    );
  }

  async pruneAuditEvents(): Promise<AuditPruneResult> {
    return this.request<AuditPruneResult>("/v1/platform/audit-events/prune", {
      method: "POST",
    });
  }

  async exportUserData(userId: string): Promise<{
    filename: string;
    data: ArrayBuffer;
  }> {
    const response = await this.fetchRaw(
      `/v1/platform/users/${encodeURIComponent(userId)}/data/export`
    );

    return {
      data: await response.arrayBuffer(),
      filename:
        readContentDispositionFilename(response.headers) ??
        "nakama-user-export.zip",
    };
  }

  previewDataImport(
    data: Blob | BufferSource | string,
    options: { onProgress?: TransferProgress } = {}
  ): Promise<DataImportPreviewResponse> {
    return this.sendArchive("/v1/platform/data/import/preview", data, options);
  }

  restoreDataImport(
    data: Blob | BufferSource | string,
    options: { confirm: boolean; onProgress?: TransferProgress }
  ): Promise<RestoreDataImportResponse> {
    return this.sendArchive("/v1/platform/data/import/restore", data, options);
  }

  previewSetupDataImport(
    data: Blob | BufferSource | string
  ): Promise<DataImportPreviewResponse> {
    return this.sendArchive("/v1/auth/setup/import/preview", data, {});
  }

  restoreSetupDataImport(
    data: Blob | BufferSource | string,
    options: { confirm: boolean }
  ): Promise<SetupRestoreDataImportResponse> {
    return this.sendArchive("/v1/auth/setup/import/restore", data, options);
  }

  // A string is already base64 and keeps the JSON form. Bytes go up as a raw ZIP.
  private sendArchive<T>(
    path: string,
    data: Blob | BufferSource | string,
    options: { confirm?: boolean; onProgress?: TransferProgress }
  ): Promise<T> {
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- This public helper accepts a typed string-or-binary union, not untrusted JSON.
    if (typeof data === "string") {
      return this.request<T>(path, {
        body: JSON.stringify({ confirm: options.confirm, data }),
        method: "POST",
      });
    }

    const { onProgress } = options;

    const uploadFetch =
      // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Feature detection: the CLI has no XHR and sends through fetch.
      onProgress && typeof XMLHttpRequest !== "undefined"
        ? createUploadFetch(onProgress)
        : undefined;

    return this.request<T>(
      options.confirm ? `${path}?confirm=true` : path,
      {
        body: data,
        headers: { "Content-Type": "application/zip" },
        method: "POST",
      },
      false,
      uploadFetch
    );
  }

  async exportProfilePack(profileId: string): Promise<{
    data: ArrayBuffer;
    filename: string;
  }> {
    const response = await this.fetchRaw(
      `/v1/profiles/${encodeURIComponent(profileId)}/pack/export`
    );

    return {
      data: await response.arrayBuffer(),
      filename:
        readContentDispositionFilename(response.headers) ??
        "nakama-profile-export.zip",
    };
  }

  async previewProfilePackImport(
    data: Blob | BufferSource | string,
    options: { name?: string } = {}
  ): Promise<ProfilePackPreviewResponse> {
    const request = {
      data: await encodeArchiveData(data),
      name: options.name?.trim() || undefined,
    } satisfies Pick<ProfilePackImportRequest, "data" | "name">;

    return this.request<ProfilePackPreviewResponse>(
      "/v1/profiles/pack/import/preview",
      {
        body: JSON.stringify(request),
        method: "POST",
      }
    );
  }

  async importProfilePack(
    data: Blob | BufferSource | string,
    options: { confirm: boolean; name?: string }
  ): Promise<ProfilePackImportResponse> {
    const request: ProfilePackImportRequest = {
      confirm: options.confirm,
      data: await encodeArchiveData(data),
      name: options.name,
    };

    return this.request<ProfilePackImportResponse>("/v1/profiles/pack/import", {
      body: JSON.stringify(request),
      method: "POST",
    });
  }

  async listPluginWorkers(orgId?: string): Promise<PluginWorkerStatus[]> {
    return this.request<PluginWorkerStatus[]>("/v1/workers/plugins", {
      headers: orgId ? { "X-Org-Id": orgId } : undefined,
    });
  }

  async disconnectChannel(
    name: string,
    profileId: string
  ): Promise<{ ok: boolean }> {
    return this.request(
      `/v1/workers/${encodeURIComponent(name)}/disconnect?profileId=${encodeURIComponent(profileId)}`,
      { method: "POST" }
    );
  }

  async startWorker(
    name: string,
    profileId?: string
  ): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>(
      `/v1/workers/${encodeURIComponent(name)}/start?profileId=${encodeURIComponent(profileId ?? "")}`,
      {
        method: "POST",
      }
    );
  }

  async stopWorker(name: string, profileId?: string): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>(
      `/v1/workers/${encodeURIComponent(name)}/stop?profileId=${encodeURIComponent(profileId ?? "")}`,
      {
        method: "POST",
      }
    );
  }

  async restartWorker(
    name: string,
    profileId?: string
  ): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>(
      `/v1/workers/${encodeURIComponent(name)}/restart?profileId=${encodeURIComponent(profileId ?? "")}`,
      {
        method: "POST",
      }
    );
  }

  async getWorkerLogs(
    name: string,
    lines?: number,
    profileId?: string
  ): Promise<WorkerLogsResponse> {
    const params = new URLSearchParams();

    if (lines !== undefined) {
      params.set("lines", String(lines));
    }

    if (profileId) {
      params.set("profileId", profileId);
    }

    const query = `?${params}`;

    return this.request<WorkerLogsResponse>(
      `/v1/workers/${encodeURIComponent(name)}/logs${query}`
    );
  }

  async clearWorkerLogs(
    name: string,
    profileId?: string
  ): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>(
      `/v1/workers/${encodeURIComponent(name)}/clear-logs?profileId=${encodeURIComponent(profileId ?? "")}`,
      {
        method: "POST",
      }
    );
  }

  async getModels(
    options: { source?: "catalog" | "remote" } = {}
  ): Promise<ModelsResponse> {
    const query = options.source === "remote" ? "?source=remote" : "";

    return this.request<ModelsResponse>(`/v1/models${query}`);
  }

  async getExternalModelCatalog(
    catalogId: "openrouter" | "cerebras"
  ): Promise<JsonValue> {
    return this.request<JsonValue>(
      `/v1/model-catalogs/${encodeURIComponent(catalogId)}`
    );
  }

  async discoverModels(request: {
    baseUrl?: string;
    apiKey?: string;
    providerId?: string;
    provider?:
      | "ollama"
      | "openai_compatible"
      | "fireworks"
      | "netra"
      | "cloudflare";
    hostMode?: "local" | "cloud";
  }): Promise<ModelsResponse> {
    return this.request<ModelsResponse>("/v1/models/discover", {
      body: JSON.stringify(request),
      method: "POST",
    });
  }

  async listProviders(): Promise<ListProvidersResponse> {
    return this.request<ListProvidersResponse>("/v1/providers");
  }

  async createProvider(
    request: CreateProviderRequest
  ): Promise<CreateProviderResponse> {
    return this.request<CreateProviderResponse>("/v1/providers", {
      body: JSON.stringify(request),
      method: "POST",
    });
  }

  async updateProvider(
    providerId: string,
    request: UpdateProviderRequest
  ): Promise<UpdateProviderResponse> {
    return this.request<UpdateProviderResponse>(
      `/v1/providers/${encodeURIComponent(providerId)}`,
      {
        body: JSON.stringify(request),
        method: "PATCH",
      }
    );
  }

  async setProviderSecret(
    providerId: string,
    apiKey: string
  ): Promise<UpdateProviderResponse> {
    return this.request<UpdateProviderResponse>(
      `/v1/providers/${encodeURIComponent(providerId)}/secret`,
      { body: JSON.stringify({ apiKey }), method: "PUT" }
    );
  }

  async manageProviderSecret(
    providerId: string,
    action: "clear" | "use-stored"
  ): Promise<UpdateProviderResponse> {
    return this.request<UpdateProviderResponse>(
      `/v1/providers/${encodeURIComponent(providerId)}/secret${action === "use-stored" ? "/use-stored" : ""}`,
      // keepalive: a clear sent while the tab closes must still land.
      { keepalive: true, method: action === "clear" ? "DELETE" : "POST" }
    );
  }

  async checkProviderKey(request: {
    apiKey: string;
    baseUrl?: string;
    type: string;
  }): Promise<CheckProviderResponse> {
    return this.request<CheckProviderResponse>("/v1/providers/check-key", {
      body: JSON.stringify(request),
      method: "POST",
    });
  }

  async setDefaultProvider(
    providerId: string
  ): Promise<DeleteProviderResponse> {
    return this.request<DeleteProviderResponse>(
      `/v1/providers/${encodeURIComponent(providerId)}/default`,
      { method: "POST" }
    );
  }

  async checkProvider(providerId: string): Promise<CheckProviderResponse> {
    return this.request<CheckProviderResponse>(
      `/v1/providers/${encodeURIComponent(providerId)}/check`,
      { method: "POST" }
    );
  }

  async deleteProvider(providerId: string): Promise<DeleteProviderResponse> {
    return this.request<DeleteProviderResponse>(
      `/v1/providers/${encodeURIComponent(providerId)}`,
      { method: "DELETE" }
    );
  }

  async startXaiOAuthDevice(): Promise<XaiOAuthDeviceStartResponse> {
    return this.request<XaiOAuthDeviceStartResponse>(
      "/v1/xai-oauth/device/start",
      { method: "POST" }
    );
  }

  async completeXaiOAuthDevice(
    request: XaiOAuthDeviceCompleteRequest,
    signal?: AbortSignal
  ): Promise<XaiOAuthDeviceCompleteResponse> {
    return this.request<XaiOAuthDeviceCompleteResponse>(
      "/v1/xai-oauth/device/complete",
      {
        body: JSON.stringify(request),
        method: "POST",
        signal,
      }
    );
  }
  async startChatgptOAuthDevice(): Promise<ChatgptOAuthDeviceStartResponse> {
    return this.request<ChatgptOAuthDeviceStartResponse>(
      "/v1/chatgpt-oauth/device/start",
      { method: "POST" }
    );
  }

  async completeChatgptOAuthDevice(
    request: ChatgptOAuthDeviceCompleteRequest
  ): Promise<ChatgptOAuthDeviceCompleteResponse> {
    return this.request<ChatgptOAuthDeviceCompleteResponse>(
      "/v1/chatgpt-oauth/device/complete",
      {
        body: JSON.stringify(request),
        method: "POST",
      }
    );
  }

  async configureProvider(
    request: ConfigureProviderRequest
  ): Promise<ConfigureProviderResponse> {
    return this.request<ConfigureProviderResponse>("/v1/settings/provider", {
      body: JSON.stringify(request),
      method: "PUT",
    });
  }
}
