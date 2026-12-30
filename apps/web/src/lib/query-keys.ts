import type {
  CodeFolderTarget,
  ListCodeIssuesParams,
  ListCodePullRequestsParams,
  ListCodeSuggestionsParams,
} from "@nakama/core/contract";

export const queryKeys = {
  acpAgentPresets: ["acpAgentPresets"] as const,
  acpCommands: (sessionId: string) => ["acpCommands", sessionId] as const,
  acpSettings: {
    all: ["acpSettings"] as const,
    profile: (profileId: string, agentKey: string) =>
      ["acpSettings", "profile", profileId, agentKey] as const,
    session: (sessionId: string, agentKey: string) =>
      ["acpSettings", "session", sessionId, agentKey] as const,
  },
  agentBrowser: {
    settings: ["agentBrowser", "settings"] as const,
  },
  agentGroups: {
    all: ["agentGroups"] as const,
    detail: (groupId: string) => ["agentGroups", groupId] as const,
    files: (groupId: string, folder: string) =>
      ["agentGroups", groupId, "files", folder] as const,
    memory: (groupId: string) => ["agentGroups", groupId, "memory"] as const,
    session: (groupId: string, sessionId: string) =>
      ["agentGroups", groupId, "sessions", sessionId] as const,
    sessions: (groupId: string) =>
      ["agentGroups", groupId, "sessions"] as const,
    thread: (groupId: string, sessionId: string, messageId: number) =>
      [
        "agentGroups",
        groupId,
        "sessions",
        sessionId,
        "threads",
        messageId,
      ] as const,
  },
  artifacts: {
    profile: (profileId: string) => ["artifacts", profileId] as const,
    shareStatus: (profileId: string, path: string) =>
      ["artifacts", profileId, "share", path] as const,
  },
  automations: {
    all: ["automations"] as const,
    // Not under `runs`, so refreshing the list does not refetch a transcript.
    run: (automationId: string, runId: string) =>
      ["automations", automationId, "run", runId] as const,
    runs: (automationId: string) =>
      ["automations", automationId, "runs"] as const,
  },
  backupStatus: ["data", "backupStatus"] as const,
  browserSessions: ["browserSessions"] as const,
  cerebrasModels: ["cerebrasModels"] as const,
  codeIssue: (path: string, number: number) =>
    ["codeIssue", path, number] as const,
  codeIssues: (params: ListCodeIssuesParams) => ["codeIssues", params] as const,
  codeIssueTimeline: (path: string, number: number) =>
    ["codeIssueTimeline", path, number] as const,
  codeIssueTimelineReload: (path: string, number: number) =>
    ["codeIssueTimelineReload", path, number] as const,
  codeAgentCommands: (agent: string, projectPath: string | null) =>
    ["codeAgentCommands", agent, projectPath] as const,
  codeProjects: ["codeProjects"] as const,
  codePullRequest: (path: string, number: number) =>
    ["codePullRequest", path, number] as const,
  codePullRequestBranches: (path: string, search: string) =>
    ["codePullRequestBranches", path, search] as const,
  codePullRequestCompare: (
    path: string,
    base: string,
    head: string,
    repository: string | null,
    headRepository: string | null
  ) =>
    [
      "codePullRequestCompare",
      path,
      base,
      head,
      repository,
      headRepository,
    ] as const,
  codePullRequestConflicts: (
    path: string,
    base: string,
    head: string,
    repository: string | null,
    headRepository: string | null,
    version: string
  ) =>
    [
      "codePullRequestConflicts",
      path,
      base,
      head,
      repository,
      headRepository,
      version,
    ] as const,
  codePullRequestConversation: (path: string, number: number) =>
    ["codePullRequestConversation", path, number] as const,
  codePullRequestCreate: (path: string) =>
    ["codePullRequestCreate", path] as const,
  codePullRequestFiles: (path: string, number: number, headSha: string) =>
    ["codePullRequestFiles", path, number, headSha] as const,
  codePullRequestReadingOrder: (
    path: string,
    number: number,
    headSha: string
  ) => ["codePullRequestReadingOrder", path, number, headSha] as const,
  codePullRequestReload: (path: string, number: number) =>
    ["codePullRequestReload", path, number] as const,
  codePullRequestThreads: (path: string, number: number) =>
    ["codePullRequestThreads", path, number] as const,
  codePullRequestOptions: (path: string) =>
    ["codePullRequestOptions", path] as const,
  codePullRequests: (params: ListCodePullRequestsParams) =>
    ["codePullRequests", params] as const,
  codeEmojis: ["codeEmojis"] as const,
  codeSavedReplies: ["codeSavedReplies"] as const,
  /** The session id stays last: `forgetChat` finds an entry by it. */
  chatMessages: (
    userId: string | undefined,
    orgId: string | undefined,
    sessionId: string
  ) => ["chatMessages", userId, orgId, sessionId] as const,
  codeBranchCommits: (target: CodeFolderTarget, name: string, head: string) =>
    ["codeBranchCommits", target, name, head] as const,
  codeBranches: (target: CodeFolderTarget, query: string) =>
    ["codeBranches", target, query] as const,
  codeWorktrees: (projectPath: string) =>
    ["codeWorktrees", projectPath] as const,
  codeWorktreeStatus: (projectPath: string, name: string) =>
    ["codeWorktreeStatus", projectPath, name] as const,
  codeSessionFolder: (sessionId: string) =>
    ["codeSessionFolder", sessionId] as const,
  codeSessionChanges: (sessionId: string) =>
    ["codeSessionChanges", sessionId] as const,
  codeSessionDiff: (sessionId: string, path: string) =>
    ["codeSessionDiff", sessionId, path] as const,
  codeSessionPullRequests: (projectPath: string, urls: string[]) =>
    ["codeSessionPullRequests", projectPath, urls] as const,
  codeSessionTurnFiles: (sessionId: string) =>
    ["codeSessionTurnFiles", sessionId] as const,
  // Under codeSessions, so a rename or delete refreshes the search too.
  codeSessionSearch: (projectPath: string, query: string) =>
    ["codeSessions", projectPath, query] as const,
  codeSessions: (projectPath: string) => ["codeSessions", projectPath] as const,
  codeSuggestions: (params: ListCodeSuggestionsParams) =>
    ["codeSuggestions", params] as const,
  codeTerminals: (sessionId: string) => ["codeTerminals", sessionId] as const,
  sessionJobs: (sessionId: string) => ["sessionJobs", sessionId] as const,
  composio: {
    profileToolkits: (profileId: string) =>
      ["composio", "profiles", profileId] as const,
    settings: ["composio", "settings"] as const,
    toolkits: ["composio", "toolkits"] as const,
  },
  computers: ["computers"] as const,
  discord: {
    settings: ["discord", "settings"] as const,
  },
  email: {
    settings: ["email", "settings"] as const,
  },
  errorTracking: {
    settings: ["error-tracking", "settings"] as const,
  },
  codingAgentUsage: ["codingAgentUsage"] as const,
  githubAccount: ["githubAccount"] as const,
  health: ["health"] as const,
  imageGenerationSettings: ["imageGeneration", "settings"] as const,
  videoGenerationSettings: ["videoGeneration", "settings"] as const,
  knowledgeBase: {
    organization: (orgId: string) =>
      ["knowledgeBase", "organization", orgId] as const,
    profile: (profileId: string) => ["knowledgeBase", profileId] as const,
    published: (orgId: string, publicationId: string) =>
      ["knowledgeBase", "published", orgId, publicationId] as const,
  },
  mcp: {
    all: ["mcp", "servers"] as const,
    detail: (serverId: string) => ["mcp", "servers", serverId] as const,
    registry: (query: string) => ["mcp", "registry", query] as const,
  },
  models: ["models"] as const,
  nakamaCloud: ["nakamaCloud"] as const,
  auditEventCategories: (orgId: string) =>
    ["auditEventCategories", orgId] as const,
  auditEvents: (orgId: string, filters: string) =>
    ["auditEvents", orgId, filters] as const,
  auditEventsPrunable: (days: number) => ["auditEventsPrunable", days] as const,
  auditEventsVerify: ["auditEventsVerify"] as const,
  nakamaUpgrade: ["system", "upgrade"] as const,
  nakamaVersion: ["system", "version"] as const,
  notificationDestinations: (orgId: string) =>
    ["notificationDestinations", orgId] as const,
  openRouterModels: ["openRouterModels"] as const,
  organizationOverview: (parentOrgId: string, activeOrgId: string) =>
    ["organizationOverview", parentOrgId, activeOrgId] as const,
  organizationPublicationCatalog: (orgId: string, kind: string) =>
    ["organizationPublicationCatalog", orgId, kind] as const,
  // Under orgMembers, so a new invite refreshes this list too.
  orgInvites: (orgId: string) => ["orgMembers", orgId, "invites"] as const,
  orgJoinRequests: (orgId: string) =>
    ["orgMembers", orgId, "joinRequests"] as const,
  marketplace: {
    all: ["marketplace"] as const,
    info: ["marketplace", "info"] as const,
    listing: (slug: string) => ["marketplace", "listing", slug] as const,
    listings: (kind: string, query: string) =>
      ["marketplace", "listings", kind, query] as const,
    preview: (orgId: string, slug: string) =>
      ["marketplace", "preview", orgId, slug] as const,
  },
  orgMembers: (orgId: string) => ["orgMembers", orgId] as const,
  orgMemory: (orgId: string) => ["orgMemory", orgId] as const,
  orgMemoryHistory: (orgId: string) => ["orgMemoryHistory", orgId] as const,
  orgMemoryHistoryRevision: (orgId: string, revisionId: string) =>
    ["orgMemoryHistoryRevision", orgId, revisionId] as const,
  orgMemoryProposals: (orgId: string, status?: string) =>
    ["orgMemoryProposals", orgId, status ?? "all"] as const,
  orgParentMembers: (orgId: string) => ["orgParentMembers", orgId] as const,
  plugins: {
    all: (orgId: string) => ["plugins", orgId] as const,
    detail: (orgId: string, pluginId: string) =>
      ["plugins", orgId, pluginId] as const,
    releases: ["plugins", "releases"] as const,
    // Under releases so approving a release refreshes the check too.
    updates: ["plugins", "releases", "updates"] as const,
    // Under releases so removing a release refreshes who still uses it.
    usage: (pluginId: string) =>
      ["plugins", "releases", "usage", pluginId] as const,
  },
  profiles: {
    all: ["profiles"] as const,
    detail: (profileId: string) => ["profiles", profileId] as const,
    history: (profileId: string) => ["profiles", profileId, "history"] as const,
    regressionCases: (profileId: string) =>
      ["profiles", profileId, "regressionCases"] as const,
  },
  providerCheck: (providerId: string) =>
    ["providers", providerId, "check"] as const,
  providerModelDiscovery: (providerId: string) =>
    ["providers", providerId, "modelDiscovery"] as const,
  providers: ["providers"] as const,
  // Under "providers", so a provider change refreshes it too.
  codingAgentProviders: ["providers", "codingAgents"] as const,
  createCodingAgentProvider: ["createCodingAgentProvider"] as const,
  // Not under "providers": a refetch starts the agent on the server.
  codingAgentWarm: ["codingAgentWarm"] as const,
  codingAgentModels: (agent: string | null, efforts: boolean) =>
    ["codingAgentModels", agent, efforts] as const,
  railPins: ["railPins"] as const,
  railUsage: ["railUsage"] as const,
  remoteModelDiscovery: (options: {
    providerId?: string;
    baseUrl?: string;
    provider?: string;
    hostMode?: string;
    apiKey?: string;
  }) => ["remoteModelDiscovery", options] as const,
  // Outside "sessions", so invalidating the list does not also re-run its poll.
  sessionListHead: (profileId: string, search?: string) =>
    search
      ? (["sessionListHead", profileId, search] as const)
      : (["sessionListHead", profileId] as const),
  sessionSearch: (profileId: string, search: string) =>
    ["sessions", profileId, "search", search] as const,
  sessionSummary: (profileId: string, sessionId: string) =>
    ["sessions", profileId, sessionId] as const,
  sessions: (profileId: string) => ["sessions", profileId] as const,
  skillProposals: (orgId: string, status?: string, profileId?: string) =>
    ["skillProposals", orgId, status ?? "all", profileId ?? "all"] as const,
  skillSuggestions: (
    orgId: string,
    options: { status?: string; sessionId?: string; profileId?: string } = {}
  ) =>
    [
      "skillSuggestions",
      orgId,
      options.status ?? "all",
      options.sessionId ?? "all",
      options.profileId ?? "all",
    ] as const,
  skills: {
    all: ["skills"] as const,
    detail: (skillId: string) => ["skills", skillId] as const,
    // Outside "skills" so invalidating installed skills does not refetch skills.sh.
    marketplace: (query: string) => ["skills-marketplace", query] as const,
    marketplacePreview: (command: string) =>
      ["skills-marketplace", "preview", command] as const,
    published: (orgId: string, publicationId: string) =>
      ["skills", "published", orgId, publicationId] as const,
  },
  slack: {
    settings: ["slack", "settings"] as const,
  },
  soul: {
    profile: (profileId: string) => ["soul", "profile", profileId] as const,
  },
  systemStatus: ["systemStatus"] as const,
  teams: {
    settings: ["teams", "settings"] as const,
  },
  telegram: {
    requests: ["telegram", "requests"] as const,
    settings: ["telegram", "settings"] as const,
  },
  thinkingSettings: ["thinking", "settings"] as const,
  timezones: {
    catalog: ["timezones", "catalog"] as const,
    settings: ["timezones", "settings"] as const,
  },
  tools: {
    all: ["tools"] as const,
    detail: (toolId: string) => ["tools", toolId] as const,
    published: (orgId: string, publicationId: string) =>
      ["tools", "published", orgId, publicationId] as const,
    source: (toolId: string) => ["tools", toolId, "source"] as const,
  },
  transcriptionSettings: ["transcription", "settings"] as const,
  userContext: ["userContext"] as const,
  visionSettings: ["vision", "settings"] as const,
  webPublicUrl: ["system", "webPublicUrl"] as const,
  webSearchSettings: ["webSearch", "settings"] as const,
  whatsapp: {
    conversations: ["whatsapp", "conversations"] as const,
    settings: ["whatsapp", "settings"] as const,
  },
  workerLogs: ["workerLogs"] as const,
  workflows: {
    all: ["workflows"] as const,
    database: {
      all: ["workflows", "database"] as const,
      table: (table: string | null) =>
        ["workflows", "database", table ?? ""] as const,
    },
    detail: (workflowId: string) => ["workflows", workflowId] as const,
    runs: (workflowId: string) => ["workflows", workflowId, "runs"] as const,
  },
} as const;
