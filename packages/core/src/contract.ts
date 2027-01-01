import type { LoadAttachmentBytes } from "./attachments/content";
import { cutIndex } from "./channels/message-format";
import type { DiscoverModelsProvider } from "./discovery-providers";
import type {
  OrgPluginLifecycleState,
  PluginActionAccess,
  PluginActionEffect,
  PluginManifest,
} from "./plugins";
import type { SkillScriptIssue } from "./skills/script-tools";

export type JsonValue =
  | boolean
  | null
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export type AutomationTrigger =
  | { type: "manual" }
  | { type: "schedule"; cron: string; timezone?: string }
  | { type: "runAt"; at: string; timezone?: string }
  | { type: "webhook" };

export interface AutomationStep {
  id: string;
  input: Record<string, JsonValue>;
  tool: string;
}

export type AutomationDeliveryChannel =
  | "telegram"
  | "whatsapp"
  | "email"
  | "discord";

export type AutomationDeliveryNotifyOn = "success" | "failure" | "both";

export interface AutomationDelivery {
  channel: AutomationDeliveryChannel;
  /** Optional Discord channel snowflake; defaults to DMs for all paired users. */
  channelId?: string;
  /** Optional Telegram chat override; defaults to all paired users. */
  chatId?: number;
  notifyOn?: AutomationDeliveryNotifyOn;
  /** Required when channel is email. */
  to?: string;
}

/**
 * What an automation run may use from its agent. Each list holds ids from the
 * agent's own set; anything not listed, including what the agent gets later,
 * is left out.
 */
export interface AutomationToolLimit {
  /** Composio toolkit slugs, for example `gmail`. */
  composioToolkits: string[];
  mcpServerIds: string[];
  toolIds: string[];
}

export interface AutomationDefinition {
  delivery?: AutomationDelivery;
  description: string;
  id: string;
  name: string;
  prompt: string;
  steps: AutomationStep[];
  /** No limit: the run gets every tool its agent has. */
  toolLimit?: AutomationToolLimit;
  trigger: AutomationTrigger;
  version: number;
}

export interface StoredAutomation extends AutomationDefinition {
  createdAt: string;
  enabled: boolean;
  lastRunAt?: string | null;
  /** Set a moment after the last run ends, once its delivery is tried. */
  lastRunDeliveryStatus?: AutomationDeliveryStatus | null;
  lastRunStatus?: AutomationRunStatus | null;
  nextRunAt?: string | null;
  orgId?: string | null;
  profileId: string;
  /** The last person who saved it; runs use their Composio sign-ins. */
  runAsUserId?: string | null;
  updatedAt: string;
  /** Computed, not saved: set when the install has a public URL. */
  webhookUrl?: string;
}

export type AutomationRunStatus = "running" | "completed" | "failed";

export type AutomationDeliveryStatus =
  | "sent"
  | "failed"
  | "skipped"
  | "retrying";

export interface AutomationRunRecord {
  automationId: string;
  completedAt: string | null;
  /** Sends tried so far; 0 for a run from before retries. */
  deliveryAttempts?: number;
  deliveryError?: string | null;
  deliveryStatus?: AutomationDeliveryStatus | null;
  error: string | null;
  id: string;
  output: string | null;
  /** Chat transcript, updated live and retained when the run completes. */
  progress?: ChatMessage[];
  /** Present when the API resolves read state for the current user. */
  read?: boolean;
  /** Set when a signed webhook started the run. */
  source?: "webhook";
  startedAt: string;
  status: AutomationRunStatus;
}

export interface AutomationUnreadSummary {
  byAutomationId: Record<string, number>;
  totalUnread: number;
}

export type RegressionCaseSourceType = "session" | "automation_run";

/** Where a saved case came from, with the path that opens it. */
export interface RegressionCaseSource {
  /** Set only for `automation_run` sources. */
  automationId: string | null;
  id: string;
  /**
   * Web path to the source run. Automation runs open on the automations page,
   * which has no per-run route yet.
   */
  path: string;
  type: RegressionCaseSourceType;
}

/** A finished run saved with the result a member expected from it. */
export interface RegressionCase {
  createdAt: string;
  createdByUserId: string | null;
  expectedResult: string;
  id: string;
  input: string;
  /** The newest rerun; null until the case is rerun. */
  latestRun: RegressionCaseRun | null;
  profileId: string;
  source: RegressionCaseSource;
}

/** The cap on a case's `expectedResult`, in UTF-16 code units. */
export const MAX_REGRESSION_EXPECTED_RESULT_LENGTH = 20_000;

export type CreateRegressionCaseRequest =
  | {
      expectedResult: string;
      /** The reply's index in the session history; its input is the user message before it. */
      messageIndex: number;
      sourceId: string;
      sourceType: "session";
    }
  | {
      automationId: string;
      expectedResult: string;
      sourceId: string;
      sourceType: "automation_run";
    };

export interface RegressionCaseResponse {
  case: RegressionCase;
}

export type RegressionCaseRunStatus = "completed" | "failed";

export type RegressionCaseVerdict = "pass" | "fail";

/** One rerun of a case against its profile's current config. */
export interface RegressionCaseRun {
  caseId: string;
  createdAt: string;
  createdByUserId: string | null;
  /** Set when the run failed; `output` is then null. */
  error: string | null;
  id: string;
  output: string | null;
  status: RegressionCaseRunStatus;
  /** A member's mark. Nothing grades a run automatically. */
  verdict: RegressionCaseVerdict | null;
  verdictAt: string | null;
  verdictByUserId: string | null;
}

export interface RegressionCaseRunResponse {
  run: RegressionCaseRun;
}

export interface ListRegressionCasesResponse {
  cases: RegressionCase[];
  /** Pass as `offset` for the next page; null when the page is the last one. */
  nextOffset: number | null;
}

export const AGENT_CHANNELS = [
  "web",
  "cli",
  "code",
  "telegram",
  "whatsapp",
  "discord",
  "slack",
  "teams",
  "automation",
  "task",
  "subagent",
] as const;

export type AgentChannel = (typeof AGENT_CHANNELS)[number];

/**
 * Narrow a stored channel string to `AgentChannel`. Session rows keep the
 * column as `string`, so this is the one place that decides what an unknown
 * value means: `null`, never a silent pass.
 */
export function parseAgentChannel(value: string): AgentChannel | null {
  return AGENT_CHANNELS.find((channel) => channel === value) ?? null;
}

export const NAKAMA_API_VERSION = 1;

export interface HealthResponse {
  apiVersion: typeof NAKAMA_API_VERSION;
  /**
   * Whether Nakama can reach the Composio API with the saved key.
   * Probed only on `GET /v1/system/status` (`server.composioAvailable`).
   * `GET /health` always returns `false` so liveness stays local and fast.
   */
  composioAvailable: boolean;
  /** A Composio project API key is saved on this server. */
  composioConfigured: boolean;
  /** `NAKAMA_OIDC_ISSUER_URL` is set: the web app shows the SSO button. */
  oidcConfigured: boolean;
  /** Provider label for the SSO button. Null when OIDC is off. */
  oidcProviderName: string | null;
  ok: true;
  /** `NAKAMA_ENABLE_ONBOARDING` is on: a new user gets the goal prompt. */
  onboardingEnabled: boolean;
  /** Email+password sign-in is accepted. False when the install is SSO-only. */
  passwordLoginEnabled: boolean;
  providerConfigured: boolean;
  /** `NAKAMA_DISABLE_UPDATE_CHECK` is not set: platform admins see newer releases. */
  updateCheckEnabled: boolean;
  userConfigured: boolean;
  /** App version (`NAKAMA_VERSION` or package.json). Not `apiVersion`. */
  version: string;
}

export interface AutomationSchedule {
  /** Recurring cron trigger — mutually exclusive with runAt. */
  cron?: string;
  id: string;
  orgId: string;
  profileId: string;
  /** One-shot ISO-8601 datetime — mutually exclusive with cron. */
  runAt?: string;
  timezone: string | null;
}

export interface AutomationWorkerStatus {
  activeRuns: number;
  ok: boolean;
  process?: WorkerProcessInfo;
  providerConfigured: boolean;
  running: boolean;
  scheduledJobs: number;
}

export interface WorkerProcessInfo {
  cpuPercent: number | null;
  error?: string;
  managed: boolean;
  memoryMb: number | null;
  status: "online" | "stopped" | "errored" | null;
  uptimeSeconds: number | null;
}

export interface TelegramWorkerStatus {
  configured: boolean;
  ok: boolean;
  paired: boolean;
  process?: WorkerProcessInfo;
  running: boolean;
}

export interface DiscordWorkerStatus {
  configured: boolean;
  connected: boolean;
  ok: boolean;
  paired: boolean;
  process?: WorkerProcessInfo;
  running: boolean;
}

export interface SlackWorkerStatus {
  configured: boolean;
  connected: boolean;
  ok: boolean;
  paired: boolean;
  process?: WorkerProcessInfo;
  running: boolean;
}

export interface TeamsWorkerStatus {
  configured: boolean;
  connected: boolean;
  ok: boolean;
  paired: boolean;
  process?: WorkerProcessInfo;
  running: boolean;
}

export interface WhatsAppWorkerStatus {
  configured: boolean;
  connected: boolean;
  /** Set while WhatsApp refuses the worker's connections. */
  connectionRefused?: boolean;
  /** Set when WhatsApp linked an account this agent may not use. */
  linkError?: string;
  /** The agent that holds that account, when the viewer may see its org. */
  linkOwner?: { agentName: string; orgName: string };
  ok: boolean;
  paired: boolean;
  process?: WorkerProcessInfo;
  qrCode: string | null;
  running: boolean;
}

export interface PluginWorkerStatus {
  label: string;
  name: string;
  pluginId: string;
  process: WorkerProcessInfo;
}

export interface WorkerLogsResponse {
  stderr: string;
  stdout: string;
}

export interface LlmUsageStats {
  estimatedCostUsd: number;
  inputTokens: number;
  outputTokens: number;
  requestCount: number;
  totalTokens: number;
  trackedSince: string;
}

export interface LlmUsageModelStats extends LlmUsageStats {
  modelId: string;
}

/** One agent's or one user's share of the org ledger. A null `id` is the unattributed group. */
export interface LlmUsageGroupStats extends LlmUsageStats {
  id: string | null;
  name: string | null;
}

/** One provider's share of one day. A null provider means the call had no provider context. */
export interface LlmUsageDayProviderStats {
  estimatedCostUsd: number;
  provider: string | null;
  totalTokens: number;
}

/** One UTC day of the org ledger. Days without calls are present with zeros. */
export interface LlmUsageDayStats {
  /** `YYYY-MM-DD`, UTC. */
  day: string;
  estimatedCostUsd: number;
  providers: LlmUsageDayProviderStats[];
  requestCount: number;
  totalTokens: number;
}

export interface LlmUsageStatus extends LlmUsageStats {
  /** Org admins and platform admins only. */
  agents?: LlmUsageGroupStats[];
  costEstimated: boolean;
  currentModel: string | null;
  /** The last 30 UTC days, oldest first. */
  daily: LlmUsageDayStats[];
  displayName: string | null;
  models: LlmUsageModelStats[];
  provider: ProviderName | null;
  providerConfigured: boolean;
  /** Org admins and platform admins only. */
  users?: LlmUsageGroupStats[];
}

export interface McpStatus {
  assignedProfileCount: number;
  connectedCount: number;
  serverCount: number;
}

export interface AutomationWorkerSettingsResponse {
  pollIntervalMinutes: number;
}

export interface UpdateAutomationWorkerSettingsRequest {
  pollIntervalMinutes: number;
}

export interface GithubRepository {
  cloneUrl: string;
  description: string | null;
  fullName: string;
  isPrivate: boolean;
  pushedAt: string | null;
}

/** "missing": no `gh` on this computer. "signed-out": `gh` has no login. */
type GithubCliStatus = "missing" | "ready" | "signed-out";

export interface GithubRepositoriesResponse {
  repositories: GithubRepository[];
  status: GithubCliStatus;
}

/** The account `gh` is signed in to. `login` is null unless `status` is "ready". */
export interface GithubAccountResponse {
  login: string | null;
  status: GithubCliStatus;
}

export interface CodePullRequest {
  additions: number;
  author: string;
  branch: string;
  checks: "failing" | "passing" | "pending" | "running" | null;
  deletions: number;
  isDraft: boolean;
  number: number;
  review: "approved" | "awaiting" | "changes-requested";
  title: string;
  updatedAt: string;
  url: string;
}

export interface ListCodePullRequestsParams {
  after?: string;
  before?: string;
  last?: number;
  page: number;
  pageSize: 10 | 25 | 50;
  path: string;
  review?: "any" | "approved" | "awaiting" | "changes-requested";
  search?: string;
  show?: "everyone" | "mine" | "reviewing";
  sort: "newest" | "oldest" | "updated";
  state: "closed" | "merged" | "open";
}

export interface CodePullRequestsResponse {
  counts: { closed: number; merged: number; open: number };
  endCursor: string | null;
  /** Where `gh` is on this computer. Set only when `status` is "signed-out". */
  ghPath?: string;
  page: number;
  pageSize: number;
  pullRequests: CodePullRequest[];
  startCursor: string | null;
  status: GithubCliStatus | "no-access" | "no-remote";
  total: number;
}

export type CodePullRequestStatus =
  | GithubCliStatus
  | "no-access"
  | "no-remote"
  | "not-found";

export interface CodePullRequestComment {
  author: string;
  body: string;
  createdAt: string;
  cut: boolean;
  id: string;
  isPending: boolean;
  url: string;
}

export interface CodePullRequestTimelineItem extends CodePullRequestComment {
  kind: "approved" | "changes-requested" | "comment" | "dismissed" | "reviewed";
}

export interface CodePullRequestThread {
  canReply: boolean;
  canResolve: boolean;
  comments: CodePullRequestComment[];
  hiddenComments: number;
  id: string;
  isOutdated: boolean;
  isResolved: boolean;
  line: number | null;
  path: string;
  side: "left" | "right";
  snippet: string | null;
}

export interface CodePullRequestCheck {
  group: string | null;
  id: string;
  name: string;
  runId: number | null;
  state:
    | "cancelled"
    | "failure"
    | "pending"
    | "running"
    | "skipped"
    | "success";
  url: string | null;
}

export interface CodePullRequestReviewer {
  kind: "team" | "user";
  name: string;
  state:
    | "approved"
    | "changes-requested"
    | "commented"
    | "dismissed"
    | "pending";
}

export type CodePullRequestMergeMethod = "merge" | "rebase" | "squash";

export type CodePullRequestUpdateMethod = Exclude<
  CodePullRequestMergeMethod,
  "squash"
>;

export interface CodePullRequestIssue {
  number: number;
  repository: string;
  state: "closed" | "open";
  stateReason: CodeIssueStateReason;
  title: string;
  url: string;
}

export interface CodePullRequestDetail {
  additions: number;
  assignees: string[];
  author: string;
  base: string;
  body: string;
  can: {
    close: boolean;
    comment: boolean;
    draft: boolean;
    edit: boolean;
    merge: boolean;
    reopen: boolean;
    rerun: boolean;
    review: boolean;
    triage: boolean;
    updateBranch: boolean;
  };
  changedFiles: number;
  checks: CodePullRequestCheck[];
  closedAt: string | null;
  closingIssueCount: number;
  closingIssues: CodePullRequestIssue[];
  createdAt: string;
  deletions: number;
  hasPendingReview: boolean;
  head: string;
  headSha: string;
  hiddenCheckStates: Partial<Record<CodePullRequestCheck["state"], number>>;
  hiddenChecks: number;
  isDraft: boolean;
  labels: { color: string; name: string }[];
  lastEditedAt: string | null;
  mergedAt: string | null;
  mergeMethods: CodePullRequestMergeMethod[];
  mergeStatus:
    | "behind"
    | "blocked"
    | "clean"
    | "conflicts"
    | "unknown"
    | "unstable";
  number: number;
  repository: string;
  reviewers: CodePullRequestReviewer[];
  reviewRequired: boolean;
  state: "closed" | "merged" | "open";
  title: string;
  updatedAt: string;
  url: string;
}

export interface CodePullRequestDetailResponse {
  ghPath?: string;
  pullRequest: CodePullRequestDetail | null;
  status: CodePullRequestStatus;
}

export type CodePullRequestConversationItem =
  | { event: CodePullRequestTimelineItem; kind: "event" }
  | { kind: "thread"; thread: CodePullRequestThread };

export interface CodePullRequestThreadsResponse {
  cursor: string | null;
  status: CodePullRequestStatus;
  threads: CodePullRequestThread[];
  total: number;
}

export interface CodePullRequestConversationResponse {
  cursor: string | null;
  items: CodePullRequestConversationItem[];
  status: CodePullRequestStatus;
}

export interface CodePullRequestFile {
  additions: number;
  cut: boolean;
  deletions: number;
  empty?: boolean;
  patch: string | null;
  path: string;
  previousPath: string | null;
  status: string;
}

export interface CodePullRequestFilesResponse {
  files: CodePullRequestFile[];
  status: CodePullRequestStatus;
}

/** A pull request with more files has no reading order. */
export const CODE_READING_ORDER_MAX_FILES = 60;

export interface CodePullRequestReadingStep {
  explanation: string;
  /** Paths of the changed files to read in this step. */
  files: string[];
  title: string;
}

export interface CodePullRequestReadingOrderResponse {
  status: CodePullRequestStatus | "no-model";
  steps: CodePullRequestReadingStep[];
}

export interface CodeBranch {
  name: string;
  updatedAt: string;
}

export interface CodePullRequestBranchesResponse {
  bases: CodeBranch[];
  canCreate: boolean;
  canTriage: boolean;
  defaultBase: string | null;
  ghPath?: string;
  headRepository: string | null;
  heads: CodeBranch[];
  /** Branches that GitHub has but this reply leaves out. */
  hiddenBases: number;
  hiddenHeads: number;
  repository: string | null;
  status: CodePullRequestStatus;
  template: string;
  viewer: string | null;
}

export interface CodePullRequestConflictsResponse {
  conflicts: boolean;
}

export interface CodePullRequestCompareResponse {
  behindBy: number;
  commitCount: number;
  commits: {
    author: string;
    date: string;
    login: string | null;
    sha: string;
    title: string;
  }[];
  existing: {
    assignees: string[];
    body: string | null;
    labels: string[];
    number: number;
    reviewers: string[];
    title: string;
  } | null;
  files: CodePullRequestFile[];
  filesMissing: boolean;
  ghPath?: string;
  missingBranch?: "base" | "head";
  status: CodePullRequestStatus | "no-common-history";
  url: string | null;
  version: string;
}

export const CODE_PULL_REQUEST_REPOSITORY_CHANGED =
  "code_pull_request_repository_changed";

export const CODE_PULL_REQUEST_ASSIGNEE_LIMIT = 10;

export const CODE_PULL_REQUEST_LABEL_LIMIT = 20;

export const CODE_PULL_REQUEST_REVIEWER_LIMIT = 20;

export interface CreateCodePullRequestParams {
  assignees: string[];
  base: string;
  body: string;
  draft: boolean;
  head: string;
  headRepository: string;
  labels: string[];
  path: string;
  repository: string;
  reviewers: string[];
  title: string;
}

export interface CreateCodePullRequestResponse {
  failed: ("assignees" | "labels" | "reviewers")[];
  number: number;
}

export interface CodePullRequestOptionsResponse {
  hiddenLabels: number;
  hiddenPeople: number;
  labels: { color: string; name: string }[];
  people: string[];
  status: CodePullRequestStatus;
}

export interface ListCodeSuggestionsParams {
  kind: "issues" | "people" | "references";
  path: string;
  search: string;
}

export interface CodeSuggestionsResponse {
  people: { login: string; name: string | null }[];
  references: {
    kind: "issue" | "pull-request";
    number: number;
    state: "closed" | "merged" | "open";
    title: string;
  }[];
  status: Exclude<CodePullRequestStatus, "not-found">;
}

export interface CodeEmojisResponse {
  emojis: { emoji: string; name: string }[];
  status: GithubCliStatus;
}

export interface CodeSavedRepliesResponse {
  replies: { body: string; id: string; title: string }[];
  status: GithubCliStatus | "missing-scope";
}

export type CodePullRequestAction =
  | { action: "close" | "draft" | "ready" | "reopen" }
  | { action: "comment"; body: string }
  | { action: "edit"; body?: string; title?: string }
  | {
      action: "line-comment";
      body: string;
      file: string;
      headSha: string;
      line: number;
      side: "left" | "right";
    }
  | {
      action: "merge";
      commitMessage?: string;
      commitTitle?: string;
      headSha: string;
      method: CodePullRequestMergeMethod;
    }
  | { action: "reply"; body: string; threadId: string }
  | { action: "rerun"; runId: number; scope: "all" | "failed" }
  | { action: "resolve"; on: boolean; threadId: string }
  | {
      action: "review";
      body: string;
      event: "approve" | "comment" | "request-changes";
      headSha: string;
    }
  | {
      action: "toggle";
      field: "assignee" | "label" | "reviewer";
      name: string;
      on: boolean;
    }
  | {
      action: "update-branch";
      headSha: string;
      method: CodePullRequestUpdateMethod;
    };

export type CodeIssueStateReason =
  | "completed"
  | "duplicate"
  | "not-planned"
  | "reopened"
  | null;

export type CodeIssueStatus =
  | GithubCliStatus
  | "is-pull-request"
  | "issues-disabled"
  | "no-access"
  | "no-remote"
  | "not-found";

export interface CodeIssue {
  assignees: string[];
  author: string;
  comments: number;
  labelCount: number;
  labels: { color: string; name: string }[];
  linkedPullRequests: number;
  number: number;
  pullRequests: CodeIssuePullRequestReference[];
  state: "closed" | "open";
  stateReason: CodeIssueStateReason;
  title: string;
  updatedAt: string;
  url: string;
}

/** GitHub refuses "@" in a login, so this never hides a real person. */
export const NO_ASSIGNEE = "@none";

export interface ListCodeIssuesParams {
  after?: string;
  /** A login, or `NO_ASSIGNEE` for issues that nobody has. */
  assignee?: string;
  before?: string;
  label?: string;
  last?: number;
  page: number;
  pageSize: 10 | 25 | 50;
  path: string;
  search?: string;
  show?: "assigned" | "created" | "everyone";
  sort: "comments" | "newest" | "oldest" | "updated";
  state: "closed" | "open";
}

export interface CodeIssuesResponse {
  canTriage: boolean;
  counts: { closed: number; open: number };
  endCursor: string | null;
  ghPath?: string;
  issues: CodeIssue[];
  page: number;
  pageSize: number;
  repository: string | null;
  startCursor: string | null;
  status: Exclude<CodeIssueStatus, "is-pull-request" | "not-found">;
  total: number;
}

export interface CodeIssueComment {
  author: string;
  body: string;
  createdAt: string;
  cut: boolean;
  id: string;
  url: string;
}

export interface CodeIssueReference {
  number: number;
  repository: string;
  title: string;
  url: string;
}

export interface CodeIssuePullRequestReference extends CodeIssueReference {
  state: "closed" | "merged" | "open";
}

export type CodeIssueTimelineItem =
  | { comment: CodeIssueComment; kind: "comment" }
  | {
      actor: string | null;
      createdAt: string;
      id: string;
      kind: "closed";
      stateReason: CodeIssueStateReason;
    }
  | { actor: string | null; createdAt: string; id: string; kind: "reopened" }
  | {
      actor: string | null;
      color: string | null;
      createdAt: string;
      id: string;
      kind: "labeled" | "unlabeled";
      name: string;
    }
  | {
      actor: string | null;
      createdAt: string;
      id: string;
      kind: "assigned" | "unassigned";
      name: string;
    }
  | {
      actor: string | null;
      createdAt: string;
      id: string;
      kind: "renamed";
      title: string;
    }
  | {
      actor: string | null;
      createdAt: string;
      id: string;
      kind: "referenced";
      pullRequest: CodeIssuePullRequestReference | null;
    };

export interface CodeIssueTimelineResponse {
  cursor: string | null;
  items: CodeIssueTimelineItem[];
  status: CodeIssueStatus;
}

export interface CodeIssueDetail {
  assignees: string[];
  author: string;
  body: string;
  can: {
    close: boolean;
    comment: boolean;
    edit: boolean;
    reopen: boolean;
    triage: boolean;
  };
  closedAt: string | null;
  comments: number;
  createdAt: string;
  duplicateOf: CodeIssueReference | null;
  labels: { color: string; name: string }[];
  locked: boolean;
  milestone: string | null;
  number: number;
  pullRequestCount: number;
  pullRequests: CodeIssuePullRequestReference[];
  repository: string;
  state: "closed" | "open";
  stateReason: CodeIssueStateReason;
  subIssues: { completed: number; total: number };
  title: string;
  type: string | null;
  updatedAt: string;
  url: string;
}

export interface CodeIssueDetailResponse {
  ghPath?: string;
  issue: CodeIssueDetail | null;
  repository?: string | null;
  status: CodeIssueStatus;
}

export type CodeIssueAction =
  | { action: "close"; reason: "completed" | "not-planned" }
  | { action: "close"; duplicateOf: number; reason: "duplicate" }
  | { action: "comment"; body: string }
  | { action: "edit"; body?: string; title?: string }
  | { action: "reopen" }
  | {
      action: "toggle";
      field: "assignee" | "label";
      name: string;
      on: boolean;
    };

export interface CreateCodeIssueParams {
  assignees: string[];
  body: string;
  labels: string[];
  path: string;
  repository: string;
  title: string;
}

export interface CreateCodeIssueResponse {
  number: number;
  url: string;
}

/** A folder Code mode works in. `path` is as the user sees it: `~/code/<name>`. */
export interface CodeProject {
  /** The folder on this computer, for the desktop app and the clipboard. */
  absolutePath: string;
  /** The checked-out branch, or null when HEAD is detached or unreadable. */
  branch: string | null;
  /** The folder is in a Git repository, so a session can use a worktree. */
  isGit: boolean;
  name: string;
  path: string;
}

/** A deleted chat whose Git worktree stays, as it holds unsaved work. */
export interface DeleteSessionResponse {
  keptWorktree: string;
}

export interface CodeSessionChangedFile {
  /** Lines added, or null for a binary or untracked file. */
  added: number | null;
  path: string;
  removed: number | null;
  untracked: boolean;
}

/** `failing` is an open pull request whose checks failed. */
export type CodeSessionPullRequestState =
  | "closed"
  | "failing"
  | "merged"
  | "open";

export interface CodeSessionPullRequestsResponse {
  /** By link. A pull request that `gh` cannot read is left out. */
  states: Record<string, CodeSessionPullRequestState>;
}

/** What changed in the project folder during a chat's last turn. */
export interface CodeSessionTurnChanges {
  added: number;
  files: number;
  removed: number;
}

export interface CodeSessionTurnFile {
  /** Null for a binary file, as is `removed`. */
  added: number | null;
  /** Null when the turn's diffs are too large to keep. */
  diff: string | null;
  path: string;
  removed: number | null;
}

export interface CodeSessionTurnFilesResponse {
  /** Null when they are not saved: only the newest chats keep them. */
  files: CodeSessionTurnFile[] | null;
}

export interface CodeSessionChangesResponse {
  added: number;
  branch: string;
  files: CodeSessionChangedFile[];
  removed: number;
  /** Null when the last turn was not measured, such as in a folder without Git. */
  turn: CodeSessionTurnChanges | null;
}

export interface CodeSessionFolderResponse {
  branch: string | null;
  isGit: boolean;
  project: string;
  worktree: string | null;
}

export type CodeFolderTarget =
  | { projectPath: string }
  | { projectPath: string; worktree: string }
  | { sessionId: string };

export interface CodeLocalBranch {
  commitsNotInMain: number | null;
  head: string;
  name: string;
  openIn: string | null;
}

export interface CodeBranchesResponse {
  branches: CodeLocalBranch[];
  changedFiles: string[];
  changedFilesCount: number;
  current: string | null;
  main: string | null;
  running: boolean;
}

export interface CodeBranchCommitsResponse {
  titles: string[];
}

export interface CodeSessionDiffResponse {
  diff: string;
}

/** A shell in the Code mode Terminal tab, in its chat's project folder. */
export interface CodeTerminal {
  cols: number;
  /** The one command this terminal runs, or null for a plain shell. */
  command: string | null;
  /** Null while the shell runs. */
  exitCode: number | null;
  id: string;
  rows: number;
  /** The shell's name, such as `zsh`. */
  title: string;
}

/** Starts the message the server sends the agent when a job ends by itself. */
export const JOB_ENDED_PREFIX = "Background job ended: ";

/** A command the agent left running in its chat. */
export interface BackgroundJob {
  command: string;
  /** Null while it runs. */
  exitCode: number | null;
  id: string;
  /** The user ended it, so it did not crash. */
  stoppedByUser?: boolean;
}

export interface BackgroundJobOutput extends BackgroundJob {
  /** Output since the last read. */
  output: string;
}

/** The background jobs of one chat, for its tools. */
export interface BackgroundJobAccess {
  list(): BackgroundJob[];
  output(id: string): BackgroundJobOutput;
  start(input: {
    argv: string[];
    command: string;
    cwd: string;
    env: Record<string, string | undefined>;
    /** What `stop` sends first. Defaults to SIGTERM. */
    stopSignal?: "SIGINT";
  }): Promise<BackgroundJobOutput>;
  stop(id: string): Promise<BackgroundJobOutput>;
}

export interface SessionJobsResponse {
  jobs: BackgroundJob[];
  /** A job runs, or a reply about an ended job is about to start. */
  pending: boolean;
  /** Replies the server started because a job ended. */
  wakeups: number;
}

export interface CodeTerminalsResponse {
  terminals: CodeTerminal[];
}

export interface CreateCodeSessionResponse {
  /** The profile the chat runs on: the chat page's route needs it. */
  profileId: string;
  sessionId: string;
}

export interface CodeProjectsResponse {
  projects: CodeProject[];
}

export interface CodeProjectResponse {
  project: CodeProject;
}

export interface SystemStatusResponse {
  automationWorker: AutomationWorkerStatus;
  checkedAt: string;
  discordWorker: DiscordWorkerStatus;
  llmUsage: LlmUsageStatus;
  mcp: McpStatus;
  server: HealthResponse;
  slackWorker: SlackWorkerStatus;
  teamsWorker: TeamsWorkerStatus;
  telegramWorker: TelegramWorkerStatus;
  whatsappWorker: WhatsAppWorkerStatus;
}

export interface DataExportSkippedItem {
  path: string;
  reason: string;
}

export interface DataExportManifest {
  apiVersion: typeof NAKAMA_API_VERSION;
  createdAt: string;
  fileCount: number;
  kind: "nakama-export";
  skipped: DataExportSkippedItem[];
  sourceRootName: string;
  topLevelPaths: string[];
  totalBytes: number;
  version: number;
}

export interface DataImportPreviewResponse {
  archiveFileCount: number;
  archiveTotalBytes: number;
  manifest: DataExportManifest;
  topLevelPaths: string[];
  willReplaceRoot: boolean;
}

export interface RestoreDataImportRequest {
  confirm: boolean;
  data: string;
}

export interface PreviewDataImportRequest {
  data: string;
}

export interface RestoreDataImportResponse {
  manifest: DataExportManifest;
  restoredFileCount: number;
  restoredRoot: string;
}

export interface SetupRestoreDataImportResponse extends RestoreDataImportResponse {
  requiresRestart: boolean;
}

/**
 * Single-profile "pack" portability, distinct from full-root `nakama-export`.
 * Contains only one profile's portable workspace + name-based assignment
 * references — never provider keys, MCP config, or Composio connections.
 */
export interface ProfilePackSkippedItem {
  path: string;
  reason: string;
}

export interface ProfilePackCustomTool {
  description: string;
  handlerConfig: unknown;
  handlerType: "javascript" | "python";
  name: string;
}

export interface ProfilePackMeta {
  bundledSkillNames: string[];
  composioToolkitSlugs: string[];
  customTools?: ProfilePackCustomTool[];
  mcpServerNames: string[];
  model: string | null;
  name: string;
  /** Missing in packs exported before the switch existed; means on. */
  platformToolsEnabled?: boolean;
  profileSkillNames: string[];
  sharedAgent?: {
    publicationId: string;
    sourceOrgId: string;
    sourceProfileId: string;
  };
  skillsCuratorConsolidateEnabled: boolean | null;
  skillsPostTurnReview: boolean | null;
  skillsWriteApproval: boolean | null;
  systemPrompt: string;
  thinkingEffort: ThinkingEffort | null;
  thinkingEnabled: boolean | null;
  toolNames: string[];
}

export interface ProfilePackManifest {
  apiVersion: typeof NAKAMA_API_VERSION;
  createdAt: string;
  kind: "nakama-profile-export";
  meta: ProfilePackMeta;
  skipped: ProfilePackSkippedItem[];
  sourceProfileId: string;
  topLevelPaths: string[];
  version: number;
}

export interface ProfilePackPreviewResponse {
  manifest: ProfilePackManifest;
  plannedName: string;
  skippedAssignments: ProfilePackSkippedItem[];
  topLevelPaths: string[];
}

export interface ProfilePackImportRequest {
  confirm: boolean;
  data: string;
  name?: string;
}

export interface ProfilePackImportResponse {
  manifest: ProfilePackManifest;
  profileId: string;
  skippedAssignments: ProfilePackSkippedItem[];
}

export interface AuthCredentialsRequest {
  email: string;
  password: string;
}

export interface SetupAuthRequest {
  admin: {
    name: string;
    email: string;
    phone?: string;
    password: string;
  };
  organization: {
    name: string;
    slug: string;
  };
  /** Public web app origin (e.g. window.location.origin) for OAuth callbacks. */
  webPublicUrl?: string;
}

export interface UpdateWebPublicUrlRequest {
  webPublicUrl: string;
}

export interface NakamaVersionResponse {
  current: string;
  latest: string;
  releaseUrl: string;
  updateAvailable: boolean;
}

export interface NakamaUpgradeResponse {
  /** False until the Compose updater service is running. */
  available: boolean;
  /** Versions with an archive of their data, newest first, current excluded. */
  rollbacks: Array<{ at: string; version: string }>;
  status: {
    at: string;
    message: string;
    /** Image layers, while the new version downloads. */
    progress?: { done: number; total: number };
    state: "running" | "done" | "failed" | "rolled_back";
    version: string;
  } | null;
}

export interface BackupStatusResponse {
  /** The last failed scheduled backup, until the next good backup. */
  lastError: { at: string; message: string } | null;
}

export interface WebPublicUrlSettingsResponse {
  /** Set when NAKAMA_WEB_PUBLIC_URL / NAKAMA_PUBLIC_URL overrides the saved value. */
  envOverride: string | null;
  webPublicUrl: string | null;
}

export interface AuthUserResponse {
  activeOrgId?: string | null;
  backupCodesEnabled?: boolean;
  email: string;
  id: string;
  isPlatformAdmin?: boolean;
  mfaEnabled?: boolean;
  mfaEnrolled?: boolean;
  mfaRequired?: boolean;
  /** Credential used for this request. */
  mode?: "browser-session" | "local-token";
  name?: string | null;
  orgId?: string | null;
  passkeyEnabled?: boolean;
  phone?: string | null;
}

export interface MfaPolicyResponse {
  enabled: boolean;
  enforcedRoles: OrgRole[];
  keyConfigured: boolean;
  required: boolean;
}

export interface MfaTotpStartResponse {
  secret: string;
  uri: string;
}

export interface MfaTotpVerifyResponse {
  backupCodes: string[];
  enabled: boolean;
}

export interface MfaBackupCodesResponse {
  backupCodes: string[];
}

export interface PasskeyVerificationResponse {
  backupCodes: string[];
  enabled: boolean;
}

export interface PasskeyRegistrationOptionsResponse {
  challenge: string;
  options: Record<string, JsonValue>;
}

export interface PasskeyAuthenticationOptionsResponse {
  challenge: string;
  options: Record<string, JsonValue>;
}

export interface PasskeyCredentialResponse {
  authenticatorAttachment?: string;
  clientExtensionResults: Record<string, JsonValue>;
  id: string;
  rawId: string;
  response: {
    attestationObject?: string;
    authenticatorData?: string;
    clientDataJSON: string;
    signature?: string;
    transports?: string[];
    userHandle?: string;
  };
  type: string;
}

export interface UpdateAuthProfileRequest {
  currentPassword?: string;
  email?: string;
  name?: string | null;
  phone?: string | null;
}

export type OrgRole = "admin" | "member";

export const ORG_PERMISSIONS = [
  "agents.create",
  "automations.manage",
  "connections.manage",
  "members.manage",
  "agents.manage",
  "skills.review",
  "integrations.manage",
  "audit.read",
] as const;

export type OrgPermission = (typeof ORG_PERMISSIONS)[number];

/** What a plain member may do. Everything else in the list is an admin power. */
export const MEMBER_PERMISSIONS: readonly OrgPermission[] = [
  "agents.create",
  "automations.manage",
  "connections.manage",
];

/** What the enterprise build adds to a role. Core passes it on unread. */
export type OrgAssignment = Record<string, boolean | string | null>;

export interface OrgRoleAssignment {
  assignment?: OrgAssignment;
  /** Set by the enterprise build only: replaces the member defaults. */
  permissions?: readonly OrgPermission[];
  role: OrgRole;
  roleName?: string;
}

/** The one answer to "what may this person do in the org". */
export function resolveOrgPermissions(
  member: OrgRoleAssignment | null | undefined
): OrgPermission[] {
  if (member?.role === "admin") {
    return [...ORG_PERMISSIONS];
  }

  if (member?.role !== "member") {
    return [];
  }

  const granted = member.permissions ?? MEMBER_PERMISSIONS;

  return ORG_PERMISSIONS.filter((permission) => granted.includes(permission));
}

export type ChannelType = "telegram" | "whatsapp" | "discord";

export interface OrganizationSummary {
  allowedInviteDomains?: string[];
  archivedAt?: string | null;
  createdAt: string;
  /** Nakama Desktop may use this org's models. */
  desktopModelsEnabled?: boolean;
  id: string;
  /** Accepted invites wait for an org admin before the user joins. */
  memberApprovalRequired?: boolean;
  monthlyLlmTokenLimit?: number;
  monthlyLlmTurnLimit?: number;
  monthlyLlmWarningPercent?: number;
  name: string;
  parentOrgId?: string | null;
  skillsCuratorArchiveAfterDays?: number;
  skillsCuratorConsolidateEnabled?: boolean;
  skillsCuratorEnabled?: boolean;
  skillsCuratorLastRunAt?: string | null;
  skillsCuratorStaleAfterDays?: number;
  skillsPostTurnReview?: boolean;
  skillsWriteApproval?: boolean;
  slug: string;
  updatedAt: string;
}

export interface CreateOrganizationRequest {
  admin?: {
    name: string;
    email: string;
    phone: string;
  };
  name: string;
  slug: string;
}

export interface CreateTeamRequest extends Pick<
  CreateOrganizationRequest,
  "name" | "slug"
> {
  adminUserId?: string;
  requestId: string;
}

export type OrgSharedResourceKind =
  | "knowledge"
  | "skill"
  | "agent"
  | "tool"
  | "model";

export interface PublishOrgSharedResourceRequest {
  resourceId: string;
  resourceKind: OrgSharedResourceKind;
}

export interface OrgSharedResourcePublication extends PublishOrgSharedResourceRequest {
  createdAt: string;
  id: string;
  orgId: string;
  updatedAt: string;
}

export interface OrgSharedResourceResponse {
  publication: OrgSharedResourcePublication;
}

export interface OrgSharedResourceSummary extends OrgSharedResourcePublication {
  label: string;
  readiness: "ready" | "requires_setup" | "unavailable";
  sourceOrganization: { id: string; name: string };
}

export interface ListOrgSharedResourcesResponse {
  resources: OrgSharedResourceSummary[];
}

export interface OrganizationOverviewResponse {
  activeOrgId: string;
  canManageOrganization: boolean;
  organization: { id: string; name: string };
  sharedResources: OrgSharedResourceSummary[];
  teams: Array<{
    canSwitch: boolean;
    id: string;
    isCurrent: boolean;
    localResourceCounts: {
      agents: number;
      knowledge: number;
      skills: number;
      tools: number;
    };
    memberCount: number;
    name: string;
    slug: string;
  }>;
}

export interface UpdateOrganizationRequest {
  allowedInviteDomains?: string[];
  desktopModelsEnabled?: boolean;
  memberApprovalRequired?: boolean;
  monthlyLlmTokenLimit?: number;
  monthlyLlmTurnLimit?: number;
  monthlyLlmWarningPercent?: number;
  name?: string;
  skillsCuratorArchiveAfterDays?: number;
  skillsCuratorConsolidateEnabled?: boolean;
  skillsCuratorEnabled?: boolean;
  skillsCuratorStaleAfterDays?: number;
  skillsPostTurnReview?: boolean;
  skillsWriteApproval?: boolean;
}

export type SkillCuratorTrigger = "schedule" | "manual" | "seed";

export interface SkillCuratorRestoreMiss {
  archivedDirectory: string;
  skillId: string;
}

export interface SkillCuratorRunResult {
  archived: number;
  consolidateApplied?: number;
  consolidateBudgetExhausted?: boolean;
  consolidateDeslopified?: number;
  consolidateMerged?: number;
  consolidateSkipped?: number;
  consolidateStaged?: number;
  dryRun: boolean;
  finishedAt: string;
  orgId: string;
  restoreMisses: SkillCuratorRestoreMiss[];
  scanned: number;
  skippedAutomation: number;
  skippedBundled: number;
  skippedError: number;
  skippedTooNew: number;
  stale: number;
  startedAt: string;
  status: "completed" | "in_flight";
  trigger: SkillCuratorTrigger;
}

export interface RunSkillCuratorRequest {
  dryRun?: boolean;
}

export interface SkillCuratorRunResponse {
  result: SkillCuratorRunResult;
}

export interface SkillCuratorLatestResponse {
  lastRunAt: string | null;
  result: SkillCuratorRunResult | null;
}

export interface SkillCuratorOrgSchedule {
  id: string;
  skillsCuratorEnabled: boolean;
  skillsCuratorLastRunAt: string | null;
}

export interface ListSkillCuratorOrgsResponse {
  orgs: SkillCuratorOrgSchedule[];
}

export interface RunSkillCuratorInternalRequest {
  trigger: "seed" | "schedule";
}

export interface ListOrganizationsResponse {
  organizations: OrganizationSummary[];
}

export interface OrgLlmQuotaStatusResponse {
  month: string;
  status: "blocked" | "ok" | "warning";
  tokenLimit: number;
  tokens: number;
  turnLimit: number;
  turns: number;
  warningPercent: number;
}

export interface OrgUsageLeader {
  name: string;
  requestCount: number;
}

export interface OrgUsageSummaryResponse {
  /** Every agent by requests, Super Nakama excluded. */
  agents: OrgUsageLeader[];
  /** Estimated spend over the last 30 UTC days. */
  costUsd30d: number;
  /** Last 30 UTC days, oldest first. */
  daily: LlmUsageDayStats[];
  /** Every member by requests. Empty for a caller without `audit.read`. */
  people: OrgUsageLeader[];
  requests7d: number;
  /** The 7 days before `requests7d`. */
  requestsPrev7d: number;
  /** Agent with the most requests, all time. */
  topAgent: OrgUsageLeader | null;
}

export interface OrganizationResponse {
  organization: OrganizationSummary;
}

export interface OrgInviteCreatedResponse {
  delivered: boolean;
  invite: OrgInviteSummary;
  token: string | null;
}

export interface AddOrgMemberResponse {
  member: OrgMemberSummary;
  temporaryPassword: string | null;
}

export interface CreateOrganizationResponse {
  adminMember?: AddOrgMemberResponse;
  organization: OrganizationSummary;
}

export interface UserOrgSummary
  extends OrganizationSummary, OrgRoleAssignment {}

export interface ListUserOrgsResponse {
  orgs: UserOrgSummary[];
}

export interface SetActiveOrgRequest {
  orgId: string;
}

export interface OrgMemberSummary extends OrgRoleAssignment {
  createdAt: string;
  /** Set while the account is disabled; disabling is install-wide, not per org. */
  disabledAt?: string | null;
  email: string;
  name: string | null;
  phone: string | null;
  userId: string;
}

export interface ListOrgMembersResponse {
  members: OrgMemberSummary[];
}

export interface ListOrgInvitesResponse {
  invites: OrgInviteSummary[];
}

/** One entry of the append-only audit trail (the dashboard Events page). */
export interface AuditEvent {
  action: string;
  /**
   * Who acted: dashboard `session`, API `token`, `agent` tool run,
   * `anonymous` request (login, signup, reset), or the server (`system`).
   */
  actorMode: "agent" | "anonymous" | "session" | "system" | "token" | null;
  actorUserId: string | null;
  clientIp: string | null;
  createdAt: string;
  forwardedFor: string | null;
  /** Hex SHA-256 chain hash. Empty for rows written before the chain existed. */
  hash: string | null;
  id: string;
  metadata: Record<string, boolean | null | number | string>;
  method: string | null;
  orgId: string | null;
  outcome: "success" | "failure";
  prevHash: string | null;
  requestId: string | null;
  resourceId: string | null;
  resourceType: string;
  route: string | null;
  /** Hash-chain position; null marks rows written before the chain existed. */
  seq: number | null;
  /** Browser session id when the actor used the dashboard. */
  sessionId: string | null;
  status: number | null;
  userAgent: string | null;
}

export interface ListAuditEventsParams {
  action?: string;
  category?: string;
  limit?: number;
  offset?: number;
  outcome?: "success" | "failure";
  search?: string;
}

export interface ListAuditEventsResponse {
  events: AuditEvent[];
  total: number;
}

export interface AuditEventStats {
  categories: string[];
  retentionDays?: number;
}

export interface AuditPrunableResult {
  days: number;
  rows: number;
}

export interface AuditPruneResult {
  deleted: number;
  hasMore: boolean;
  retentionDays: number;
}

export interface UpdateAuditRetentionRequest {
  retentionDays: number;
}

export interface AuditRetentionResponse {
  retentionDays: number;
}

export interface AuditChainVerificationResult {
  brokenId: string | null;
  brokenSeq: number | null;
  checked: number;
  legacy: number;
  ok: boolean;
  reason: string | null;
}

/** An accepted invite waiting for an org admin to approve or reject it. */
export interface OrgJoinRequest extends OrgRoleAssignment {
  createdAt: string;
  email: string;
  userId: string;
}

export interface ListOrgJoinRequestsResponse {
  requests: OrgJoinRequest[];
}

export interface AddOrgMemberRequest {
  assignment?: OrgAssignment;
  email: string;
  name: string;
  phone?: string;
  role: OrgRole;
}

export interface OrgMemberResponse {
  member: OrgMemberSummary;
}

export interface UpdateOrgMemberRequest {
  assignment?: OrgAssignment;
  name?: string | null;
  phone?: string | null;
  role?: OrgRole;
}

/**
 * One login session, as its owner sees it. The token hashes never leave the
 * database: a caller revokes a session by id, and the id alone is useless
 * without the row.
 */
export interface BrowserSessionSummary {
  createdAt: string;
  /** True for the session making the request, so the UI does not offer to log you out of the page you are on. */
  current: boolean;
  expiresAt: string;
  id: string;
  lastUsedAt: string | null;
  /** Raw User-Agent the session signed in with; null for sessions not seen since it was recorded. */
  userAgent: string | null;
}

/** A computer that runs Nakama Desktop with this account's models. */
export interface ComputerSummary {
  createdAt: string;
  id: string;
  lastSeenAt: string | null;
  name: string;
}

export interface ListComputersResponse {
  computers: ComputerSummary[];
}

export interface EnrollComputerRequest {
  installId: string;
  name: string;
  /** Ed25519 public key, base64 of the raw 32 bytes. */
  publicKey: string;
}

export interface EnrollComputerResponse {
  computerId: string;
  /** One-time code for the computer only; the Connect page sends it to 127.0.0.1. */
  confirmCode: string;
}

/** This computer's sign-in to Nakama Cloud (local server). */
export interface NakamaCloudStatus {
  account: string | null;
  cloudUrl: string | null;
  /** Signed in, but the cloud refused this computer since. */
  needsSignIn: boolean;
  orgName: string | null;
  /** Providers this computer has besides Nakama Cloud (its own keys). */
  otherProviders: number;
  signedIn: boolean;
  /** Signed in with a token pack (Nakama Tokens), not with a workspace. */
  tokens?: boolean;
}

/**
 * The code Nakama Desktop and the Connect page both show for one sign-in,
 * made from its state. A Connect link that this computer did not start
 * shows a code that the app does not.
 */
export async function desktopConnectCode(state: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(state))
  );

  const value =
    (digest[0] ?? 0) * 65_536 + (digest[1] ?? 0) * 256 + (digest[2] ?? 0);

  const digits = String(value % 1_000_000).padStart(6, "0");

  return `${digits.slice(0, 3)} ${digits.slice(3)}`;
}

export interface ListBrowserSessionsResponse {
  sessions: BrowserSessionSummary[];
}

export interface RevokeBrowserSessionsResponse {
  revoked: number;
}

export interface OrgMemoryResponse {
  content: string;
}

export interface UpdateOrgMemoryRequest {
  content: string;
}

export interface AddOrgMemoryFactRequest {
  bullet: string;
  pin?: boolean;
}

export interface OrgMemorySearchRequest {
  query: string;
}

export interface OrgMemorySearchMatchEntry {
  bullet: string;
  date?: string;
  source: string;
  tier?: "pinned" | "recent-log" | "archive";
}

export interface OrgMemorySearchResponse {
  matches: OrgMemorySearchMatchEntry[];
  query: string;
}

export interface ArchiveOrgMemoryRequest {
  entries: string[];
  reason?: string;
}

export interface ArchiveOrgMemoryResponse {
  activeBytes: number;
  archived: number;
  archivePath: string;
}

export interface PinOrgMemoryRequest {
  bullet: string;
}

export interface UnpinOrgMemoryRequest {
  bullet: string;
}

export type OrgMemoryChangeAction =
  | "edit"
  | "approve"
  | "add_fact"
  | "pin"
  | "unpin"
  | "archive"
  | "restore";

export interface OrgMemoryChangeLogEntry {
  action: OrgMemoryChangeAction;
  actorUserId: string | null;
  createdAt: string;
  id: string;
  label: string;
  orgId: string;
  restoredFromId?: string | null;
}

export interface ListOrgMemoryHistoryResponse {
  changes: OrgMemoryChangeLogEntry[];
  /** Soft cap kept on disk; older revisions are pruned. */
  maxEntries: number;
  /** True once pruning has discarded at least one older revision. */
  truncated: boolean;
}

export interface RestoreOrgMemoryHistoryResponse {
  content: string;
}

export interface OrgMemoryHistoryRevisionResponse {
  change: OrgMemoryChangeLogEntry;
  content: string;
}

export type OrgMemoryProposalStatus = "pending" | "approved" | "rejected";

export interface OrgMemoryProposal {
  bullet: string;
  createdAt: string;
  id: string;
  orgId: string;
  pinned: boolean;
  profileId: string | null;
  proposedByUserId: string | null;
  reviewedAt: string | null;
  reviewerUserId: string | null;
  sessionId: string | null;
  /** Knowledge-base document ids cited when the bullet was proposed. */
  sourceDocumentIds: string[];
  status: OrgMemoryProposalStatus;
}

export interface ListOrgMemoryProposalsResponse {
  pendingCount: number;
  proposals: OrgMemoryProposal[];
}

export interface ApproveOrgMemoryProposalRequest {
  pin?: boolean;
}

export interface OrgMemoryProposalResponse {
  content?: string;
  proposal: OrgMemoryProposal;
}

export type SkillProposalStatus = "pending" | "approved" | "rejected";

export type SkillProposalAction =
  | "create"
  | "patch"
  | "delete"
  | "edit"
  | "write_file"
  | "remove_file"
  | "approve_code";

export interface SkillProposal {
  action: SkillProposalAction;
  consolidateLoserSkillNames?: string[] | null;
  content: string | null;
  createdAt: string;
  id: string;
  orgId: string;
  patchNewString: string | null;
  patchOldString: string | null;
  profileId: string;
  proposedByUserId: string | null;
  relativePath: string | null;
  reviewedAt: string | null;
  reviewerUserId: string | null;
  sessionId: string | null;
  skillName: string;
  status: SkillProposalStatus;
  supportingFiles?: { path: string; contentBase64: string }[] | null;
  warnings?: string[];
}

export interface ListSkillProposalsResponse {
  pendingCount: number;
  proposals: SkillProposal[];
}

export interface SkillProposalResponse {
  proposal: SkillProposal;
}

export type SkillSuggestionStatus = "pending" | "applied";

export type SkillSuggestionAction = "create" | "patch";

export interface SkillSuggestion {
  action: SkillSuggestionAction;
  appliedAt: string | null;
  content: string | null;
  createdAt: string;
  id: string;
  orgId: string;
  patchNewString: string | null;
  patchOldString: string | null;
  profileId: string;
  proposedByUserId: string | null;
  sessionId: string | null;
  skillName: string;
  source: "post_turn_review";
  status: SkillSuggestionStatus;
  warnings?: string[];
}

export interface ListSkillSuggestionsResponse {
  suggestions: SkillSuggestion[];
}

export type ApplySkillSuggestionOutcome =
  | "applied"
  | "already_applied"
  | "staged_as_proposal";

export interface ApplySkillSuggestionResponse {
  outcome: ApplySkillSuggestionOutcome;
  proposalId?: string;
  suggestion: SkillSuggestion;
}

export interface InviteOrgMemberRequest {
  assignment?: OrgAssignment;
  email: string;
  role: OrgRole;
}

export interface OrgInviteSummary extends OrgRoleAssignment {
  createdAt: string;
  email: string;
  expiresAt: string;
  id: string;
  orgId: string;
}

export interface AcceptOrgInviteRequest {
  password?: string;
  token: string;
}

export interface AcceptOrgInviteResponse {
  email: string;
  orgId: string;
  /** True when the org requires approval: no session is created until an admin approves. */
  pending: boolean;
  role: OrgRole;
  /** True when the user has MFA: the invite adds the membership, and login creates the session. */
  signInRequired?: boolean;
}

export interface ChangePasswordRequest {
  currentPassword: string;
  newPassword: string;
}

export interface RequestPasswordResetRequest {
  email: string;
}

export interface RequestPasswordResetResponse {
  delivered: boolean;
  token: string | null;
}

export interface ResetPasswordRequest {
  newPassword: string;
  token: string;
}

export interface CreateSessionRequest {
  channel: AgentChannel;
  /**
   * True when the user allowed the CLI to work in `codingWorkspaceRoot`. A
   * folder sent without it, as from a CLI that never asks, is not used.
   */
  codingWorkspaceAllowed?: boolean;
  codingWorkspaceRoot?: string;
  /**
   * A cognito session lives only in server memory: no `sessions` row, no
   * `session_messages`, no generated title, and no write-back into profile or
   * org memory. It still loads soul, skills, plugins and memory, it just
   * leaves nothing behind. Absent or false means an ordinary session.
   */
  cognito?: boolean;
  model?: string;
  profileId?: string;
  /** Overrides the install thinking effort for this session. */
  thinkingEffort?: ThinkingEffort;
}

/** What a native Code chat may do without asking. */
export const CODE_PERMISSION_MODES = ["ask", "full"] as const;

export type CodePermissionMode = (typeof CODE_PERMISSION_MODES)[number];

/** A tool call of a Code chat that waits for the user's answer. */
export type PermissionRequest = {
  /** What "always" allows for the rest of the chat. Null when it is not offered. */
  always: string | null;
  id: string;
} & (
  | { command: string; kind: "command" }
  | {
      action: "create" | "delete" | "edit";
      /** The file before and after. Null when it is too large to show. */
      change: { after: string; before: string } | null;
      kind: "file";
      path: string;
    }
  | { input: string; kind: "tool"; tool: string }
);

export type PermissionDecision = "allow" | "always" | "deny";

/** Longest text a user can send with a refusal, in characters. */
export const MAX_PERMISSION_MESSAGE_LENGTH = 8000;

export interface AnswerPermissionRequest {
  decision: PermissionDecision;
  /** What to do instead. Only with "deny". */
  message?: string;
  requestId: string;
}

/** Longest plan.md a chat keeps, in characters. */
export const MAX_SESSION_PLAN_LENGTH = 32_000;

export interface UpdateSessionPlanRequest {
  plan: string;
  revision?: number;
}

export interface CreateSessionResponse {
  sessionId: string;
}

export interface UpdateSessionRequest {
  model?: string | null;
  parentSessionId?: null;
  permissionMode?: CodePermissionMode;
  pinned?: boolean;
  /** Null goes back to the install thinking effort. */
  thinkingEffort?: ThinkingEffort | null;
  title?: string;
}

export interface BranchSessionRequest {
  messageIndex: number;
}

export interface BranchSessionResponse {
  /** The source session's channel, which the branch keeps. */
  channel: AgentChannel;
  sessionId: string;
}

export type AgentTodoStatus =
  | "pending"
  | "in_progress"
  | "completed"
  | "cancelled";

export interface AgentTodo {
  content: string;
  id: string;
  status: AgentTodoStatus;
}

export interface AgentQuestionChoice {
  id: string;
  label: string;
  /** The agent's suggested answer, listed first. */
  recommended?: boolean;
}

export interface AgentQuestionItem {
  allowCustomAnswer: boolean;
  blocking?: boolean;
  choices: AgentQuestionChoice[];
  id: string;
  placeholder?: string;
  prompt: string;
}

export interface AgentQuestionnaire {
  id: string;
  questions: AgentQuestionItem[];
  title: string;
}

export interface AgentQuestionAnswer {
  answer: string;
  choiceId?: string;
  prompt: string;
  questionId: string;
}

export interface SessionMessageMeta {
  createdAt: string;
  id: string;
  seq: number;
}

/** How full the model context window is for the current chat session. */
export type ChatContextUsageSource = "provider" | "estimate";

export interface ChatContextUsageBreakdown {
  conversation: number;
  systemPrompt: number;
  toolDefinitions: number;
}

export interface ChatContextUsage {
  /**
   * Estimated composition of the prompt (system + tools + history). Token
   * total may differ from `usedTokens` when the provider reports input size.
   */
  breakdown?: ChatContextUsageBreakdown;
  contextWindow: number;
  source: ChatContextUsageSource;
  /** Denominator matching compaction usable context (window minus reserved output). */
  usableContextTokens: number;
  usedTokens: number;
}

/** Only top-level ordered steps outside fenced examples appear in the card. */
export function getSessionPlanSteps(plan: string) {
  let fence = "";
  const steps: string[] = [];

  for (const line of plan.split("\n")) {
    const marker = line.trimStart().match(/^(`{3,}|~{3,})/)?.[0];

    if (marker) {
      if (!fence) {
        fence = marker;
      } else if (marker.startsWith(fence)) {
        fence = "";
      }
    } else if (!fence) {
      const step = line.match(/^\d+\.\s+(\S.*)$/)?.[1];

      if (step) {
        steps.push(step);
      }
    }
  }

  return steps;
}

export type SessionPlanAction =
  | { action: "enter" }
  | { action: "cancel" | "review"; revision: number };

export interface SessionPlanReview {
  approvedBy?: string | null;
  approvedPromptId: string | null;
  buildDispatched?: boolean;
  mode: "build" | "plan";
  ready: boolean;
  revision: number;
}

export interface SessionMessagesResponse {
  channel: AgentChannel;
  /** Set when a Code chat runs on a coding agent: its model list comes from the agent. */
  codingAgent?: CodingAgentId | null;
  /** Set for a CLI chat only: its folder, or null in the agent's own folder. */
  codingWorkspaceRoot?: string | null;
  /** Null when the server has not built the chat yet: read it on its own route. */
  contextUsage?: ChatContextUsage | null;
  messageMeta: SessionMessageMeta[];
  messages: ChatMessage[];
  model: string | null;
  /** Set for a native Code chat only. */
  permissionMode?: CodePermissionMode;
  /** The chat's plan.md, written by write_plan or saved by the user. */
  plan?: string | null;
  planReview?: SessionPlanReview;
  questionnaire: AgentQuestionnaire | null;
  /** Null or absent follows the install thinking effort. */
  thinkingEffort?: ThinkingEffort | null;
  todos: AgentTodo[];
}

export interface SessionContextUsageResponse {
  contextUsage: ChatContextUsage | null;
}

export interface SessionTurnFailure {
  code?: string;
  error: string;
  status?: number;
}

export interface SessionStatusResponse {
  active: boolean;
  /** Why the last turn failed. Absent when it ended well or was stopped. */
  failure?: SessionTurnFailure;
  startedAt?: string;
}

export interface SessionSummary {
  /** True while a turn is streaming for this session on the serving process. */
  active: boolean;
  branchMessageIndex: number | null;
  channel: AgentChannel;
  codingAgent?: CodingAgentId | null;
  createdAt: string;
  id: string;
  messageCount: number;
  parentSessionId: string | null;
  pinned: boolean;
  preview: string | null;
  profileId: string;
  provider?: { label: string; type: ProviderName } | null;
  /** The last pull request a code chat made, else the one its first message links. */
  pullRequestUrl?: string | null;
  sortPosition: number | null;
  title: string | null;
  updatedAt: string;
  worktree?: CodeSessionWorktree | null;
}

export function cleanWorktreeName(text: string): string {
  const [line = ""] = text.trim().split(/[\r\n]/, 1);

  const words =
    line
      .normalize("NFC")
      .toLowerCase()
      .match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) ?? [];

  const name = words.join("-");

  return name.length > 40
    ? name.slice(0, cutIndex(name, 40)).replace(/-+$/, "")
    : name;
}

export interface CodeWorktree {
  absolutePath: string;
  branch: string | null;
  missing: boolean;
  name: string;
  running: boolean;
  sessionCount: number;
}

export interface CodeWorktreesResponse {
  worktrees: CodeWorktree[];
}

export interface CodeWorktreeStatusResponse {
  branch: string | null;
  changedFiles: string[];
  changedFilesCount: number;
  commitsOnNoBranch: number;
  missing: boolean;
  running: boolean;
  sessionCount: number;
  snapshot: string;
  submodules: boolean;
}

export interface RemoveCodeWorktreeResponse {
  /** The chats that went with it. */
  sessionIds: string[];
}

export interface CodeSessionWorktree {
  name: string;
  path: string;
}

/**
 * Longest `q` that `GET /v1/sessions` accepts, after trimming. The web search
 * field stops at the same length, so typing on cannot turn into a 400.
 */
export const MAX_SESSION_SEARCH_LENGTH = 200;

export interface ListSessionsResponse {
  /** Set only when a `limit` was asked for; `null` on the last page. */
  nextCursor?: string | null;
  sessions: SessionSummary[];
  /**
   * Set only when a `limit` was asked for. `true` when chats moved across
   * `cursor` since it was issued, so the pages loaded before no longer join
   * this one and paging has to start again from the first page.
   */
  stale?: boolean;
}

export interface CompactSessionRequest {
  force?: boolean;
}

export interface CompactionResponse {
  action: "none" | "pruned" | "summarized";
  messagesAfter: number;
  messagesBefore: number;
  prunedTokens?: number;
  /**
   * Estimated size of the whole prompt: system, tools and history. Absent when
   * the chat cannot be compacted, and from servers older than this field.
   */
  tokensAfter?: number;
  tokensBefore?: number;
}

export type MessageContentPart =
  | { type: "text"; text: string }
  | { type: "image"; mediaType: string; data: string; description?: string }
  | { type: "document"; filename: string; mediaType: string; data: string }
  | { type: "image_ref"; attachmentId: string; mediaType: string; size: number }
  | {
      type: "document_ref";
      attachmentId: string;
      filename: string;
      mediaType: string;
      size: number;
    };

export interface ImageAttachment {
  data: string;
  mediaType: string;
}

export interface DocumentAttachment {
  data: string;
  filename: string;
  mediaType: string;
}

export interface SendMessageInput {
  approvePlanRevision?: number;
  /** Browser origin for OAuth callbacks (e.g. window.location.origin). */
  clientOrigin?: string;
  documents?: DocumentAttachment[];
  images?: ImageAttachment[];
  message: string;
  /**
   * Plan mode, Code chats only: only read-only tools and write_plan run, so
   * the agent writes a plan instead of changing files.
   */
  planMode?: boolean;
  planQuestionnaireReply?: {
    id: string;
    answers?: { questionId: string; answer: string; choiceId?: string }[];
  };
  /** Stable across sends of the same prompt within a session. */
  promptId?: string;
  /** Only answer the saved unanswered prompt with this ID. */
  retryPromptId?: string;
}

export interface SendMessageRequest extends SendMessageInput {
  stream?: boolean;
  whatsappMessage?: ToolContext["whatsappMessage"];
}

export interface SendMessageResponse {
  contextUsage?: ChatContextUsage;
  reply: string;
  /** Billable tokens for this turn. `contextUsage` is not a substitute. */
  usage?: ChatTurnUsage;
}

export type StreamEvent =
  | { type: "chunk"; delta: string }
  | { type: "thinking"; delta: string }
  | {
      type: "tool_input_delta";
      toolGroupId?: string;
      toolCallId: string;
      tool: string;
      delta: string;
      accumulatedArguments?: string;
    }
  | {
      type: "tool_start";
      toolGroupId?: string;
      toolCallId: string;
      tool: string;
      input: Record<string, JsonValue>;
    }
  | {
      type: "tool_end";
      toolGroupId?: string;
      toolCallId: string;
      tool: string;
      result: unknown;
      images?: ImageAttachment[];
    }
  | { type: "todos_updated"; todos: AgentTodo[] }
  | { type: "questionnaire_updated"; questionnaire: AgentQuestionnaire | null }
  | { type: "plan_updated"; plan: string }
  /** The call that waits for an answer now, or null when none does. */
  | { type: "permission_updated"; request: PermissionRequest | null }
  | {
      type: "sub_agent_activity";
      parentToolCallId: string;
      label: string;
      /** The child chat the run goes to, when it has one. */
      sessionId?: string;
    }
  | { type: "usage"; usage: ChatUsage }
  /** The provider failed or stayed silent, and the same request runs again. */
  | { type: "provider_retry" }
  | {
      type: "done";
      reply: string;
      contextUsage?: ChatContextUsage;
      usage?: ChatTurnUsage;
    }
  | {
      type: "error";
      /** Set when the client can offer a fix, such as a provider reconnect. */
      code?: string;
      error: string;
      /** The HTTP status of the failure. Sent with `code`. */
      status?: number;
      usage?: ChatTurnUsage;
    };

export interface DraftAutomationRequest {
  channel: AgentChannel;
  prompt: string;
}

export interface DraftAutomationResponse {
  automation: AutomationDefinition;
}

export interface ListAutomationsResponse {
  automations: StoredAutomation[];
  unread?: AutomationUnreadSummary;
}

export interface AutomationResponse {
  automation: StoredAutomation;
}

export interface CreateAutomationRequest {
  delivery?: AutomationDelivery;
  description: string;
  enabled?: boolean;
  name: string;
  profileId?: string;
  prompt: string;
  toolLimit?: AutomationToolLimit;
  trigger: AutomationTrigger;
}

export interface UpdateAutomationRequest {
  delivery?: AutomationDelivery | null;
  description?: string;
  enabled?: boolean;
  name?: string;
  profileId?: string;
  prompt?: string;
  /** Runs use the caller's Composio sign-ins, if no org member lends theirs now. */
  runAsMe?: boolean;
  /** null removes the limit. */
  toolLimit?: AutomationToolLimit | null;
  trigger?: AutomationTrigger;
  /** The version the editor loaded. A newer saved version returns 409. */
  version?: number;
}

export interface RunAutomationResponse {
  run: AutomationRunRecord;
}

/** The secret is shown only in this response. */
export interface CreateAutomationWebhookSecretResponse {
  secret: string;
}

/** A finished run leaves out `progress`; `GetAutomationRunResponse` has it. */
export interface ListAutomationRunsResponse {
  runs: AutomationRunRecord[];
}

export interface GetAutomationRunResponse {
  run: AutomationRunRecord;
}

export interface MarkAutomationRunsReadResponse {
  readThroughAt: string;
}

export type WorkflowStepKind =
  | "tool"
  | "compare"
  | "assert"
  | "template"
  | "agent"
  | "summarize";

export type WorkflowCompareOp = "eq" | "near" | "contains";

/** What a false compare or assert does: fail the run (default) or end it as skipped. */
export type WorkflowCheckOnFail = "fail" | "skip";

export interface WorkflowToolStep {
  id: string;
  input: Record<string, JsonValue>;
  kind: "tool";
  tool: string;
}

export interface WorkflowCompareStep {
  id: string;
  kind: "compare";
  left: unknown;
  onFail?: WorkflowCheckOnFail;
  op: WorkflowCompareOp;
  right: unknown;
  tolerance?: number;
}

export interface WorkflowAssertStep {
  expected: unknown;
  id: string;
  kind: "assert";
  onFail?: WorkflowCheckOnFail;
  path: string;
}

export interface WorkflowTemplateStep {
  id: string;
  kind: "template";
  template: string;
}

export interface WorkflowAgentStep {
  /** Output keys, each with a short note on what the agent puts there. */
  fields: Record<string, string>;
  id: string;
  kind: "agent";
  prompt: string;
}

export interface WorkflowSummarizeStep {
  id: string;
  kind: "summarize";
  prompt: string;
}

export type WorkflowStep =
  | WorkflowToolStep
  | WorkflowCompareStep
  | WorkflowAssertStep
  | WorkflowTemplateStep
  | WorkflowAgentStep
  | WorkflowSummarizeStep;

export interface WorkflowDefinition {
  description: string;
  id: string;
  name: string;
  steps: WorkflowStep[];
  version: number;
}

export interface StoredWorkflow extends WorkflowDefinition {
  createdAt: string;
  enabled: boolean;
  lastRunAt?: string | null;
  orgId?: string | null;
  profileId: string;
  updatedAt: string;
}

export type WorkflowRunStatus = "running" | "completed" | "failed" | "skipped";

export type WorkflowRunStepStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "skipped";

export interface WorkflowReceiptBag {
  input: Record<string, JsonValue>;
  steps: Record<string, JsonValue>;
}

export interface WorkflowRunStepRecord {
  completedAt: string | null;
  error: string | null;
  id: string;
  input: unknown;
  kind: WorkflowStepKind;
  output: unknown;
  runId: string;
  startedAt: string;
  status: WorkflowRunStepStatus;
  stepId: string;
}

export interface WorkflowRunRecord {
  completedAt: string | null;
  error: string | null;
  id: string;
  input: Record<string, JsonValue> | null;
  output: string | null;
  startedAt: string;
  status: WorkflowRunStatus;
  steps?: WorkflowRunStepRecord[];
  workflowId: string;
}

export interface ListWorkflowsResponse {
  workflows: StoredWorkflow[];
}

export interface CreateWorkflowRequest {
  description: string;
  enabled?: boolean;
  name: string;
  profileId?: string;
  steps: WorkflowStep[];
}

export interface UpdateWorkflowRequest {
  description?: string;
  enabled?: boolean;
  name?: string;
  profileId?: string;
  steps?: WorkflowStep[];
}

export interface RunWorkflowRequest {
  input?: Record<string, JsonValue>;
}

export interface RunWorkflowResponse {
  run: WorkflowRunRecord;
}

export interface ListWorkflowRunsResponse {
  runs: WorkflowRunRecord[];
}

export interface GetWorkflowRunResponse {
  run: WorkflowRunRecord;
}

export interface WorkflowSqliteTableInfo {
  name: string;
  rowCount: number;
}

export interface WorkflowSqlitePreview {
  columns: string[];
  rows: Record<string, JsonValue>[];
  table: string;
  total: number;
}

export interface WorkflowSqliteInspectResponse {
  preview: WorkflowSqlitePreview | null;
  tables: WorkflowSqliteTableInfo[];
}

export interface TimezoneSettingsResponse {
  timezone: string;
}

export interface UpdateTimezoneRequest {
  timezone: string;
}

export type ThinkingEffort = "low" | "medium" | "high" | "xhigh" | "max";

export interface ThinkingSettings {
  effort: ThinkingEffort;
  enabled: boolean;
}

export interface ThinkingSettingsResponse {
  thinking: ThinkingSettings;
}

export interface UpdateThinkingRequest {
  effort?: ThinkingEffort;
  enabled: boolean;
}

export interface VisionSettings {
  model: string | null;
}

export interface VisionSettingsResponse {
  vision: VisionSettings;
}

export interface UpdateVisionRequest {
  model: string | null;
}

export interface TranscriptionSettings {
  model: string | null;
}

export interface TranscriptionSettingsResponse {
  transcription: TranscriptionSettings;
}

export interface UpdateTranscriptionRequest {
  model: string | null;
}

export interface TranscribeAudioRequest {
  data: string;
  filename?: string;
  mediaType: string;
}

export interface TranscribeAudioResponse {
  text: string;
}

export interface ImageGenerationSettings {
  model: string | null;
}

export interface ImageGenerationSettingsResponse {
  imageGeneration: ImageGenerationSettings;
}

export interface UpdateImageGenerationRequest {
  model: string | null;
}

export interface VideoGenerationSettings {
  model: string | null;
}

export interface VideoGenerationSettingsResponse {
  videoGeneration: VideoGenerationSettings;
}

export interface UpdateVideoGenerationRequest {
  model: string | null;
}

/** Search back-end that replaces the provider-hosted `web_search` tool. */
export type WebSearchProvider =
  | "exa"
  | "firecrawl"
  | "serply"
  | "keenable"
  | "youcom";

export interface WebSearchSettingsResponse {
  apiKeyMasked: string | null;
  /** false means the active LLM provider's own hosted web search is used. */
  configured: boolean;
  endpoint: string | null;
  provider: WebSearchProvider | null;
  savedAvailable?: boolean;
  source?: "environment" | "settings" | "missing";
}

export interface UpdateWebSearchSettingsRequest {
  apiKey?: string;
  endpoint?: string;
  /** null clears the override and restores the built-in hosted search. */
  provider?: WebSearchProvider | null;
}

export interface GenerateImageRequest {
  prompt: string;
  size?: string;
}

export interface GenerateImageResponse {
  data: string;
  mediaType: string;
  model: string;
  revisedPrompt?: string;
  size: string;
  sizeBytes: number;
}

export interface RotateLocalAuthTokenResponse {
  token: string;
}

export interface TelegramSettingsResponse {
  allowedUserIds: number[];
  botTokenMasked: string | null;
  configured: boolean;
  handshakeCode: string | null;
  pairedUserIds: number[];
  profileId: string;
}

export interface TelegramAccessRequestsResponse {
  allowedUsernames: Record<string, string>;
  botUsername: string | null;
  requests: Array<{
    requestedAt: string;
    userId: number;
    username: string | null;
  }>;
}

export interface UpdateTelegramSettingsRequest {
  allowedUserIds?: string;
  botToken?: string;
  pairedUserIds?: string;
  profileId?: string;
}

export interface StartTelegramPairingRequest {
  profileId: string;
}

export interface TelegramPairingStartResponse {
  deepLink: string;
  expiresAt: string;
  pairingId: string;
  qrPayload: string;
  suggestedUsername: string;
}

export interface TelegramPairingStatusResponse {
  botUsername: string | null;
  expiresAt: string;
  ownerUserId: number | null;
  pairingId: string;
  profileId: string;
  status: "waiting" | "ready" | "expired" | "cancelled" | "applied";
}

export interface ApplyTelegramPairingRequest {
  profileId: string;
}

export interface DiscordSettingsResponse {
  allowedUserIds: string[];
  botTokenMasked: string | null;
  configured: boolean;
  handshakeCode: string | null;
  inviteUrl: string | null;
  pairedUserIds: string[];
  profileId: string;
}

export interface TeamsSettingsResponse {
  allowedUserIds: string[];
  clientId: string | null;
  clientSecretConfigured: boolean;
  configured: boolean;
  handshakeCode: string | null;
  handshakeExpiresAt: string | null;
  messagingEndpoint: string | null;
  pairedUserIds: string[];
  profileId: string;
  tenantId: string | null;
}

export interface UpdateTeamsSettingsRequest {
  allowedUserIds?: string;
  clientId?: string;
  clientSecret?: string;
  profileId?: string;
  tenantId?: string;
}

export interface UpdateDiscordSettingsRequest {
  allowedUserIds?: string;
  botToken?: string;
  profileId?: string;
}

export interface SlackSettingsResponse {
  allowedUserIds: string[];
  allowWorkspace: boolean;
  appTokenMasked: string | null;
  botTokenMasked: string | null;
  configured: boolean;
  handshakeCode: string | null;
  pairedUserIds: string[];
  profileId: string;
}

/**
 * Splits typed or pasted Slack member IDs (commas, spaces or new lines) into
 * valid IDs and the pieces that are not IDs. Shared by the dashboard input
 * and the server so both accept exactly the same values.
 */
export interface SlackMemberIdInput {
  ids: string[];
  invalid: string[];
}

export function parseSlackMemberIdInput(raw: string): SlackMemberIdInput {
  const ids = new Set<string>();
  const invalid: string[] = [];

  for (const part of raw.split(/[\s,]+/)) {
    const id = part.trim().toUpperCase();

    if (!id) {
      continue;
    }

    if (/^[UW][A-Z0-9]{6,}$/.test(id)) {
      ids.add(id);
    } else {
      invalid.push(part.trim());
    }
  }

  return { ids: [...ids], invalid };
}

export interface UpdateSlackSettingsRequest {
  allowedUserIds?: string;
  allowWorkspace?: boolean;
  appToken?: string;
  botToken?: string;
}

export interface ComposioSettingsResponse {
  apiKeyMasked: string | null;
  composioReachable: boolean;
  configured: boolean;
  savedAvailable?: boolean;
  source?: "environment" | "settings" | "missing";
}

export interface UpdateComposioSettingsRequest {
  apiKey?: string;
}

export interface ErrorTrackingSettingsResponse {
  configured: boolean;
  dashboardUrl?: string | null;
  dsnMasked: string | null;
  /** Cleared when the DSN changes. */
  lastTest: { at: string; delivered: boolean } | null;
  /** Reports to Nakama's own tracker. Null outside the packaged desktop app. */
  nakamaReports: boolean | null;
  savedAt: string | null;
}

export interface UpdateErrorTrackingSettingsRequest {
  /** Empty string clears the DSN and turns error tracking off. */
  dsn?: string;
  /** Desktop only: turns reports to Nakama's own tracker on or off. */
  nakamaReports?: boolean;
}

/** A crash in the web UI of the desktop app. */
export interface ReportClientErrorRequest {
  message: string;
  name: string;
  stack?: string;
}

export interface SendErrorTrackingTestResponse {
  delivered: boolean;
}

export type NotificationDestinationChannel =
  | "telegram"
  | "discord"
  | "whatsapp";

export type NotificationWebhookLevel = "info" | "success" | "warning" | "error";

export interface TelegramNotificationDestinationConfig {
  chatId: number;
  profileId?: string;
  topicId?: number | null;
}

export interface DiscordNotificationDestinationConfig {
  channelId: string;
  profileId: string;
}

export interface WhatsAppNotificationDestinationConfig {
  profileId: string;
}

export type NotificationDestinationSummary = {
  createdAt: string;
  id: string;
  name: string;
  updatedAt: string;
  webhookPath: string;
} & (
  | { channel: "telegram"; telegram: TelegramNotificationDestinationConfig }
  | { channel: "discord"; discord: DiscordNotificationDestinationConfig }
  | { channel: "whatsapp"; whatsapp: WhatsAppNotificationDestinationConfig }
);

export interface NotificationDestinationWithSecret {
  apiKey: string;
  destination: NotificationDestinationSummary;
}

export interface ListNotificationDestinationsResponse {
  destinations: NotificationDestinationSummary[];
}

export type CreateNotificationDestinationRequest = {
  name: string;
} & (
  | { channel: "telegram"; telegram: TelegramNotificationDestinationConfig }
  | { channel: "discord"; discord: DiscordNotificationDestinationConfig }
  | { channel: "whatsapp"; whatsapp: WhatsAppNotificationDestinationConfig }
);

export type UpdateNotificationDestinationRequest = {
  name: string;
} & (
  | { channel?: "telegram"; telegram: TelegramNotificationDestinationConfig }
  | { channel: "discord"; discord: DiscordNotificationDestinationConfig }
  | { channel: "whatsapp"; whatsapp: WhatsAppNotificationDestinationConfig }
);

export interface RegenerateNotificationDestinationKeyResponse {
  apiKey: string;
  destination: NotificationDestinationSummary;
}

export interface NotificationWebhookRequest {
  body: string;
  level?: NotificationWebhookLevel;
  title?: string;
}

export interface EmailSettingsResponse {
  configured: boolean;
  from: string | null;
  fromName: string | null;
  imapHost: string | null;
  imapPort: number | null;
  imapSecure: boolean | null;
  passwordMasked: string | null;
  savedAvailable?: boolean;
  smtpHost: string | null;
  smtpPort: number | null;
  smtpSecure: boolean | null;
  source?: "environment" | "settings" | "missing";
  username: string | null;
}

export interface UpdateEmailSettingsRequest {
  from?: string;
  fromName?: string;
  imapHost?: string;
  imapPort?: number;
  imapSecure?: boolean;
  password?: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  username?: string;
}

export interface SendEmailTestRequest {
  to?: string;
}

export interface SendEmailTestResponse {
  messageId: string;
  ok: true;
  to: string;
}

/** Cloud browser that agent-browser connects to instead of local Chrome. */
export type AgentBrowserProvider = "kernel";

export interface AgentBrowserStatusResponse {
  apiKeyMasked: string | null;
  installCommand: string;
  installed: boolean;
  nextStep: "install" | null;
  /** null means agent-browser launches Chrome on the Nakama host. */
  provider: AgentBrowserProvider | null;
  ready: boolean;
  statusMessage: string | null;
  version: string | null;
}

/** Live view of the caller's cloud browser; null when none is running. */
export interface SessionBrowserResponse {
  liveViewUrl: string | null;
}

export interface UpdateAgentBrowserSettingsRequest {
  apiKey?: string;
  /** null restores local Chrome. */
  provider?: AgentBrowserProvider | null;
}

export type AgentBrowserInstallEvent =
  | {
      type: "progress";
      message: string;
    }
  | {
      type: "done";
      status: AgentBrowserStatusResponse;
    }
  | {
      type: "error";
      error: string;
    };

export interface WhatsAppAllowedPhoneDetail {
  addedAt: string | null;
  name: string;
}

export interface WhatsAppSettingsResponse {
  allowAnyone: boolean;
  allowedPhoneDetails: Record<string, WhatsAppAllowedPhoneDetail>;
  allowedPhones: string[];
  allowUnpairedGroupMembers: boolean;
  configured: boolean;
  pairedJid: string | null;
  pairingCode: string | null;
  phoneNumberMasked: string | null;
  profileId: string;
  requireGroupMention: boolean;
  singleMessageReplies: boolean;
}

/** The chats one WhatsApp number or group has had with the agent. */
export interface WhatsAppConversation {
  group: boolean;
  id: string;
  /** Name saved for the number in the allowed list. */
  name: string | null;
  /** Digits of the sender's number; null when WhatsApp did not give it. */
  phone: string | null;
  /** Newest first. */
  sessions: SessionSummary[];
}

export interface ListWhatsAppConversationsResponse {
  conversations: WhatsAppConversation[];
  /** True when the read cap left older chats out. */
  truncated: boolean;
}

export interface UpdateWhatsAppSettingsRequest {
  allowAnyone?: boolean;
  /** Display names keyed by phone; an empty name clears it. */
  allowedPhoneNames?: Record<string, string>;
  allowedPhones?: string;
  allowUnpairedGroupMembers?: boolean;
  phoneNumber?: string;
  profileId?: string;
  requireGroupMention?: boolean;
  singleMessageReplies?: boolean;
}

export interface TimezoneCatalogEntry {
  abbreviation: string;
  /** Extra searchable city names (e.g. San Francisco → America/Los_Angeles). */
  aliases?: string[];
  city: string;
  countryCode: string;
  countryName: string;
  id: string;
  label: string;
  offset: string;
  tzName: string;
}

export interface TimezoneCatalogGroup {
  countryCode: string;
  countryName: string;
  timezones: TimezoneCatalogEntry[];
}

export interface ListTimezonesResponse {
  groups: TimezoneCatalogGroup[];
}

export interface ProfileRef {
  id: string;
  name: string;
}

export interface ApiErrorResponse {
  /** Stable machine-readable reason, e.g. `COMPOSIO_CUSTOM_AUTH_REQUIRED`. */
  code?: string;
  error: string;
  profiles?: ProfileRef[];
  totpEnabled?: boolean;
  /** Tokens a failed turn had already spent. They are billable regardless. */
  usage?: ChatTurnUsage;
}

export interface CustomModelEntry {
  /** USD per 1M input tokens served from the provider's prompt cache. */
  cachedInputPerMillionUsd?: number;
  /** Total context the model accepts. Blank falls back to the catalog entry,
   * then to a conservative default, so existing entries keep their behaviour. */
  contextWindow?: number;
  default?: boolean;
  id: string;
  inputPerMillionUsd?: number;
  maxOutputTokens?: number;
  name?: string;
  outputPerMillionUsd?: number;
  /** Upstream wire protocol reported by model discovery, when a provider mixes protocols. */
  recommendedApi?: "chat-completions" | "messages" | "responses";
  supportsThinking?: boolean;
  supportsVision?: boolean;
}

export interface ProviderModelOption {
  contextWindow?: number;
  default?: boolean;
  id: string;
  inputPerMillionUsd?: number;
  maxOutputTokens?: number;
  name: string;
  outputPerMillionUsd?: number;
  /** "acp" for models an ACP agent reports for its chat. */
  provider: ProviderName | "acp";
  providerId?: string;
  providerLabel?: string;
  supportsThinking?: boolean;
  supportsVision?: boolean;
}

export interface OpenRouterRoutingSettings {
  dataCollection?: "allow" | "deny";
  requireParameters?: boolean;
  zdr?: boolean;
}

export interface ProviderInstanceSummary {
  /** The last 4 characters of the saved key, for admins only. */
  apiKeyEnding?: string;
  baseUrl?: string | null;
  /** The connected ChatGPT account's plan, such as `"free"` or `"plus"`. */
  chatgptPlanType?: string;
  createdAt: string;
  customModels?: CustomModelEntry[];
  hasApiKey: boolean;
  hostMode?: OllamaHostMode | null;
  id: string;
  label: string;
  modelCount: number;
  openRouterRouting?: OpenRouterRoutingSettings;
  savedSecretAvailable?: boolean;
  secretEnvName?: string;
  secretSource?: "environment" | "settings" | "missing";
  type: ProviderName;
  wireApi?: WireApi | null;
}

export interface ListProvidersResponse {
  defaultProviderId: string | null;
  providers: ProviderInstanceSummary[];
}

export interface CreateProviderRequest {
  apiKey?: string;
  baseUrl?: string;
  chatgptOAuth?: ChatgptOAuthCredentials;
  customModels?: CustomModelEntry[];
  hostMode?: OllamaHostMode;
  label?: string;
  model?: string;
  openRouterRouting?: OpenRouterRoutingSettings;
  type: ProviderName;
  wireApi?: WireApi;
  xaiOAuth?: XaiOAuthCredentials;
}

export interface CreateProviderResponse {
  defaultProviderId: string;
  initialModel: string;
  provider: ProviderInstanceSummary;
}

export interface UpdateProviderRequest {
  apiKey?: string;
  baseUrl?: string;
  chatgptOAuth?: ChatgptOAuthCredentials;
  customModels?: CustomModelEntry[];
  hostMode?: OllamaHostMode;
  label?: string;
  /** Replaces the routing settings; {} clears request-level overrides. */
  openRouterRouting?: OpenRouterRoutingSettings;
  wireApi?: WireApi;
  xaiOAuth?: XaiOAuthCredentials;
}

export interface UpdateProviderResponse {
  provider: ProviderInstanceSummary;
}

/** What a live check of the saved key found. */
export interface CheckProviderResponse {
  status: "ok" | "rejected" | "needs-key" | "unreachable" | "unchecked";
}

export interface DeleteProviderResponse {
  defaultProviderId: string | null;
}

export interface ModelsResponse {
  baseUrl?: string | null;
  /** Full static model catalog for provider setup and management UIs. */
  catalog?: ProviderModelOption[];
  currentProviderId: string | null;
  customModels?: CustomModelEntry[];
  displayName: string | null;
  models: ProviderModelOption[];
  provider: ProviderName | null;
  providers: ProviderInstanceSummary[];
}

export interface DiscoverModelsRequest {
  apiKey?: string;
  baseUrl?: string;
  hostMode?: OllamaHostMode;
  /** When set, discovery uses the matching remote fetch path (Ollama includes `/api/tags` fallback). */
  provider?: DiscoverModelsProvider;
  providerId?: string;
}

export interface ConfigureProviderRequest {
  apiKey: string;
  baseUrl?: string;
  customModels?: CustomModelEntry[];
  displayName?: string;
  hostMode?: OllamaHostMode;
  model?: string;
  provider: ProviderName;
}

export interface ConfigureProviderResponse {
  currentModel: string;
  displayName: string | null;
  provider: ProviderName;
}

/** A coding agent that runs a profile's chat turns over ACP (stdio). */
export interface AcpAgentConfig {
  args: string[];
  command: string;
}

/** One setting the ACP agent offers for a chat, such as its model or reasoning effort. */
export interface AcpSessionSetting {
  category: string | null;
  currentValue: string;
  id: string;
  name: string;
  options: Array<{ name: string; value: string }>;
}

/** A slash command the ACP agent runs itself, such as Claude Code's `/review`. */
export interface AcpSessionCommand {
  description: string;
  /** Without the leading slash. */
  name: string;
}

export interface AcpSessionCommandsResponse {
  commands: AcpSessionCommand[];
}

export interface AcpSessionSettingsResponse {
  settings: AcpSessionSetting[];
}

/** An agent Nakama ships with, ready to save on a profile. */
export interface AcpAgentPresetSummary {
  agent: AcpAgentConfig;
  id: string;
  label: string;
}

export interface AcpAgentPresetsResponse {
  presets: AcpAgentPresetSummary[];
}

/** The ACP agent presets that can be added as AI providers. */
export const CODING_AGENT_IDS = ["claude", "codex", "opencode"] as const;

export type CodingAgentId = (typeof CODING_AGENT_IDS)[number];

export const CODING_AGENT_LABELS: Record<CodingAgentId, string> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
};

/** A model a coding agent lists, with the effort levels it offers for it. */
export interface CodingAgentModel {
  /** Empty when the model has no effort setting. */
  efforts: Array<{ id: string; name: string }>;
  id: string;
  name: string;
}

/** A coding agent on the server's computer, added as an AI provider. */
export interface CodingAgentProviderSummary {
  /** What a profile saves when it picks one of this agent's models. */
  acpAgent: AcpAgentConfig;
  agent: CodingAgentId;
  createdAt: string;
  /** The models the agent picker shows, in picker order: the newest ones, unless an admin changed them. */
  enabledModelIds: string[];
  label: string;
  /** True for the seconds after an add in which the older models still get their efforts. */
  loadingModels?: boolean;
  /** The effort each model starts with, by model id. */
  modelEfforts: Record<string, string>;
  /** The models the agent listed when it was added. */
  models: CodingAgentModel[];
  /** Why the older models did not get their efforts after the add. */
  modelsError?: string;
}

export interface UpdateCodingAgentProviderRequest {
  enabledModelIds: string[];
  modelEfforts?: Record<string, string>;
}

export interface ListCodingAgentProvidersResponse {
  /** The agents this server can start; only these can be added. */
  installedAgents: CodingAgentId[];
  providers: CodingAgentProviderSummary[];
}

interface CodingAgentPlanLimit {
  /** Such as "5-hour limit" or "Weekly limit". */
  label: string;
  /** ISO time. Null when the agent does not say. */
  resetsAt: string | null;
  usedPercent: number;
}

/** What the agent's own account reports. A null field: the agent does not report it. */
interface CodingAgentPlan {
  accountEmail: string | null;
  credits: number | null;
  extraUsage: boolean | null;
  limits: CodingAgentPlanLimit[];
  planName: string | null;
  updatedAt: string;
}

interface CodingAgentActivity {
  /** The last 30 UTC days, oldest first. `day` is `YYYY-MM-DD`. */
  daily: { day: string; totalTokens: number }[];
  estimatedCostUsd: number;
  sessions7d: number;
  sessionsPrevious7d: number;
  totalTokens: number;
}

/**
 * Coding agent usage for Code mode. A null part has no source on this server
 * yet; the page shows it as not available.
 */
export interface CodingAgentUsageResponse {
  /** One entry for each coding agent added as a provider. */
  accounts: {
    agent: CodingAgentId;
    label: string;
    plan: CodingAgentPlan | null;
  }[];
  /** Coding agent turns of the last 30 days. */
  activity: CodingAgentActivity | null;
  /** The last 30 days by agent. */
  byAgent:
    | {
        agent: CodingAgentId;
        estimatedCostUsd: number;
        label: string;
        sessions: number;
        totalTokens: number;
      }[]
    | null;
  month: OrgLlmQuotaStatusResponse;
  /** Spend this month against the org's spend limit. */
  monthSpend: { limitUsd: number; usedUsd: number } | null;
}

export interface CreateCodingAgentProviderRequest {
  agent: CodingAgentId;
  /** In picker order. Unset: the newest model of each family. */
  enabledModelIds?: string[];
  /** Unset: High for each model that offers it. */
  modelEfforts?: Record<string, string>;
}

/** The models an agent lists now, before it is added. */
export interface CodingAgentModelsResponse {
  enabledModelIds: string[];
  modelEfforts: Record<string, string>;
  models: CodingAgentModel[];
}

export interface ProfileSummary {
  /** Set when chat turns run through an ACP agent. The composer shows the agent's settings. */
  acpAgent?: AcpAgentConfig | null;
  /** Whether this profile may create and execute automations. */
  automationsEnabled?: boolean;
  createdAt: string;
  /** Whether a super agent may create agent groups. */
  groupsEnabled?: boolean;
  hasAvatar: boolean;
  id: string;
  isDefault?: boolean;
  isSuper: boolean;
  mcpServerCount: number;
  model: string | null;
  name: string;
  /** Member who created the agent. null for agents created by platform admins. */
  ownerUserId?: string | null;
  /** false = chat turns get only the agent's own tools, no platform tools. */
  platformToolsEnabled?: boolean;
  sharedAgent?: {
    available: boolean;
    publicationId: string;
    sourceOrgId: string;
    sourceProfileId: string;
  };
  /** false = private to the owner and admins. */
  sharedWithTeam?: boolean;
  /** null = inherit org default; true/false = force consolidate on/off for this profile */
  skillsCuratorConsolidateEnabled?: boolean | null;
  /** null = inherit org default; true/false = force post-turn review on/off for this profile */
  skillsPostTurnReview?: boolean | null;
  /** null = inherit org default; true/false = force gate on/off for this profile */
  skillsWriteApproval?: boolean | null;
  soulActive: boolean;
  /** Effort for this agent's chats. Null follows the install effort. */
  thinkingEffort?: ThinkingEffort | null;
  toolCount: number;
  updatedAt: string;
}

export interface ProfileDetail extends ProfileSummary {
  mcpServers: McpServerSummary[];
  publishedSkills?: PublishedSkillSummary[];
  skills: SkillSummary[];
  systemPrompt: string;
  tools: ToolSummary[];
}

export interface SkillUsageSummary {
  lastPatchedAt: string | null;
  lastUsedAt: string | null;
  lastViewedAt: string | null;
  patchCount: number;
  useCount: number;
  viewCount: number;
}

export type SkillCreatedBy = "agent" | "human" | "bundled";

export interface SkillSummary {
  createdAt: string;
  createdBy: SkillCreatedBy;
  description: string;
  disableModelInvocation: boolean;
  enabled: boolean;
  hasTool: boolean;
  id: string;
  name: string;
  /** null means shared across organizations. */
  orgId?: string | null;
  pluginId?: string | null;
  pluginKey?: string | null;
  sourcePath: string;
  updatedAt: string;
  usage?: SkillUsageSummary;
}

export interface SkillDetail extends SkillSummary {
  body: string;
  scriptIssues: SkillScriptIssue[];
}

export interface ListSkillsResponse {
  publishedSkills?: PublishedSkillSummary[];
  skills: SkillSummary[];
}

export interface PublishedSkillSummary extends Pick<
  SkillSummary,
  | "createdAt"
  | "createdBy"
  | "description"
  | "disableModelInvocation"
  | "enabled"
  | "hasTool"
  | "id"
  | "name"
  | "updatedAt"
> {
  publicationId: string;
  scope: "parent";
  sourceOrganization: { id: string; name: string };
}

export interface SkillResponse {
  skill: SkillDetail;
}

export interface PublishedSkillResponse {
  skill: PublishedSkillSummary & { body: string };
}

export interface SkillFilesResponse {
  files: { path: string; type: "file" | "directory" }[];
  truncated: boolean;
}

export interface SkillFileResponse {
  content: string | null;
  image?: { mediaType: string; dataBase64: string };
  path: string;
  unavailableReason?: string;
}

export interface AssignSkillRequest {
  skillId: string;
}

export interface MoveProfileRequest {
  organizationId: string;
}

export interface CloneProfileRequest {
  /** Optional explicit id; otherwise a unique slug of the name. */
  id?: string;
  /** Defaults to `{source name} (copy)`. */
  name?: string;
}

export interface CreateSkillRequest {
  body?: string;
  description: string;
  disableModelInvocation?: boolean;
  name: string;
  profileId?: string;
  /** Scripts the skill ships that should load as tools, relative to its directory. */
  scripts?: string[];
}

export interface InstallSkillRequest {
  command?: string;
  profileId: string;
  url?: string;
  zipBase64?: string;
}

export interface SkillsMarketplaceSkill {
  installs: number;
  name: string;
  skillId: string;
  source: string;
}

export interface SkillsMarketplaceResponse {
  skills: SkillsMarketplaceSkill[];
}

export type MarketplaceListingKind = "agent" | "plugin";

/** What an agent listing expects the installer to have, by name. */
export interface MarketplaceAgentContents {
  composioToolkitSlugs: string[];
  mcpServerNames: string[];
  model: string | null;
  packSha256: string;
  skillNames: string[];
  toolNames: string[];
}

/** The npm package a plugin listing installs, pinned to the reviewed bytes. */
export interface MarketplacePluginContents {
  integrity: string;
  minNakamaVersion: string | null;
  packageName: string;
  pluginId: string;
  version: string;
}

export interface MarketplaceListing {
  agent: MarketplaceAgentContents | null;
  category: string;
  description: string;
  /** The reviewed plugin has its own logo. */
  hasLogo: boolean;
  installCount: number;
  kind: MarketplaceListingKind;
  name: string;
  /** Published by the Nakama team. The publisher name alone does not prove it. */
  official: boolean;
  plugin: MarketplacePluginContents | null;
  publisherName: string;
  slug: string;
  summary: string;
  updatedAt: string;
  version: string;
}

export interface MarketplaceListingsResponse {
  listings: MarketplaceListing[];
  /** Where publishers submit an agent or a plugin for review. */
  submitUrl: string;
}

/** Where this install's marketplace lives. */
export interface MarketplaceInfoResponse {
  /** Where publishers submit an agent or a plugin for review. */
  submitUrl: string;
}

export interface MarketplaceListingResponse {
  listing: MarketplaceListing;
}

export interface MarketplaceInstallPreviewResponse {
  listing: MarketplaceListing;
  /** Agent only: tools, skills and connections the pack names that this workspace lacks. */
  skippedAssignments: ProfilePackSkippedItem[];
}

export interface MarketplaceInstallResponse {
  kind: MarketplaceListingKind;
  listing: MarketplaceListing;
  /** Plugin only. The plugin is added to the workspace turned off. */
  pluginId?: string;
  /** Agent only. */
  profileId?: string;
  skippedAssignments: ProfilePackSkippedItem[];
}

export interface SkillInstallPreviewResponse {
  description: string;
  estimatedTokens: number;
  files: { executable: boolean; path: string }[];
  name: string;
}

export interface PatchSkillRequest {
  body?: string;
  description?: string;
  disableModelInvocation?: boolean;
  /** Optional change note, shown as the version title. */
  note?: string;
}

export interface SyncSkillsResponse {
  created: number;
  discovered: number;
  updated: number;
}

export type McpServerStatus =
  | "connected"
  | "disconnected"
  | "error"
  /** Waiting for someone to approve the server's OAuth sign-in in a browser. */
  | "needs_auth";

export type McpTransport = "http" | "stdio";

export interface McpHttpConfig {
  headers?: Record<string, string>;
  url: string;
}

export interface McpStdioConfig {
  args?: string[];
  command: string;
  env?: Record<string, string>;
}

export type McpServerConfig = McpHttpConfig | McpStdioConfig;

export interface CachedMcpToolSummary {
  description: string;
  inputSchema?: unknown;
  name: string;
}

export interface McpServerSummary {
  assignedProfileCount?: number;
  createdAt: string;
  enabled: boolean;
  id: string;
  lastError: string | null;
  name: string;
  status: McpServerStatus;
  toolCount: number;
  transport: McpTransport;
  updatedAt: string;
}

export interface McpServerDetail extends McpServerSummary {
  cachedTools: CachedMcpToolSummary[];
  config: McpServerConfig;
  /** Authenticated by a browser sign-in rather than by headers. */
  usesOAuth: boolean;
}

export interface ListMcpServersResponse {
  servers: McpServerSummary[];
}

export interface McpServerResponse {
  /**
   * Present when the server needs a browser sign-in before it can connect.
   * Open it, approve, and the OAuth callback finishes the connection.
   */
  authorizationUrl?: string;
  server: McpServerDetail;
}

export interface CreateMcpServerRequest {
  config: McpServerConfig;
  connect?: boolean;
  enabled?: boolean;
  name: string;
  /** When testing an existing server, merges blank header/env values with stored secrets. */
  serverId?: string;
  /** Start the browser sign-in even when the server answers without credentials. */
  signIn?: boolean;
  transport: McpTransport;
}

export interface UpdateMcpServerRequest {
  config?: McpServerConfig;
  enabled?: boolean;
  name?: string;
  transport?: McpTransport;
}

export interface AssignMcpServerRequest {
  serverId: string;
}

export interface TestMcpServerResponse {
  error?: string;
  ok: boolean;
  /** The server answers 401 and advertises OAuth: sign-in, not a broken config. */
  requiresAuthorization?: boolean;
  toolCount: number;
  tools: CachedMcpToolSummary[];
}

export interface McpRegistryRemoteHeader {
  description?: string;
  isRequired?: boolean;
  isSecret?: boolean;
  name: string;
  value?: string;
}

export interface McpRegistryRemote {
  headers?: McpRegistryRemoteHeader[];
  type: string;
  url: string;
}

export interface McpRegistryServer {
  description?: string;
  name: string;
  remotes: McpRegistryRemote[];
  transport: string;
}

export interface McpRegistrySearchResponse {
  servers: McpRegistryServer[];
}

export interface ToolSummary {
  description: string;
  handlerType: string;
  id: string;
  name: string;
  pluginId?: string | null;
  pluginKey?: string | null;
}

export interface ToolDetail extends ToolSummary {
  createdAt: string;
  handlerConfig: unknown;
  /** Resolved JSON Schema for javascript tools (module export or handlerConfig). */
  parameters?: JsonSchema;
  publicationId?: string;
  scope?: "parent";
  sourceOrganization?: { id: string; name: string };
  updatedAt: string;
}

export interface ToolResponse {
  tool: ToolDetail;
}

export interface ToolSourceResponse {
  content: string;
  language: "javascript" | "python" | "typescript";
  path: string;
}

export interface ListProfilesResponse {
  profiles: ProfileSummary[];
}

export interface ProfileResponse {
  profile: ProfileDetail;
}

export interface CreateProfileWithSuperNakamaRequest {
  name?: string;
  prompt: string;
}

export interface CreateProfileRequest {
  id?: string;
  isSuper?: boolean;
  model?: string | null;
  name: string;
  soulFiles?: {
    "SOUL.md"?: string;
    "STYLE.md"?: string;
    "INSTRUCTIONS.md"?: string;
    "MEMORY.md"?: string;
  };
  systemPrompt?: string;
}

export interface UpdateProfileRequest {
  /** Platform admins only: the agent runs as a process on the server host. */
  acpAgent?: AcpAgentConfig | null;
  automationsEnabled?: boolean;
  groupsEnabled?: boolean;
  model?: string | null;
  name?: string;
  platformToolsEnabled?: boolean;
  /** Owner or admin: false keeps the agent private to its owner. */
  sharedWithTeam?: boolean;
  skillsCuratorConsolidateEnabled?: boolean | null;
  skillsPostTurnReview?: boolean | null;
  skillsWriteApproval?: boolean | null;
  soulFiles?: {
    "SOUL.md"?: string;
    "STYLE.md"?: string;
    "INSTRUCTIONS.md"?: string;
    "MEMORY.md"?: string;
  };
  systemPrompt?: string;
  /** Null goes back to the install thinking effort. */
  thinkingEffort?: ThinkingEffort | null;
}

export type ProfileChangeSource =
  | "dashboard"
  | "super_nakama"
  | "skill_manage"
  | "pack_import";

export type ProfileChangeField =
  | "system_prompt"
  | "soul.soul"
  | "soul.style"
  | "soul.instructions"
  | "soul.memory"
  | "tools"
  | "skills"
  | "mcp"
  | "pack_import";

export interface ProfileChangeEvent {
  actorName?: string | null;
  actorUserId: string | null;
  afterValue: string | null;
  assignmentChanges?: {
    added: Array<{ id: string; name: string | null }>;
    removed: Array<{ id: string; name: string | null }>;
  };
  assignmentNames?: Record<string, string | null>;
  beforeValue: string | null;
  createdAt: string;
  field: ProfileChangeField;
  id: string;
  orgId: string;
  profileId: string;
  source: ProfileChangeSource;
}

export interface SkillVersion {
  actorName: string | null;
  content: string;
  createdAt: string;
  id: string;
  /** "original" is the content saved before the first tracked change. */
  kind: "created" | "original" | "restored" | "updated";
  note: string | null;
  source: ProfileChangeSource | null;
  version: number;
}

/** A pending skill proposal, shown as the SKILL.md it would produce. */
export interface PendingSkillVersion {
  content: string;
  createdAt: string;
  id: string;
  proposedByName: string | null;
}

export interface ListSkillVersionsResponse {
  /** SKILL.md on disk; the base for pending diffs. */
  currentContent: string;
  /** Newest first. */
  pending: PendingSkillVersion[];
  /** Newest first. */
  versions: SkillVersion[];
}

export interface ListProfileChangeHistoryResponse {
  events: ProfileChangeEvent[];
}

export interface CreateToolRequest {
  description: string;
  handlerConfig?: unknown;
  handlerType?: string;
  name: string;
}

export interface ToolCredentialStatus {
  configured: boolean;
  /** Present when the tool declares handlerConfig.env. */
  env?: {
    configured: boolean;
    name: string;
    secret: boolean;
    /** Only for non-secret variables. */
    value?: string;
  }[];
  envName: string;
  savedAvailable: boolean;
  source: "environment" | "settings" | "missing";
}

export interface ToolSetupPlan {
  createdAt?: string;
  description: string;
  id: string;
  name: string;
  plan: string;
  profileId?: string;
  requiresApiKey: boolean;
  sessionId: string;
  status: "pending" | "approved" | "ready" | "rejected";
  toolId?: string;
}

export interface ListToolsResponse {
  tools: ToolDetail[];
}

export interface AssignToolRequest {
  toolId: string;
}

export interface RunToolRequest {
  parameters: Record<string, JsonValue>;
}

export interface RunToolResponse {
  error?: string;
  ok: boolean;
  result?: unknown;
}

export interface SuggestToolParamsRequest {
  prompt: string;
}

export interface SuggestToolParamsResponse {
  parameters: Record<string, JsonValue>;
}

import type { SoulFileStatus, SoulStackFiles } from "./soul/types";

export type { SoulFileStatus, SoulStackFiles } from "./soul/types";

export interface SoulStatusResponse {
  active: boolean;
  contents?: SoulStackFiles;
  directory: string;
  files: SoulFileStatus;
  profileId?: string;
}

export interface InitSoulResponse {
  created: string[];
  directory: string;
  profileId?: string;
}

export interface SoulStackResponse {
  directory: string;
  files: SoulStackFiles;
  loaded: string[];
  profileId?: string;
}

export interface UpdateSoulFileRequest {
  content: string;
}

/** Who saved an artifact. Absent when no owner was recorded (older files, shell writes). */
export interface ArtifactCreator {
  channel: string | null;
  createdAt: string;
  userId: string | null;
  userName: string | null;
}

export interface ArtifactFile {
  createdBy?: ArtifactCreator;
  filename: string;
  mimeType: string;
  path: string;
  sizeBytes: number;
  updatedAt: string;
}

export interface WorkspaceEntry extends ArtifactFile {
  kind: "file" | "directory";
}

export interface SetFilePinnedRequest {
  path: string;
  pinned: boolean;
}

export interface RenameWorkspaceEntryRequest {
  newName: string;
  path: string;
}

export interface ListWorkspaceFilesResponse {
  entries: WorkspaceEntry[];
}

export interface ListArtifactsOptions {
  folder?: string;
  limit?: number;
  offset?: number;
}

export interface ListArtifactsResponse {
  artifacts: ArtifactFile[];
  directory: string;
  limit?: number;
  offset?: number;
  profileId: string;
  total: number;
}

export interface UpdateArtifactRequest {
  content: string;
}

export interface UpdateArtifactResponse {
  filename: string;
  profileId: string;
  sizeBytes: number;
  updatedAt: string;
}

export interface DeleteArtifactResponse {
  deleted: boolean;
  filename: string;
  profileId: string;
}

export interface PublishArtifactShareRequest {
  /** Public web origin for minting share URLs (workers; browsers send Origin). */
  clientOrigin?: string;
  path: string;
}

export interface PublishArtifactShareResponse {
  id: string;
  refreshed: boolean;
  sharePath: string;
  shareUrl: string | null;
  token: string;
  webPublicUrlConfigured: boolean;
}

export interface ArtifactShareStatusResponse {
  active: boolean;
  createdAt: string;
  id: string;
  sharePath: string;
  shareUrl: string | null;
  webPublicUrlConfigured: boolean;
}

export interface RevokeArtifactShareResponse {
  id: string;
  revoked: boolean;
}

export interface PublicArtifactShareResponse {
  filename: string;
  inlineAllowed: boolean;
  mimeType: string;
  sizeBytes: number;
}

export type KnowledgeBaseDocumentStatus = "ready" | "failed";

export type KnowledgeBaseDuplicateAction = "error" | "skip" | "replace";

export type KnowledgeBaseUploadOutcome = "created" | "skipped" | "replaced";

export interface KnowledgeBaseDocument {
  /** SHA-256 hex of the stored file bytes. Optional on legacy manifests. */
  contentHash?: string;
  error?: string;
  filename: string;
  id: string;
  mediaType: string;
  /** Absent in legacy profile responses; new responses may identify ownership. */
  scope?: "organization" | "profile";
  sizeBytes: number;
  status: KnowledgeBaseDocumentStatus;
  uploadedAt: string;
}

export interface KnowledgeBaseSource {
  description: string;
  enabled: boolean;
  id: string;
  inherited: boolean;
  kind: "url";
  title: string;
  url: string;
}

export interface PublishedKnowledgeBaseDocument extends Pick<
  KnowledgeBaseDocument,
  "id" | "filename" | "mediaType" | "sizeBytes" | "status" | "uploadedAt"
> {
  publicationId: string;
  scope: "parent";
  sourceOrganization: { id: string; name: string };
}

export interface ListKnowledgeBaseResponse {
  documents: KnowledgeBaseDocument[];
  profileId: string;
  publishedDocuments?: PublishedKnowledgeBaseDocument[];
  sources: KnowledgeBaseSource[];
}

export interface UploadKnowledgeBaseRequest {
  document: DocumentAttachment;
  /** Default `error` — reject duplicates so clients can warn / choose skip or replace. */
  onDuplicate?: KnowledgeBaseDuplicateAction;
}

export interface UploadKnowledgeBaseResponse {
  document: KnowledgeBaseDocument;
  outcome: KnowledgeBaseUploadOutcome;
  profileId: string;
}

export interface ImportKnowledgeBaseZipRequest {
  zipBase64: string;
}

export interface ImportKnowledgeBaseZipEntry {
  documentId?: string;
  filename: string;
  match?: "content_hash" | "name_size";
  outcome: "created" | "duplicate" | "unsupported" | "error";
  reason?: string;
  status?: KnowledgeBaseDocumentStatus;
}

export interface ImportKnowledgeBaseZipResponse {
  entries: ImportKnowledgeBaseZipEntry[];
  profileId: string;
  totals: {
    created: number;
    duplicate: number;
    unsupported: number;
    error: number;
    failedExtraction: number;
  };
}

export interface DeleteKnowledgeBaseResponse {
  deleted: boolean;
  documentId: string;
  profileId: string;
}

/** Organization documents are shared, so their responses carry no profile id. */
export interface UploadOrganizationKnowledgeBaseResponse {
  document: KnowledgeBaseDocument;
  outcome: KnowledgeBaseUploadOutcome;
}

export interface DeleteOrganizationKnowledgeBaseResponse {
  deleted: boolean;
  documentId: string;
}

export interface UserContextStatusResponse {
  active: boolean;
  content?: string;
}

export interface UpdateUserContextRequest {
  content: string;
}

export interface InitUserContextResponse {
  created: boolean;
}

export type ProviderName =
  | "openai"
  | "anthropic"
  | "openrouter"
  | "gemini"
  | "deepseek"
  | "netra"
  | "doubao"
  | "mistral"
  | "perplexity"
  | "cerebras"
  | "fireworks"
  | "ollama"
  | "openai_compatible"
  | "opencode_go"
  | "command_code"
  | "cloudflare"
  | "chatgpt"
  | "xai_oauth"
  | "minimax"
  | "minimax_cn"
  | "moonshot"
  | "moonshot_cn"
  | "zhipu"
  | "zhipu_cn"
  | "xai"
  | "groq"
  | "cheaper_inference"
  | "standardcompute"
  | "api_route"
  | "together"
  | "xiaomi"
  | "meta"
  | "qwen"
  | "qwen_cn"
  | "vercel_ai_gateway"
  | "nakama_cloud";

export interface ChatgptOAuthCredentials {
  accessToken: string;
  accountId: string;
  expiresAt: string;
  refreshToken: string;
}

export interface ChatgptOAuthDeviceStartResponse {
  intervalSeconds: number;
  sessionId: string;
  userCode: string;
  verificationUri: string;
}

export interface ChatgptOAuthDeviceCompleteRequest {
  sessionId: string;
}

export interface ChatgptOAuthDeviceCompleteResponse {
  chatgptOAuth: ChatgptOAuthCredentials;
  models?: CustomModelEntry[];
}

export type OllamaHostMode = "local" | "cloud";

/**
 * Which OpenAI API an endpoint speaks. Some hosts serve `/responses` only, so
 * this is a property of the endpoint and cannot be inferred from the model id.
 */
export type WireApi = "chat" | "responses";

export type GenerateTextFormat = "json" | "text";

export interface GenerateTextInput {
  /** Defaults to `json` for structured automation drafts. Use `text` for plain prose. */
  format?: GenerateTextFormat;
  prompt: string;
  system: string;
}

export type JsonSchema = {
  $schema?: string;
  additionalProperties?: boolean | JsonSchema;
  description?: string;
  enum?: Array<string | number | boolean>;
  exclusiveMaximum?: number | boolean;
  exclusiveMinimum?: number | boolean;
  items?: JsonSchema;
  maximum?: number;
  minimum?: number;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  type?: string | string[];
};

export interface LlmToolDefinition {
  description: string;
  name: string;
  parameters: JsonSchema;
}

export interface ToolCall {
  arguments: Record<string, JsonValue>;
  id: string;
  name: string;
}

export type ChatMessage =
  | { role: "user"; content: string | MessageContentPart[]; promptId?: string }
  | {
      role: "assistant";
      content: string;
      /** Model reasoning trace for display; not sent as plain assistant text to providers. */
      thinking?: string;
      /** Observed reasoning stream time, excluding answer generation. */
      thinkingDurationMs?: number;
      summary?: boolean;
      toolCalls?: ToolCall[];
      /** Provider-specific assistant payload for multi-turn replay (Anthropic blocks, OpenAI response items). */
      providerContent?: unknown[];
      /** Tokens and estimated cost of the LLM call that produced this message. */
      usage?: ChatUsage;
    }
  | {
      role: "tool";
      toolGroupId?: string;
      toolCallId: string;
      name: string;
      content: string;
      /** Visual tool output, kept separate from the JSON/text result. */
      attachments?: MessageContentPart[];
      toolStartedAt?: number;
      toolCompletedAt?: number;
    };

export interface ChatUsage {
  /**
   * Input tokens the provider served from its prompt cache. A subset of
   * `inputTokens`, so never add the two together.
   */
  cachedInputTokens?: number;
  /** Absent when the model has no known pricing. */
  costUsd?: number;
  /** True when input/output tokens were estimated rather than reported by the provider. */
  estimated?: boolean;
  inputTokens: number;
  /** The model that served this call, so a turn spanning two can be split. */
  modelId?: string;
  outputTokens: number;
  totalTokens: number;
}

/**
 * What one turn actually cost, as the provider counted it. Separate from
 * `ChatContextUsage`, which is context window occupancy: that re-counts the
 * system prompt and the tool definitions on every message and folds input and
 * output into one number, so it is the wrong basis for billing.
 */
export interface ChatTurnUsage {
  cachedInputTokens: number;
  /** One entry per provider call, in the order they ran. */
  calls: ChatUsage[];
  /** Absent when any call in the turn has no known pricing. */
  costUsd?: number;
  /** True when any call's tokens were estimated rather than reported. */
  estimated: boolean;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface ChatCompletionResult {
  assistantMessage: Extract<ChatMessage, { role: "assistant" }>;
  /**
   * Tool steps the provider already ran and finished. They are saved to history
   * as tool results and are not run again.
   */
  completedToolCalls?: Array<{
    call: ToolCall;
    result: unknown;
    /** Text the agent wrote just before this step. */
    textBefore?: string;
  }>;
  content: string;
  toolCalls: ToolCall[];
  /**
   * The provider stopped because the reply reached its output token limit, so
   * the text or the last tool call may be cut off.
   */
  truncated?: boolean;
  usage?: ChatUsage;
}

export interface GenerateTextResult {
  content: string;
  usage?: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
}

export interface ProviderChatOptions {
  thinking?: {
    enabled: boolean;
    effort?: ThinkingEffort;
  };
  /** Use the active provider's hosted web search instead of executing web_search locally. */
  webSearch?: boolean;
}

export interface GenerateChatInput {
  messages: ChatMessage[];
  providerOptions?: ProviderChatOptions;
  /**
   * Aborts the upstream request when the caller cancels the turn. Providers must
   * pass it to their HTTP client, otherwise a cancelled chat keeps streaming and
   * billing until the model finishes.
   */
  signal?: AbortSignal;
  system: string;
  tools?: LlmToolDefinition[];
}

export interface StreamChatHandlers {
  onChunk: (delta: string) => void;
  /** The provider sent nothing, and the same request runs again. */
  onRetry?: () => void;
  onThinking?: (delta: string) => void;
  onToolEnd?: (event: {
    toolCallId: string;
    tool: string;
    result: unknown;
    images?: ImageAttachment[];
  }) => void;
  onToolInputDelta?: (event: {
    toolCallId: string;
    tool: string;
    delta: string;
    accumulatedArguments?: string;
  }) => void;
  onToolStart?: (event: {
    toolCallId: string;
    tool: string;
    input: Record<string, JsonValue>;
  }) => void;
}

export interface ProviderClient {
  generateChat(input: GenerateChatInput): Promise<ChatCompletionResult>;
  generateText(input: GenerateTextInput): Promise<GenerateTextResult>;
  /** "acp" for chat turns run by an ACP agent (see providers/acp). */
  name: ProviderName | "acp";
  streamChat(
    input: GenerateChatInput,
    handlers: StreamChatHandlers
  ): Promise<ChatCompletionResult>;
}

export interface ToolContext {
  /** Nesting depth for sub-agent execution (0 = parent, 1 = child). */
  agentDepth?: number;
  /**
   * Atomically reserves quota before a new LLM invocation. The reservation is
   * a hold, not a charge: call the returned function once the call settles.
   */
  assertCanStartLlmTurn?: (
    reservedTokens: number
  ) => Promise<() => Promise<void>>;
  automationId?: string;
  automationRunId?: string;
  /** Present only in chats that run on this computer. */
  backgroundJobs?: BackgroundJobAccess;
  /**
   * The plugin action whose host call started this run. A plugin tool run with
   * it gets this actor, and cannot start further plugin tools.
   */
  callerPlugin?: { actorId: string; pluginId: string };
  /** Checks live access to organization documents attached to this profile. */
  canReadOrganizationKnowledge?: () => Promise<boolean>;
  /** Session channel when known (used for interactive-only tool gates). */
  channel?: AgentChannel;
  /** Browser origin for OAuth callbacks during this tool run. */
  clientOrigin?: string;
  /** Local CLI launch directory for shell commands, including coding agents. */
  codingWorkspaceRoot?: string;
  /** Images attached to the current user message, as scoped stored references. */
  currentChatImages?: Array<
    Pick<
      Extract<MessageContentPart, { type: "image_ref" }>,
      "attachmentId" | "mediaType"
    >
  >;
  /** Emits concise live status lines while a sub-agent child loop runs (parent web UI). */
  emitSubAgentActivity?: (label: string, sessionId?: string) => void;
  /**
   * When true (save_artifact is in the session tool list), write_file and delete_file
   * refuse paths under artifacts/ so every saved artifact goes through save_artifact
   * and gets an owner row, and an existing one is never deleted to reuse its name.
   */
  forbidArtifactFileWrites?: boolean;
  /**
   * When true (a cognito session), write_file / write_docx / edit_file / delete_file
   * refuse MEMORY.md and memory-archive/YYYY-MM.md under the profile workspace, so a
   * chat that leaves no trace cannot leave one through the file tools either.
   */
  forbidMemoryWrites?: boolean;
  /**
   * When true (skill_manage is in the session tool list, or platform tools are off), write_file / edit_file / delete_file
   * refuse paths matching skills/<name>/SKILL.md under the profile workspace.
   */
  forbidProfileSkillMarkdownWrites?: boolean;
  /** Platform admin flag for Super Nakama bind checks (same as HTTP ProfileAccess). */
  isPlatformAdmin?: boolean;
  listPublishedKnowledgeDocuments?: () => Promise<
    PublishedKnowledgeBaseDocument[]
  >;
  /** Loads a provider-neutral document/image reference scoped to this execution. */
  loadAttachment?: LoadAttachmentBytes;
  /** Host-owned memory storage; file guards run before these callbacks. */
  memoryFiles?: {
    read(path: string, content: string): Promise<string>;
    write(path: string, content: string): Promise<void>;
    remove(path: string): Promise<void>;
  };
  /** Invalidates the cached skills catalog after a live skill mutation. */
  onSkillCatalogChange?: () => void;
  /**
   * Returns a reminder when the session still has open todos, else null. The
   * chat loop uses it to keep the model working instead of ending the turn.
   */
  openTodosReminder?: () => Promise<string | null>;
  orgId?: string;
  /** Org role of the invoking user. Org-memory tools gate on this; undefined means deny-by-default. */
  orgRole?: OrgRole;
  planMode?: boolean;
  profileId?: string;
  /** Reads assigned parent skill files after live server publication checks. */
  readPublishedSkillFile?: (
    publicationId: string,
    filePath: string,
    maxBytes: number
  ) => Promise<Uint8Array>;
  recordSessionToolStep?: (step: {
    completedAt: string;
    outcome: "success" | "error" | "cancelled";
    startedAt: string;
    toolName: string;
  }) => Promise<void>;
  /** Records what the provider actually charged for one request. */
  recordTurnUsage?: (turn: {
    estimated: boolean;
    inputTokens: number;
    outputTokens: number;
    /** Counts as one turn when not set. */
    turns?: number;
  }) => void;
  searchKnowledge?: (input: {
    query: string;
    filename?: string;
    maxResults: number;
    regex: boolean;
  }) => Promise<{
    matches: { file: string; line: number; text: string }[];
    truncated: boolean;
  } | null>;
  sessionId?: string;
  /** Agent group folder the file tools may also read and write (absolute path). */
  sharedDir?: string;
  /** Aborts when the caller cancels the turn. Long-running tools should stop their work on it. */
  signal?: AbortSignal;
  /**
   * Present only in a cognito session. Attachments there have no `sessions`
   * row to reference, so they are written with a null session_id and their
   * ids reported here, which is the only handle on them for cleanup.
   */
  trackEphemeralAttachment?: (attachmentId: string) => void;
  userId?: string;
  /** Verified WhatsApp identity for the current inbound message. */
  whatsappMessage?: {
    chatJid: string;
    fromMe: boolean;
    isGroup: boolean;
    senderJid: string;
    senderJids: string[];
  };
  workflowId?: string;
  workflowRunId?: string;
  /** Profile workspace root (~/.nakama/orgs/{orgId}/profiles/{profileId}/). */
  workspaceRoot?: string;
}

export interface ToolDefinition<Input = unknown, Output = unknown> {
  /** Rechecked before a deferred tool is returned by discovery. */
  canDiscover?: (context: ToolContext) => Promise<boolean>;
  description: string;
  /** Assigned tools in this group are loaded through discovery. */
  discoveryGroup?: string;
  /** What the group is for, shown beside it in the discovery catalog. */
  discoveryHint?: string;
  /** Plugins default to one turn; MCP discoveries can last for the session. */
  discoveryScope?: "session";
  /**
   * When true, the LLM provider runs this tool itself and `run` is never
   * called. Only `web_search` uses it today: the built-in stub is hosted, a
   * custom search back-end is not. Undefined is treated as local.
   */
  hosted?: boolean;
  name: string;
  /** When true, this tool may run concurrently with other parallelSafe tools in the same turn. */
  parallelSafe?: boolean;
  parameters?: JsonSchema;
  /**
   * Set from an MCP server's `readOnlyHint`. A regression rerun runs only
   * these and its allowlisted tools.
   */
  readOnly?: boolean;
  run(input: Input, context: ToolContext): Promise<Output>;
}

export const COMPOSIO_TOOLKIT_SLUG_PATTERN = /^[a-z0-9_-]+$/;

export type ComposioOrgToolkitStatus = "disabled" | "enabled";

export type ComposioUserConnectionStatus =
  | "oauth_in_progress"
  | "connected"
  | "error";

export type ComposioToolErrorCode =
  | "COMPOSIO_CUSTOM_AUTH_REQUIRED"
  | "COMPOSIO_NOT_CONNECTED"
  | "COMPOSIO_TRANSIENT"
  | "COMPOSIO_POLICY";

export interface ComposioCachedToolSummary {
  description: string;
  inputSchema: Record<string, JsonValue>;
  name: string;
  slug: string;
}

export interface ComposioToolkitSummary {
  cachedTools: ComposioCachedToolSummary[];
  displayName: string;
  id: string;
  lastError: string | null;
  status: ComposioOrgToolkitStatus;
  toolkitSlug: string;
  updatedAt: string;
}

export interface ComposioUserConnectionSummary {
  id: string;
  lastError: string | null;
  status: ComposioUserConnectionStatus;
  toolkitId: string;
  toolkitSlug: string;
  updatedAt: string;
}

/** One step a new user can take to get their agent ready for their goal. */
export type SetupChecklistItem =
  | { kind: "connect_toolkit"; title: string; toolkitSlug: string }
  | { kind: "enable_skill"; skillId: string; title: string }
  | { kind: "write_context"; scope: "org"; title: string };

export interface SetupChecklistRequest {
  /** The agent the user is about to chat with; skill items target it. */
  profileId: string;
}

export interface SetupChecklistResponse {
  /** USER.md "Help with", or the goal read from the rest of the context. */
  goal: string | null;
  items: SetupChecklistItem[];
}

export interface ComposioCatalogToolkitSummary {
  description: string | null;
  logoUrl: string | null;
  name: string;
  slug: string;
}

export interface ListComposioToolkitsResponse {
  catalog: ComposioCatalogToolkitSummary[];
  catalogError: string | null;
  /** @deprecated Use composioReachable. */
  composioAvailable: boolean;
  /** Nakama can reach the Composio API with the saved key. */
  composioReachable: boolean;
  /** A Composio project API key is saved on this server. */
  configured: boolean;
  orgToolkits: ComposioToolkitSummary[];
  userConnections: ComposioUserConnectionSummary[];
}

export interface EnableComposioToolkitRequest {
  toolkitSlug: string;
}

export interface ComposioConnectRequest {
  /** Browser origin for OAuth callback (e.g. http://localhost:3003). */
  callbackOrigin?: string;
  /** Path on this site to land on after sign-in, e.g. `/profiles?profile=…`. */
  returnTo?: string;
}

export interface ComposioConnectResponse {
  redirectUrl: string;
}

/** Composio has no managed OAuth app for the toolkit, for example Google Forms. */
export const COMPOSIO_CUSTOM_AUTH_REQUIRED = "COMPOSIO_CUSTOM_AUTH_REQUIRED";

export interface ProfileComposioToolkitAssignment {
  allowedActions: string[] | null;
  toolkitId: string;
  toolkitSlug: string;
}

export interface ListProfileComposioToolkitsResponse {
  assignments: ProfileComposioToolkitAssignment[];
}

export interface UpdateProfileComposioToolkitsRequest {
  assignments: Array<{
    toolkitId: string;
    allowedActions?: string[] | null;
  }>;
}

export interface ComposioToolErrorResult {
  code: ComposioToolErrorCode;
  error: string;
  toolkitSlug?: string;
}

export interface PluginReleaseSummary {
  createdAt: string;
  digest: string;
  manifest: PluginManifest;
  pluginId: string;
  /** Missing in older exports; treat as legacy provenance. */
  source?: "legacy" | "npm" | "official" | "local" | "agent";
  version: string;
}

export interface LocalPluginDraftRequest {
  draftId: string;
  orgId: string;
  profileId: string;
}

export interface LocalPluginPreviewResponse extends PluginPackagePreviewResponse {
  draft: LocalPluginDraftRequest;
  expectedRevision: number | null;
  files: Array<{ path: string; size: number }>;
}

export interface InstallLocalPluginRequest extends LocalPluginDraftRequest {
  expectedDigest: string;
  expectedRevision: number | null;
}

export interface ReadLocalPluginFileRequest extends LocalPluginDraftRequest {
  expectedDigest: string;
  offset?: number;
  path: string;
}

export interface OrgPluginSummary {
  databaseGeneration: string | null;
  lastLifecycleError: string | null;
  lifecycleState: OrgPluginLifecycleState;
  pendingOperation: string | null;
  pluginId: string;
  revision: number;
  selectedVersion: string | null;
  updatedAt: string;
}

export interface PluginActionDescription {
  access: PluginActionAccess;
  description: string;
  effect: PluginActionEffect;
  key: string;
}

export interface PluginUiSummary {
  assetsDir: string;
  entryModule: string;
  pageLabel: string;
}

export interface OrgPluginDetail extends OrgPluginSummary {
  actions: PluginActionDescription[];
  availableVersions: string[];
  description: string;
  icon?: string;
  installed: boolean;
  name: string;
  ui: PluginUiSummary | null;
}

export interface ListOrgPluginsResponse {
  plugins: OrgPluginDetail[];
}

export interface ListPluginReleasesResponse {
  releases: PluginReleaseSummary[];
}

/** An organization that still holds a plugin, so its releases cannot be removed. */
export interface PluginUsageOrg {
  /** Agents in this organization with one of the plugin's tools or skills. */
  agents: Array<{ id: string; name: string }>;
  lifecycleState: OrgPluginLifecycleState;
  name: string;
  orgId: string;
  revision: number;
  selectedVersion: string | null;
}

export interface PluginUsageResponse {
  orgs: PluginUsageOrg[];
}

/** A registry version newer than anything approved for this plugin. */
export interface PluginUpdateSummary {
  packageName: string;
  pluginId: string;
  version: string;
}

export interface ListPluginUpdatesResponse {
  updates: PluginUpdateSummary[];
}

export interface PluginPackageRequest {
  packageName: string;
  version: string;
}

export interface PluginPackagePreviewResponse {
  contributions: {
    actionKeys: string[];
    workerKeys?: string[];
    hasDatabase: boolean;
    hasUi: boolean;
    skillKeys: string[];
  };
  digest: string;
  integrity: string;
  manifest: PluginManifest;
}

export interface InstallPluginPackageRequest extends PluginPackageRequest {
  expectedDigest: string;
  expectedIntegrity: string;
}

export interface InstallPluginPackageResponse {
  createdAt: string;
  digest: string;
  manifest: PluginManifest;
  pluginId: string;
  reused: boolean;
  version: string;
}

export interface InstallOrgPluginRequest {
  version?: string;
}

export interface PluginRevisionRequest {
  expectedRevision: number;
}

export interface UpdateOrgPluginRequest {
  expectedRevision: number;
  targetVersion: string;
}

export interface PluginContributionChangePreview {
  lastLifecycleError: string | null;
  removedActionKeys: string[];
  removedSkillKeys: string[];
  retainedSkillIds: string[];
  retainedToolIds: string[];
}

export interface DeleteRetainedPluginDataRequest {
  confirm: true;
  expectedRevision: number;
  orgId: string;
  pluginId: string;
}

export interface InvokePluginActionRequest {
  input?: unknown;
}

export interface InvokePluginActionResponse {
  invocationId: string;
  result: unknown;
}

export interface XaiOAuthCredentials {
  accessToken: string;
  expiresAt: string;
  refreshToken: string;
}

export type XaiOAuthDeviceStartResponse = ChatgptOAuthDeviceStartResponse;

export type XaiOAuthDeviceCompleteRequest = ChatgptOAuthDeviceCompleteRequest;

export interface XaiOAuthDeviceCompleteResponse {
  models?: CustomModelEntry[];
  xaiOAuth: XaiOAuthCredentials;
}
