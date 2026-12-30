import type {
  AcpSessionCommandsResponse,
  CodeBranchCommitsResponse,
  CodeBranchesResponse,
  CodeEmojisResponse,
  CodeFolderTarget,
  CodeIssueAction,
  CodeIssueDetailResponse,
  CodeIssuesResponse,
  CodeIssueTimelineResponse,
  CodePermissionMode,
  CodeProjectResponse,
  CodeProjectsResponse,
  CodePullRequestAction,
  CodePullRequestBranchesResponse,
  CodePullRequestCompareResponse,
  CodePullRequestConflictsResponse,
  CodePullRequestConversationResponse,
  CodePullRequestDetailResponse,
  CodePullRequestFilesResponse,
  CodePullRequestOptionsResponse,
  CodePullRequestReadingOrderResponse,
  CodePullRequestsResponse,
  CodePullRequestThreadsResponse,
  CodeSavedRepliesResponse,
  CodeSessionChangesResponse,
  CodeSessionDiffResponse,
  CodeSessionFolderResponse,
  CodeSessionPullRequestsResponse,
  CodeSessionTurnFilesResponse,
  CodeSuggestionsResponse,
  CodeTerminal,
  CodeTerminalsResponse,
  CodeWorktreeStatusResponse,
  CodeWorktreesResponse,
  CodingAgentId,
  CodingAgentUsageResponse,
  CreateCodeIssueParams,
  CreateCodeIssueResponse,
  CreateCodePullRequestParams,
  CreateCodePullRequestResponse,
  CreateCodeSessionResponse,
  GithubAccountResponse,
  GithubRepositoriesResponse,
  ListCodeIssuesParams,
  ListCodePullRequestsParams,
  ListCodeSuggestionsParams,
  ListSessionsResponse,
  RemoveCodeWorktreeResponse,
  ThinkingEffort,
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

  /** `light` leaves the slow columns empty: checks, review and changes. */
  async listCodePullRequests(
    params: ListCodePullRequestsParams & { light?: 1 },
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

  async listCodePullRequestBranches(
    path: string,
    search: string,
    signal?: AbortSignal
  ): Promise<CodePullRequestBranchesResponse> {
    const query = new URLSearchParams({ path, search });

    return this.request<CodePullRequestBranchesResponse>(
      `/v1/code/github/pull-request-branches?${query}`,
      { signal }
    );
  }

  async compareCodePullRequest(
    path: string,
    base: string,
    head: string,
    signal?: AbortSignal
  ): Promise<CodePullRequestCompareResponse> {
    const query = new URLSearchParams({ base, head, path });

    return this.request<CodePullRequestCompareResponse>(
      `/v1/code/github/pull-request-compare?${query}`,
      { signal }
    );
  }

  async getCodePullRequestConflicts(
    path: string,
    base: string,
    head: string,
    signal?: AbortSignal
  ): Promise<CodePullRequestConflictsResponse> {
    const query = new URLSearchParams({ base, head, path });

    return this.request<CodePullRequestConflictsResponse>(
      `/v1/code/github/pull-request-conflicts?${query}`,
      { signal }
    );
  }

  async createCodePullRequest(
    pullRequest: CreateCodePullRequestParams
  ): Promise<CreateCodePullRequestResponse> {
    return this.request<CreateCodePullRequestResponse>(
      "/v1/code/github/pull-requests",
      { body: JSON.stringify(pullRequest), method: "POST" }
    );
  }

  /** `light` leaves checks, reviews, linked issues, merge state and `can` empty. */
  async getCodePullRequest(
    path: string,
    number: number,
    signal?: AbortSignal,
    { light = false } = {}
  ): Promise<CodePullRequestDetailResponse> {
    const query = new URLSearchParams({ path });

    if (light) {
      query.set("light", "1");
    }

    return this.request<CodePullRequestDetailResponse>(
      `/v1/code/github/pull-requests/${number}?${query}`,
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

  async createCodePullRequestReadingOrder(
    path: string,
    number: number
  ): Promise<CodePullRequestReadingOrderResponse> {
    return this.request<CodePullRequestReadingOrderResponse>(
      `/v1/code/github/pull-requests/${number}/reading-order?${new URLSearchParams({ path })}`,
      { method: "POST" }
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

  async listCodeSuggestions(
    params: ListCodeSuggestionsParams,
    signal?: AbortSignal
  ): Promise<CodeSuggestionsResponse> {
    return this.request<CodeSuggestionsResponse>(
      `/v1/code/github/suggestions?${new URLSearchParams({ ...params })}`,
      { signal }
    );
  }

  async listCodeEmojis(signal?: AbortSignal): Promise<CodeEmojisResponse> {
    return this.request<CodeEmojisResponse>("/v1/code/github/emojis", {
      signal,
    });
  }

  async listCodeSavedReplies(
    signal?: AbortSignal
  ): Promise<CodeSavedRepliesResponse> {
    return this.request<CodeSavedRepliesResponse>(
      "/v1/code/github/saved-replies",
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

  /** `light` leaves labels, comments and linked pull requests empty. */
  async listCodeIssues(
    params: ListCodeIssuesParams & { light?: 1 },
    signal?: AbortSignal
  ): Promise<CodeIssuesResponse> {
    const query = new URLSearchParams();

    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) {
        query.set(key, String(value));
      }
    }

    return this.request<CodeIssuesResponse>(`/v1/code/github/issues?${query}`, {
      signal,
    });
  }

  async getCodeIssue(
    path: string,
    number: number,
    signal?: AbortSignal
  ): Promise<CodeIssueDetailResponse> {
    return this.request<CodeIssueDetailResponse>(
      `/v1/code/github/issues/${number}?${new URLSearchParams({ path })}`,
      { signal }
    );
  }

  async listCodeIssueTimeline(
    path: string,
    number: number,
    after: string | null,
    signal?: AbortSignal
  ): Promise<CodeIssueTimelineResponse> {
    const query = new URLSearchParams({ path });

    if (after) {
      query.set("after", after);
    }

    return this.request<CodeIssueTimelineResponse>(
      `/v1/code/github/issues/${number}/timeline?${query}`,
      { signal }
    );
  }

  async actOnCodeIssue(
    target: { number: number; path: string; repository: string },
    action: CodeIssueAction
  ): Promise<void> {
    const { number, ...project } = target;

    return this.request<void>(`/v1/code/github/issues/${number}/actions`, {
      body: JSON.stringify({ ...project, ...action }),
      method: "POST",
    });
  }

  async createCodeIssue(
    issue: CreateCodeIssueParams
  ): Promise<CreateCodeIssueResponse> {
    return this.request<CreateCodeIssueResponse>("/v1/code/github/issues", {
      body: JSON.stringify(issue),
      method: "POST",
    });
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

  async initCodeProjectGit(path: string): Promise<CodeProjectResponse> {
    return this.request<CodeProjectResponse>("/v1/code/projects/git", {
      body: JSON.stringify({ path }),
      method: "POST",
    });
  }

  /** Makes and adds today's `~/code/scratch-YYYY-MM-DD` folder. */
  async startScratchCodeProject(): Promise<CodeProjectResponse> {
    return this.request<CodeProjectResponse>("/v1/code/projects/scratch", {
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
    model?: string,
    /** Runs the chat on a coding agent with this model. Not with `model`. */
    codingAgent?: { agent: CodingAgentId; effort?: string; modelId: string },
    /** Overrides the install thinking effort. Not with `codingAgent`. */
    thinkingEffort?: ThinkingEffort,
    planMode?: boolean,
    /** Not with `codingAgent`. */
    permissionMode?: CodePermissionMode,
    /** True works in a new Git worktree of the project. */
    worktree?: boolean | { name: string }
  ): Promise<CreateCodeSessionResponse> {
    return this.request<CreateCodeSessionResponse>("/v1/code/sessions", {
      body: JSON.stringify({
        codingAgent,
        model,
        permissionMode,
        planMode,
        projectPath,
        thinkingEffort,
        worktree,
      }),
      method: "POST",
    });
  }

  /** The slash commands of a coding agent before a chat starts. Starts the agent once. */
  async readCodeAgentCommands(
    agent: CodingAgentId,
    /** Null for a session from scratch, which has no folder yet. */
    projectPath: string | null
  ): Promise<AcpSessionCommandsResponse> {
    const params = new URLSearchParams({ agent });

    if (projectPath) {
      params.set("projectPath", projectPath);
    }

    return this.request<AcpSessionCommandsResponse>(
      `/v1/code/agent-commands?${params}`
    );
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

  async getCodeSessionPullRequests(
    projectPath: string
  ): Promise<CodeSessionPullRequestsResponse> {
    return this.request<CodeSessionPullRequestsResponse>(
      `/v1/code/session-pull-requests?${new URLSearchParams({ projectPath })}`
    );
  }

  async listCodeBranches(
    target: CodeFolderTarget,
    query = "",
    signal?: AbortSignal
  ): Promise<CodeBranchesResponse> {
    const params = new URLSearchParams({ ...target, q: query });

    return this.request<CodeBranchesResponse>(`/v1/code/branches?${params}`, {
      signal,
    });
  }

  async getCodeBranchCommits(
    target: CodeFolderTarget,
    name: string
  ): Promise<CodeBranchCommitsResponse> {
    const params = new URLSearchParams({ ...target, name });

    return this.request<CodeBranchCommitsResponse>(
      `/v1/code/branches/commits?${params}`
    );
  }

  async createCodeBranch(
    target: CodeFolderTarget,
    name: string,
    base?: string
  ): Promise<void> {
    return this.request<void>("/v1/code/branches", {
      body: JSON.stringify({ ...target, base, name }),
      method: "POST",
    });
  }

  async switchCodeBranch(
    target: CodeFolderTarget,
    name: string
  ): Promise<void> {
    return this.request<void>("/v1/code/branches/switch", {
      body: JSON.stringify({ ...target, name }),
      method: "POST",
    });
  }

  async deleteCodeBranch(
    target: CodeFolderTarget,
    name: string,
    head: string
  ): Promise<void> {
    const params = new URLSearchParams({ ...target, head, name });

    return this.request<void>(`/v1/code/branches?${params}`, {
      method: "DELETE",
    });
  }

  async listCodeWorktrees(
    projectPath: string,
    signal?: AbortSignal
  ): Promise<CodeWorktreesResponse> {
    return this.request<CodeWorktreesResponse>(
      `/v1/code/worktrees?${new URLSearchParams({ projectPath })}`,
      { signal }
    );
  }

  async getCodeWorktreeStatus(
    projectPath: string,
    name: string,
    signal?: AbortSignal
  ): Promise<CodeWorktreeStatusResponse> {
    return this.request<CodeWorktreeStatusResponse>(
      `/v1/code/worktrees/status?${new URLSearchParams({ name, projectPath })}`,
      { signal }
    );
  }

  async createCodeWorktree(
    projectPath: string,
    name: string,
    base: string
  ): Promise<void> {
    return this.request<void>("/v1/code/worktrees", {
      body: JSON.stringify({ base, name, projectPath }),
      method: "POST",
    });
  }

  async removeCodeWorktree(
    projectPath: string,
    name: string,
    snapshot: string
  ): Promise<RemoveCodeWorktreeResponse> {
    return this.request<RemoveCodeWorktreeResponse>(
      `/v1/code/worktrees?${new URLSearchParams({ name, projectPath, snapshot })}`,
      { method: "DELETE" }
    );
  }

  async getCodeSessionFolder(
    sessionId: string
  ): Promise<CodeSessionFolderResponse> {
    return this.request<CodeSessionFolderResponse>(
      `/v1/code/sessions/${encodeURIComponent(sessionId)}/folder`
    );
  }

  async getCodeSessionChanges(
    sessionId: string
  ): Promise<CodeSessionChangesResponse> {
    return this.request<CodeSessionChangesResponse>(
      `/v1/code/sessions/${encodeURIComponent(sessionId)}/changes`
    );
  }

  async getCodeSessionTurnFiles(
    sessionId: string
  ): Promise<CodeSessionTurnFilesResponse> {
    return this.request<CodeSessionTurnFilesResponse>(
      `/v1/code/sessions/${encodeURIComponent(sessionId)}/changes/turn`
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

  async authorizeCodeSimulator(sessionId: string, challenge: string) {
    return this.request<{ ok: boolean }>(
      `/v1/code/sessions/${encodeURIComponent(sessionId)}/simulator-grant`,
      { body: JSON.stringify({ challenge }), method: "POST" }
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
