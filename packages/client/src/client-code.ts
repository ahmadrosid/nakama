import type {
  CodeAgentSelection,
  CodeProjectResponse,
  CodeProjectsResponse,
  CodePullRequestAction,
  CodePullRequestConversationResponse,
  CodePullRequestDetailResponse,
  CodePullRequestFilesResponse,
  CodePullRequestOptionsResponse,
  CodePullRequestsResponse,
  CodePullRequestThreadsResponse,
  CodeSessionChangesResponse,
  CodeSessionDiffResponse,
  CodeTerminal,
  CodeTerminalsResponse,
  CodingAgentUsageResponse,
  CreateCodeSessionRequest,
  CreateCodeSessionResponse,
  GithubAccountResponse,
  GithubRepositoriesResponse,
  ListCodePullRequestsParams,
  ListSessionsResponse,
} from "@nakama/core/contract";
import { NakamaClientCore } from "./client-core";

/** Desktop Code mode: GitHub, projects, chats, their changes and terminals. */
export class CodeClient extends NakamaClientCore {
  async listGithubRepositories(): Promise<GithubRepositoriesResponse> {
    return this.request<GithubRepositoriesResponse>(
      "/v1/code/github/repositories"
    );
  }

  async getGithubAccount(): Promise<GithubAccountResponse> {
    return this.request<GithubAccountResponse>("/v1/code/github/account");
  }

  async getCodingAgentUsage(): Promise<CodingAgentUsageResponse> {
    return this.request<CodingAgentUsageResponse>("/v1/code/usage");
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

  async getCodePullRequest(
    path: string,
    number: number,
    signal?: AbortSignal
  ): Promise<CodePullRequestDetailResponse> {
    return this.request<CodePullRequestDetailResponse>(
      `/v1/code/github/pull-requests/${number}?${new URLSearchParams({ path })}`,
      { signal }
    );
  }

  async listCodePullRequestConversation(
    path: string,
    number: number,
    cursor: string | null,
    signal?: AbortSignal
  ): Promise<CodePullRequestConversationResponse> {
    const query = new URLSearchParams({ path });

    if (cursor) {
      query.set("cursor", cursor);
    }

    return this.request<CodePullRequestConversationResponse>(
      `/v1/code/github/pull-requests/${number}/conversation?${query}`,
      { signal }
    );
  }

  async listCodePullRequestThreads(
    path: string,
    number: number,
    cursor: string | null,
    signal?: AbortSignal
  ): Promise<CodePullRequestThreadsResponse> {
    const query = new URLSearchParams({ path });

    if (cursor) {
      query.set("cursor", cursor);
    }

    return this.request<CodePullRequestThreadsResponse>(
      `/v1/code/github/pull-requests/${number}/threads?${query}`,
      { signal }
    );
  }

  async listCodePullRequestFiles(
    path: string,
    number: number,
    page: number,
    signal?: AbortSignal
  ): Promise<CodePullRequestFilesResponse> {
    const query = new URLSearchParams({ page: String(page), path });

    return this.request<CodePullRequestFilesResponse>(
      `/v1/code/github/pull-requests/${number}/files?${query}`,
      { signal }
    );
  }

  async getCodePullRequestOptions(
    path: string,
    signal?: AbortSignal
  ): Promise<CodePullRequestOptionsResponse> {
    return this.request<CodePullRequestOptionsResponse>(
      `/v1/code/github/pull-request-options?${new URLSearchParams({ path })}`,
      { signal }
    );
  }

  async actOnCodePullRequest(
    target: { number: number; path: string; repository: string },
    action: CodePullRequestAction
  ): Promise<void> {
    const { number, ...project } = target;

    return this.request<void>(
      `/v1/code/github/pull-requests/${number}/actions`,
      { body: JSON.stringify({ ...project, ...action }), method: "POST" }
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

  /**
   * Runs the chat on a Nakama model or on a coding agent, never both. With
   * neither, it runs on the profile's model.
   */
  async createCodeSession(
    projectPath: string,
    selection?: string | CodeAgentSelection
  ): Promise<CreateCodeSessionResponse> {
    const body: CreateCodeSessionRequest =
      // oxlint-disable-next-line anti-slop/no-runtime-typeof -- The typed client accepts a native model ID or a coding agent selection.
      typeof selection === "object"
        ? { projectPath, codingAgent: selection }
        : { projectPath, model: selection };

    return this.request<CreateCodeSessionResponse>("/v1/code/sessions", {
      body: JSON.stringify(body),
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

  async listCodeTerminals(sessionId: string): Promise<CodeTerminalsResponse> {
    return this.request<CodeTerminalsResponse>(
      `/v1/code/sessions/${encodeURIComponent(sessionId)}/terminals`
    );
  }

  /** A shell, or with `command` a shell that runs that one command. */
  async createCodeTerminal(
    sessionId: string,
    options: { cols: number; command?: string; rows: number }
  ): Promise<CodeTerminal> {
    return this.request<CodeTerminal>(
      `/v1/code/sessions/${encodeURIComponent(sessionId)}/terminals`,
      { body: JSON.stringify(options), method: "POST" }
    );
  }

  async closeCodeTerminal(
    sessionId: string,
    terminalId: string
  ): Promise<void> {
    return this.request<void>(
      `/v1/code/sessions/${encodeURIComponent(sessionId)}/terminals/${encodeURIComponent(terminalId)}`,
      { method: "DELETE" }
    );
  }
}
