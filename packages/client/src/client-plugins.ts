import type {
  DeleteRetainedPluginDataRequest,
  InstallLocalPluginRequest,
  InstallOrgPluginRequest,
  InstallPluginPackageRequest,
  InstallPluginPackageResponse,
  InvokePluginActionRequest,
  InvokePluginActionResponse,
  ListOrgPluginsResponse,
  ListPluginReleasesResponse,
  ListPluginUpdatesResponse,
  LocalPluginDraftRequest,
  LocalPluginPreviewResponse,
  OrgPluginDetail,
  OrgPluginSummary,
  PluginContributionChangePreview,
  PluginPackagePreviewResponse,
  PluginPackageRequest,
  PluginRevisionRequest,
  PluginUsageResponse,
  ReadLocalPluginFileRequest,
  UpdateOrgPluginRequest,
} from "@nakama/core/contract";
import { withDisabledFetchIdle } from "@nakama/core/fetch-idle";
import { ChatClient } from "./client-chat";
import {
  type OfficialPluginInstallResponse,
  readBoundedFile,
  readContentDispositionFilename,
} from "./client-helpers";

type PluginRequestBody =
  | DeleteRetainedPluginDataRequest
  | InstallLocalPluginRequest
  | InstallOrgPluginRequest
  | InstallPluginPackageRequest
  | InvokePluginActionRequest
  | LocalPluginDraftRequest
  | PluginPackageRequest
  | PluginRevisionRequest
  | ReadLocalPluginFileRequest
  | UpdateOrgPluginRequest;

/** A release is at most 100 MB unpacked; the rest is room for tar headers. */
const MAX_EXPORT_BYTES = 110 * 1024 * 1024;

const orgHeader = (orgId?: string) =>
  orgId ? { headers: { "X-Org-Id": orgId } } : undefined;

const pluginPath = (pluginId: string, suffix = "") =>
  `/v1/plugins/${encodeURIComponent(pluginId)}${suffix}`;

/** Plugins: packages, releases, org installs, actions. */
export class PluginsClient extends ChatClient {
  private postPlugin<Result>(
    path: string,
    body?: PluginRequestBody,
    init?: Parameters<typeof this.request>[1]
  ): Promise<Result> {
    return this.request<Result>(path, {
      body: body && JSON.stringify(body),
      method: "POST",
      ...init,
    });
  }

  /** Changes one org install; migrations can take longer than the idle limit. */
  private changeInstall(
    pluginId: string,
    action: "disable" | "enable" | "install" | "uninstall" | "update",
    body: PluginRequestBody,
    orgId?: string
  ): Promise<OrgPluginDetail> {
    return this.postPlugin(pluginPath(pluginId, `/${action}`), body, {
      ...orgHeader(orgId),
      ...withDisabledFetchIdle({}),
    });
  }

  async listOfficialPlugins(): Promise<{
    plugins: Array<{
      icon?: string;
      id: string;
      name: string;
      description: string;
      version: string;
      /** Set when the plugin needs more memory than some machines have. */
      /** `availableMib` is sent only to platform admins. */
      memory?: { availableMib?: number; enough: boolean; requiredMib: number };
    }>;
  }> {
    return this.request("/v1/plugins/official");
  }

  async installOfficialPlugin(
    pluginId: string,
    orgId?: string
  ): Promise<OfficialPluginInstallResponse> {
    return this.postPlugin(
      `/v1/plugins/official/${encodeURIComponent(pluginId)}/install`,
      undefined,
      orgHeader(orgId)
    );
  }

  async reinstallOfficialPlugin(
    pluginId: string,
    expectedRevision: number,
    orgId?: string
  ): Promise<OfficialPluginInstallResponse> {
    return this.postPlugin(
      `/v1/plugins/official/${encodeURIComponent(pluginId)}/reinstall`,
      { expectedRevision },
      orgHeader(orgId)
    );
  }

  async previewPluginPackage(
    request: PluginPackageRequest
  ): Promise<PluginPackagePreviewResponse> {
    return this.postPlugin("/v1/platform/plugins/releases/preview", request);
  }

  async previewLocalPlugin(
    input: LocalPluginDraftRequest
  ): Promise<LocalPluginPreviewResponse> {
    return this.postPlugin("/v1/platform/plugins/preview-local", input);
  }

  async readLocalPluginFile(input: ReadLocalPluginFileRequest): Promise<{
    path: string;
    content: string;
    encoding: "base64";
    nextOffset: number | null;
  }> {
    return this.postPlugin("/v1/platform/plugins/local-file", input);
  }

  async installLocalPlugin(
    input: InstallLocalPluginRequest
  ): Promise<{ install: OrgPluginSummary }> {
    return this.postPlugin("/v1/platform/plugins/install-local", input);
  }

  async installPluginPackage(
    request: InstallPluginPackageRequest
  ): Promise<InstallPluginPackageResponse> {
    return this.postPlugin("/v1/platform/plugins/releases", request);
  }

  async listPluginReleases(): Promise<ListPluginReleasesResponse> {
    return this.request("/v1/platform/plugins/releases");
  }

  async listPluginUpdates(): Promise<ListPluginUpdatesResponse> {
    return this.request("/v1/platform/plugins/updates");
  }

  async getPluginUsage(pluginId: string): Promise<PluginUsageResponse> {
    return this.request(
      `/v1/platform/plugins/${encodeURIComponent(pluginId)}/usage`
    );
  }

  async removePluginRelease(pluginId: string, version: string): Promise<void> {
    await this.request(
      `/v1/platform/plugins/releases/${encodeURIComponent(pluginId)}/${encodeURIComponent(version)}`,
      { method: "DELETE" }
    );
  }

  /** The release as an npm package archive. */
  async exportPluginRelease(
    pluginId: string,
    version: string
  ): Promise<{ data: Blob; filename: string }> {
    const response = await this.fetchRaw(
      `/v1/platform/plugins/releases/${encodeURIComponent(pluginId)}/${encodeURIComponent(version)}/export`
    );

    return {
      data: new Blob([
        await readBoundedFile(response, { maxBytes: MAX_EXPORT_BYTES }),
      ]),
      filename:
        readContentDispositionFilename(response.headers) ?? `${pluginId}.tgz`,
    };
  }

  async listOrgPlugins(orgId?: string): Promise<ListOrgPluginsResponse> {
    return this.request("/v1/plugins", orgHeader(orgId));
  }

  async getOrgPlugin(
    pluginId: string,
    orgId?: string
  ): Promise<OrgPluginDetail> {
    return this.request(pluginPath(pluginId), orgHeader(orgId));
  }

  async installOrgPlugin(
    pluginId: string,
    request: InstallOrgPluginRequest = {},
    orgId?: string
  ): Promise<OrgPluginDetail> {
    return this.changeInstall(pluginId, "install", request, orgId);
  }

  async enableOrgPlugin(
    pluginId: string,
    expectedRevision: number,
    orgId?: string
  ): Promise<OrgPluginDetail> {
    return this.changeInstall(pluginId, "enable", { expectedRevision }, orgId);
  }

  async disableOrgPlugin(
    pluginId: string,
    expectedRevision: number,
    orgId?: string
  ): Promise<OrgPluginDetail> {
    return this.changeInstall(pluginId, "disable", { expectedRevision }, orgId);
  }

  async previewOrgPluginUpdate(
    pluginId: string,
    targetVersion: string,
    orgId?: string
  ): Promise<PluginContributionChangePreview> {
    const query = new URLSearchParams({ targetVersion });

    return this.request(
      pluginPath(pluginId, `/update/preview?${query}`),
      orgHeader(orgId)
    );
  }

  async updateOrgPlugin(
    pluginId: string,
    request: UpdateOrgPluginRequest,
    orgId?: string
  ): Promise<OrgPluginDetail> {
    return this.changeInstall(pluginId, "update", request, orgId);
  }

  async uninstallOrgPlugin(
    pluginId: string,
    expectedRevision: number,
    orgId?: string
  ): Promise<OrgPluginDetail> {
    return this.changeInstall(
      pluginId,
      "uninstall",
      { expectedRevision },
      orgId
    );
  }

  async deleteRetainedPluginData(
    request: DeleteRetainedPluginDataRequest
  ): Promise<void> {
    await this.postPlugin(
      pluginPath(request.pluginId, "/retained-data/delete"),
      request,
      orgHeader(request.orgId)
    );
  }

  async invokePluginAction<Result = unknown>(
    pluginId: string,
    actionKey: string,
    request: InvokePluginActionRequest = {},
    orgId?: string,
    signal?: AbortSignal
  ): Promise<Omit<InvokePluginActionResponse, "result"> & { result: Result }> {
    return this.postPlugin(
      pluginPath(pluginId, `/actions/${encodeURIComponent(actionKey)}`),
      request,
      { signal, ...orgHeader(orgId), ...withDisabledFetchIdle({}) }
    );
  }
}
