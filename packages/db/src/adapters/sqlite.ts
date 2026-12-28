import { Database, type SQLQueryBindings } from "bun:sqlite";
import { createHash } from "node:crypto";
import { chmodSync } from "node:fs";
import { sep } from "node:path";
import type {
  AcpAgentConfig,
  AgentQuestionnaire,
  ChatMessage,
  CodeSessionTurnFile,
} from "@nakama/core";
import {
  CODING_AGENT_IDS,
  decryptCredential,
  derivePluginToolName,
  encryptCredential,
  getUserMessageText,
  MAX_ORG_ROLES,
  NakamaApiError,
  ORG_PERMISSIONS,
  PRIVATE_FILE_MODE,
} from "@nakama/core";
import { LOCAL_CLIENT_USER_ID } from "@nakama/core/local-auth";
import { isThinkingEffort } from "@nakama/core/thinking-effort";
import { LLM_USAGE_STATS_ID, WORKSPACE_SETTINGS_ID } from "../constants";
import { ensureDatabaseDirectory, resolveDatabasePath } from "../database-url";
import {
  AUDIT_EVENT_MIN_RETENTION_DAYS,
  AUDIT_EVENT_RETENTION_DAYS,
  migrateDatabase,
} from "../migrate";
import {
  findCreatedPullRequestUrl,
  findMentionedPullRequestUrl,
} from "../pull-request-url";
import type {
  BeginOrgTeamCreationInput,
  CompareAndSetOrgPluginStateInput,
  CreateAuditEventInput,
  DatabaseAdapter,
  OrgMemoryProposalStatus,
  PluginPublishResult,
  PruneAuditEventsInput,
  PublishOrgPluginReleaseInput,
  StoredArtifactOwnerRecord,
  StoredArtifactShareRecord,
  StoredAttachmentRecord,
  StoredAuditEvent,
  StoredAutomationRecord,
  StoredAutomationRunRecord,
  StoredAutomationRunStepRecord,
  StoredAutomationWebhookSecret,
  StoredBrowserSessionRecord,
  StoredComposioToolkitRecord,
  StoredComposioUserConnectionRecord,
  StoredComputerRecord,
  StoredLlmUsageActorStatsRecord,
  StoredLlmUsageDailyStatsRecord,
  StoredLlmUsageModelStatsRecord,
  StoredLlmUsageStatsRecord,
  StoredManagedSecret,
  StoredMcpServerRecord,
  StoredNotificationDestinationRecord,
  StoredOrganizationRecord,
  StoredOrgInviteRecord,
  StoredOrgJoinRequestRecord,
  StoredOrgMemberRecord,
  StoredOrgMemoryProposal,
  StoredOrgPluginRecord,
  StoredOrgRoleRecord,
  StoredOrgSharedResourceRecord,
  StoredOrgTeamCreationRecord,
  StoredPasskeyRecord,
  StoredPluginReleaseRecord,
  StoredProfileChangeEvent,
  StoredProfileComposioToolkitRecord,
  StoredProfileRecord,
  StoredRegressionCaseRecord,
  StoredRegressionCaseRunRecord,
  StoredSessionMessageRecord,
  StoredSessionRecord,
  StoredSessionStep,
  StoredSessionSummaryRecord,
  StoredSharedAgentInstanceRecord,
  StoredSkillProposal,
  StoredSkillRecord,
  StoredSkillSuggestion,
  StoredSkillUsageRecord,
  StoredSkillVersion,
  StoredToolRecord,
  StoredUserOrganizationRecord,
  StoredUserRecord,
  StoredWorkflowRecord,
  StoredWorkflowRunRecord,
  StoredWorkflowRunStepRecord,
  StoredWorkspaceSettingsRecord,
  UpsertPluginReleaseResult,
} from "../types";

export interface SqliteDatabase {
  adapter: DatabaseAdapter;
  close(): void;
  /**
   * Finalizes every prepared statement and releases the file now. `close()`
   * keeps the file open until those statements are garbage collected, and
   * Windows cannot rename or delete an open SQLite file.
   */
  release(): void;
  reopen(): Promise<void>;
}

const INTERRUPTED_RUN_ERROR =
  "Interrupted: the server process running this exited before it finished.";

interface AutomationRow {
  created_at: string;
  definition: string;
  enabled: number;
  id: string;
  name: string;
  org_id: string | null;
  profile_id: string;
  updated_at: string;
  version: number;
}

interface AuditEventRow {
  action: string;
  actor_mode: string | null;
  actor_user_id: string | null;
  client_ip: string | null;
  created_at: string;
  forwarded_for: string | null;
  hash: string | null;
  id: string;
  metadata: string;
  method: string | null;
  org_id: string | null;
  outcome: string;
  prev_hash: string | null;
  request_id: string | null;
  resource_id: string | null;
  resource_type: string;
  route: string | null;
  seq: number | null;
  session_id: string | null;
  status: number | null;
  user_agent: string | null;
}

interface AutomationRunRow {
  automation_id: string;
  completed_at: string | null;
  delivery_attempts: number | null;
  delivery_error: string | null;
  delivery_status: string | null;
  error: string | null;
  id: string;
  output: string | null;
  progress: string | null;
  source: string | null;
  started_at: string;
  status: string;
}

interface WorkflowRow {
  created_at: string;
  definition: string;
  enabled: number;
  id: string;
  name: string;
  org_id: string | null;
  profile_id: string;
  updated_at: string;
  version: number;
}

interface WorkflowRunRow {
  completed_at: string | null;
  error: string | null;
  id: string;
  input: string | null;
  output: string | null;
  started_at: string;
  status: string;
  workflow_id: string;
}

interface WorkflowRunStepRow {
  completed_at: string | null;
  error: string | null;
  id: string;
  input: string | null;
  kind: string;
  output: string | null;
  position: number;
  run_id: string;
  started_at: string;
  status: string;
  step_id: string;
}

interface ProfileRow {
  acp_agent: string | null;
  acp_settings: string | null;
  automations_enabled: number;
  created_at: string;
  groups_enabled: number;
  id: string;
  is_default: number;
  is_super: number;
  model: string | null;
  name: string;
  org_id: string | null;
  owner_user_id: string | null;
  platform_tools_enabled: number;
  shared_with_team: number;
  skills_curator_consolidate_enabled: number | null;
  skills_post_turn_review: number | null;
  skills_write_approval: number | null;
  system_prompt: string;
  thinking_effort: string | null;
  thinking_enabled: number | null;
  updated_at: string;
}

interface ToolRow {
  created_at: string;
  description: string;
  handler_config: string;
  handler_type: string;
  id: string;
  name: string;
  org_id?: string | null;
  plugin_id?: string | null;
  plugin_key?: string | null;
  updated_at: string;
}

/** Each can hold about 1 MB of diffs, so only the newest chats keep them. */
const MAX_SESSIONS_WITH_TURN_FILES = 100;

interface SessionRow {
  agent_questionnaire: string | null;
  agent_todos: string;
  branch_message_index: number | null;
  channel: string;
  closed_at?: string | null;
  coding_agent?: string | null;
  coding_project_root?: string | null;
  coding_workspace_root?: string | null;
  created_at: string;
  id: string;
  model: string | null;
  parent_session_id: string | null;
  permission_mode?: string | null;
  pinned: number;
  profile_id: string;
  thinking_effort?: string | null;
  title: string | null;
  turn_changes?: string | null;
  updated_at?: string | null;
  user_id?: string | null;
}

interface SessionMessageRow {
  created_at: string;
  id: string;
  payload: string;
  seq: number;
  session_id: string;
}

interface AttachmentRow {
  channel: string;
  created_at: string;
  ephemeral: number;
  filename: string | null;
  id: string;
  kind: string;
  media_type: string;
  org_id: string | null;
  profile_id: string;
  session_id: string | null;
  size_bytes: number;
  storage_path: string;
}

interface SessionSummaryRow {
  branch_message_index: number | null;
  channel: string;
  coding_agent: string | null;
  created_at: string;
  first_user_payload: string | null;
  id: string;
  message_count: number;
  model: string | null;
  parent_session_id: string | null;
  pinned: number;
  position: number;
  profile_id: string;
  profile_model: string | null;
  pull_request_url: string | null;
  sort_position: number | null;
  title: string | null;
  updated_at: string;
}

interface LlmUsageStatsRow {
  estimated_cost_usd: number;
  id: string;
  input_tokens: number;
  org_id: string;
  output_tokens: number;
  request_count: number;
  tracked_since: string;
  updated_at: string;
}

interface LlmUsageModelStatsRow {
  estimated_cost_usd: number;
  input_tokens: number;
  model_id: string;
  org_id: string;
  output_tokens: number;
  request_count: number;
  tracked_since: string;
  updated_at: string;
}

interface LlmUsageActorStatsRow {
  estimated_cost_usd: number;
  input_tokens: number;
  org_id: string;
  output_tokens: number;
  profile_id: string;
  request_count: number;
  tracked_since: string;
  updated_at: string;
  user_id: string;
}

interface LlmUsageDailyStatsRow {
  day: string;
  estimated_cost_usd: number;
  input_tokens: number;
  model_id: string;
  org_id: string;
  output_tokens: number;
  provider: string;
  request_count: number;
}

interface WorkspaceSettingsRow {
  audit_retention_days: number;
  automation_worker_poll_interval_ms: number;
  id: string;
  image_model: string | null;
  transcription_model: string | null;
  updated_at: string;
  video_model: string | null;
  vision_model: string | null;
}

interface NotificationDestinationRow {
  channel: StoredNotificationDestinationRecord["channel"];
  config: string;
  created_at: string;
  id: string;
  name: string;
  org_id: string;
  secret_hash: string;
  updated_at: string;
}

interface ComposioToolkitRow {
  cached_tools: string;
  connected_account_id: string | null;
  created_at: string;
  display_name: string;
  id: string;
  last_error: string | null;
  oauth_state_hash: string | null;
  org_id: string;
  session_id_enc: string | null;
  status: string;
  toolkit_slug: string;
  updated_at: string;
}

interface ProfileComposioToolkitRow {
  allowed_actions: string | null;
  profile_id: string;
  toolkit_id: string;
}

interface ComposioUserConnectionRow {
  connected_account_id: string | null;
  created_at: string;
  id: string;
  last_error: string | null;
  oauth_state_hash: string | null;
  org_id: string;
  session_id_enc: string | null;
  status: string;
  toolkit_id: string;
  updated_at: string;
  user_id: string;
}

interface SkillRow {
  created_at: string;
  created_by: string;
  description: string;
  disable_model_invocation: number;
  enabled: number;
  has_tool: number;
  id: string;
  name: string;
  org_id: string | null;
  plugin_id?: string | null;
  plugin_key?: string | null;
  source_path: string;
  updated_at: string;
}

interface SkillUsageRow {
  created_at: string;
  last_patched_at: string | null;
  last_used_at: string | null;
  last_viewed_at: string | null;
  org_id: string;
  patch_count: number;
  profile_id: string;
  skill_id: string;
  updated_at: string;
  use_count: number;
  view_count: number;
}

interface McpServerRow {
  cached_tools: string;
  config: string;
  created_at: string;
  enabled: number;
  id: string;
  last_error: string | null;
  name: string;
  status: string;
  transport: string;
  updated_at: string;
}

interface UserRow {
  created_at: string;
  disabled_at?: string | null;
  email: string;
  id: string;
  is_platform_admin?: number | null;
  mfa_enabled?: number | null;
  mfa_totp_last_step?: number | null;
  mfa_totp_pending_secret_enc?: string | null;
  mfa_totp_secret_enc?: string | null;
  name?: string | null;
  password_hash: string;
  phone?: string | null;
  updated_at: string;
  user_context?: string | null;
}

interface PasskeyRow {
  counter: number;
  created_at: string;
  credential_id: string;
  id: string;
  name: string;
  public_key: string;
  transports: string;
  user_id: string;
}

interface BrowserSessionRow {
  active_org_id?: string | null;
  created_at: string;
  csrf_token_hash: string;
  expires_at: string;
  id: string;
  last_used_at: string | null;
  revoked_at: string | null;
  session_token_hash: string;
  user_agent?: string | null;
  user_id: string;
}

interface OrganizationRow {
  allowed_invite_domains: string;
  archived_at: string | null;
  created_at: string;
  desktop_models_enabled: number;
  id: string;
  member_approval_required: number;
  monthly_llm_token_limit: number | null;
  monthly_llm_turn_limit: number | null;
  monthly_llm_warning_percent: number;
  name: string;
  parent_org_id: string | null;
  setup_pending: number;
  skills_curator_archive_after_days: number;
  skills_curator_consolidate_enabled: number;
  skills_curator_enabled: number;
  skills_curator_last_run_at: string | null;
  skills_curator_stale_after_days: number;
  skills_post_turn_review: number;
  skills_write_approval: number;
  slug: string;
  updated_at: string;
}

/** Columns every membership read gets from CUSTOM_ROLE_COLUMNS. */
interface CustomRoleColumns {
  custom_role_created_at?: string | null;
  custom_role_id?: string | null;
  custom_role_name?: string | null;
  custom_role_org_id?: string | null;
  custom_role_permissions?: string | null;
  custom_role_updated_at?: string | null;
}

interface OrgRoleRow {
  created_at: string;
  id: string;
  name: string;
  org_id: string;
  permissions: string;
  updated_at: string;
}

interface OrgInviteRow extends CustomRoleColumns {
  accepted_at: string | null;
  created_at: string;
  email: string;
  expires_at: string;
  id: string;
  invited_by_user_id: string;
  org_id: string;
  revoked_at: string | null;
  role: string;
  token_hash: string;
}

interface OrgMemoryProposalRow {
  bullet: string;
  created_at: string;
  id: string;
  org_id: string;
  pinned: number;
  profile_id: string | null;
  proposed_by_user_id: string | null;
  reviewed_at: string | null;
  reviewer_user_id: string | null;
  session_id: string | null;
  source_document_ids: string | null;
  status: string;
}

interface ProfileChangeEventRow {
  actor_user_id: string | null;
  after_value: string | null;
  before_value: string | null;
  created_at: string;
  field: string;
  id: string;
  org_id: string;
  profile_id: string;
  source: string;
}

interface SkillVersionRow {
  actor_user_id: string | null;
  content: string;
  created_at: string;
  id: string;
  kind: string;
  note: string | null;
  skill_id: string;
  source: string | null;
  version: number;
}

interface SkillProposalRow {
  action: string;
  consolidate_loser_skill_names: string | null;
  content: string | null;
  created_at: string;
  id: string;
  org_id: string;
  patch_new_string: string | null;
  patch_old_string: string | null;
  profile_id: string;
  proposed_by_user_id: string | null;
  relative_path: string | null;
  reviewed_at: string | null;
  reviewer_user_id: string | null;
  session_id: string | null;
  skill_name: string;
  status: string;
  supporting_files: string | null;
}

interface SkillSuggestionRow {
  action: string;
  applied_at: string | null;
  content: string | null;
  created_at: string;
  id: string;
  org_id: string;
  patch_new_string: string | null;
  patch_old_string: string | null;
  profile_id: string;
  proposed_by_user_id: string | null;
  session_id: string | null;
  skill_name: string;
  source: string;
  status: string;
  warnings: string | null;
}

interface ArtifactOwnerRow {
  channel: string | null;
  created_at: string;
  filename: string;
  org_id: string;
  profile_id: string;
  session_id: string | null;
  user_id: string | null;
  user_name: string | null;
}

interface ComputerRow {
  created_at: string;
  id: string;
  install_id: string;
  last_seen_at: string | null;
  name: string;
  org_id: string;
  pending_code_hash: string | null;
  public_key: string;
  revoked_at: string | null;
  user_id: string;
}

function toComputerRecord(row: ComputerRow): StoredComputerRecord {
  return {
    createdAt: row.created_at,
    id: row.id,
    installId: row.install_id,
    lastSeenAt: row.last_seen_at,
    name: row.name,
    orgId: row.org_id,
    pendingCodeHash: row.pending_code_hash,
    publicKey: row.public_key,
    revokedAt: row.revoked_at,
    userId: row.user_id,
  };
}

const COMPUTER_COLUMNS =
  "id, org_id, user_id, install_id, name, public_key, created_at, last_seen_at, revoked_at, pending_code_hash";

interface ArtifactShareRow {
  created_at: string;
  created_by_user_id: string;
  filename: string;
  id: string;
  mime_type: string;
  org_id: string;
  profile_id: string;
  revoked_at: string | null;
  size_bytes: number;
  source_path: string;
  storage_path: string;
  token_hash: string;
}

interface RegressionCaseRunRow {
  case_id: string;
  created_at: string;
  created_by_user_id: string | null;
  error: string | null;
  id: string;
  org_id: string;
  output: string | null;
  status: string;
  verdict: string | null;
  verdict_at: string | null;
  verdict_by_user_id: string | null;
}

interface RegressionCaseRow {
  created_at: string;
  created_by_user_id: string | null;
  expected_result: string;
  id: string;
  input: string;
  org_id: string;
  private_to_user_id: string | null;
  profile_id: string;
  source_automation_id: string | null;
  source_id: string;
  source_type: string;
}

/**
 * The file holds plaintext MCP credentials and every transcript, so it carries
 * the same 0600 the rest of ~/.nakama already uses. bun:sqlite takes no mode, and
 * an existing loose file keeps its own, so chmod after open rather than at create.
 */
export function openPrivateDatabase(databasePath: string): Database {
  ensureDatabaseDirectory(databasePath);
  const db = new Database(databasePath, { create: true });

  if (databasePath !== ":memory:") {
    chmodSync(databasePath, PRIVATE_FILE_MODE);
    // WAL lets readers run beside the writer. FULL syncs the log on every commit,
    // so an acknowledged write still survives power loss; EXTRA only added a
    // directory sync for the DELETE journal, which WAL never unlinks.
    // Tests throw the file away, and on a CI disk the syncs of parallel workers
    // stall each other past the test timeout, so they skip the sync.
    const synchronous = process.env.NODE_ENV === "test" ? "OFF" : "FULL";
    db.exec(
      `PRAGMA journal_mode = WAL; PRAGMA synchronous = ${synchronous}; PRAGMA busy_timeout = 5000;`
    );
  }

  return db;
}

/**
 * Sync sqlite `:memory:` adapter for tests. Prefer `createSqliteDatabase` when you need `close()`.
 * Foreign keys stay off so existing tests that omit parent rows (org/user/tool) keep working —
 * same permissiveness as the deleted Map adapter. Production/`createSqliteDatabase` keep FKs on.
 */
export function createSqliteMemoryAdapter(): DatabaseAdapter {
  const db = openPrivateDatabase(":memory:");
  migrateDatabase(db);
  db.exec("PRAGMA foreign_keys = OFF");

  return createSqliteDatabaseAdapter(db);
}

interface TrackedDatabaseHandle {
  close: () => void;
  db: Database;
}

/**
 * bun on macOS throws "database is locked" from `db.close(true)` while any
 * prepared statement exists — including never-executed ones — and the throw
 * leaves the database open, so callers that need a real close (tests, the
 * restore flow's file moves) fail or silently leak the handle. Finalizing the
 * statements first makes close() actually close. Statements are tracked by
 * overriding `prepare` on this instance; every other Database member is
 * untouched, so migrateDatabase() and the adapter are covered as-is.
 */
function openTrackedDatabase(databasePath: string): TrackedDatabaseHandle {
  const db = openPrivateDatabase(databasePath);
  const statements = new Set<{ finalize: () => void }>();

  const prepare = db.prepare.bind(db);

  // SAFETY: own-property override shadows the prototype method, and the
  // wrapped call forwards the exact argument list to the original prepare.
  db.prepare = ((...args: Parameters<Database["prepare"]>) => {
    const statement = prepare(...args);

    statements.add(statement);

    return statement;
  }) as Database["prepare"];

  return {
    close() {
      for (const statement of statements) {
        try {
          statement.finalize();
        } catch {
          // Already finalized or the database is gone; close proceeds.
        }
      }

      statements.clear();
      db.close(true);
    },
    db,
  };
}

export async function createSqliteDatabase(
  databaseUrl: string
): Promise<SqliteDatabase> {
  const databasePath = resolveDatabasePath(databaseUrl);

  let current = openTrackedDatabase(databasePath);
  migrateDatabase(current.db);
  let adapter = createSqliteDatabaseAdapter(current.db);

  // Stable proxy so services keep one adapter reference across reopen().
  const adapterProxy = new Proxy(adapter, {
    get(_target, property) {
      const value = Object.entries(adapter).find(
        ([key]) => key === String(property)
      )?.[1];

      return value instanceof Function ? value.bind(adapter) : value;
    },
  });

  return {
    adapter: adapterProxy,
    close() {
      current.close();
    },
    release() {
      current.close();
    },
    async reopen() {
      const next = openTrackedDatabase(databasePath);
      migrateDatabase(next.db);
      adapter = createSqliteDatabaseAdapter(next.db);
      const previous = current;
      current = next;
      previous.close();
    },
  };
}

/** Named bindings shared by the audit list and count queries. */
type AuditEventFilter = Record<`$${string}`, number | string | null>;

/** Filters shared by the audit list and count queries; bind `AuditEventFilter`. */
const AUDIT_EVENT_FILTER_SQL = `WHERE ($orgId IS NULL OR org_id = $orgId)
      AND ($action IS NULL OR action = $action)
      AND ($outcome IS NULL OR outcome = $outcome)
      AND ($category IS NULL OR action = $category OR action LIKE ($categoryLike || '.%') ESCAPE '\\')
      AND (
        $search IS NULL
        OR action LIKE $search ESCAPE '\\'
        OR resource_id LIKE $search ESCAPE '\\'
        OR actor_user_id LIKE $search ESCAPE '\\'
        OR session_id LIKE $search ESCAPE '\\'
        OR client_ip LIKE $search ESCAPE '\\'
        OR forwarded_for LIKE $search ESCAPE '\\'
        OR request_id LIKE $search ESCAPE '\\'
      )`;

/** Rows hashed per verify step before yielding to the event loop. */
const AUDIT_VERIFY_PAGE_ROWS = 500;

/** Expired audit rows are pruned on every Nth append. */
const AUDIT_PRUNE_EVERY_ROWS = 1000;

/** Most rows one prune deletes. Twice the interval, so a backlog shrinks by
 * about one interval per prune even while new rows keep expiring. */
const AUDIT_PRUNE_CHUNK_ROWS = 2 * AUDIT_PRUNE_EVERY_ROWS;

/** Maximum chunks deleted in one manual prune request (caps lock hold at 50,000 rows). */
const AUDIT_MANUAL_PRUNE_MAX_CHUNKS = 25;

/** How long claim rows block replays before prune (also caps table growth). */
const NOTIFICATION_WEBHOOK_DELIVERY_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export function createSqliteDatabaseAdapter(db: Database): DatabaseAdapter {
  const getManagedSecretStmt = db.prepare(
    "SELECT scope, name, source, encrypted_value, version FROM managed_secrets WHERE scope = ? AND name = ?"
  );

  const listManagedSecretsStmt = db.prepare(
    "SELECT scope, name, source, encrypted_value, version FROM managed_secrets"
  );

  const putManagedSecretStmt = db.prepare(`
    INSERT INTO managed_secrets (scope, name, source, encrypted_value)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(scope, name) DO UPDATE SET
      source = excluded.source,
      encrypted_value = excluded.encrypted_value,
      version = managed_secrets.version + 1
  `);

  const deleteManagedSecretStmt = db.prepare(
    "DELETE FROM managed_secrets WHERE scope = ? AND name = ?"
  );

  const webhookSecretColumns =
    "automation_id AS automationId, encrypted_value AS encryptedValue, created_by_user_id AS createdByUserId, created_at AS createdAt";

  const getAutomationWebhookSecretStmt = db.prepare<
    StoredAutomationWebhookSecret,
    SQLQueryBindings[]
  >(
    `SELECT ${webhookSecretColumns} FROM automation_webhook_secrets WHERE automation_id = ?`
  );

  const listAutomationWebhookSecretsStmt = db.prepare<
    StoredAutomationWebhookSecret,
    SQLQueryBindings[]
  >(`SELECT ${webhookSecretColumns} FROM automation_webhook_secrets`);

  const putAutomationWebhookSecretStmt = db.prepare(`
    INSERT INTO automation_webhook_secrets (
      automation_id,
      encrypted_value,
      created_by_user_id,
      created_at
    )
    VALUES (?, ?, ?, ?)
    ON CONFLICT(automation_id) DO UPDATE SET
      encrypted_value = excluded.encrypted_value,
      created_by_user_id = excluded.created_by_user_id,
      created_at = excluded.created_at
  `);

  const deleteAutomationWebhookSecretStmt = db.prepare(
    "DELETE FROM automation_webhook_secrets WHERE automation_id = ?"
  );

  const deleteUserAutomationWebhookSecretsStmt = db.prepare(
    "DELETE FROM automation_webhook_secrets WHERE created_by_user_id = ?"
  );

  const deleteUserOrgAutomationWebhookSecretsStmt = db.prepare(`
    DELETE FROM automation_webhook_secrets
    WHERE created_by_user_id = ?
      AND automation_id IN (SELECT id FROM automations WHERE org_id = ?)
  `);

  const replaceAutomationWebhookSecretStmt = db.prepare(
    "UPDATE automation_webhook_secrets SET encrypted_value = ? WHERE automation_id = ? AND encrypted_value = ?"
  );

  const replaceManagedSecretStmt = db.prepare(
    "UPDATE managed_secrets SET encrypted_value = ?, version = version + 1 WHERE scope = ? AND name = ?"
  );

  const replaceManagedSecretsTransaction = db.transaction(
    (
      secrets: Array<
        Pick<StoredManagedSecret, "scope" | "name" | "encryptedValue">
      >,
      webhookSecrets: Array<
        Pick<
          StoredAutomationWebhookSecret,
          "automationId" | "encryptedValue"
        > & { previousEncryptedValue: string }
      >
    ) => {
      for (const secret of secrets) {
        if (
          replaceManagedSecretStmt.run(
            secret.encryptedValue,
            secret.scope,
            secret.name
          ).changes !== 1
        ) {
          throw new Error("Managed secret changed during key rotation.");
        }
      }

      for (const secret of webhookSecrets) {
        if (
          replaceAutomationWebhookSecretStmt.run(
            secret.encryptedValue,
            secret.automationId,
            secret.previousEncryptedValue
          ).changes !== 1
        ) {
          throw new Error("Webhook secret changed during key rotation.");
        }
      }
    }
  );

  const listAutomationsStmt = db.prepare<AutomationRow, SQLQueryBindings[]>(
    "SELECT * FROM automations"
  );

  const listAutomationsForOrgStmt = db.prepare<
    AutomationRow,
    SQLQueryBindings[]
  >("SELECT * FROM automations WHERE org_id = ? ORDER BY updated_at DESC");

  const getAutomationStmt = db.prepare<AutomationRow, SQLQueryBindings[]>(
    "SELECT * FROM automations WHERE id = ?"
  );

  const upsertAutomationStmt = db.prepare(`
    INSERT INTO automations (id, name, version, definition, profile_id, org_id, enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      version = excluded.version,
      definition = excluded.definition,
      profile_id = excluded.profile_id,
      org_id = excluded.org_id,
      enabled = excluded.enabled,
      updated_at = excluded.updated_at
  `);

  const updateAutomationStmt = db.prepare(`
    UPDATE automations SET
      name = ?,
      version = ?,
      definition = ?,
      profile_id = ?,
      org_id = ?,
      enabled = ?,
      updated_at = ?
    WHERE id = ?
  `);

  const deleteAutomationStmt = db.prepare(
    "DELETE FROM automations WHERE id = ?"
  );

  const listAutomationRunsStmt = db.prepare<
    AutomationRunRow,
    SQLQueryBindings[]
  >(`
    SELECT * FROM automation_runs
    WHERE automation_id = ?
    ORDER BY started_at DESC
    LIMIT ?
  `);

  const getActiveAutomationRunStmt = db.prepare<
    AutomationRunRow,
    SQLQueryBindings[]
  >(`
    SELECT * FROM automation_runs
    WHERE automation_id = ? AND status = 'running'
    ORDER BY started_at DESC
    LIMIT 1
  `);

  const getAutomationRunStmt = db.prepare<
    AutomationRunRow,
    SQLQueryBindings[]
  >(`
    SELECT * FROM automation_runs
    WHERE automation_id = ? AND id = ?
    LIMIT 1
  `);

  const insertAutomationRunStmt = db.prepare(`
    INSERT INTO automation_runs (id, automation_id, status, started_at, completed_at, output, error, delivery_status, delivery_error, delivery_attempts, progress, source, input)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const updateAutomationRunStmt = db.prepare(`
    UPDATE automation_runs
    SET status = ?, completed_at = ?, output = ?, error = ?, delivery_status = ?, delivery_error = ?, delivery_attempts = ?, progress = ?,
      input = CASE WHEN ? = 'running' THEN input ELSE NULL END
    WHERE id = ?
  `);

  const listWorkflowsForOrgStmt = db.prepare<WorkflowRow, SQLQueryBindings[]>(
    "SELECT * FROM workflows WHERE org_id = ? ORDER BY updated_at DESC"
  );

  const getWorkflowStmt = db.prepare<WorkflowRow, SQLQueryBindings[]>(
    "SELECT * FROM workflows WHERE id = ?"
  );

  const upsertWorkflowStmt = db.prepare(`
    INSERT INTO workflows (id, name, version, definition, profile_id, org_id, enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      version = excluded.version,
      definition = excluded.definition,
      profile_id = excluded.profile_id,
      org_id = excluded.org_id,
      enabled = excluded.enabled,
      updated_at = excluded.updated_at
  `);

  const listWorkflowRunsStmt = db.prepare<WorkflowRunRow, SQLQueryBindings[]>(`
    SELECT * FROM workflow_runs
    WHERE workflow_id = ?
    ORDER BY started_at DESC
    LIMIT ?
  `);

  const insertWorkflowRunStmt = db.prepare(`
    INSERT INTO workflow_runs (id, workflow_id, status, input, started_at, completed_at, output, error)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const failExhaustedAutomationRunsStmt = db.prepare(`
    UPDATE automation_runs
    SET status = 'failed', completed_at = ?, error = ?, input = NULL
    WHERE status = 'running' AND resume_count >= ?
  `);

  const resumeInterruptedAutomationRunsStmt = db.prepare<
    {
      automation_id: string;
      id: string;
      input: string | null;
    },
    SQLQueryBindings[]
  >(`
    UPDATE automation_runs
    SET resume_count = resume_count + 1
    WHERE status = 'running'
    RETURNING id, automation_id, input
  `);

  const insertAutomationRunStepStmt = db.prepare(`
    INSERT OR IGNORE INTO automation_run_steps (run_id, tool_call_id, tool_group_id, tool_name, args, result, status, started_at, completed_at, position)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const completeAutomationRunStepStmt = db.prepare(`
    UPDATE automation_run_steps
    SET status = 'completed', result = ?, completed_at = ?
    WHERE run_id = ? AND tool_call_id = ?
  `);

  const listAutomationRunStepsStmt = db.prepare<
    {
      args: string;
      completed_at: string | null;
      position: number;
      result: string | null;
      run_id: string;
      started_at: string;
      status: StoredAutomationRunStepRecord["status"];
      tool_call_id: string;
      tool_group_id: string | null;
      tool_name: string;
    },
    SQLQueryBindings[]
  >(`
    SELECT * FROM automation_run_steps
    WHERE run_id = ?
    ORDER BY position ASC
  `);

  const claimInterruptedAutomationRunsTransaction = db.transaction(
    (maxResumes: number, completedAt: string) => {
      failExhaustedAutomationRunsStmt.run(
        completedAt,
        INTERRUPTED_RUN_ERROR,
        maxResumes
      );

      return resumeInterruptedAutomationRunsStmt.all();
    }
  );

  const failInterruptedWorkflowRunsStmt = db.prepare(`
    UPDATE workflow_runs
    SET status = 'failed', completed_at = ?, error = ?
    WHERE status = 'running'
  `);

  // The timer and the per-chat progress of a delivery retry live in memory, so
  // after a restart the server cannot tell which chats got it: stop, do not resend.
  const failRetryingAutomationDeliveriesStmt = db.prepare(`
    UPDATE automation_runs
    SET delivery_status = 'failed',
      delivery_error = COALESCE(delivery_error || ' ', '') || ?
    WHERE delivery_status = 'retrying'
  `);

  const failInterruptedWorkflowRunStepsStmt = db.prepare(`
    UPDATE workflow_run_steps
    SET status = 'failed', completed_at = ?, error = ?
    WHERE status = 'running'
  `);

  const listWorkflowRunStepsStmt = db.prepare<
    WorkflowRunStepRow,
    SQLQueryBindings[]
  >(`
    SELECT * FROM workflow_run_steps
    WHERE run_id = ?
    ORDER BY position ASC
  `);

  const insertWorkflowRunStepStmt = db.prepare(`
    INSERT INTO workflow_run_steps (id, run_id, step_id, kind, status, input, output, error, started_at, completed_at, position)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const getAutomationRunReadThroughStmt = db.prepare<
    {
      read_through_at: string;
    } | null,
    SQLQueryBindings[]
  >(`
    SELECT read_through_at
    FROM automation_run_read_state
    WHERE user_id = ? AND org_id = ? AND automation_id = ?
  `);

  const upsertAutomationRunReadThroughStmt = db.prepare(`
    INSERT INTO automation_run_read_state (user_id, org_id, automation_id, read_through_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, org_id, automation_id) DO UPDATE SET
      read_through_at = excluded.read_through_at
  `);

  const countUnreadAutomationRunsByOrgStmt = db.prepare<
    { automation_id: string } & { unread_count: number },
    SQLQueryBindings[]
  >(`
    SELECT ar.automation_id AS automation_id, COUNT(*) AS unread_count
    FROM automation_runs ar
    INNER JOIN automations a ON a.id = ar.automation_id
    LEFT JOIN automation_run_read_state rs
      ON rs.automation_id = ar.automation_id
      AND rs.user_id = ?
      AND rs.org_id = ?
    WHERE a.org_id = ?
      AND ar.status IN ('completed', 'failed')
      AND COALESCE(ar.completed_at, ar.started_at) > COALESCE(rs.read_through_at, '1970-01-01T00:00:00.000Z')
    GROUP BY ar.automation_id
  `);

  const listProfilesStmt = db.prepare<ProfileRow, SQLQueryBindings[]>(
    "SELECT * FROM profiles"
  );

  const listProfilesForOrgStmt = db.prepare<ProfileRow, SQLQueryBindings[]>(
    "SELECT * FROM profiles WHERE org_id = ? ORDER BY is_default DESC, name ASC"
  );

  // Starts from the org's profiles so sessions_profile_user serves each lookup.
  const listProfileChatUsageForUserStmt = db.prepare<
    { chats: number; last_used_at: string; profile_id: string },
    SQLQueryBindings[]
  >(`
    SELECT s.profile_id AS profile_id, COUNT(*) AS chats,
      MAX(COALESCE(s.updated_at, s.created_at)) AS last_used_at
    FROM profiles p
    INNER JOIN sessions s ON s.profile_id = p.id AND s.user_id = ?
    WHERE p.org_id = ? AND s.app_user_id IS NULL AND s.parent_session_id IS NULL
    GROUP BY s.profile_id
  `);

  const getProfileStmt = db.prepare<ProfileRow, SQLQueryBindings[]>(
    "SELECT * FROM profiles WHERE id = ?"
  );

  const getProfileForOrgStmt = db.prepare<ProfileRow, SQLQueryBindings[]>(
    "SELECT * FROM profiles WHERE id = ? AND org_id = ?"
  );

  const getDefaultProfileForOrgStmt = db.prepare<
    ProfileRow,
    SQLQueryBindings[]
  >("SELECT * FROM profiles WHERE org_id = ? AND is_default = 1 LIMIT 1");

  const clearDefaultProfileForOrgStmt = db.prepare(`
    UPDATE profiles SET is_default = 0 WHERE org_id = ? AND id != ?
  `);

  const upsertProfileStmt = db.prepare(`
    INSERT INTO profiles (
      id,
      name,
      system_prompt,
      model,
      thinking_enabled,
      thinking_effort,
      is_super,
      org_id,
      is_default,
      automations_enabled,
      groups_enabled,
      platform_tools_enabled,
      skills_write_approval,
      skills_post_turn_review,
      skills_curator_consolidate_enabled,
      acp_agent,
      acp_settings,
      owner_user_id,
      shared_with_team,
      created_at,
      updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      system_prompt = excluded.system_prompt,
      model = excluded.model,
      thinking_enabled = excluded.thinking_enabled,
      thinking_effort = excluded.thinking_effort,
      is_super = excluded.is_super,
      org_id = excluded.org_id,
      is_default = excluded.is_default,
      automations_enabled = excluded.automations_enabled,
      groups_enabled = excluded.groups_enabled,
      platform_tools_enabled = excluded.platform_tools_enabled,
      skills_write_approval = excluded.skills_write_approval,
      skills_post_turn_review = excluded.skills_post_turn_review,
      skills_curator_consolidate_enabled = excluded.skills_curator_consolidate_enabled,
      acp_agent = excluded.acp_agent,
      acp_settings = excluded.acp_settings,
      owner_user_id = excluded.owner_user_id,
      shared_with_team = excluded.shared_with_team,
      updated_at = excluded.updated_at
  `);

  const insertProfileIfAbsentStmt = db.prepare(`
    INSERT INTO profiles (
      id,
      name,
      system_prompt,
      model,
      thinking_enabled,
      thinking_effort,
      is_super,
      org_id,
      is_default,
      automations_enabled,
      groups_enabled,
      platform_tools_enabled,
      skills_write_approval,
      skills_post_turn_review,
      skills_curator_consolidate_enabled,
      acp_agent,
      acp_settings,
      owner_user_id,
      shared_with_team,
      created_at,
      updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO NOTHING
  `);

  const profileInsertArgs = (record: StoredProfileRecord) => [
    record.id,
    record.name,
    record.systemPrompt,
    record.model,
    record.thinkingEnabled == null ? null : record.thinkingEnabled ? 1 : 0,
    record.thinkingEffort ?? null,
    record.isSuper ? 1 : 0,
    record.orgId ?? null,
    record.isDefault ? 1 : 0,
    record.automationsEnabled === false ? 0 : 1,
    record.groupsEnabled === false ? 0 : 1,
    record.platformToolsEnabled === false ? 0 : 1,
    record.skillsWriteApproval == null
      ? null
      : record.skillsWriteApproval
        ? 1
        : 0,
    record.skillsPostTurnReview == null
      ? null
      : record.skillsPostTurnReview
        ? 1
        : 0,
    record.skillsCuratorConsolidateEnabled == null
      ? null
      : record.skillsCuratorConsolidateEnabled
        ? 1
        : 0,
    record.acpAgent ? JSON.stringify(record.acpAgent) : null,
    record.acpSettings ? JSON.stringify(record.acpSettings) : null,
    record.ownerUserId ?? null,
    record.sharedWithTeam === false ? 0 : 1,
    record.createdAt,
    record.updatedAt ?? record.createdAt,
  ];

  const runUpsertProfileStmt = (record: StoredProfileRecord) => {
    upsertProfileStmt.run(...profileInsertArgs(record));
  };

  const upsertDefaultProfileTransaction = db.transaction(
    (record: StoredProfileRecord) => {
      clearDefaultProfileForOrgStmt.run(record.orgId!, record.id);
      runUpsertProfileStmt(record);
    }
  );

  const moveProfileTransaction = db.transaction(
    (
      profileId: string,
      sourceOrgId: string,
      targetOrgId: string,
      workspaceFrom: string,
      workspaceTo: string
    ) => {
      const profile = getProfileForOrgStmt.get(profileId, sourceOrgId);

      if (!profile) {
        throw new NakamaApiError("Profile not found.", 404);
      }

      if (sourceOrgId === targetOrgId) {
        throw new NakamaApiError("Choose another organization.", 400);
      }

      if (profile.is_super) {
        throw new NakamaApiError("Super Nakama cannot be moved.", 400);
      }

      const target = db
        .query(
          "SELECT id FROM organizations WHERE id = ? AND archived_at IS NULL"
        )
        .get(targetOrgId);

      if (!target) {
        throw new NakamaApiError(
          "Destination organization is unavailable.",
          404
        );
      }

      for (const [runs, owners, foreignKey] of [
        ["automation_runs", "automations", "automation_id"],
        ["workflow_runs", "workflows", "workflow_id"],
      ]) {
        if (
          db
            .query(
              `SELECT 1 FROM ${runs} r JOIN ${owners} o ON o.id = r.${foreignKey} WHERE o.profile_id = ? AND r.status = 'running' LIMIT 1`
            )
            .get(profileId)
        ) {
          throw new NakamaApiError(
            "Wait for running automations and workflows to finish.",
            409
          );
        }
      }

      if (profile.is_default) {
        const successor = db
          .query<{ id: string }, SQLQueryBindings[]>(
            "SELECT id FROM profiles WHERE org_id = ? AND id != ? AND is_super = 0 ORDER BY created_at LIMIT 1"
          )
          .get(sourceOrgId, profileId);

        if (!successor) {
          throw new NakamaApiError(
            "Create another profile before moving the default profile.",
            409
          );
        }

        db.query("UPDATE profiles SET is_default = 1 WHERE id = ?").run(
          successor.id
        );
      }

      const workspacePrefix = `${workspaceFrom}${sep}`;

      if (
        db
          .query(
            "SELECT 1 FROM skills s JOIN profile_skills ps ON ps.skill_id = s.id WHERE substr(s.source_path, 1, length(?)) = ? AND ps.profile_id != ? LIMIT 1"
          )
          .get(workspacePrefix, workspacePrefix, profileId)
      ) {
        throw new NakamaApiError(
          "Unassign this profile's local skills from other profiles before moving.",
          409
        );
      }

      db.query(
        "UPDATE skills SET org_id = ?, source_path = ? || substr(source_path, length(?) + 1) WHERE substr(source_path, 1, length(?)) = ?"
      ).run(
        targetOrgId,
        workspaceTo,
        workspaceFrom,
        workspacePrefix,
        workspacePrefix
      );
      const now = new Date().toISOString();
      db.query(
        "UPDATE profiles SET org_id = ?, is_default = 0, updated_at = ? WHERE id = ?"
      ).run(targetOrgId, now, profileId);

      for (const table of [
        "sessions",
        "attachments",
        "profile_change_events",
        "profile_skill_usage",
        "regression_cases",
        "skill_proposals",
        "skill_suggestions",
      ]) {
        db.query(`UPDATE ${table} SET org_id = ? WHERE profile_id = ?`).run(
          targetOrgId,
          profileId
        );
      }

      // Rows an older move left in another org are stale: drop them so they cannot come back.
      for (const table of ["artifacts", "file_pins"]) {
        db.query(
          `DELETE FROM ${table} WHERE profile_id = ? AND org_id <> ?`
        ).run(profileId, sourceOrgId);
        db.query(`UPDATE ${table} SET org_id = ? WHERE profile_id = ?`).run(
          targetOrgId,
          profileId
        );
      }

      db.query(
        "UPDATE regression_case_runs SET org_id = ? WHERE case_id IN (SELECT id FROM regression_cases WHERE profile_id = ?)"
      ).run(targetOrgId, profileId);

      db.query(
        "UPDATE attachments SET storage_path = ? || substr(storage_path, length(?) + 1) WHERE profile_id = ? AND substr(storage_path, 1, length(?)) = ?"
      ).run(
        workspaceTo,
        workspaceFrom,
        profileId,
        workspacePrefix,
        workspacePrefix
      );

      for (const table of ["automations", "workflows"]) {
        db.query(
          `UPDATE ${table} SET org_id = ?, enabled = 0, updated_at = ? WHERE profile_id = ?`
        ).run(targetOrgId, now, profileId);
      }

      db.query(
        "DELETE FROM automation_run_read_state WHERE automation_id IN (SELECT id FROM automations WHERE profile_id = ?)"
      ).run(profileId);
      // Existing public links must not grant access after a transfer.
      db.query(
        "UPDATE artifact_shares SET revoked_at = ? WHERE profile_id = ? AND revoked_at IS NULL"
      ).run(now, profileId);
      db.query(
        "DELETE FROM profile_composio_toolkits WHERE profile_id = ?"
      ).run(profileId);

      for (const [table, resources, key] of [
        ["profile_tools", "tools", "tool_id"],
        ["profile_mcp_servers", "mcp_servers", "server_id"],
        ["profile_skills", "skills", "skill_id"],
      ]) {
        db.query(
          `DELETE FROM ${table} WHERE profile_id = ? AND ${key} IN (SELECT id FROM ${resources} WHERE org_id IS NOT NULL AND org_id != ?)`
        ).run(profileId, targetOrgId);
      }
    }
  );

  const deleteProfileStmt = db.prepare("DELETE FROM profiles WHERE id = ?");

  const promoteProfileStmt = db.prepare(
    "UPDATE profiles SET is_default = 1, updated_at = ? WHERE id = ? AND org_id = ?"
  );

  const deleteProfileAndPromoteDefaultTx = db.transaction(
    (id: string, orgId: string, successorId?: string) => {
      if (getProfileForOrgStmt.get(id, orgId)?.is_default && !successorId) {
        throw new Error("Default profile changed during deletion.");
      }

      const deleted = deleteProfileForOrgStmt.run(id, orgId).changes > 0;

      if (
        deleted &&
        successorId &&
        !getDefaultProfileForOrgStmt.get(orgId) &&
        promoteProfileStmt.run(new Date().toISOString(), successorId, orgId)
          .changes !== 1
      ) {
        throw new Error("Successor profile not found.");
      }

      return deleted;
    }
  );

  const deleteProfileForOrgStmt = db.prepare(
    "DELETE FROM profiles WHERE id = ? AND org_id = ?"
  );

  const listToolsStmt = db.prepare<ToolRow, SQLQueryBindings[]>(
    "SELECT * FROM tools"
  );

  const getToolStmt = db.prepare<ToolRow, SQLQueryBindings[]>(
    "SELECT * FROM tools WHERE id = ?"
  );

  const getToolByNameStmt = db.prepare<ToolRow, SQLQueryBindings[]>(
    "SELECT * FROM tools WHERE name = ?"
  );

  // The org's own tool wins over a global tool of the same name; tools owned
  // by another organization are never visible to name lookups.
  const getToolByNameForOrgStmt = db.prepare<ToolRow, SQLQueryBindings[]>(`
    SELECT * FROM tools
    WHERE name = ? AND (org_id IS NULL OR org_id = ?)
    ORDER BY org_id IS NULL
    LIMIT 1
  `);

  const upsertToolStmt = db.prepare(`
    INSERT INTO tools (
      id, name, description, handler_type, handler_config, org_id, plugin_id, plugin_key, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      description = excluded.description,
      handler_type = excluded.handler_type,
      handler_config = excluded.handler_config,
      org_id = excluded.org_id,
      plugin_id = excluded.plugin_id,
      plugin_key = excluded.plugin_key,
      updated_at = excluded.updated_at
  `);

  const deleteToolStmt = db.prepare("DELETE FROM tools WHERE id = ?");

  const listToolsForProfileStmt = db.prepare<ToolRow, SQLQueryBindings[]>(`
    SELECT tools.*
    FROM profile_tools
    INNER JOIN tools ON profile_tools.tool_id = tools.id
    WHERE profile_tools.profile_id = ?
  `);

  const assignToolStmt = db.prepare(`
    INSERT INTO profile_tools (profile_id, tool_id)
    VALUES (?, ?)
    ON CONFLICT DO NOTHING
  `);

  const unassignToolStmt = db.prepare(`
    DELETE FROM profile_tools
    WHERE profile_id = ? AND tool_id = ?
  `);

  const unassignToolFromAllProfilesStmt = db.prepare(`
    DELETE FROM profile_tools
    WHERE tool_id = ?
  `);

  const deleteToolEverywhereTransaction = db.transaction((toolId: string) => {
    unassignToolFromAllProfilesStmt.run(toolId);

    return deleteToolStmt.run(toolId);
  });

  const listSessionsStmt = db.prepare<SessionRow, SQLQueryBindings[]>(
    "SELECT * FROM sessions WHERE app_user_id IS NULL"
  );

  const listSessionsForUserStmt = db.prepare<SessionRow, SQLQueryBindings[]>(
    "SELECT * FROM sessions WHERE user_id = ? AND app_user_id IS NULL ORDER BY created_at ASC"
  );

  const listChildSessionsStmt = db.prepare<SessionRow, SQLQueryBindings[]>(
    "SELECT * FROM sessions WHERE parent_session_id = ? AND app_user_id IS NULL"
  );

  const getSessionStmt = db.prepare<SessionRow, SQLQueryBindings[]>(
    "SELECT * FROM sessions WHERE id = ? AND app_user_id IS NULL"
  );

  // org_id follows the profile's org. The profile move path keeps it in sync.
  const upsertSessionStmt = db.prepare(`
    INSERT INTO sessions (id, profile_id, channel, created_at, updated_at, app_user_id, user_id, model, org_id, pinned, parent_session_id, branch_message_index, thinking_effort, coding_workspace_root, coding_project_root, coding_agent, permission_mode, title)
    VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      profile_id = excluded.profile_id,
      channel = excluded.channel,
      user_id = COALESCE(excluded.user_id, sessions.user_id),
      model = excluded.model,
      coding_agent = COALESCE(excluded.coding_agent, sessions.coding_agent),
      org_id = excluded.org_id
    WHERE sessions.app_user_id IS NULL
  `);

  const codingWorkspaceInUseStmt = db.prepare<
    { id: string },
    SQLQueryBindings[]
  >("SELECT id FROM sessions WHERE coding_workspace_root = ? LIMIT 1");

  const updateSessionUpdatedAtStmt = db.prepare(
    "UPDATE sessions SET updated_at = ? WHERE id = ? AND app_user_id IS NULL"
  );

  const deleteSessionStmt = db.prepare(
    "DELETE FROM sessions WHERE id = ? AND app_user_id IS NULL"
  );

  const updateSessionModelStmt = db.prepare(
    "UPDATE sessions SET model = ? WHERE id = ? AND app_user_id IS NULL"
  );

  const updateSessionClosedAtStmt = db.prepare(
    "UPDATE sessions SET closed_at = ? WHERE id = ? AND app_user_id IS NULL"
  );

  const updateSessionThinkingEffortStmt = db.prepare(
    "UPDATE sessions SET thinking_effort = ? WHERE id = ? AND app_user_id IS NULL"
  );

  const updateSessionPermissionModeStmt = db.prepare(
    "UPDATE sessions SET permission_mode = ? WHERE id = ? AND app_user_id IS NULL"
  );

  const updateSessionPinnedStmt = db.prepare(
    "UPDATE sessions SET pinned = ? WHERE id = ? AND app_user_id IS NULL"
  );

  const updateSessionParentStmt = db.prepare(
    "UPDATE sessions SET parent_session_id = ? WHERE id = ? AND app_user_id IS NULL"
  );

  const setSessionOrderStmt = db.prepare(`
    INSERT INTO session_user_order (session_id, user_id, sort_position)
    VALUES (?, ?, ?)
    ON CONFLICT(session_id, user_id) DO UPDATE SET sort_position = excluded.sort_position
  `);

  const updateSessionTitleStmt = db.prepare(`
    UPDATE sessions SET title = ? WHERE id = ? AND app_user_id IS NULL AND title IS ?
  `);

  const getSessionTodosStmt = db.prepare<
    {
      agent_todos: string;
    },
    SQLQueryBindings[]
  >("SELECT agent_todos FROM sessions WHERE id = ? AND app_user_id IS NULL");

  const renameSessionTitleStmt = db.prepare(
    "UPDATE sessions SET title = ? WHERE id = ? AND app_user_id IS NULL"
  );

  const updateSessionTodosStmt = db.prepare(
    "UPDATE sessions SET agent_todos = ? WHERE id = ? AND app_user_id IS NULL"
  );

  const updateSessionTurnChangesStmt = db.prepare(
    "UPDATE sessions SET turn_changes = ? WHERE id = ? AND app_user_id IS NULL"
  );

  const getSessionTurnFilesStmt = db.prepare<
    { files: string },
    SQLQueryBindings[]
  >("SELECT files FROM session_turn_files WHERE session_id = ?");

  const deleteSessionTurnFilesStmt = db.prepare(
    "DELETE FROM session_turn_files WHERE session_id = ?"
  );

  const insertSessionTurnFilesStmt = db.prepare(
    "INSERT INTO session_turn_files (session_id, files, saved_at) VALUES (?, ?, ?)"
  );

  const pruneSessionTurnFilesStmt = db.prepare(
    "DELETE FROM session_turn_files WHERE session_id NOT IN (SELECT session_id FROM session_turn_files ORDER BY saved_at DESC LIMIT ?)"
  );

  const saveSessionTurn = db.transaction(
    (
      sessionId: string,
      changes: StoredSessionRecord["turnChanges"],
      files: CodeSessionTurnFile[]
    ) => {
      const { changes: updated } = updateSessionTurnChangesStmt.run(
        changes ? JSON.stringify(changes) : null,
        sessionId
      );

      deleteSessionTurnFilesStmt.run(sessionId);

      // The chat can be deleted while its turn ends.
      if (updated > 0 && files.length > 0) {
        insertSessionTurnFilesStmt.run(
          sessionId,
          JSON.stringify(files),
          new Date().toISOString()
        );
        pruneSessionTurnFilesStmt.run(MAX_SESSIONS_WITH_TURN_FILES);
      }
    }
  );

  const getSessionQuestionnaireStmt = db.prepare<
    {
      agent_questionnaire: string | null;
    },
    SQLQueryBindings[]
  >(
    "SELECT agent_questionnaire FROM sessions WHERE id = ? AND app_user_id IS NULL"
  );

  const updateSessionQuestionnaireStmt = db.prepare(
    "UPDATE sessions SET agent_questionnaire = ? WHERE id = ? AND app_user_id IS NULL"
  );

  const getSessionPlanStmt = db.prepare<
    { agent_plan: string | null },
    SQLQueryBindings[]
  >("SELECT agent_plan FROM sessions WHERE id = ? AND app_user_id IS NULL");

  const updateSessionPlanStmt = db.prepare(
    `UPDATE sessions
      SET agent_plan = ?, agent_plan_revision = agent_plan_revision + 1, agent_plan_ready = 0
      WHERE id = ? AND app_user_id IS NULL`
  );

  const listMessagesForSessionStmt = db.prepare<
    SessionMessageRow,
    SQLQueryBindings[]
  >(`
    SELECT * FROM session_messages
    WHERE session_id = ? AND EXISTS (SELECT 1 FROM sessions WHERE id = session_id AND app_user_id IS NULL)
    ORDER BY seq ASC
  `);

  const appendMessageStmt = db.prepare(`
    INSERT INTO session_messages (id, session_id, seq, payload, created_at)
    VALUES (?, ?, ?, ?, ?)
  `);

  const updateSessionPullRequestUrlStmt = db.prepare(
    "UPDATE sessions SET pull_request_url = ? WHERE id = ? AND channel = 'code'"
  );

  const updateSessionMentionedPullRequestUrlStmt = db.prepare(
    "UPDATE sessions SET mentioned_pull_request_url = ? WHERE id = ? AND channel = 'code'"
  );

  const requireWritableSession = (sessionId: string): void => {
    const retired = db
      .query("SELECT 1 FROM sessions WHERE id = ? AND app_user_id IS NOT NULL")
      .get(sessionId);

    if (retired) {
      throw new Error("Session not found.");
    }
  };

  const insertMessages = (
    sessionId: string,
    messages: StoredSessionMessageRecord[]
  ): void => {
    requireWritableSession(sessionId);

    for (const message of messages) {
      appendMessageStmt.run(
        message.id,
        sessionId,
        message.seq,
        JSON.stringify(message.payload),
        message.createdAt
      );
    }

    // Kept on the session, so it outlives a compaction of these messages.
    const pullRequestUrl = findCreatedPullRequestUrl(
      // SAFETY: the adapter stores canonical ChatMessage payloads.
      messages.map(({ payload }) => payload as ChatMessage)
    );

    if (pullRequestUrl) {
      updateSessionPullRequestUrlStmt.run(pullRequestUrl, sessionId);
    }

    // SAFETY: the adapter stores canonical ChatMessage payloads.
    const opening = messages.find(({ seq }) => seq === 0)?.payload as
      | ChatMessage
      | undefined;

    // A compaction puts its summary first, which keeps the link as it is.
    if (opening?.role === "user") {
      updateSessionMentionedPullRequestUrlStmt.run(
        findMentionedPullRequestUrl(opening),
        sessionId
      );
    }
  };

  const appendMessagesTransaction = db.transaction(insertMessages);

  const deleteMessagesForSessionStmt = db.prepare(
    "DELETE FROM session_messages WHERE session_id = ? AND EXISTS (SELECT 1 FROM sessions WHERE id = session_id AND app_user_id IS NULL)"
  );

  const replaceMessagesForSessionTransaction = db.transaction(
    (sessionId: string, messages: StoredSessionMessageRecord[]) => {
      requireWritableSession(sessionId);
      deleteMessagesForSessionStmt.run(sessionId);
      insertMessages(sessionId, messages);

      const updatedAt = messages.reduce(
        (latest, message) =>
          message.createdAt > latest ? message.createdAt : latest,
        new Date().toISOString()
      );

      updateSessionUpdatedAtStmt.run(updatedAt, sessionId);
    }
  );

  const insertAttachmentStmt = db.prepare(`
    INSERT INTO attachments (
      id, org_id, profile_id, session_id, channel, kind, filename,
      media_type, size_bytes, storage_path, created_at, ephemeral
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const getAttachmentStmt = db.prepare<AttachmentRow, SQLQueryBindings[]>(
    "SELECT * FROM attachments WHERE id = ? AND NOT EXISTS (SELECT 1 FROM sessions WHERE sessions.id = attachments.session_id AND app_user_id IS NOT NULL)"
  );

  const listAttachmentsForSessionStmt = db.prepare<
    AttachmentRow,
    SQLQueryBindings[]
  >(
    "SELECT * FROM attachments WHERE session_id = ? AND NOT EXISTS (SELECT 1 FROM sessions WHERE sessions.id = attachments.session_id AND app_user_id IS NOT NULL)"
  );

  // Gives each attachment of a session to another live session whose messages
  // still name it, so purging the first one leaves the file in place. The new
  // owner must be on the attachment's own profile, the only place the file can
  // be read from, and that profile must belong to the caller's org. A session
  // elsewhere that names the same id keeps nothing alive. An attachment nobody
  // else names keeps its owner and is deleted with it.
  const handOverSharedAttachmentsStmt = db.prepare(`
    UPDATE attachments
    SET session_id = COALESCE(
      (
        SELECT s.id
        FROM sessions AS s
        JOIN profiles AS p ON p.id = s.profile_id
        JOIN session_messages AS m ON m.session_id = s.id
        WHERE p.org_id = ?2
          AND s.profile_id = attachments.profile_id
          AND s.app_user_id IS NULL
          AND s.id != ?1
          AND instr(m.payload, '"attachmentId":"' || attachments.id || '"') > 0
        LIMIT 1
      ),
      session_id
    )
    WHERE session_id = ?1 AND org_id = ?2
  `);

  const listEphemeralAttachmentsStmt = db.prepare<
    AttachmentRow,
    SQLQueryBindings[]
  >(
    "SELECT * FROM attachments WHERE ephemeral = 1 AND NOT EXISTS (SELECT 1 FROM sessions WHERE sessions.id = attachments.session_id AND app_user_id IS NOT NULL)"
  );

  const deleteAttachmentStmt = db.prepare(
    "DELETE FROM attachments WHERE id = ? AND NOT EXISTS (SELECT 1 FROM sessions WHERE sessions.id = attachments.session_id AND app_user_id IS NOT NULL)"
  );

  // Keyset paging on the sort columns. `position` is each row's place in the
  // whole list, so the caller can tell when chats crossed a cursor between two
  // page requests. The preview is read only for the rows of the page, after the
  // LIMIT, because it parses message JSON.
  const listSessionSummariesStmt = db.prepare<
    SessionSummaryRow,
    SQLQueryBindings[]
  >(`
    WITH summaries AS (
      SELECT
        s.id,
        s.profile_id,
        s.channel,
        s.created_at,
        s.title,
        s.pinned,
        s.parent_session_id,
        s.branch_message_index,
        o.sort_position,
        COUNT(m.id) AS message_count,
        max(
          COALESCE(MAX(m.created_at), s.created_at),
          COALESCE(s.updated_at, s.created_at)
        ) AS updated_at
      FROM sessions s
      LEFT JOIN session_user_order o ON o.session_id = s.id AND o.user_id = ?12
      LEFT JOIN session_messages m ON m.session_id = s.id
      WHERE s.profile_id IN (SELECT value FROM json_each(?1))
        AND s.channel IN (SELECT value FROM json_each(?2))
        AND (?8 IS NULL OR s.id = ?8)
        AND (
          ?13 IS NULL
          OR COALESCE(s.coding_project_root, s.coding_workspace_root) = ?13
        )
        -- A Code mode sub-agent chat shows in its parent's Agents panel.
        AND (
          ?13 IS NULL
          OR s.parent_session_id IS NULL
          OR s.branch_message_index IS NOT NULL
        )
        AND (
          ?10 IS NULL
          OR s.user_id = ?10
          OR s.channel IN (SELECT value FROM json_each(?11))
          -- A sub_agent chat under a shared chat is a web chat, shared too.
          OR EXISTS (
            SELECT 1
            FROM sessions parent
            WHERE parent.id = s.parent_session_id
              AND s.branch_message_index IS NULL
              AND parent.channel IN (SELECT value FROM json_each(?11))
          )
        )
        AND s.app_user_id IS NULL
        -- A closed chat leaves Recents but a search or a lookup by id still finds it.
        AND (s.closed_at IS NULL OR ?8 IS NOT NULL OR ?9 IS NOT NULL)
        -- Only message text is searched: content is a string or an array of
        -- parts, and matching the raw JSON would let "role" hit every chat.
        -- LIKE ignores case for ASCII letters only, so "école" does not find
        -- "École": SQLite has no Unicode case folding and bun:sqlite cannot
        -- register one. That needs a folded copy of the text or an FTS5 index.
        AND (
          ?9 IS NULL
          OR s.title LIKE ?9 ESCAPE '\\'
          OR EXISTS (
            SELECT 1
            FROM session_messages sm
            WHERE sm.session_id = s.id
              AND json_extract(sm.payload, '$.role') IN ('user', 'assistant')
              AND (
                (
                  json_type(sm.payload, '$.content') = 'text'
                  AND json_extract(sm.payload, '$.content') LIKE ?9 ESCAPE '\\'
                )
                OR (
                  json_type(sm.payload, '$.content') = 'array'
                  AND EXISTS (
                    SELECT 1
                    FROM json_each(sm.payload, '$.content') AS part
                    WHERE json_extract(part.value, '$.type') = 'text'
                      AND json_extract(part.value, '$.text') LIKE ?9 ESCAPE '\\'
                  )
                )
              )
          )
        )
      GROUP BY s.id
      HAVING COUNT(m.id) > 0
    ),
    ranked AS (
      SELECT
        *,
        row_number() OVER (
          ORDER BY pinned DESC, updated_at DESC, created_at DESC, id DESC
        ) AS position
      FROM summaries
    ),
    page AS (
      SELECT * FROM ranked
      WHERE ?6 IS NULL
        OR (pinned, updated_at, created_at, id) < (?3, ?4, ?5, ?6)
      ORDER BY position
      LIMIT ?7
    )
    SELECT
      page.*,
      s.coding_agent,
      s.model,
      -- A sub-agent's chat is not in the list, so its parent shows the link.
      COALESCE(
        s.pull_request_url,
        (
          SELECT child.pull_request_url
          FROM sessions child
          WHERE child.parent_session_id = s.id
            AND child.branch_message_index IS NULL
            AND child.pull_request_url IS NOT NULL
          ORDER BY child.created_at DESC
          LIMIT 1
        ),
        s.mentioned_pull_request_url
      ) AS pull_request_url,
      p.model AS profile_model,
      (
        SELECT payload
        FROM session_messages
        WHERE session_id = page.id
          AND json_extract(payload, '$.role') = 'user'
        ORDER BY seq ASC
        LIMIT 1
      ) AS first_user_payload
    FROM page
    JOIN sessions s ON s.id = page.id
    LEFT JOIN profiles p ON p.id = page.profile_id
    ORDER BY page.position
  `);

  const getLlmUsageStatsStmt = db.prepare<LlmUsageStatsRow, SQLQueryBindings[]>(
    "SELECT * FROM llm_usage_stats WHERE org_id = ? AND id = ?"
  );

  const listLlmUsageStatsByModelStmt = db.prepare<
    LlmUsageModelStatsRow,
    SQLQueryBindings[]
  >(`
    SELECT * FROM llm_usage_model_stats
    WHERE org_id = ?
    ORDER BY request_count DESC, input_tokens + output_tokens DESC, model_id ASC
  `);

  const listLlmUsageStatsByActorStmt = db.prepare<
    LlmUsageActorStatsRow,
    SQLQueryBindings[]
  >(`
    SELECT * FROM llm_usage_actor_stats
    WHERE org_id = ?
    ORDER BY request_count DESC, input_tokens + output_tokens DESC
  `);

  const listLlmUsageDailyStatsStmt = db.prepare<
    LlmUsageDailyStatsRow,
    SQLQueryBindings[]
  >(`
    SELECT * FROM llm_usage_daily_stats
    WHERE org_id = ? AND day >= ?
    ORDER BY day ASC, model_id ASC, provider ASC
  `);

  const listMcpServersStmt = db.prepare<McpServerRow, SQLQueryBindings[]>(
    "SELECT * FROM mcp_servers"
  );

  const getMcpServerStmt = db.prepare<McpServerRow, SQLQueryBindings[]>(
    "SELECT * FROM mcp_servers WHERE id = ?"
  );

  const getMcpServerByNameStmt = db.prepare<McpServerRow, SQLQueryBindings[]>(
    "SELECT * FROM mcp_servers WHERE name = ?"
  );

  const upsertMcpServerStmt = db.prepare(`
    INSERT INTO mcp_servers (
      id, name, transport, config, enabled, status, last_error, cached_tools, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      transport = excluded.transport,
      config = excluded.config,
      enabled = excluded.enabled,
      status = excluded.status,
      last_error = excluded.last_error,
      cached_tools = excluded.cached_tools,
      updated_at = excluded.updated_at
  `);

  const deleteMcpServerStmt = db.prepare(
    "DELETE FROM mcp_servers WHERE id = ?"
  );

  const unassignMcpServerFromAllProfilesStmt = db.prepare(
    "DELETE FROM profile_mcp_servers WHERE server_id = ?"
  );

  const deleteMcpServerEverywhereTransaction = db.transaction(
    (serverId: string) => {
      unassignMcpServerFromAllProfilesStmt.run(serverId);

      return deleteMcpServerStmt.run(serverId);
    }
  );

  const listMcpServersForProfileStmt = db.prepare<
    McpServerRow,
    SQLQueryBindings[]
  >(`
    SELECT mcp_servers.*
    FROM mcp_servers
    INNER JOIN profile_mcp_servers ON profile_mcp_servers.server_id = mcp_servers.id
    WHERE profile_mcp_servers.profile_id = ?
    AND mcp_servers.enabled = 1
    ORDER BY mcp_servers.name ASC
  `);

  const assignMcpServerStmt = db.prepare(`
    INSERT OR IGNORE INTO profile_mcp_servers (profile_id, server_id)
    VALUES (?, ?)
  `);

  const unassignMcpServerStmt = db.prepare(`
    DELETE FROM profile_mcp_servers
    WHERE profile_id = ? AND server_id = ?
  `);

  const countProfileMcpAssignmentsStmt = db.prepare<
    { count: number },
    SQLQueryBindings[]
  >(`
    SELECT COUNT(*) AS count FROM profile_mcp_servers
  `);

  const listProfilesForMcpServerStmt = db.prepare<
    ProfileRow,
    SQLQueryBindings[]
  >(`
    SELECT profiles.*
    FROM profiles
    INNER JOIN profile_mcp_servers ON profile_mcp_servers.profile_id = profiles.id
    WHERE profile_mcp_servers.server_id = ?
    ORDER BY profiles.name ASC
  `);

  const listMcpServerProfileCountsStmt = db.prepare<
    {
      server_id: string;
      count: number;
    },
    SQLQueryBindings[]
  >(`
    SELECT server_id, COUNT(*) AS count
    FROM profile_mcp_servers
    GROUP BY server_id
  `);

  const listSkillsStmt = db.prepare<SkillRow, SQLQueryBindings[]>(
    "SELECT * FROM skills ORDER BY name ASC"
  );

  const getSkillStmt = db.prepare<SkillRow, SQLQueryBindings[]>(
    "SELECT * FROM skills WHERE id = ?"
  );

  // The org's own skill wins over a global skill of the same name.
  const getSkillByNameStmt = db.prepare<SkillRow, SQLQueryBindings[]>(`
    SELECT * FROM skills
    WHERE name = ? AND (org_id IS NULL OR org_id = ?)
    ORDER BY org_id IS NULL
    LIMIT 1
  `);

  const getSkillBySourcePathStmt = db.prepare<SkillRow, SQLQueryBindings[]>(
    "SELECT * FROM skills WHERE source_path = ?"
  );

  const upsertSkillStmt = db.prepare(`
    INSERT INTO skills (
      id, name, description, source_path, has_tool, disable_model_invocation, enabled, created_by, org_id, plugin_id, plugin_key, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      description = excluded.description,
      source_path = excluded.source_path,
      has_tool = excluded.has_tool,
      disable_model_invocation = excluded.disable_model_invocation,
      enabled = excluded.enabled,
      created_by = excluded.created_by,
      org_id = excluded.org_id,
      plugin_id = excluded.plugin_id,
      plugin_key = excluded.plugin_key,
      updated_at = excluded.updated_at
  `);

  const deleteSkillStmt = db.prepare("DELETE FROM skills WHERE id = ?");

  const deleteSkillVersionsStmt = db.prepare(
    "DELETE FROM skill_versions WHERE skill_id = ?"
  );

  const createSkillVersionStmt = db.prepare<
    { version: number },
    SQLQueryBindings[]
  >(`
    INSERT INTO skill_versions (
      id, skill_id, version, kind, content, note, actor_user_id, source,
      created_at
    )
    SELECT ?, ?, COALESCE(MAX(version), 0) + 1, ?, ?, ?, ?, ?, ?
    FROM skill_versions WHERE skill_id = ?
    RETURNING version
  `);

  const listSkillVersionsStmt = db.prepare<
    SkillVersionRow,
    SQLQueryBindings[]
  >(`
    SELECT
      id, skill_id, version, kind, content, note, actor_user_id, source,
      created_at
    FROM skill_versions
    WHERE skill_id = ?
    ORDER BY version DESC
    LIMIT ?
  `);

  const getSkillVersionStmt = db.prepare<SkillVersionRow, SQLQueryBindings[]>(`
    SELECT
      id, skill_id, version, kind, content, note, actor_user_id, source,
      created_at
    FROM skill_versions
    WHERE skill_id = ? AND id = ?
  `);

  const clearErasedUserSkillVersionsStmt = db.prepare(
    "UPDATE skill_versions SET actor_user_id = NULL WHERE actor_user_id = ?"
  );

  const getPluginReleaseStmt = db.prepare<PluginReleaseRow, SQLQueryBindings[]>(
    "SELECT * FROM plugin_releases WHERE plugin_id = ? AND version = ?"
  );

  const insertPluginReleaseStmt = db.prepare(`
    INSERT INTO plugin_releases (plugin_id, version, manifest, digest, created_at, source)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const fillEmptyPluginReleaseDigestStmt = db.prepare(`
    UPDATE plugin_releases
    SET digest = ?, manifest = ?
    WHERE plugin_id = ? AND version = ? AND (digest IS NULL OR digest = '')
  `);

  const getOrgPluginStmt = db.prepare<OrgPluginRow, SQLQueryBindings[]>(
    "SELECT * FROM org_plugins WHERE org_id = ? AND plugin_id = ?"
  );

  const listOrgPluginsStmt = db.prepare(
    "SELECT * FROM org_plugins ORDER BY org_id, plugin_id"
  );

  const listOrgPluginsForOrgStmt = db.prepare(
    "SELECT * FROM org_plugins WHERE org_id = ? ORDER BY plugin_id"
  );

  const listPluginReleasesStmt = db.prepare(
    "SELECT * FROM plugin_releases WHERE plugin_id = ? ORDER BY created_at ASC"
  );

  const listAllPluginReleasesStmt = db.prepare(
    "SELECT * FROM plugin_releases ORDER BY plugin_id, created_at ASC"
  );

  const deleteOrgPluginStmt = db.prepare(
    "DELETE FROM org_plugins WHERE org_id = ? AND plugin_id = ? AND revision = ?"
  );

  const deletePluginReleaseStmt = db.prepare(
    "DELETE FROM plugin_releases WHERE plugin_id = ? AND version = ?"
  );

  const insertOrgPluginStmt = db.prepare(`
    INSERT INTO org_plugins (
      org_id, plugin_id, selected_version, database_generation, lifecycle_state,
      revision, pending_operation, last_lifecycle_error, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
  `);

  const updateOrgPluginCasStmt = db.prepare(`
    UPDATE org_plugins
    SET
      selected_version = ?,
      database_generation = ?,
      lifecycle_state = ?,
      revision = revision + 1,
      pending_operation = ?,
      last_lifecycle_error = ?,
      updated_at = ?
    WHERE org_id = ? AND plugin_id = ? AND revision = ?
  `);

  const getOwnedSkillIdStmt = db.prepare<{ id: string }, SQLQueryBindings[]>(`
    SELECT id FROM skills
    WHERE org_id = ? AND plugin_id = ? AND plugin_key = ?
  `);

  const listOwnedSkillIdsStmt = db.prepare<
    { id: string; plugin_key: string } & {
      id: string;
    },
    SQLQueryBindings[]
  >(`
    SELECT id, plugin_key FROM skills
    WHERE org_id = ? AND plugin_id = ?
  `);

  const getOwnedToolIdStmt = db.prepare<{ id: string }, SQLQueryBindings[]>(`
    SELECT id FROM tools
    WHERE org_id = ? AND plugin_id = ? AND plugin_key = ?
  `);

  const listOwnedToolIdsStmt = db.prepare<
    { id: string; plugin_key: string } & {
      id: string;
    },
    SQLQueryBindings[]
  >(`
    SELECT id, plugin_key FROM tools
    WHERE org_id = ? AND plugin_id = ?
  `);

  const listProfilesWithPluginAssignmentCountStmt = db.prepare<
    { profile_id: string },
    SQLQueryBindings[]
  >(`
    SELECT profile_id FROM (
      SELECT profile_tools.profile_id AS profile_id
      FROM profile_tools
      INNER JOIN tools ON tools.id = profile_tools.tool_id
      WHERE tools.org_id = ? AND tools.plugin_id = ?
      UNION ALL
      SELECT profile_skills.profile_id AS profile_id
      FROM profile_skills
      INNER JOIN skills ON skills.id = profile_skills.skill_id
      WHERE skills.org_id = ? AND skills.plugin_id = ?
    )
    GROUP BY profile_id
    HAVING COUNT(*) = ?
  `);

  const findToolNameCollisionStmt = db.prepare(`
    SELECT id FROM tools
    WHERE name = ? AND org_id = ?
      AND NOT (plugin_id IS ? AND plugin_key IS ?)
    LIMIT 1
  `);

  const listSkillsForProfileStmt = db.prepare<SkillRow, SQLQueryBindings[]>(`
    SELECT skills.*
    FROM skills
    INNER JOIN profile_skills ON profile_skills.skill_id = skills.id
    WHERE profile_skills.profile_id = ?
    ORDER BY skills.name ASC
  `);

  const assignSkillStmt = db.prepare(`
    INSERT OR IGNORE INTO profile_skills (profile_id, skill_id)
    VALUES (?, ?)
  `);

  const unassignSkillStmt = db.prepare(`
    DELETE FROM profile_skills
    WHERE profile_id = ? AND skill_id = ?
  `);

  const unassignSkillFromAllProfilesStmt = db.prepare(`
    DELETE FROM profile_skills WHERE skill_id = ?
  `);

  const listSkillUsageForProfileStmt = db.prepare<
    SkillUsageRow,
    SQLQueryBindings[]
  >(`
    SELECT * FROM profile_skill_usage WHERE profile_id = ?
  `);

  const getSkillUsageStmt = db.prepare<SkillUsageRow, SQLQueryBindings[]>(`
    SELECT * FROM profile_skill_usage WHERE profile_id = ? AND skill_id = ?
  `);

  const incrementSkillUsageStmt = db.prepare(`
    INSERT INTO profile_skill_usage (
      org_id,
      profile_id,
      skill_id,
      view_count,
      use_count,
      patch_count,
      last_viewed_at,
      last_used_at,
      last_patched_at,
      created_at,
      updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(profile_id, skill_id) DO UPDATE SET
      view_count = profile_skill_usage.view_count + excluded.view_count,
      use_count = profile_skill_usage.use_count + excluded.use_count,
      patch_count = profile_skill_usage.patch_count + excluded.patch_count,
      last_viewed_at = COALESCE(excluded.last_viewed_at, profile_skill_usage.last_viewed_at),
      last_used_at = COALESCE(excluded.last_used_at, profile_skill_usage.last_used_at),
      last_patched_at = COALESCE(excluded.last_patched_at, profile_skill_usage.last_patched_at),
      updated_at = excluded.updated_at
  `);

  const incrementLlmUsageStatsStmt = db.prepare(`
    INSERT INTO llm_usage_stats (
      org_id,
      id,
      request_count,
      input_tokens,
      output_tokens,
      estimated_cost_usd,
      tracked_since,
      updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(org_id, id) DO UPDATE SET
      request_count = llm_usage_stats.request_count + excluded.request_count,
      input_tokens = llm_usage_stats.input_tokens + excluded.input_tokens,
      output_tokens = llm_usage_stats.output_tokens + excluded.output_tokens,
      estimated_cost_usd = llm_usage_stats.estimated_cost_usd + excluded.estimated_cost_usd,
      updated_at = excluded.updated_at
  `);

  const incrementLlmUsageStatsByModelStmt = db.prepare(`
    INSERT INTO llm_usage_model_stats (
      org_id,
      model_id,
      request_count,
      input_tokens,
      output_tokens,
      estimated_cost_usd,
      tracked_since,
      updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(org_id, model_id) DO UPDATE SET
      request_count = llm_usage_model_stats.request_count + excluded.request_count,
      input_tokens = llm_usage_model_stats.input_tokens + excluded.input_tokens,
      output_tokens = llm_usage_model_stats.output_tokens + excluded.output_tokens,
      estimated_cost_usd = llm_usage_model_stats.estimated_cost_usd + excluded.estimated_cost_usd,
      updated_at = excluded.updated_at
  `);

  // An empty string stands for "no agent" or "no user": SQLite treats every
  // NULL in a primary key as distinct, so NULL would split the unattributed group.
  const incrementLlmUsageStatsByActorStmt = db.prepare(`
    INSERT INTO llm_usage_actor_stats (
      org_id,
      profile_id,
      user_id,
      request_count,
      input_tokens,
      output_tokens,
      estimated_cost_usd,
      tracked_since,
      updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(org_id, profile_id, user_id) DO UPDATE SET
      request_count = llm_usage_actor_stats.request_count + excluded.request_count,
      input_tokens = llm_usage_actor_stats.input_tokens + excluded.input_tokens,
      output_tokens = llm_usage_actor_stats.output_tokens + excluded.output_tokens,
      estimated_cost_usd = llm_usage_actor_stats.estimated_cost_usd + excluded.estimated_cost_usd,
      updated_at = excluded.updated_at
  `);

  const incrementLlmUsageDailyStatsStmt = db.prepare(`
    INSERT INTO llm_usage_daily_stats (
      org_id,
      day,
      model_id,
      provider,
      request_count,
      input_tokens,
      output_tokens,
      estimated_cost_usd,
      updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(org_id, day, model_id, provider) DO UPDATE SET
      request_count = llm_usage_daily_stats.request_count + excluded.request_count,
      input_tokens = llm_usage_daily_stats.input_tokens + excluded.input_tokens,
      output_tokens = llm_usage_daily_stats.output_tokens + excluded.output_tokens,
      estimated_cost_usd = llm_usage_daily_stats.estimated_cost_usd + excluded.estimated_cost_usd,
      updated_at = excluded.updated_at
  `);

  const incrementLlmTurnUsageStmt = db.prepare(`
    INSERT INTO llm_turn_usage (
      org_id, bucket, arm, turns, input_tokens, output_tokens, estimated_turns, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(org_id, bucket, arm) DO UPDATE SET
      turns = llm_turn_usage.turns + excluded.turns,
      input_tokens = llm_turn_usage.input_tokens + excluded.input_tokens,
      output_tokens = llm_turn_usage.output_tokens + excluded.output_tokens,
      estimated_turns = llm_turn_usage.estimated_turns + excluded.estimated_turns,
      updated_at = excluded.updated_at
  `);

  const listLlmTurnUsageStmt = db.prepare<
    {
      bucket: string;
      estimated_turns: number;
      input_tokens: number;
      org_id: string;
      output_tokens: number;
      turns: number;
    },
    SQLQueryBindings[]
  >("SELECT * FROM llm_turn_usage WHERE org_id = ? ORDER BY bucket ASC");

  const getWorkspaceSettingsStmt = db.prepare<
    WorkspaceSettingsRow,
    SQLQueryBindings[]
  >("SELECT * FROM workspace_settings WHERE id = ?");

  const upsertWorkspaceSettingsStmt = db.prepare(`
    INSERT INTO workspace_settings (
      id,
      vision_model,
      transcription_model,
      image_model,
      video_model,
      automation_worker_poll_interval_ms,
      audit_retention_days,
      updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      vision_model = excluded.vision_model,
      transcription_model = excluded.transcription_model,
      image_model = excluded.image_model,
      video_model = excluded.video_model,
      automation_worker_poll_interval_ms = excluded.automation_worker_poll_interval_ms,
      audit_retention_days = excluded.audit_retention_days,
      updated_at = excluded.updated_at
  `);

  const listNotificationDestinationsForOrgStmt = db.prepare<
    NotificationDestinationRow,
    SQLQueryBindings[]
  >(`
    SELECT id, name, channel, config, secret_hash, org_id, created_at, updated_at
    FROM notification_destinations
    WHERE org_id = ?
    ORDER BY created_at DESC
  `);

  const getNotificationDestinationStmt = db.prepare<
    NotificationDestinationRow,
    SQLQueryBindings[]
  >(`
    SELECT id, name, channel, config, secret_hash, org_id, created_at, updated_at
    FROM notification_destinations
    WHERE id = ?
  `);

  const upsertNotificationDestinationStmt = db.prepare(`
    INSERT INTO notification_destinations (
      id,
      name,
      channel,
      config,
      secret_hash,
      org_id,
      created_at,
      updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      channel = excluded.channel,
      config = excluded.config,
      secret_hash = excluded.secret_hash,
      org_id = excluded.org_id,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at
  `);

  const deleteNotificationDestinationStmt = db.prepare(`
    DELETE FROM notification_destinations WHERE id = ?
  `);

  const claimNotificationWebhookDeliveryStmt = db.prepare(`
    INSERT OR IGNORE INTO notification_webhook_deliveries (
      destination_id,
      event_id,
      created_at
    )
    VALUES (?, ?, ?)
  `);

  const pruneNotificationWebhookDeliveriesStmt = db.prepare(`
    DELETE FROM notification_webhook_deliveries
    WHERE created_at < ?
  `);

  const claimAutomationWebhookDeliveryStmt = db.prepare(`
    INSERT OR IGNORE INTO automation_webhook_deliveries (
      automation_id,
      delivery_id,
      created_at
    )
    VALUES (?, ?, ?)
  `);

  const pruneAutomationWebhookDeliveriesStmt = db.prepare(`
    DELETE FROM automation_webhook_deliveries
    WHERE created_at < ?
  `);

  const releaseAutomationWebhookDeliveryStmt = db.prepare(`
    DELETE FROM automation_webhook_deliveries
    WHERE automation_id = ? AND delivery_id = ?
  `);

  const listComposioToolkitsForOrgStmt = db.prepare<
    ComposioToolkitRow,
    SQLQueryBindings[]
  >(`
    SELECT
      id,
      org_id,
      toolkit_slug,
      display_name,
      status,
      connected_account_id,
      session_id_enc,
      oauth_state_hash,
      cached_tools,
      last_error,
      created_at,
      updated_at
    FROM composio_toolkits
    WHERE org_id = ?
    ORDER BY display_name ASC
  `);

  const getComposioToolkitStmt = db.prepare<
    ComposioToolkitRow,
    SQLQueryBindings[]
  >(`
    SELECT
      id,
      org_id,
      toolkit_slug,
      display_name,
      status,
      connected_account_id,
      session_id_enc,
      oauth_state_hash,
      cached_tools,
      last_error,
      created_at,
      updated_at
    FROM composio_toolkits
    WHERE id = ?
  `);

  const getComposioToolkitBySlugStmt = db.prepare<
    ComposioToolkitRow,
    SQLQueryBindings[]
  >(`
    SELECT
      id,
      org_id,
      toolkit_slug,
      display_name,
      status,
      connected_account_id,
      session_id_enc,
      oauth_state_hash,
      cached_tools,
      last_error,
      created_at,
      updated_at
    FROM composio_toolkits
    WHERE org_id = ? AND toolkit_slug = ?
  `);

  const upsertComposioToolkitStmt = db.prepare(`
    INSERT INTO composio_toolkits (
      id,
      org_id,
      toolkit_slug,
      display_name,
      status,
      connected_account_id,
      session_id_enc,
      oauth_state_hash,
      cached_tools,
      last_error,
      created_at,
      updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      org_id = excluded.org_id,
      toolkit_slug = excluded.toolkit_slug,
      display_name = excluded.display_name,
      status = excluded.status,
      connected_account_id = excluded.connected_account_id,
      session_id_enc = excluded.session_id_enc,
      oauth_state_hash = excluded.oauth_state_hash,
      cached_tools = excluded.cached_tools,
      last_error = excluded.last_error,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at
  `);

  const listProfileComposioToolkitsStmt = db.prepare<
    ProfileComposioToolkitRow,
    SQLQueryBindings[]
  >(`
    SELECT profile_id, toolkit_id, allowed_actions
    FROM profile_composio_toolkits
    WHERE profile_id = ?
  `);

  const deleteProfileComposioToolkitsStmt = db.prepare(`
    DELETE FROM profile_composio_toolkits WHERE profile_id = ?
  `);

  const insertProfileComposioToolkitStmt = db.prepare(`
    INSERT INTO profile_composio_toolkits (profile_id, toolkit_id, allowed_actions)
    VALUES (?, ?, ?)
  `);

  const replaceProfileComposioToolkitsTransaction = db.transaction(
    (profileId: string, assignments: StoredProfileComposioToolkitRecord[]) => {
      deleteProfileComposioToolkitsStmt.run(profileId);

      for (const assignment of assignments) {
        insertProfileComposioToolkitStmt.run(
          assignment.profileId,
          assignment.toolkitId,
          assignment.allowedActions
            ? JSON.stringify(assignment.allowedActions)
            : null
        );
      }
    }
  );

  const listComposioUserConnectionsForUserStmt = db.prepare<
    ComposioUserConnectionRow,
    SQLQueryBindings[]
  >(`
    SELECT
      id,
      org_id,
      user_id,
      toolkit_id,
      status,
      connected_account_id,
      session_id_enc,
      oauth_state_hash,
      last_error,
      created_at,
      updated_at
    FROM composio_user_connections
    WHERE org_id = ? AND user_id = ?
    ORDER BY updated_at DESC
  `);

  const getComposioUserConnectionStmt = db.prepare<
    ComposioUserConnectionRow,
    SQLQueryBindings[]
  >(`
    SELECT
      id,
      org_id,
      user_id,
      toolkit_id,
      status,
      connected_account_id,
      session_id_enc,
      oauth_state_hash,
      last_error,
      created_at,
      updated_at
    FROM composio_user_connections
    WHERE user_id = ? AND toolkit_id = ?
  `);

  const getComposioUserConnectionByIdStmt = db.prepare<
    ComposioUserConnectionRow,
    SQLQueryBindings[]
  >(`
    SELECT
      id,
      org_id,
      user_id,
      toolkit_id,
      status,
      connected_account_id,
      session_id_enc,
      oauth_state_hash,
      last_error,
      created_at,
      updated_at
    FROM composio_user_connections
    WHERE id = ?
  `);

  const upsertComposioUserConnectionStmt = db.prepare(`
    INSERT INTO composio_user_connections (
      id,
      org_id,
      user_id,
      toolkit_id,
      status,
      connected_account_id,
      session_id_enc,
      oauth_state_hash,
      last_error,
      created_at,
      updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      org_id = excluded.org_id,
      user_id = excluded.user_id,
      toolkit_id = excluded.toolkit_id,
      status = excluded.status,
      connected_account_id = excluded.connected_account_id,
      session_id_enc = excluded.session_id_enc,
      oauth_state_hash = excluded.oauth_state_hash,
      last_error = excluded.last_error,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at
  `);

  const deleteComposioUserConnectionStmt = db.prepare(`
    DELETE FROM composio_user_connections WHERE id = ?
  `);

  const updateUserMfaStmt = db.prepare(`
    UPDATE users
    SET mfa_enabled = ?,
        mfa_totp_secret_enc = ?,
        mfa_totp_pending_secret_enc = ?,
        mfa_totp_last_step = ?,
        updated_at = ?
    WHERE id = ?
  `);

  const activateUserMfaStmt = db.prepare(`
    UPDATE users
    SET mfa_enabled = 1,
        mfa_totp_secret_enc = ?,
        mfa_totp_pending_secret_enc = NULL,
        mfa_totp_last_step = ?,
        updated_at = ?
    WHERE id = ? AND mfa_enabled = 0 AND mfa_totp_pending_secret_enc IS NOT NULL
  `);

  const setPendingMfaSecretStmt = db.prepare(`
    UPDATE users
    SET mfa_totp_pending_secret_enc = ?, updated_at = ?
    WHERE id = ?
  `);

  const consumeMfaTotpStepStmt = db.prepare(`
    UPDATE users
    SET mfa_totp_last_step = ?
    WHERE id = ?
      AND mfa_enabled = 1
      AND (mfa_totp_last_step IS NULL OR mfa_totp_last_step < ?)
  `);

  const createMfaBackupCodeStmt = db.prepare(`
    INSERT INTO user_mfa_backup_codes (id, user_id, code_hash, used_at, created_at)
    VALUES (?, ?, ?, ?, ?)
  `);

  const consumeMfaBackupCodeStmt = db.prepare(`
    UPDATE user_mfa_backup_codes
    SET used_at = ?
    WHERE user_id = ? AND code_hash = ? AND used_at IS NULL
  `);

  const countUnusedMfaBackupCodesStmt = db.prepare<
    {
      count: number;
    },
    SQLQueryBindings[]
  >(`
    SELECT COUNT(*) AS count
    FROM user_mfa_backup_codes
    WHERE user_id = ? AND used_at IS NULL
  `);

  const deleteMfaBackupCodesStmt = db.prepare(`
    DELETE FROM user_mfa_backup_codes
    WHERE user_id = ?
  `);

  const createPasskeyStmt = db.prepare(`
    INSERT INTO user_passkeys (
      id, user_id, credential_id, public_key, counter, transports, name, created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const createPasskeyChallengeStmt = db.prepare(`
    INSERT INTO user_passkey_challenges (
      challenge, user_id, type, expires_at, created_at
    )
    VALUES (?, ?, ?, ?, ?)
  `);

  const deleteExpiredPasskeyChallengesStmt = db.prepare(`
    DELETE FROM user_passkey_challenges
    WHERE expires_at <= ?
  `);

  const consumePasskeyChallengeStmt = db.prepare(`
    DELETE FROM user_passkey_challenges
    WHERE challenge = ? AND type = ? AND expires_at > ?
      AND (user_id = ? OR user_id IS NULL)
  `);

  const deleteRegistrationChallengesStmt = db.prepare(
    "DELETE FROM user_passkey_challenges WHERE user_id = ? AND type = 'registration'"
  );

  const deletePasskeysStmt = db.prepare(
    "DELETE FROM user_passkeys WHERE user_id = ?"
  );

  const getPasskeyStmt = db.prepare<PasskeyRow, SQLQueryBindings[]>(`
    SELECT id, user_id, credential_id, public_key, counter, transports, name, created_at
    FROM user_passkeys
    WHERE user_id = ? AND credential_id = ?
  `);

  const getPasskeyByCredentialIdStmt = db.prepare<
    PasskeyRow,
    SQLQueryBindings[]
  >(`
    SELECT id, user_id, credential_id, public_key, counter, transports, name, created_at
    FROM user_passkeys
    WHERE credential_id = ?
  `);

  const listPasskeysStmt = db.prepare<PasskeyRow, SQLQueryBindings[]>(`
    SELECT id, user_id, credential_id, public_key, counter, transports, name, created_at
    FROM user_passkeys
    WHERE user_id = ?
    ORDER BY created_at ASC
  `);

  const updatePasskeyCounterStmt = db.prepare(`
    UPDATE user_passkeys SET counter = ? WHERE user_id = ? AND credential_id = ?
  `);

  const getUserByEmailStmt = db.prepare<UserRow, SQLQueryBindings[]>(
    "SELECT * FROM users WHERE email = ?"
  );

  const getUserByIdStmt = db.prepare<UserRow, SQLQueryBindings[]>(
    "SELECT * FROM users WHERE id = ?"
  );

  const createUserStmt = db.prepare(`
    INSERT INTO users (
      id, email, password_hash, name, phone, is_platform_admin,
      mfa_enabled, mfa_totp_secret_enc, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const updateUserProfileStmt = db.prepare(`
    UPDATE users
    SET name = ?, phone = ?, email = COALESCE(?, email), updated_at = ?
    WHERE id = ?
  `);

  const updateUserPasswordStmt = db.prepare(`
    UPDATE users
    SET password_hash = ?, updated_at = ?
    WHERE id = ?
  `);

  // disableMember checks the last-admin rules before it writes, so a
  // concurrent disable, remove or demote can pass the same check. One
  // statement re-checks both install-wide rules: every live org the user
  // administers keeps another usable admin, and a platform admin leaves
  // another usable platform admin. The org filter matches listUserOrganizations.
  const disableUserUnlessLastAdminStmt = db.prepare(`
    UPDATE users
    SET disabled_at = ?, updated_at = ?
    WHERE id = ?
      AND NOT EXISTS (
        SELECT 1 FROM org_members om
        INNER JOIN organizations o ON o.id = om.org_id
        WHERE om.user_id = users.id AND om.role = 'admin'
          AND o.archived_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM org_team_creation_requests WHERE team_org_id = o.id AND completed_at IS NULL)
          AND NOT EXISTS (
            SELECT 1 FROM org_members other
            JOIN users u ON u.id = other.user_id
            WHERE other.org_id = om.org_id AND other.role = 'admin'
              AND other.user_id != users.id AND u.disabled_at IS NULL))
      AND (is_platform_admin = 0
        OR EXISTS (
          SELECT 1 FROM users u
          WHERE u.is_platform_admin = 1 AND u.id != users.id
            AND u.disabled_at IS NULL))
  `);

  const enableUserStmt = db.prepare(`
    UPDATE users
    SET disabled_at = NULL, updated_at = ?
    WHERE id = ?
  `);

  const clearErasedUserSessionsStmt = db.prepare(
    "UPDATE sessions SET user_id = NULL WHERE user_id = ?"
  );

  const clearErasedUserOrgMemoryProposalsStmt = db.prepare(`
    UPDATE org_memory_proposals
    SET proposed_by_user_id = CASE WHEN proposed_by_user_id = ? THEN NULL ELSE proposed_by_user_id END,
        reviewer_user_id = CASE WHEN reviewer_user_id = ? THEN NULL ELSE reviewer_user_id END
    WHERE proposed_by_user_id = ? OR reviewer_user_id = ?
  `);

  const clearErasedUserSkillProposalsStmt = db.prepare(`
    UPDATE skill_proposals
    SET proposed_by_user_id = CASE WHEN proposed_by_user_id = ? THEN NULL ELSE proposed_by_user_id END,
        reviewer_user_id = CASE WHEN reviewer_user_id = ? THEN NULL ELSE reviewer_user_id END
    WHERE proposed_by_user_id = ? OR reviewer_user_id = ?
  `);

  const clearErasedUserSkillSuggestionsStmt = db.prepare(`
    UPDATE skill_suggestions SET proposed_by_user_id = NULL
    WHERE proposed_by_user_id = ?
  `);

  const clearErasedUserProfileEventsStmt = db.prepare(`
    UPDATE profile_change_events SET actor_user_id = NULL
    WHERE actor_user_id = ?
  `);

  const deleteErasedUserAutomationReadsStmt = db.prepare(
    "DELETE FROM automation_run_read_state WHERE user_id = ?"
  );

  const deleteErasedUserMembershipsStmt = db.prepare(
    "DELETE FROM org_members WHERE user_id = ?"
  );

  const deleteErasedUserJoinRequestsStmt = db.prepare(
    "DELETE FROM org_join_requests WHERE user_id = ?"
  );

  const deleteErasedUserChannelMappingsStmt = db.prepare(
    "DELETE FROM channel_org_mappings WHERE user_id = ?"
  );

  const deleteErasedUserBrowserSessionsStmt = db.prepare(
    "DELETE FROM browser_sessions WHERE user_id = ?"
  );

  const deleteErasedUserPasswordResetsStmt = db.prepare(
    "DELETE FROM password_reset_tokens WHERE user_id = ?"
  );

  const deleteErasedUserComposioConnectionsStmt = db.prepare(
    "DELETE FROM composio_user_connections WHERE user_id = ?"
  );

  const anonymizeErasedUserStmt = db.prepare(`
    UPDATE users
    SET email = ?, password_hash = ?, name = NULL, phone = NULL,
        is_platform_admin = 0, disabled_at = ?, user_context = NULL, updated_at = ?
    WHERE id = ?
  `);

  const eraseUserTransaction = db.transaction(
    (input: {
      id: string;
      email: string;
      passwordHash: string;
      updatedAt: string;
    }) => {
      // Erasing drops admin rows and the platform flag, so it must pass the
      // same last-admin rule as a disable before anything else is written.
      if (
        disableUserUnlessLastAdminStmt.run(
          input.updatedAt,
          input.updatedAt,
          input.id
        ).changes === 0
      ) {
        return 0;
      }

      clearErasedUserSessionsStmt.run(input.id);
      clearErasedUserOrgMemoryProposalsStmt.run(
        input.id,
        input.id,
        input.id,
        input.id
      );
      clearErasedUserSkillProposalsStmt.run(
        input.id,
        input.id,
        input.id,
        input.id
      );
      clearErasedUserSkillSuggestionsStmt.run(input.id);
      clearErasedUserProfileEventsStmt.run(input.id);
      clearErasedUserSkillVersionsStmt.run(input.id);
      deleteErasedUserAutomationReadsStmt.run(input.id);
      deleteErasedUserMembershipsStmt.run(input.id);
      deleteErasedUserJoinRequestsStmt.run(input.id);
      deleteErasedUserChannelMappingsStmt.run(input.id);
      deleteErasedUserBrowserSessionsStmt.run(input.id);
      deleteErasedUserPasswordResetsStmt.run(input.id);
      deleteErasedUserComposioConnectionsStmt.run(input.id);
      deleteUserAutomationWebhookSecretsStmt.run(input.id);

      return anonymizeErasedUserStmt.run(
        input.email,
        input.passwordHash,
        input.updatedAt,
        input.updatedAt,
        input.id
      ).changes;
    }
  );

  // Per-org context lives on org_members only. users.user_context is a legacy
  // column left in place for existing installs; migrateLegacyUserContextToOrgMembers
  // copies any remaining values once, and this read path must not use it (#550).
  const getUserContextStmt = db.prepare<
    {
      user_context?: string | null;
    },
    SQLQueryBindings[]
  >(`
    SELECT om.user_context AS user_context
    FROM org_members om
    WHERE om.org_id = ? AND om.user_id = ?
  `);

  const setUserContextStmt = db.prepare(`
    UPDATE org_members
    SET user_context = ?
    WHERE org_id = ? AND user_id = ?
  `);

  const countUsersStmt = db.prepare<{ count: number }, SQLQueryBindings[]>(
    "SELECT COUNT(*) as count FROM users"
  );

  const countHumanUsersStmt = db.prepare<
    {
      count: number;
    },
    SQLQueryBindings[]
  >("SELECT COUNT(*) as count FROM users WHERE id != ?");

  const listPlatformAdminUsersStmt = db.prepare<UserRow, SQLQueryBindings[]>(
    "SELECT * FROM users WHERE is_platform_admin = 1"
  );

  const appendSessionStepStmt = db.prepare(`
    INSERT INTO session_steps (
      org_id, session_id, profile_id, actor, tool_name, started_at, completed_at, outcome
    )
    SELECT org_id, id, profile_id, ?, ?, ?, ?, ?
    FROM sessions
    WHERE org_id = ? AND id = ? AND profile_id = ? AND closed_at IS NULL
  `);

  const listSessionStepsStmt = db.prepare<
    StoredSessionStep,
    SQLQueryBindings[]
  >(`
    SELECT step.id, step.org_id AS orgId, step.session_id AS sessionId,
      step.profile_id AS profileId, step.actor, step.tool_name AS toolName,
      step.started_at AS startedAt, step.completed_at AS completedAt, step.outcome
    FROM session_steps AS step
    JOIN sessions AS session ON session.id = step.session_id
    WHERE session.org_id = ? AND step.session_id = ? AND step.id > ?
    ORDER BY step.id
    LIMIT 100
  `);

  const createAuditEventStmt = db.prepare(`
    INSERT INTO audit_events (
      id, actor_user_id, org_id, action, resource_type, resource_id,
      metadata, request_id, created_at,
      outcome, status, method, route, session_id, actor_mode,
      client_ip, forwarded_for, user_agent, seq, prev_hash, hash
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const auditChainHeadStmt = db.prepare(`
    SELECT seq, hash
    FROM audit_events
    WHERE seq IS NOT NULL
    ORDER BY seq DESC
    LIMIT 1
  `);

  // Drops the oldest stretch of the chain past retention. Stops at the first
  // row still inside the window and always keeps the head, so the rows left
  // stay one contiguous chain that the next append links to.
  // It runs inside a chat-turn write, so each call deletes at most
  // AUDIT_PRUNE_CHUNK_ROWS rows and only looks that far down the chain; a
  // backlog drains a chunk per prune instead of stalling one append.
  // ponytail: a backlog bigger than the write rate drains slowly; move this
  // to a timer outside the request path if that ever matters.
  const pruneAuditEventsStmt = db.prepare<unknown, [{ $days: number }]>(`
    DELETE FROM audit_events
    WHERE rowid IN (
      SELECT rowid FROM audit_events
      WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-' || $days || ' days')
        AND (seq IS NULL OR seq < COALESCE(
          (
            SELECT MIN(seq) FROM (
              SELECT seq, created_at FROM audit_events
              WHERE seq IS NOT NULL
              ORDER BY seq
              LIMIT ${AUDIT_PRUNE_CHUNK_ROWS + 1}
            )
            WHERE created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-' || $days || ' days')
          ),
          (SELECT MAX(seq) FROM audit_events)
        ))
      ORDER BY seq
      LIMIT ${AUDIT_PRUNE_CHUNK_ROWS}
    )
  `);

  const countPrunableAuditEventsStmt = db.prepare<
    { count: number },
    [{ $days: number }]
  >(`
    SELECT COUNT(*) AS count
    FROM audit_events
    WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-' || $days || ' days')
      AND (seq IS NULL OR seq < COALESCE(
        (
          SELECT MIN(seq) FROM audit_events
          WHERE seq IS NOT NULL
            AND created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-' || $days || ' days')
        ),
        (SELECT MAX(seq) FROM audit_events)
      ))
  `);

  function readAuditRetentionDays(): number {
    return clampAuditRetentionDays(
      getWorkspaceSettingsStmt.get(WORKSPACE_SETTINGS_ID)
        ?.audit_retention_days ?? AUDIT_EVENT_RETENTION_DAYS
    );
  }

  /** Appends one row to the hash chain. Call inside a transaction. */
  function appendAuditEvent(record: CreateAuditEventInput): number {
    // SAFETY: The statement selects `hash, seq` from the top chained row.
    const head = auditChainHeadStmt.get() as {
      hash: string;
      seq: number;
    } | null;

    const seq = (head?.seq ?? 0) + 1;
    const prevHash = head?.hash ?? "";
    const metadata = JSON.stringify(record.metadata ?? {});
    const outcome = record.outcome ?? "success";

    const hash = computeAuditEventHash({
      action: record.action,
      actorMode: record.actorMode ?? null,
      actorUserId: record.actorUserId ?? null,
      clientIp: record.clientIp ?? null,
      createdAt: record.createdAt,
      forwardedFor: record.forwardedFor ?? null,
      id: record.id,
      metadata,
      method: record.method ?? null,
      orgId: record.orgId ?? null,
      outcome,
      prevHash,
      requestId: record.requestId ?? null,
      resourceId: record.resourceId ?? null,
      resourceType: record.resourceType,
      route: record.route ?? null,
      seq,
      sessionId: record.sessionId ?? null,
      status: record.status ?? null,
      userAgent: record.userAgent ?? null,
    });

    createAuditEventStmt.run(
      record.id,
      record.actorUserId ?? null,
      record.orgId ?? null,
      record.action,
      record.resourceType,
      record.resourceId ?? null,
      metadata,
      record.requestId ?? null,
      record.createdAt,
      outcome,
      record.status ?? null,
      record.method ?? null,
      record.route ?? null,
      record.sessionId ?? null,
      record.actorMode ?? null,
      record.clientIp ?? null,
      record.forwardedFor ?? null,
      record.userAgent ?? null,
      seq,
      prevHash,
      hash
    );

    return seq;
  }

  /** Prunes rows past retention and records the prune in the chain itself. */
  function pruneExpiredAuditEvents(): void {
    const retentionDays = readAuditRetentionDays();

    if (retentionDays <= 0) {
      return;
    }

    const deleted = pruneAuditEventsStmt.run({ $days: retentionDays }).changes;

    if (deleted > 0) {
      appendAuditEvent({
        action: "audit.prune",
        actorMode: "system",
        createdAt: new Date().toISOString(),
        id: `audit_${crypto.randomUUID()}`,
        metadata: { deleted, retentionDays },
        resourceType: "audit_event",
      });
    }
  }

  const auditLegacyRowCountStmt = db.prepare(`
    SELECT count(*) AS count
    FROM audit_events
    WHERE seq IS NULL
  `);

  const listAuditEventsStmt = db.prepare<AuditEventRow, [AuditEventFilter]>(`
    SELECT
      id, actor_user_id, org_id, action, resource_type, resource_id,
      metadata, request_id, created_at,
      outcome, status, method, route, session_id, actor_mode,
      client_ip, forwarded_for, user_agent, seq, prev_hash, hash
    FROM audit_events
    ${AUDIT_EVENT_FILTER_SQL}
    ORDER BY created_at DESC, seq DESC, id DESC
    LIMIT $limit OFFSET $offset
  `);

  const countAuditEventsStmt = db.prepare<
    { count: number },
    [AuditEventFilter]
  >(`
    SELECT count(*) AS count
    FROM audit_events
    ${AUDIT_EVENT_FILTER_SQL}
  `);

  const listAuditEventCategoriesStmt = db.prepare(`
    SELECT DISTINCT action FROM audit_events WHERE (? IS NULL OR org_id = ?)
  `);

  const verifyAuditChainStmt = db.prepare<AuditEventRow, SQLQueryBindings[]>(`
    SELECT
      id, actor_user_id, org_id, action, resource_type, resource_id,
      metadata, request_id, created_at,
      outcome, status, method, route, session_id, actor_mode,
      client_ip, forwarded_for, user_agent, seq, prev_hash, hash
    FROM audit_events
    WHERE seq IS NOT NULL AND seq > ?
    ORDER BY seq
    LIMIT ?
  `);

  // Keyset pages by rowid (insertion order), so no statement stays open
  // while a slow export client reads, and two exports cannot share a cursor.
  const exportAuditEventsStmt = db.prepare<
    AuditEventRow & { row_id: number },
    SQLQueryBindings[]
  >(`
    SELECT
      rowid AS row_id, id, actor_user_id, org_id, action, resource_type, resource_id,
      metadata, request_id, created_at,
      outcome, status, method, route, session_id, actor_mode,
      client_ip, forwarded_for, user_agent, seq, prev_hash, hash
    FROM audit_events
    WHERE (? IS NULL OR org_id = ?) AND rowid > ?
    ORDER BY rowid
    LIMIT ?
  `);

  const createBrowserSessionStmt = db.prepare(`
    INSERT INTO browser_sessions (
      id,
      user_id,
      session_token_hash,
      csrf_token_hash,
      created_at,
      expires_at,
      revoked_at,
      last_used_at,
      active_org_id,
      user_agent
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const getBrowserSessionByTokenHashStmt = db.prepare<
    BrowserSessionRow,
    SQLQueryBindings[]
  >(`
    SELECT * FROM browser_sessions
    WHERE session_token_hash = ?
    LIMIT 1
  `);

  const revokeBrowserSessionByTokenHashStmt = db.prepare(`
    UPDATE browser_sessions
    SET revoked_at = ?
    WHERE session_token_hash = ? AND revoked_at IS NULL
  `);

  const listBrowserSessionsForUserStmt = db.prepare<
    BrowserSessionRow,
    SQLQueryBindings[]
  >(`
    SELECT * FROM browser_sessions
    WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?
    ORDER BY COALESCE(last_used_at, created_at) DESC, id DESC
  `);

  const revokeBrowserSessionForUserStmt = db.prepare(`
    UPDATE browser_sessions
    SET revoked_at = ?
    WHERE id = ? AND user_id = ? AND revoked_at IS NULL
  `);

  const revokeBrowserSessionsForUserExceptStmt = db.prepare(`
    UPDATE browser_sessions
    SET revoked_at = ?
    WHERE user_id = ? AND (? IS NULL OR id != ?) AND revoked_at IS NULL
  `);

  const revokeBrowserSessionsForUserStmt = db.prepare(`
    UPDATE browser_sessions
    SET revoked_at = ?
    WHERE user_id = ? AND revoked_at IS NULL
  `);

  // Nakama Desktop computers are sign-ins too: each "sign out everywhere"
  // (password change or reset, MFA change, admin revoke) ends them as well.
  const revokeComputersForUserStmt = db.prepare(`
    UPDATE computers
    SET revoked_at = ?
    WHERE user_id = ? AND revoked_at IS NULL
  `);

  const revokeComputersForOrgMemberStmt = db.prepare(`
    UPDATE computers
    SET revoked_at = ?
    WHERE org_id = ? AND user_id = ? AND revoked_at IS NULL
  `);

  const updateBrowserSessionLastUsedAtStmt = db.prepare(`
    UPDATE browser_sessions
    SET last_used_at = ?, user_agent = COALESCE(user_agent, ?)
    WHERE id = ?
  `);

  const updateBrowserSessionActiveOrgIdStmt = db.prepare(`
    UPDATE browser_sessions
    SET active_org_id = ?
    WHERE id = ?
  `);

  const createPasswordResetTokenStmt = db.prepare(`
    INSERT INTO password_reset_tokens (
      id, user_id, token_hash, expires_at, consumed_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?)
  `);

  const getUsablePasswordResetTokenStmt = db.prepare<
    { user_id: string },
    SQLQueryBindings[]
  >(`
    SELECT user_id
    FROM password_reset_tokens
    WHERE token_hash = ? AND consumed_at IS NULL AND expires_at > ?
    LIMIT 1
  `);

  const consumePasswordResetTokensForUserStmt = db.prepare(`
    UPDATE password_reset_tokens
    SET consumed_at = ?
    WHERE user_id = ? AND consumed_at IS NULL
  `);

  const consumePasswordResetTokenTransaction = db.transaction(
    (tokenHash: string, passwordHash: string, consumedAt: string) => {
      const token = getUsablePasswordResetTokenStmt.get(tokenHash, consumedAt);

      if (!token) {
        return null;
      }

      consumePasswordResetTokensForUserStmt.run(consumedAt, token.user_id);
      updateUserPasswordStmt.run(passwordHash, consumedAt, token.user_id);
      revokeBrowserSessionsForUserStmt.run(consumedAt, token.user_id);
      revokeComputersForUserStmt.run(consumedAt, token.user_id);
      deleteUserAutomationWebhookSecretsStmt.run(token.user_id);

      return token.user_id;
    }
  );

  const getOrgTeamCreationStmt = db.prepare<
    StoredOrgTeamCreationRecord,
    SQLQueryBindings[]
  >(`
    SELECT parent_org_id AS parentOrgId, request_id AS requestId,
      request_hash AS requestHash, creator_user_id AS creatorUserId,
      admin_user_id AS adminUserId, team_org_id AS teamOrgId,
      created_at AS createdAt, completed_at AS completedAt
    FROM org_team_creation_requests WHERE parent_org_id = ? AND request_id = ?
  `);

  const insertOrgTeamCreationStmt = db.prepare(`
    INSERT INTO org_team_creation_requests (parent_org_id, request_id, request_hash, creator_user_id, admin_user_id, team_org_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const completeOrgTeamCreationStmt = db.prepare(
    "UPDATE org_team_creation_requests SET completed_at = ? WHERE parent_org_id = ? AND request_id = ? AND team_org_id = ? AND completed_at IS NULL"
  );

  const deleteOrgTeamCreationStmt = db.prepare(
    "DELETE FROM org_team_creation_requests WHERE parent_org_id = ? AND request_id = ? AND team_org_id = ? AND completed_at IS NULL"
  );

  const getSharedAgentInstanceStmt = db.prepare<
    StoredSharedAgentInstanceRecord,
    SQLQueryBindings[]
  >(`
    SELECT profile_id AS profileId, team_org_id AS teamOrgId,
      source_org_id AS sourceOrgId, source_profile_id AS sourceProfileId,
      publication_id AS publicationId, created_at AS createdAt
    FROM shared_agent_instances WHERE team_org_id = ? AND profile_id = ?
  `);

  const getSharedAgentInstanceForSourceStmt = db.prepare<
    StoredSharedAgentInstanceRecord,
    SQLQueryBindings[]
  >(`
    SELECT profile_id AS profileId, team_org_id AS teamOrgId,
      source_org_id AS sourceOrgId, source_profile_id AS sourceProfileId,
      publication_id AS publicationId, created_at AS createdAt
    FROM shared_agent_instances WHERE team_org_id = ? AND source_profile_id = ?
  `);

  const insertSharedAgentInstanceStmt = db.prepare(`
    INSERT INTO shared_agent_instances (profile_id, team_org_id, source_org_id, source_profile_id, publication_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const updateSharedAgentInstancePublicationStmt = db.prepare(
    "UPDATE shared_agent_instances SET publication_id = ? WHERE profile_id = ? AND team_org_id = ?"
  );

  const listOrgSharedResourcesStmt = db.prepare<
    StoredOrgSharedResourceRecord,
    SQLQueryBindings[]
  >(`
    SELECT id, org_id AS orgId, resource_kind AS resourceKind,
      resource_id AS resourceId, created_at AS createdAt, updated_at AS updatedAt
    FROM org_shared_resources WHERE org_id = ? ORDER BY resource_kind, id
  `);

  const getOrgSharedResourceStmt = db.prepare<
    StoredOrgSharedResourceRecord,
    SQLQueryBindings[]
  >(`
    SELECT id, org_id AS orgId, resource_kind AS resourceKind,
      resource_id AS resourceId, created_at AS createdAt, updated_at AS updatedAt
    FROM org_shared_resources WHERE org_id = ? AND id = ?
  `);

  const getOrgSharedResourceBySourceStmt = db.prepare<
    StoredOrgSharedResourceRecord,
    SQLQueryBindings[]
  >(`
    SELECT id, org_id AS orgId, resource_kind AS resourceKind,
      resource_id AS resourceId, created_at AS createdAt, updated_at AS updatedAt
    FROM org_shared_resources WHERE org_id = ? AND resource_kind = ? AND resource_id = ?
  `);

  const publishOrgSharedResourceStmt = db.prepare(`
    INSERT INTO org_shared_resources (id, org_id, resource_kind, resource_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(org_id, resource_kind, resource_id) DO NOTHING
  `);

  const deleteOrgSharedResourceStmt = db.prepare(
    "DELETE FROM org_shared_resources WHERE org_id = ? AND id = ?"
  );

  const tryMarkOrganizationArchivedStmt = db.prepare(`
    UPDATE organizations AS target
    SET archived_at = ?, updated_at = ?
    WHERE id = ?
      AND archived_at IS NULL
      AND (SELECT COUNT(*) FROM organizations WHERE archived_at IS NULL) > 1
      AND NOT EXISTS (SELECT 1 FROM organizations WHERE parent_org_id = target.id AND archived_at IS NULL)
  `);

  const deleteOrganizationStmt = db.prepare(
    "DELETE FROM organizations WHERE id = ?"
  );

  const organizationExistsStmt = db.prepare(
    "SELECT 1 FROM organizations WHERE id = ?"
  );

  const organizationChildrenStmt = db.prepare(
    "SELECT 1 FROM organizations WHERE parent_org_id = ? LIMIT 1"
  );

  const deleteOrganizationTransaction = db.transaction(
    (
      orgId: string,
      pendingRequest?: { parentOrgId: string; requestId: string }
    ) => {
      if (pendingRequest) {
        const request = getOrgTeamCreationStmt.get(
          pendingRequest.parentOrgId,
          pendingRequest.requestId
        );

        if (!request || request.teamOrgId !== orgId || request.completedAt) {
          return false;
        }
      }

      if (
        !organizationExistsStmt.get(orgId) ||
        organizationChildrenStmt.get(orgId)
      ) {
        return false;
      }

      db.query(
        "UPDATE browser_sessions SET active_org_id = NULL WHERE active_org_id = ?"
      ).run(orgId);

      // These tables gained org_id through migrations rather than FK-backed
      // schema definitions, so the organization cascade cannot remove them.
      for (const table of [
        "llm_turn_usage",
        "llm_usage_actor_stats",
        "llm_usage_daily_stats",
        "llm_usage_stats",
        "llm_usage_model_stats",
        "mcp_servers",
        "skills",
        "tools",
        "workspace_settings",
      ]) {
        db.query(`DELETE FROM ${table} WHERE org_id = ?`).run(orgId);
      }

      const deleted = deleteOrganizationStmt.run(orgId).changes > 0;

      if (deleted && pendingRequest) {
        deleteOrgTeamCreationStmt.run(
          pendingRequest.parentOrgId,
          pendingRequest.requestId,
          orgId
        );
      }

      return deleted;
    }
  );

  const deleteOrganizationWithForeignKeys = (
    id: string,
    pendingRequest?: { parentOrgId: string; requestId: string }
  ) => {
    const foreignKeys = db
      .query<{ foreign_keys: number }, SQLQueryBindings[]>(
        "PRAGMA foreign_keys"
      )
      .get();

    const restoreForeignKeys = foreignKeys?.foreign_keys === 0;

    if (restoreForeignKeys) {
      db.exec("PRAGMA foreign_keys = ON");
    }

    try {
      return deleteOrganizationTransaction.immediate(id, pendingRequest);
    } finally {
      if (restoreForeignKeys) {
        db.exec("PRAGMA foreign_keys = OFF");
      }
    }
  };

  const upsertOrganizationStmt = db.prepare(`
    INSERT INTO organizations (id, parent_org_id, name, slug, allowed_invite_domains, member_approval_required, monthly_llm_token_limit, monthly_llm_turn_limit, monthly_llm_warning_percent, skills_write_approval, skills_post_turn_review, desktop_models_enabled, skills_curator_enabled, skills_curator_stale_after_days, skills_curator_archive_after_days, skills_curator_consolidate_enabled, skills_curator_last_run_at, archived_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      slug = excluded.slug,
      allowed_invite_domains = excluded.allowed_invite_domains,
      member_approval_required = excluded.member_approval_required,
      monthly_llm_token_limit = excluded.monthly_llm_token_limit,
      monthly_llm_turn_limit = excluded.monthly_llm_turn_limit,
      monthly_llm_warning_percent = excluded.monthly_llm_warning_percent,
      skills_write_approval = excluded.skills_write_approval,
      skills_post_turn_review = excluded.skills_post_turn_review,
      desktop_models_enabled = excluded.desktop_models_enabled,
      skills_curator_enabled = excluded.skills_curator_enabled,
      skills_curator_stale_after_days = excluded.skills_curator_stale_after_days,
      skills_curator_archive_after_days = excluded.skills_curator_archive_after_days,
      skills_curator_consolidate_enabled = excluded.skills_curator_consolidate_enabled,
      skills_curator_last_run_at = excluded.skills_curator_last_run_at,
      archived_at = excluded.archived_at,
      updated_at = excluded.updated_at
  `);

  // One row per LLM call in flight. Usage already spent comes from the ledger
  // (?5, ?6), so a hold only has to cover calls that have not reported yet.
  // ponytail: a hold older than an hour belongs to a call that died without
  // releasing (crash, hung provider) and is ignored; nothing sweeps those rows.
  const tryReserveMonthlyLlmQuotaStmt = db.prepare(`
    WITH held AS (
      SELECT COUNT(*) AS turns, COALESCE(SUM(reserved_tokens), 0) AS tokens
      FROM org_llm_quota_reservations
      WHERE org_id = ?1
        AND created_at > strftime('%Y-%m-%dT%H:%M:%fZ', ?4, '-1 hour')
    )
    INSERT INTO org_llm_quota_reservations (
      id, org_id, reserved_tokens, created_at
    )
    SELECT ?2, o.id, ?3, ?4
    FROM organizations AS o, held
    WHERE o.id = ?1
      AND o.archived_at IS NULL
      AND (o.monthly_llm_turn_limit IS NULL OR o.monthly_llm_turn_limit <= 0 OR ?5 + held.turns + 1 <= o.monthly_llm_turn_limit)
      AND (o.monthly_llm_token_limit IS NULL OR o.monthly_llm_token_limit <= 0 OR ?6 + held.tokens + ?3 <= o.monthly_llm_token_limit)
  `);

  // Deleting the row is the release, so a second call for the same id frees
  // nothing and the held total cannot go below zero.
  const releaseMonthlyLlmQuotaStmt = db.prepare(
    "DELETE FROM org_llm_quota_reservations WHERE id = ? AND org_id = ?"
  );

  const listOrganizationsStmt = db.prepare<
    OrganizationRow,
    SQLQueryBindings[]
  >(`
    SELECT id, parent_org_id, name, slug, EXISTS (SELECT 1 FROM org_team_creation_requests WHERE team_org_id = organizations.id AND completed_at IS NULL) AS setup_pending, allowed_invite_domains, member_approval_required, monthly_llm_token_limit, monthly_llm_turn_limit, monthly_llm_warning_percent, skills_write_approval, skills_post_turn_review, desktop_models_enabled, skills_curator_enabled, skills_curator_stale_after_days, skills_curator_archive_after_days, skills_curator_consolidate_enabled, skills_curator_last_run_at, archived_at, created_at, updated_at
    FROM organizations
    ORDER BY name ASC
  `);

  const getOrganizationResourceCountsStmt = db.prepare<
    { agents: number; members: number; skills: number; tools: number },
    SQLQueryBindings[]
  >(`
    SELECT
      (SELECT COUNT(*) FROM profiles p WHERE p.org_id = o.id
        AND p.is_default = 0 AND p.is_super = 0
        AND NOT EXISTS (SELECT 1 FROM shared_agent_instances s WHERE s.profile_id = p.id)) AS agents,
      (SELECT COUNT(*) FROM org_members m JOIN users u ON u.id = m.user_id
        WHERE m.org_id = o.id AND m.user_id != ?) AS members,
      (SELECT COUNT(*) FROM skills s WHERE s.org_id = o.id) AS skills,
      (SELECT COUNT(*) FROM tools t WHERE t.org_id = o.id) AS tools
    FROM organizations o WHERE o.id = ?
  `);

  const getOrganizationBySlugStmt = db.prepare<
    OrganizationRow,
    SQLQueryBindings[]
  >(`
    SELECT id, parent_org_id, name, slug, EXISTS (SELECT 1 FROM org_team_creation_requests WHERE team_org_id = organizations.id AND completed_at IS NULL) AS setup_pending, allowed_invite_domains, member_approval_required, monthly_llm_token_limit, monthly_llm_turn_limit, monthly_llm_warning_percent, skills_write_approval, skills_post_turn_review, desktop_models_enabled, skills_curator_enabled, skills_curator_stale_after_days, skills_curator_archive_after_days, skills_curator_consolidate_enabled, skills_curator_last_run_at, archived_at, created_at, updated_at
    FROM organizations
    WHERE slug = ?
    LIMIT 1
  `);

  const getOrganizationByIdStmt = db.prepare<
    OrganizationRow,
    SQLQueryBindings[]
  >(`
    SELECT id, parent_org_id, name, slug, EXISTS (SELECT 1 FROM org_team_creation_requests WHERE team_org_id = organizations.id AND completed_at IS NULL) AS setup_pending, allowed_invite_domains, member_approval_required, monthly_llm_token_limit, monthly_llm_turn_limit, monthly_llm_warning_percent, skills_write_approval, skills_post_turn_review, desktop_models_enabled, skills_curator_enabled, skills_curator_stale_after_days, skills_curator_archive_after_days, skills_curator_consolidate_enabled, skills_curator_last_run_at, archived_at, created_at, updated_at
    FROM organizations
    WHERE id = ?
    LIMIT 1
  `);

  const createOrgInviteStmt = db.prepare(`
    INSERT INTO org_invites (
      id, org_id, email, role, custom_role_id, token_hash, invited_by_user_id,
      expires_at, accepted_at, revoked_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const getOrgInviteByTokenHashStmt = db.prepare<
    OrgInviteRow,
    SQLQueryBindings[]
  >(`
    SELECT
      m.id, m.org_id, m.email, m.role, m.token_hash, m.invited_by_user_id,
      m.expires_at, m.accepted_at, m.revoked_at, m.created_at,
      ${CUSTOM_ROLE_COLUMNS}
    FROM org_invites m
    ${CUSTOM_ROLE_JOIN}
    WHERE m.token_hash = ?
    LIMIT 1
  `);

  const getPendingOrgInviteStmt = db.prepare<OrgInviteRow, SQLQueryBindings[]>(`
    SELECT
      m.id, m.org_id, m.email, m.role, m.token_hash, m.invited_by_user_id,
      m.expires_at, m.accepted_at, m.revoked_at, m.created_at,
      ${CUSTOM_ROLE_COLUMNS}
    FROM org_invites m
    ${CUSTOM_ROLE_JOIN}
    WHERE m.org_id = ? AND m.email = ? AND m.accepted_at IS NULL AND m.revoked_at IS NULL
    LIMIT 1
  `);

  const listPendingOrgInvitesStmt = db.prepare<
    OrgInviteRow,
    SQLQueryBindings[]
  >(`
    SELECT
      m.id, m.org_id, m.email, m.role, m.token_hash, m.invited_by_user_id,
      m.expires_at, m.accepted_at, m.revoked_at, m.created_at,
      ${CUSTOM_ROLE_COLUMNS}
    FROM org_invites m
    ${CUSTOM_ROLE_JOIN}
    WHERE m.org_id = ? AND m.accepted_at IS NULL AND m.revoked_at IS NULL AND m.expires_at > ?
    ORDER BY m.created_at DESC
  `);

  const revokeOrgInviteStmt = db.prepare(`
    UPDATE org_invites
    SET revoked_at = ?
    WHERE id = ? AND org_id = ? AND accepted_at IS NULL AND revoked_at IS NULL
  `);

  const markOrgInviteAcceptedStmt = db.prepare(`
    UPDATE org_invites
    SET accepted_at = ?
    WHERE id = ?
  `);

  const createOrgMemoryProposalStmt = db.prepare(`
    INSERT INTO org_memory_proposals (
      id, org_id, profile_id, session_id, proposed_by_user_id,
      bullet, source_document_ids, status, pinned, reviewer_user_id, reviewed_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const createProfileChangeEventStmt = db.prepare(`
    INSERT INTO profile_change_events (
      id, org_id, profile_id, actor_user_id, source, field,
      before_value, after_value, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const listProfileChangeEventsStmt = db.prepare<
    ProfileChangeEventRow,
    SQLQueryBindings[]
  >(`
    SELECT
      id, org_id, profile_id, actor_user_id, source, field,
      before_value, after_value, created_at
    FROM profile_change_events
    WHERE org_id = ? AND profile_id = ?
    ORDER BY created_at DESC, id DESC
    LIMIT ? OFFSET ?
  `);

  const listOrgMemoryProposalsStmt = db.prepare(`
    SELECT
      id, org_id, profile_id, session_id, proposed_by_user_id,
      bullet, source_document_ids, status, pinned, reviewer_user_id, reviewed_at, created_at
    FROM org_memory_proposals
    WHERE org_id = ? AND status = ?
    ORDER BY created_at DESC
  `);

  const listAllOrgMemoryProposalsStmt = db.prepare(`
    SELECT
      id, org_id, profile_id, session_id, proposed_by_user_id,
      bullet, source_document_ids, status, pinned, reviewer_user_id, reviewed_at, created_at
    FROM org_memory_proposals
    WHERE org_id = ?
    ORDER BY created_at DESC
  `);

  const getOrgMemoryProposalStmt = db.prepare<
    OrgMemoryProposalRow,
    SQLQueryBindings[]
  >(`
    SELECT
      id, org_id, profile_id, session_id, proposed_by_user_id,
      bullet, source_document_ids, status, pinned, reviewer_user_id, reviewed_at, created_at
    FROM org_memory_proposals
    WHERE org_id = ? AND id = ?
    LIMIT 1
  `);

  const getPendingOrgMemoryProposalByBulletStmt = db.prepare<
    OrgMemoryProposalRow,
    SQLQueryBindings[]
  >(`
    SELECT
      id, org_id, profile_id, session_id, proposed_by_user_id,
      bullet, source_document_ids, status, pinned, reviewer_user_id, reviewed_at, created_at
    FROM org_memory_proposals
    WHERE org_id = ? AND bullet = ? AND status = 'pending'
    LIMIT 1
  `);

  const updateOrgMemoryProposalStatusStmt = db.prepare(`
    UPDATE org_memory_proposals
    SET status = ?, reviewer_user_id = ?, reviewed_at = ?, pinned = ?
    WHERE org_id = ? AND id = ?
  `);

  const countOrgMemoryProposalsStmt = db.prepare<
    {
      count: number;
    },
    SQLQueryBindings[]
  >(`
    SELECT COUNT(*) AS count
    FROM org_memory_proposals
    WHERE org_id = ? AND status = ?
  `);

  const createSkillProposalStmt = db.prepare(`
    INSERT INTO skill_proposals (
      id, org_id, profile_id, session_id, proposed_by_user_id,
      action, skill_name, content, patch_old_string, patch_new_string, relative_path,
      consolidate_loser_skill_names, supporting_files,
      status, reviewer_user_id, reviewed_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const listSkillProposalsByStatusStmt = db.prepare<
    SkillProposalRow,
    SQLQueryBindings[]
  >(`
    SELECT
      id, org_id, profile_id, session_id, proposed_by_user_id,
      action, skill_name, content, patch_old_string, patch_new_string, relative_path,
      consolidate_loser_skill_names, supporting_files,
      status, reviewer_user_id, reviewed_at, created_at
    FROM skill_proposals
    WHERE org_id = ? AND status = ?
    ORDER BY created_at DESC
  `);

  const listSkillProposalsByStatusAndProfileStmt = db.prepare<
    SkillProposalRow,
    SQLQueryBindings[]
  >(`
    SELECT
      id, org_id, profile_id, session_id, proposed_by_user_id,
      action, skill_name, content, patch_old_string, patch_new_string, relative_path,
      consolidate_loser_skill_names, supporting_files,
      status, reviewer_user_id, reviewed_at, created_at
    FROM skill_proposals
    WHERE org_id = ? AND status = ? AND profile_id = ?
    ORDER BY created_at DESC
  `);

  const listAllSkillProposalsStmt = db.prepare<
    SkillProposalRow,
    SQLQueryBindings[]
  >(`
    SELECT
      id, org_id, profile_id, session_id, proposed_by_user_id,
      action, skill_name, content, patch_old_string, patch_new_string, relative_path,
      consolidate_loser_skill_names, supporting_files,
      status, reviewer_user_id, reviewed_at, created_at
    FROM skill_proposals
    WHERE org_id = ?
    ORDER BY created_at DESC
  `);

  const listAllSkillProposalsForProfileStmt = db.prepare<
    SkillProposalRow,
    SQLQueryBindings[]
  >(`
    SELECT
      id, org_id, profile_id, session_id, proposed_by_user_id,
      action, skill_name, content, patch_old_string, patch_new_string, relative_path,
      consolidate_loser_skill_names, supporting_files,
      status, reviewer_user_id, reviewed_at, created_at
    FROM skill_proposals
    WHERE org_id = ? AND profile_id = ?
    ORDER BY created_at DESC
  `);

  const getSkillProposalStmt = db.prepare<
    SkillProposalRow,
    SQLQueryBindings[]
  >(`
    SELECT
      id, org_id, profile_id, session_id, proposed_by_user_id,
      action, skill_name, content, patch_old_string, patch_new_string, relative_path,
      consolidate_loser_skill_names, supporting_files,
      status, reviewer_user_id, reviewed_at, created_at
    FROM skill_proposals
    WHERE org_id = ? AND id = ?
    LIMIT 1
  `);

  const getPendingSkillProposalForSkillStmt = db.prepare<
    SkillProposalRow,
    SQLQueryBindings[]
  >(`
    SELECT
      id, org_id, profile_id, session_id, proposed_by_user_id,
      action, skill_name, content, patch_old_string, patch_new_string, relative_path,
      consolidate_loser_skill_names, supporting_files,
      status, reviewer_user_id, reviewed_at, created_at
    FROM skill_proposals
    WHERE org_id = ? AND profile_id = ? AND skill_name = ? AND status = 'pending'
    LIMIT 1
  `);

  const getPendingSkillProposalForPatchStmt = db.prepare<
    SkillProposalRow,
    SQLQueryBindings[]
  >(`
    SELECT
      id, org_id, profile_id, session_id, proposed_by_user_id,
      action, skill_name, content, patch_old_string, patch_new_string, relative_path,
      consolidate_loser_skill_names, supporting_files,
      status, reviewer_user_id, reviewed_at, created_at
    FROM skill_proposals
    WHERE org_id = ? AND profile_id = ? AND skill_name = ? AND action = 'patch'
      AND patch_old_string = ? AND patch_new_string = ? AND status = 'pending'
    LIMIT 1
  `);

  const updateSkillProposalStatusStmt = db.prepare(`
    UPDATE skill_proposals
    SET status = ?, reviewer_user_id = ?, reviewed_at = ?
    WHERE org_id = ? AND id = ?
  `);

  const countPendingSkillProposalsStmt = db.prepare(`
    SELECT COUNT(*) AS count
    FROM skill_proposals
    WHERE org_id = ? AND status = 'pending'
  `);

  const countPendingSkillProposalsForProfileStmt = db.prepare(`
    SELECT COUNT(*) AS count
    FROM skill_proposals
    WHERE org_id = ? AND profile_id = ? AND status = 'pending'
  `);

  const createSkillSuggestionStmt = db.prepare(`
    INSERT INTO skill_suggestions (
      id, org_id, profile_id, session_id, proposed_by_user_id,
      action, skill_name, content, patch_old_string, patch_new_string,
      status, source, warnings, created_at, applied_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const getSkillSuggestionStmt = db.prepare<
    SkillSuggestionRow,
    SQLQueryBindings[]
  >(`
    SELECT
      id, org_id, profile_id, session_id, proposed_by_user_id,
      action, skill_name, content, patch_old_string, patch_new_string,
      status, source, warnings, created_at, applied_at
    FROM skill_suggestions
    WHERE org_id = ? AND id = ?
    LIMIT 1
  `);

  const markSkillSuggestionAppliedStmt = db.prepare(`
    UPDATE skill_suggestions
    SET status = 'applied', applied_at = ?
    WHERE org_id = ? AND id = ?
  `);

  const listSkillSuggestionsStmt = db.prepare<
    SkillSuggestionRow,
    SQLQueryBindings[]
  >(`
    SELECT
      id, org_id, profile_id, session_id, proposed_by_user_id,
      action, skill_name, content, patch_old_string, patch_new_string,
      status, source, warnings, created_at, applied_at
    FROM skill_suggestions
    WHERE org_id = ?
      AND (? IS NULL OR session_id = ?)
      AND (? IS NULL OR status = ?)
      AND (? IS NULL OR profile_id = ?)
    ORDER BY created_at DESC
  `);

  const upsertArtifactRecordStmt = db.prepare(`
    INSERT INTO artifacts (
      org_id, profile_id, filename, session_id, user_id, channel, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (org_id, profile_id, filename) DO UPDATE SET
      session_id = excluded.session_id,
      user_id = excluded.user_id,
      channel = excluded.channel,
      created_at = excluded.created_at
  `);

  const listArtifactRecordsStmt = db.prepare<
    ArtifactOwnerRow,
    SQLQueryBindings[]
  >(`
    SELECT
      a.org_id, a.profile_id, a.filename, a.session_id, a.user_id,
      a.channel, a.created_at,
      COALESCE(NULLIF(u.name, ''), u.email) AS user_name
    FROM artifacts a
    LEFT JOIN users u ON u.id = a.user_id
    WHERE a.org_id = ? AND a.profile_id = ?
  `);

  const getArtifactRecordStmt = db.prepare<
    ArtifactOwnerRow,
    SQLQueryBindings[]
  >(`
    SELECT
      org_id, profile_id, filename, session_id, user_id, channel, created_at,
      NULL AS user_name
    FROM artifacts
    WHERE org_id = ? AND profile_id = ? AND filename = ?
  `);

  const deleteArtifactRecordStmt = db.prepare(`
    DELETE FROM artifacts WHERE org_id = ? AND profile_id = ? AND filename = ?
  `);

  const createArtifactShareStmt = db.prepare(`
    INSERT INTO artifact_shares (
      id, org_id, profile_id, source_path, filename, mime_type, size_bytes,
      token_hash, storage_path, created_by_user_id, created_at, revoked_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const updateArtifactShareSnapshotStmt = db.prepare(`
    UPDATE artifact_shares
    SET filename = ?, mime_type = ?, size_bytes = ?, storage_path = ?
    WHERE id = ?
  `);

  const getArtifactShareByTokenHashStmt = db.prepare<
    ArtifactShareRow,
    SQLQueryBindings[]
  >(`
    SELECT
      id, org_id, profile_id, source_path, filename, mime_type, size_bytes,
      token_hash, storage_path, created_by_user_id, created_at, revoked_at
    FROM artifact_shares
    WHERE token_hash = ? AND revoked_at IS NULL
    LIMIT 1
  `);

  const getActiveArtifactShareByPathStmt = db.prepare<
    ArtifactShareRow,
    SQLQueryBindings[]
  >(`
    SELECT
      id, org_id, profile_id, source_path, filename, mime_type, size_bytes,
      token_hash, storage_path, created_by_user_id, created_at, revoked_at
    FROM artifact_shares
    WHERE org_id = ? AND profile_id = ? AND source_path = ? AND revoked_at IS NULL
    LIMIT 1
  `);

  const getArtifactShareByIdStmt = db.prepare<
    ArtifactShareRow,
    SQLQueryBindings[]
  >(`
    SELECT
      id, org_id, profile_id, source_path, filename, mime_type, size_bytes,
      token_hash, storage_path, created_by_user_id, created_at, revoked_at
    FROM artifact_shares
    WHERE org_id = ? AND profile_id = ? AND id = ?
    LIMIT 1
  `);

  const listArtifactSharesForProfileStmt = db.prepare<
    ArtifactShareRow,
    SQLQueryBindings[]
  >(`
    SELECT
      id, org_id, profile_id, source_path, filename, mime_type, size_bytes,
      token_hash, storage_path, created_by_user_id, created_at, revoked_at
    FROM artifact_shares
    WHERE org_id = ? AND profile_id = ?
  `);

  const revokeArtifactShareStmt = db.prepare(`
    UPDATE artifact_shares
    SET revoked_at = ?
    WHERE id = ? AND revoked_at IS NULL
  `);

  const insertComputerStmt = db.prepare(`
    INSERT INTO computers (${COMPUTER_COLUMNS})
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const getActiveComputerByInstallStmt = db.prepare<
    ComputerRow,
    SQLQueryBindings[]
  >(`
    SELECT ${COMPUTER_COLUMNS} FROM computers
    WHERE org_id = ? AND user_id = ? AND install_id = ? AND revoked_at IS NULL
    LIMIT 1
  `);

  // An unconfirmed computer that connects again starts a new confirm window.
  const updateComputerKeyStmt = db.prepare(`
    UPDATE computers SET public_key = ?, name = ?, pending_code_hash = ?, created_at = ? WHERE id = ?
  `);

  const updateComputerNameStmt = db.prepare(
    "UPDATE computers SET name = ? WHERE id = ?"
  );

  const getComputerStmt = db.prepare<ComputerRow, SQLQueryBindings[]>(
    `SELECT ${COMPUTER_COLUMNS} FROM computers WHERE id = ?`
  );

  const listComputersForUserStmt = db.prepare<ComputerRow, SQLQueryBindings[]>(`
    SELECT ${COMPUTER_COLUMNS} FROM computers
    WHERE org_id = ? AND user_id = ?
    ORDER BY created_at DESC, id DESC
  `);

  const revokeComputerStmt = db.prepare(`
    UPDATE computers SET revoked_at = ?
    WHERE id = ? AND org_id = ? AND user_id = ? AND revoked_at IS NULL
  `);

  const activateComputerStmt = db.prepare(
    "UPDATE computers SET pending_code_hash = NULL WHERE id = ?"
  );

  const setComputerLastSeenStmt = db.prepare(
    "UPDATE computers SET last_seen_at = ? WHERE id = ?"
  );

  const deleteExpiredComputerNoncesStmt = db.prepare(
    "DELETE FROM computer_nonces WHERE expires_at < ?"
  );

  const insertComputerNonceStmt = db.prepare(
    "INSERT OR IGNORE INTO computer_nonces (nonce, expires_at) VALUES (?, ?)"
  );

  const createRegressionCaseStmt = db.prepare(`
    INSERT INTO regression_cases (
      id, org_id, profile_id, source_type, source_id, source_automation_id,
      input, expected_result, created_by_user_id, private_to_user_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const getRegressionCaseStmt = db.prepare<
    RegressionCaseRow,
    SQLQueryBindings[]
  >(`
    SELECT * FROM regression_cases
    WHERE org_id = ? AND profile_id = ? AND id = ?
    LIMIT 1
  `);

  const listRegressionCasesForProfileStmt = db.prepare<
    RegressionCaseRow,
    SQLQueryBindings[]
  >(`
    SELECT * FROM regression_cases
    WHERE org_id = ? AND profile_id = ?
    ORDER BY created_at DESC, id DESC
    LIMIT ? OFFSET ?
  `);

  const createRegressionCaseRunStmt = db.prepare(`
    INSERT INTO regression_case_runs (
      id, org_id, case_id, status, output, error, verdict, verdict_by_user_id,
      verdict_at, created_by_user_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const getRegressionCaseRunStmt = db.prepare<
    RegressionCaseRunRow,
    SQLQueryBindings[]
  >(`
    SELECT * FROM regression_case_runs
    WHERE org_id = ? AND case_id = ? AND id = ?
    LIMIT 1
  `);

  const listLatestRegressionCaseRunsStmt = db.prepare<
    RegressionCaseRunRow,
    SQLQueryBindings[]
  >(`
    SELECT run.* FROM regression_case_runs run
    WHERE run.org_id = ?1
      AND run.case_id IN (SELECT value FROM json_each(?2))
      AND run.id = (
        SELECT newest.id FROM regression_case_runs newest
        WHERE newest.org_id = ?1 AND newest.case_id = run.case_id
        ORDER BY newest.created_at DESC, newest.id DESC
        LIMIT 1
      )
  `);

  const setRegressionCaseRunVerdictStmt = db.prepare<
    RegressionCaseRunRow,
    SQLQueryBindings[]
  >(`
    UPDATE regression_case_runs
    SET verdict = ?, verdict_by_user_id = ?, verdict_at = ?
    WHERE org_id = ? AND case_id = ? AND id = ?
    RETURNING *
  `);

  const getOrgMemberStmt = db.prepare<
    CustomRoleColumns & {
      org_id: string;
      user_id: string;
      role: string;
      user_context?: string | null;
      created_at: string;
      all_teams: number;
      from_parent: number;
    },
    SQLQueryBindings[]
  >(`
    SELECT m.org_id, m.user_id, m.role, m.user_context, m.created_at,
      m.all_teams, m.from_parent,
      ${CUSTOM_ROLE_COLUMNS}
    FROM org_members m
    ${CUSTOM_ROLE_JOIN}
    WHERE m.org_id = ? AND m.user_id = ?
    LIMIT 1
  `);

  const getOrgJoinRequestStmt = db.prepare<
    CustomRoleColumns & {
      created_at: string;
      org_id: string;
      role: string;
      user_id: string;
    },
    SQLQueryBindings[]
  >(`
    SELECT m.org_id, m.user_id, m.role, m.created_at, ${CUSTOM_ROLE_COLUMNS}
    FROM org_join_requests m
    ${CUSTOM_ROLE_JOIN}
    WHERE m.org_id = ? AND m.user_id = ?
  `);

  const listOrgJoinRequestsStmt = db.prepare<
    CustomRoleColumns & {
      created_at: string;
      email: string;
      org_id: string;
      role: string;
      user_id: string;
    },
    SQLQueryBindings[]
  >(`
    SELECT m.org_id, m.user_id, m.role, m.created_at, u.email,
      ${CUSTOM_ROLE_COLUMNS}
    FROM org_join_requests m
    JOIN users u ON u.id = m.user_id
    ${CUSTOM_ROLE_JOIN}
    WHERE m.org_id = ?
    ORDER BY m.created_at ASC
    LIMIT 200
  `);

  const insertOrgJoinRequestStmt = db.prepare(`
    INSERT INTO org_join_requests (org_id, user_id, role, custom_role_id, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(org_id, user_id) DO NOTHING
  `);

  // Only the account this request's accept created: same timestamp, nowhere else
  const deleteUserCreatedByJoinRequestStmt = db.prepare(`
    DELETE FROM users
    WHERE id = ?1 AND created_at = ?2
      AND NOT EXISTS (SELECT 1 FROM org_members WHERE user_id = ?1)
      AND NOT EXISTS (SELECT 1 FROM org_join_requests WHERE user_id = ?1)
  `);

  const deleteOrgJoinRequestStmt = db.prepare(
    "DELETE FROM org_join_requests WHERE org_id = ? AND user_id = ?"
  );

  const upsertOrgMemberStmt = db.prepare(`
    INSERT INTO org_members (org_id, user_id, role, custom_role_id, user_context, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(org_id, user_id) DO UPDATE SET
      role = excluded.role,
      custom_role_id = excluded.custom_role_id,
      all_teams = CASE WHEN excluded.role = 'admin' THEN 0 ELSE all_teams END,
      from_parent = 0
  `);

  // One user or all of them, in one team or all of them. A role the team gave
  // the person itself stays.
  const addAllTeamsMembersStmt = db.prepare(`
    INSERT INTO org_members (org_id, user_id, role, custom_role_id, created_at, from_parent)
    SELECT t.id, p.user_id, p.role, p.custom_role_id, ?2, 1
    FROM org_members p
    JOIN organizations t ON t.parent_org_id = p.org_id
    WHERE p.org_id = ?1 AND p.all_teams = 1 AND p.role = 'member'
      AND (?3 IS NULL OR p.user_id = ?3)
      AND (?4 IS NULL OR t.id = ?4)
      AND t.archived_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM org_team_creation_requests
        WHERE team_org_id = t.id AND completed_at IS NULL)
    ON CONFLICT(org_id, user_id) DO UPDATE SET
      role = excluded.role,
      custom_role_id = excluded.custom_role_id
      WHERE org_members.from_parent = 1
  `);

  const deleteAllTeamsMemberStmt = db.prepare<
    { org_id: string },
    SQLQueryBindings[]
  >(`
    DELETE FROM org_members
    WHERE user_id = ?2 AND from_parent = 1
      AND org_id IN (SELECT id FROM organizations WHERE parent_org_id = ?1)
      AND NOT EXISTS (SELECT 1 FROM org_members p
        WHERE p.org_id = ?1 AND p.user_id = ?2
          AND p.all_teams = 1 AND p.role = 'member')
    RETURNING org_id
  `);

  const listOrgRolesStmt = db.prepare<OrgRoleRow, SQLQueryBindings[]>(`
    SELECT id, org_id, name, permissions, created_at, updated_at
    FROM org_roles
    WHERE org_id = ?
    ORDER BY name ASC
  `);

  const orgRoleExistsStmt = db.prepare(
    `SELECT 1 FROM org_roles WHERE id = ?2 AND (org_id = ?1
      OR org_id = (SELECT parent_org_id FROM organizations WHERE id = ?1))`
  );

  const createOrgRoleStmt = db.prepare(`
    INSERT INTO org_roles (id, org_id, name, permissions, created_at, updated_at)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6
    WHERE (SELECT COUNT(*) FROM org_roles WHERE org_id = ?2) < ${MAX_ORG_ROLES}
    ON CONFLICT(org_id, name) DO NOTHING
  `);

  const updateOrgRoleStmt = db.prepare(`
    UPDATE OR IGNORE org_roles
    SET name = ?, permissions = ?, updated_at = ?
    WHERE org_id = ? AND id = ?
  `);

  // The in-use check lives in the statement, so a role given to someone at the
  // same moment is never deleted under them. It looks at every org, because the
  // teams use their parent's roles.
  const deleteOrgRoleStmt = db.prepare(`
    DELETE FROM org_roles
    WHERE org_id = ?1 AND id = ?2
      AND NOT EXISTS (SELECT 1 FROM org_members
        WHERE custom_role_id = ?2)
      AND NOT EXISTS (SELECT 1 FROM org_join_requests
        WHERE custom_role_id = ?2)
      AND NOT EXISTS (SELECT 1 FROM org_invites
        WHERE custom_role_id = ?2
          AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?3)
  `);

  /** The custom role id to store. An admin never has one. */
  const assignableCustomRoleId = (record: {
    customRoleId?: string | null;
    orgId: string;
    role: string;
  }): string | null => {
    if (record.role === "admin" || !record.customRoleId) {
      return null;
    }

    if (!orgRoleExistsStmt.get(record.orgId, record.customRoleId)) {
      throw new Error("Role not found in this organization");
    }

    return record.customRoleId;
  };

  const runCreateUserStmt = (record: StoredUserRecord) => {
    createUserStmt.run(
      record.id,
      record.email,
      record.passwordHash,
      record.name ?? null,
      record.phone ?? null,
      record.isPlatformAdmin ? 1 : 0,
      record.mfaEnabled ? 1 : 0,
      record.mfaTotpSecretEnc ?? null,
      record.createdAt,
      record.updatedAt
    );
  };

  const runUpsertOrganizationStmt = db.transaction(
    (record: StoredOrganizationRecord) => {
      const existing = getOrganizationByIdStmt.get(record.id);

      if (
        existing &&
        record.parentOrgId !== undefined &&
        record.parentOrgId !== existing.parent_org_id
      ) {
        throw new Error("Organization parent cannot change");
      }

      const parentOrgId = record.parentOrgId ?? existing?.parent_org_id ?? null;

      if (parentOrgId && !(existing && record.archivedAt)) {
        const parent = getOrganizationByIdStmt.get(parentOrgId);

        if (!parent || parent.parent_org_id || parent.archived_at) {
          throw new Error("Team requires an active root organization");
        }
      }

      if (
        record.archivedAt &&
        db
          .query(
            "SELECT 1 FROM organizations WHERE parent_org_id = ? AND archived_at IS NULL LIMIT 1"
          )
          .get(record.id)
      ) {
        throw new Error("Organization has active teams");
      }

      upsertOrganizationStmt.run(
        record.id,
        parentOrgId,
        record.name,
        record.slug,
        JSON.stringify(record.allowedInviteDomains ?? []),
        record.memberApprovalRequired ? 1 : 0,
        record.monthlyLlmTokenLimit ?? null,
        record.monthlyLlmTurnLimit ?? 0,
        record.monthlyLlmWarningPercent ?? 80,
        record.skillsWriteApproval ? 1 : 0,
        record.skillsPostTurnReview ? 1 : 0,
        record.desktopModelsEnabled === false ? 0 : 1,
        record.skillsCuratorEnabled ? 1 : 0,
        record.skillsCuratorStaleAfterDays ?? 30,
        record.skillsCuratorArchiveAfterDays ?? 90,
        record.skillsCuratorConsolidateEnabled ? 1 : 0,
        record.skillsCuratorLastRunAt ?? null,
        record.archivedAt ?? null,
        record.createdAt,
        record.updatedAt
      );
    }
  );

  const publishOrgSharedResourceTransaction = db.transaction(
    (record: StoredOrgSharedResourceRecord) => {
      const parent = getOrganizationByIdStmt.get(record.orgId);

      if (!parent || parent.parent_org_id || parent.archived_at) {
        throw new Error("Publication requires an active root organization");
      }

      if (record.resourceKind === "agent") {
        const profile = getProfileStmt.get(record.resourceId);

        if (
          !profile ||
          profile.org_id !== record.orgId ||
          profile.is_super ||
          profile.is_default
        ) {
          throw new Error("Agent source cannot be published");
        }
      }

      if (record.resourceKind === "skill") {
        const skill = getSkillStmt.get(record.resourceId);

        if (!skill || skill.org_id !== record.orgId || !skill.enabled) {
          throw new Error("Skill source cannot be published");
        }
      }

      if (record.resourceKind === "tool") {
        const tool = getToolStmt.get(record.resourceId);

        if (!tool || (tool.org_id && tool.org_id !== record.orgId)) {
          throw new Error("Tool source cannot be published");
        }
      }

      // Filesystem knowledge and configured models are validated by OrgService.
      publishOrgSharedResourceStmt.run(
        record.id,
        record.orgId,
        record.resourceKind,
        record.resourceId,
        record.createdAt,
        record.updatedAt
      );

      const published = getOrgSharedResourceBySourceStmt.get(
        record.orgId,
        record.resourceKind,
        record.resourceId
      );

      if (!published) {
        throw new Error("Publication was not saved");
      }

      return published;
    }
  );

  const createSharedAgentInstanceTransaction = db.transaction(
    (
      teamOrgId: string,
      publicationId: string,
      profileId: string,
      createdAt: string
    ) => {
      const team = getOrganizationByIdStmt.get(teamOrgId);

      const parent = team?.parent_org_id
        ? getOrganizationByIdStmt.get(team.parent_org_id)
        : null;

      if (
        !team ||
        team.archived_at ||
        team.setup_pending ||
        !parent ||
        parent.archived_at ||
        parent.setup_pending ||
        parent.parent_org_id
      ) {
        throw new Error("Shared agent requires an active team and parent");
      }

      const publication = getOrgSharedResourceStmt.get(
        parent.id,
        publicationId
      );

      const source =
        publication?.resourceKind === "agent"
          ? getProfileStmt.get(publication.resourceId)
          : null;

      if (
        !(publication && source) ||
        source.org_id !== parent.id ||
        source.is_super ||
        source.is_default ||
        source.acp_agent ||
        source.acp_settings
      ) {
        throw new Error("Shared agent source is unavailable");
      }

      const existing = getSharedAgentInstanceForSourceStmt.get(
        teamOrgId,
        source.id
      );

      if (existing) {
        const profile = getProfileStmt.get(existing.profileId);

        if (
          !profile ||
          profile.org_id !== teamOrgId ||
          existing.sourceOrgId !== parent.id
        ) {
          throw new Error("Shared agent instance has invalid ownership");
        }

        updateSharedAgentInstancePublicationStmt.run(
          publicationId,
          profile.id,
          teamOrgId
        );

        return toProfileRecord(profile);
      }

      if (getProfileStmt.get(profileId)) {
        throw new Error("Shared agent profile ID already exists");
      }

      const profile: StoredProfileRecord = {
        ...toProfileRecord(source),
        automationsEnabled: true,
        createdAt,
        id: profileId,
        isDefault: false,
        isSuper: false,
        orgId: teamOrgId,
        skillsCuratorConsolidateEnabled: null,
        skillsPostTurnReview: null,
        skillsWriteApproval: null,
        updatedAt: createdAt,
      };

      runUpsertProfileStmt(profile);
      insertSharedAgentInstanceStmt.run(
        profileId,
        teamOrgId,
        parent.id,
        source.id,
        publicationId,
        createdAt
      );

      return profile;
    }
  );

  // A member is never also waiting for approval in the same org
  /**
   * Makes the person's team memberships match their parent row. Call it in the
   * transaction that changed a membership, in the parent or in a team.
   */
  const syncAllTeamsMember = (orgId: string, userId: string) => {
    const parentOrgId =
      getOrganizationByIdStmt.get(orgId)?.parent_org_id ?? orgId;

    const now = new Date().toISOString();

    for (const { org_id } of deleteAllTeamsMemberStmt.all(
      parentOrgId,
      userId
    )) {
      revokeComputersForOrgMemberStmt.run(now, org_id, userId);
    }

    addAllTeamsMembersStmt.run(parentOrgId, now, userId, null);
  };

  const runUpsertOrgMemberStmt = (record: StoredOrgMemberRecord) => {
    upsertOrgMemberStmt.run(
      record.orgId,
      record.userId,
      record.role,
      assignableCustomRoleId(record),
      record.userContext ?? null,
      record.createdAt
    );
    deleteOrgJoinRequestStmt.run(record.orgId, record.userId);
    syncAllTeamsMember(record.orgId, record.userId);
  };

  const upsertOrgMemberTransaction = db.transaction(
    (record: StoredOrgMemberRecord) => runUpsertOrgMemberStmt(record)
  );

  // One transaction, so a request is never both approved and still pending.
  const approveOrgJoinRequestTransaction = db.transaction(
    (
      orgId: string,
      userId: string,
      approvedAt: string
    ): StoredOrgMemberRecord | null => {
      const request = getOrgJoinRequestStmt.get(orgId, userId);

      if (!request) {
        return null;
      }

      const existing = getOrgMemberStmt.get(orgId, userId);

      // Added directly while pending: keep the role an admin already chose
      if (existing) {
        deleteOrgJoinRequestStmt.run(orgId, userId);

        return {
          createdAt: existing.created_at,
          orgId,
          // SAFETY: The adapter writes this row value through its typed contract.
          role: existing.role as StoredOrgMemberRecord["role"],
          ...toCustomRoleFields(existing),
          userContext: existing.user_context ?? null,
          userId,
        };
      }

      const member: StoredOrgMemberRecord = {
        createdAt: approvedAt,
        ...toCustomRoleFields(request),
        orgId,
        // SAFETY: The adapter writes this row value through its typed contract.
        role: request.role as StoredOrgMemberRecord["role"],
        userId,
      };

      runUpsertOrgMemberStmt(member);

      return member;
    }
  );

  const rejectOrgJoinRequestTransaction = db.transaction(
    (orgId: string, userId: string): boolean => {
      const request = getOrgJoinRequestStmt.get(orgId, userId);

      if (!request) {
        return false;
      }

      deleteOrgJoinRequestStmt.run(orgId, userId);
      deleteUserCreatedByJoinRequestStmt.run(userId, request.created_at);

      return true;
    }
  );

  const beginOrgTeamCreationTransaction = db.transaction(
    (input: BeginOrgTeamCreationInput) => {
      const parentOrgId = input.organization.parentOrgId;
      const parent = getOrganizationByIdStmt.get(parentOrgId);
      const creator = getUserByIdStmt.get(input.creatorUserId);
      const member = getOrgMemberStmt.get(parentOrgId, input.creatorUserId);

      if (
        !parent ||
        parent.parent_org_id ||
        parent.archived_at ||
        !creator ||
        creator.disabled_at ||
        (!creator.is_platform_admin && member?.role !== "admin")
      ) {
        throw new Error("Team creation requires an active parent admin");
      }

      const existing = getOrgTeamCreationStmt.get(parentOrgId, input.requestId);

      if (existing) {
        if (
          existing.creatorUserId !== input.creatorUserId ||
          existing.requestHash !== input.requestHash
        ) {
          throw new Error(
            "Team creation request conflicts with its previous use"
          );
        }

        return existing;
      }

      const admin = getUserByIdStmt.get(input.adminUserId);

      if (
        !admin ||
        admin.disabled_at ||
        input.organization.archivedAt ||
        getOrganizationByIdStmt.get(input.organization.id)
      ) {
        throw new Error(
          "Team creation requires a new active team and an active admin"
        );
      }

      runUpsertOrganizationStmt(input.organization);
      runUpsertOrgMemberStmt({
        createdAt: input.organization.createdAt,
        orgId: input.organization.id,
        role: "admin",
        userId: input.adminUserId,
      });
      insertOrgTeamCreationStmt.run(
        parentOrgId,
        input.requestId,
        input.requestHash,
        input.creatorUserId,
        input.adminUserId,
        input.organization.id,
        input.organization.createdAt
      );
      const request = getOrgTeamCreationStmt.get(parentOrgId, input.requestId);

      if (!request) {
        throw new Error("Team creation request was not saved");
      }

      return request;
    }
  );

  const completeOrgTeamCreationTransaction = db.transaction(
    (
      parentOrgId: string,
      requestId: string,
      teamOrgId: string,
      completedAt: string
    ) => {
      const request = getOrgTeamCreationStmt.get(parentOrgId, requestId);

      if (!request || request.teamOrgId !== teamOrgId) {
        return false;
      }

      if (request.completedAt) {
        return true;
      }

      const team = getOrganizationByIdStmt.get(teamOrgId);
      const parent = getOrganizationByIdStmt.get(parentOrgId);
      const admin = getUserByIdStmt.get(request.adminUserId);
      const member = getOrgMemberStmt.get(teamOrgId, request.adminUserId);

      if (
        !team ||
        team.parent_org_id !== parentOrgId ||
        team.archived_at ||
        !parent ||
        parent.archived_at ||
        !admin ||
        admin.disabled_at ||
        member?.role !== "admin" ||
        !getDefaultProfileForOrgStmt.get(teamOrgId) ||
        !listProfilesForOrgStmt
          .all(teamOrgId)
          .some((profile) => profile.is_super)
      ) {
        return false;
      }

      const completed =
        completeOrgTeamCreationStmt.run(
          completedAt,
          parentOrgId,
          requestId,
          teamOrgId
        ).changes > 0;

      addAllTeamsMembersStmt.run(parentOrgId, completedAt, null, teamOrgId);

      return completed;
    }
  );

  const bootstrapInitialSetupTransaction = db.transaction(
    (input: {
      member: StoredOrgMemberRecord;
      organization: StoredOrganizationRecord;
      user: StoredUserRecord;
    }) => {
      const row = countHumanUsersStmt.get(LOCAL_CLIENT_USER_ID);

      if ((row?.count ?? 0) > 0) {
        return false;
      }

      runUpsertOrganizationStmt(input.organization);
      runCreateUserStmt(input.user);
      runUpsertOrgMemberStmt(input.member);

      return true;
    }
  );

  const listOrgMembersStmt = db.prepare<
    CustomRoleColumns & {
      org_id: string;
      user_id: string;
      role: string;
      user_context?: string | null;
      created_at: string;
      all_teams: number;
      from_parent: number;
    },
    SQLQueryBindings[]
  >(`
    SELECT m.org_id, m.user_id, m.role, m.user_context, m.created_at,
      m.all_teams, m.from_parent,
      ${CUSTOM_ROLE_COLUMNS}
    FROM org_members m
    ${CUSTOM_ROLE_JOIN}
    WHERE m.org_id = ?
    ORDER BY m.created_at ASC
  `);

  const listUserOrganizationsStmt = db.prepare(`
    SELECT
      o.id,
      o.parent_org_id,
      o.name,
      o.slug,
      o.allowed_invite_domains,
      o.member_approval_required,
      o.monthly_llm_token_limit,
      o.monthly_llm_turn_limit,
      o.monthly_llm_warning_percent,
      o.skills_write_approval,
      o.skills_post_turn_review,
      o.desktop_models_enabled,
      o.skills_curator_enabled,
      o.skills_curator_stale_after_days,
      o.skills_curator_archive_after_days,
      o.skills_curator_consolidate_enabled,
      o.skills_curator_last_run_at,
      o.archived_at,
      o.created_at,
      o.updated_at,
      m.role,
      m.from_parent,
      m.created_at AS joined_at,
      ${CUSTOM_ROLE_COLUMNS}
    FROM org_members m
    INNER JOIN organizations o ON o.id = m.org_id
    ${CUSTOM_ROLE_JOIN}
    WHERE m.user_id = ?
      AND NOT EXISTS (SELECT 1 FROM org_team_creation_requests WHERE team_org_id = o.id AND completed_at IS NULL)
      AND o.archived_at IS NULL
    ORDER BY o.name ASC
  `);

  // The last-admin guard lives in the statement so two concurrent removals
  // cannot both pass a read-then-write check and leave the org with no admin.
  // disabled_at lives on users and never touches org_members, so a disabled
  // admin row must not count as usable coverage here.
  const deleteOrgMemberStmt = db.prepare(`
    DELETE FROM org_members
    WHERE org_id = ? AND user_id = ?
      AND (role != 'admin'
        OR (SELECT COUNT(*) FROM org_members m
            JOIN users u ON u.id = m.user_id
            WHERE m.org_id = ? AND m.role = 'admin'
              AND u.disabled_at IS NULL) > 1)
  `);

  const updateOrgMemberRoleStmt = db.prepare(`
    UPDATE org_members SET role = ?, custom_role_id = ?,
      all_teams = CASE WHEN ? = 'admin' THEN 0 ELSE COALESCE(?, all_teams) END
    WHERE org_id = ? AND user_id = ?
      AND (? = 'admin' OR role != 'admin'
        OR (SELECT COUNT(*) FROM org_members m
            JOIN users u ON u.id = m.user_id
            WHERE m.org_id = ? AND m.role = 'admin'
              AND u.disabled_at IS NULL) > 1)
  `);

  const upsertPluginReleaseTx = db.transaction(
    (record: StoredPluginReleaseRecord): UpsertPluginReleaseResult => {
      const existing = getPluginReleaseStmt.get(
        record.pluginId,
        record.version
      );

      if (existing) {
        const existingDigest = existing.digest ?? "";

        if (existingDigest && existingDigest !== record.digest) {
          return { ok: false, reason: "digest_conflict" };
        }

        if (!existingDigest) {
          fillEmptyPluginReleaseDigestStmt.run(
            record.digest,
            JSON.stringify(record.manifest),
            record.pluginId,
            record.version
          );
        }

        return { ok: true };
      }

      insertPluginReleaseStmt.run(
        record.pluginId,
        record.version,
        JSON.stringify(record.manifest),
        record.digest,
        record.createdAt,
        record.source ?? "legacy"
      );

      return { ok: true };
    }
  );

  /** Writes the plugin row when its revision matches; false when it is stale. Runs inside the caller's transaction. */
  function writeOrgPluginState(
    input: CompareAndSetOrgPluginStateInput
  ): boolean {
    const existing = getOrgPluginStmt.get(input.orgId, input.pluginId);

    if (existing) {
      if (existing.revision !== input.expectedRevision) {
        return false;
      }

      const updated = updateOrgPluginCasStmt.run(
        input.selectedVersion,
        input.databaseGeneration,
        input.lifecycleState,
        input.pendingOperation ?? null,
        input.lastLifecycleError ?? null,
        input.now,
        input.orgId,
        input.pluginId,
        input.expectedRevision
      );

      if (updated.changes === 0) {
        return false;
      }
    } else {
      if (input.expectedRevision !== 0) {
        return false;
      }

      insertOrgPluginStmt.run(
        input.orgId,
        input.pluginId,
        input.selectedVersion,
        input.databaseGeneration,
        input.lifecycleState,
        input.pendingOperation ?? null,
        input.lastLifecycleError ?? null,
        input.now,
        input.now
      );
    }

    return true;
  }

  const publishOrgPluginReleaseTx = db.transaction(
    (input: PublishOrgPluginReleaseInput): PluginPublishResult => {
      const seenToolNames = new Set<string>();

      for (const tool of input.contributions.tools) {
        const pluginKey = tool.pluginKey ?? "";
        const derived = derivePluginToolName(input.pluginId, pluginKey);

        if (!derived || derived !== tool.name) {
          return { ok: false, reason: "tool_name_invalid" };
        }

        if (seenToolNames.has(tool.name)) {
          return { ok: false, reason: "tool_name_collision" };
        }

        seenToolNames.add(tool.name);

        const collision = findToolNameCollisionStmt.get(
          tool.name,
          input.orgId,
          input.pluginId,
          pluginKey
        );

        if (collision) {
          return { ok: false, reason: "tool_name_collision" };
        }
      }

      if (!writeOrgPluginState(input)) {
        return { ok: false, reason: "stale_revision" };
      }

      const ownedSkills = listOwnedSkillIdsStmt.all(
        input.orgId,
        input.pluginId
      );

      const ownedTools = listOwnedToolIdsStmt.all(input.orgId, input.pluginId);
      const ownedCount = ownedSkills.length + ownedTools.length;

      // Profiles that held every tool and skill of the previous release keep
      // full access when the new release adds tools or skills.
      const fullAccessProfileIds =
        ownedCount === 0
          ? []
          : listProfilesWithPluginAssignmentCountStmt
              .all(
                input.orgId,
                input.pluginId,
                input.orgId,
                input.pluginId,
                ownedCount
              )
              .map((row) => row.profile_id);

      const incomingSkillKeys = new Set(
        input.contributions.skills.map((skill) => skill.pluginKey)
      );

      for (const row of ownedSkills) {
        if (!incomingSkillKeys.has(row.plugin_key)) {
          unassignSkillFromAllProfilesStmt.run(row.id);
          deleteSkillStmt.run(row.id);
        }
      }

      for (const skill of input.contributions.skills) {
        const owned = getOwnedSkillIdStmt.get(
          input.orgId,
          input.pluginId,
          skill.pluginKey ?? null
        );

        const id = owned?.id ?? skill.id;
        upsertSkillStmt.run(
          id,
          skill.name,
          skill.description,
          skill.sourcePath,
          skill.hasTool ? 1 : 0,
          skill.disableModelInvocation ? 1 : 0,
          skill.enabled ? 1 : 0,
          skill.createdBy,
          input.orgId,
          input.pluginId,
          skill.pluginKey ?? null,
          skill.createdAt,
          skill.updatedAt
        );

        if (!owned) {
          for (const profileId of fullAccessProfileIds) {
            assignSkillStmt.run(profileId, id);
          }
        }
      }

      const incomingToolKeys = new Set(
        input.contributions.tools.map((tool) => tool.pluginKey)
      );

      for (const row of ownedTools) {
        if (!incomingToolKeys.has(row.plugin_key)) {
          unassignToolFromAllProfilesStmt.run(row.id);
          deleteToolStmt.run(row.id);
        }
      }

      for (const tool of input.contributions.tools) {
        const owned = getOwnedToolIdStmt.get(
          input.orgId,
          input.pluginId,
          tool.pluginKey ?? null
        );

        const id = owned?.id ?? tool.id;
        upsertToolStmt.run(
          id,
          tool.name,
          tool.description,
          tool.handlerType,
          JSON.stringify(tool.handlerConfig ?? {}),
          input.orgId,
          input.pluginId,
          tool.pluginKey ?? null,
          tool.createdAt,
          tool.updatedAt
        );

        if (!owned) {
          for (const profileId of fullAccessProfileIds) {
            assignToolStmt.run(profileId, id);
          }
        }
      }

      const published = getOrgPluginStmt.get(input.orgId, input.pluginId);

      if (!published) {
        throw new Error("Published plugin state is missing.");
      }

      return { ok: true, revision: published.revision };
    }
  );

  const compareAndSetOrgPluginStateTx = db.transaction(
    (input: CompareAndSetOrgPluginStateInput): PluginPublishResult => {
      if (!writeOrgPluginState(input)) {
        return { ok: false, reason: "stale_revision" };
      }

      const saved = getOrgPluginStmt.get(input.orgId, input.pluginId);

      if (!saved) {
        throw new Error("Saved plugin state is missing.");
      }

      return { ok: true, revision: saved.revision };
    }
  );

  const deleteOrgPluginTx = db.transaction(
    (orgId: string, pluginId: string, expectedRevision: number): boolean => {
      const existing = getOrgPluginStmt.get(orgId, pluginId);

      if (!existing || existing.revision !== expectedRevision) {
        return false;
      }

      for (const row of listOwnedSkillIdsStmt.all(orgId, pluginId)) {
        unassignSkillFromAllProfilesStmt.run(row.id);
        deleteSkillStmt.run(row.id);
      }

      for (const row of listOwnedToolIdsStmt.all(orgId, pluginId)) {
        unassignToolFromAllProfilesStmt.run(row.id);
        deleteToolStmt.run(row.id);
      }

      const deleted = deleteOrgPluginStmt.run(
        orgId,
        pluginId,
        expectedRevision
      );

      return deleted.changes > 0;
    }
  );

  return {
    async abortOrgTeamCreation(parentOrgId, requestId, teamOrgId) {
      return deleteOrganizationWithForeignKeys(teamOrgId, {
        parentOrgId,
        requestId,
      });
    },

    async activateComputer(id) {
      activateComputerStmt.run(id);
    },
    async activateUserMfa(id, totpSecretEnc, lastStep, updatedAt) {
      return db.transaction(() => {
        const activated =
          activateUserMfaStmt.run(totpSecretEnc, lastStep, updatedAt, id)
            .changes > 0;

        // A passkey setup from before this factor did not have to prove it.
        if (activated) {
          deleteRegistrationChallengesStmt.run(id);
        }

        return activated;
      })();
    },
    async appendMessagesForSession(sessionId, messages) {
      appendMessagesTransaction(sessionId, messages);
    },

    async appendSessionStep(step) {
      return (
        appendSessionStepStmt.run(
          step.actor,
          step.toolName,
          step.startedAt,
          step.completedAt,
          step.outcome,
          step.orgId,
          step.sessionId,
          step.profileId
        ).changes === 1
      );
    },

    async approveOrgJoinRequest(orgId, userId, approvedAt) {
      return approveOrgJoinRequestTransaction.immediate(
        orgId,
        userId,
        approvedAt
      );
    },

    async assignMcpServerToProfile(profileId, serverId) {
      assignMcpServerStmt.run(profileId, serverId);
    },

    async assignSkillToProfile(profileId, skillId) {
      assignSkillStmt.run(profileId, skillId);
    },

    async assignToolToProfile(profileId, toolId) {
      assignToolStmt.run(profileId, toolId);
    },

    async beginOrgTeamCreation(input) {
      return beginOrgTeamCreationTransaction.immediate(input);
    },

    async bootstrapInitialSetup(input) {
      return bootstrapInitialSetupTransaction.immediate(input);
    },

    async checkHealth() {
      // Prepare afresh: cached statements can outlive SQLite's closed handle.
      using statement = db.prepare("SELECT 1 FROM users LIMIT 1");
      statement.get();
    },

    async claimAutomationWebhookDelivery(automationId, deliveryId, createdAt) {
      const createdAtMs = Date.parse(createdAt);

      if (Number.isFinite(createdAtMs)) {
        pruneAutomationWebhookDeliveriesStmt.run(
          new Date(
            createdAtMs - NOTIFICATION_WEBHOOK_DELIVERY_RETENTION_MS
          ).toISOString()
        );
      }

      return (
        claimAutomationWebhookDeliveryStmt.run(
          automationId,
          deliveryId,
          createdAt
        ).changes > 0
      );
    },

    async claimInterruptedAutomationRuns(maxResumes) {
      return claimInterruptedAutomationRunsTransaction
        .immediate(maxResumes, new Date().toISOString())
        .map((row) => ({
          automationId: row.automation_id,
          id: row.id,
          input: row.input ?? undefined,
        }));
    },

    async claimNotificationWebhookDelivery(destinationId, eventId, createdAt) {
      // Bound ledger growth: drop rows outside the replay window before claim.
      const createdAtMs = Date.parse(createdAt);

      if (Number.isFinite(createdAtMs)) {
        pruneNotificationWebhookDeliveriesStmt.run(
          new Date(
            createdAtMs - NOTIFICATION_WEBHOOK_DELIVERY_RETENTION_MS
          ).toISOString()
        );
      }

      return (
        claimNotificationWebhookDeliveryStmt.run(
          destinationId,
          eventId,
          createdAt
        ).changes > 0
      );
    },

    async compareAndSetOrgPluginState(input) {
      return compareAndSetOrgPluginStateTx(input);
    },

    async completeAutomationRunStep(runId, toolCallId, result, completedAt) {
      completeAutomationRunStepStmt.run(result, completedAt, runId, toolCallId);
    },

    async completeOrgTeamCreation(
      parentOrgId,
      requestId,
      teamOrgId,
      completedAt
    ) {
      return completeOrgTeamCreationTransaction.immediate(
        parentOrgId,
        requestId,
        teamOrgId,
        completedAt
      );
    },

    async consumeComputerNonce(nonce, expiresAt, now) {
      return db.transaction(() => {
        deleteExpiredComputerNoncesStmt.run(now);

        return insertComputerNonceStmt.run(nonce, expiresAt).changes > 0;
      })();
    },
    async consumeMfaBackupCode(userId, codeHash, usedAt) {
      return consumeMfaBackupCodeStmt.run(usedAt, userId, codeHash).changes > 0;
    },
    async consumeMfaTotpStep(userId, step) {
      return consumeMfaTotpStepStmt.run(step, userId, step).changes > 0;
    },
    async consumePasskeyChallenge(challenge, userId, type, consumedAt) {
      return (
        consumePasskeyChallengeStmt.run(challenge, type, consumedAt, userId)
          .changes > 0
      );
    },

    async consumePasswordResetToken(tokenHash, passwordHash, consumedAt) {
      return consumePasswordResetTokenTransaction.immediate(
        tokenHash,
        passwordHash,
        consumedAt
      );
    },

    async countHumanUsers() {
      const row = countHumanUsersStmt.get(LOCAL_CLIENT_USER_ID);

      return row?.count ?? 0;
    },

    async countOrgMemoryProposals(orgId, status) {
      const row = countOrgMemoryProposalsStmt.get(orgId, status);

      return row?.count ?? 0;
    },

    async countPendingSkillProposals(orgId, profileId) {
      // SAFETY: The adapter writes this row value through its typed contract.
      const row = (
        profileId
          ? countPendingSkillProposalsForProfileStmt.get(orgId, profileId)
          : countPendingSkillProposalsStmt.get(orgId)
      ) as { count: number };

      return row?.count ?? 0;
    },

    async countProfileMcpAssignments() {
      const row = countProfileMcpAssignmentsStmt.get();

      return row?.count ?? 0;
    },

    async countPrunableAuditEvents(days) {
      const effectiveDays =
        days === undefined
          ? readAuditRetentionDays()
          : clampAuditRetentionDays(days);

      if (effectiveDays <= 0) {
        return { days: 0, rows: 0 };
      }

      const rows =
        countPrunableAuditEventsStmt.get({ $days: effectiveDays })?.count ?? 0;

      return { days: effectiveDays, rows };
    },

    async countUnreadAutomationRunsByOrg(userId, orgId) {
      return countUnreadAutomationRunsByOrgStmt
        .all(userId, orgId, orgId)
        .map((row) => ({
          automationId: row.automation_id,
          unreadCount: Number(row.unread_count),
        }));
    },
    async countUnusedMfaBackupCodes(userId) {
      const row = countUnusedMfaBackupCodesStmt.get(userId);

      return Number(row?.count ?? 0);
    },

    async countUsers() {
      const row = countUsersStmt.get();

      return row?.count ?? 0;
    },
    async createArtifactShare(record) {
      createArtifactShareStmt.run(
        record.id,
        record.orgId,
        record.profileId,
        record.sourcePath,
        record.filename,
        record.mimeType,
        record.sizeBytes,
        record.tokenHash,
        record.storagePath,
        record.createdByUserId,
        record.createdAt,
        record.revokedAt
      );
    },
    async createAuditEvent(record) {
      // One short transaction per row: read the chain head, append, commit.
      // The unique index on seq makes a racing writer fail instead of fork.
      db.transaction(() => {
        const seq = appendAuditEvent(record);

        // ponytail: prune rides on every Nth write, so no timer runs; an idle
        // install keeps expired rows until it writes again.
        if (seq % AUDIT_PRUNE_EVERY_ROWS === 0) {
          pruneExpiredAuditEvents();
        }
      })();
    },

    async createBrowserSession(record) {
      createBrowserSessionStmt.run(
        record.id,
        record.userId,
        record.sessionTokenHash,
        record.csrfTokenHash,
        record.createdAt,
        record.expiresAt,
        record.revokedAt,
        record.lastUsedAt,
        record.activeOrgId ?? null,
        capSessionUserAgent(record.userAgent)
      );
    },
    async createMfaBackupCode(record) {
      createMfaBackupCodeStmt.run(
        record.id,
        record.userId,
        record.codeHash,
        record.usedAt,
        record.createdAt
      );
    },

    async createOrgInvite(record) {
      createOrgInviteStmt.run(
        record.id,
        record.orgId,
        record.email,
        record.role,
        assignableCustomRoleId(record),
        record.tokenHash,
        record.invitedByUserId,
        record.expiresAt,
        record.acceptedAt,
        record.revokedAt,
        record.createdAt
      );
    },

    async createOrgJoinRequest(record) {
      return (
        insertOrgJoinRequestStmt.run(
          record.orgId,
          record.userId,
          record.role,
          assignableCustomRoleId(record),
          record.createdAt
        ).changes > 0
      );
    },

    async createOrgRole(record) {
      return (
        createOrgRoleStmt.run(
          record.id,
          record.orgId,
          record.name,
          JSON.stringify(record.permissions),
          record.createdAt,
          record.updatedAt
        ).changes > 0
      );
    },

    async createOrgMemoryProposal(record) {
      createOrgMemoryProposalStmt.run(
        record.id,
        record.orgId,
        record.profileId,
        record.sessionId,
        record.proposedByUserId,
        record.bullet,
        record.sourceDocumentIds.length > 0
          ? JSON.stringify(record.sourceDocumentIds)
          : null,
        record.status,
        record.pinned ? 1 : 0,
        record.reviewerUserId,
        record.reviewedAt,
        record.createdAt
      );
    },
    async createPasskey(record) {
      db.transaction(() => {
        createPasskeyStmt.run(
          record.id,
          record.userId,
          record.credentialId,
          record.publicKey,
          record.counter,
          JSON.stringify(record.transports),
          record.name,
          record.createdAt
        );
        // Setups from before this passkey did not have to prove it.
        deleteRegistrationChallengesStmt.run(record.userId);
        setPendingMfaSecretStmt.run(null, record.createdAt, record.userId);
      })();
    },
    async createPasskeyChallenge(record) {
      deleteExpiredPasskeyChallengesStmt.run(record.createdAt);
      createPasskeyChallengeStmt.run(
        record.challenge,
        record.userId,
        record.type,
        record.expiresAt,
        record.createdAt
      );
    },

    async createPasswordResetToken(record) {
      createPasswordResetTokenStmt.run(
        record.id,
        record.userId,
        record.tokenHash,
        record.expiresAt,
        record.consumedAt,
        record.createdAt
      );
    },

    async createProfileChangeEvent(record) {
      createProfileChangeEventStmt.run(
        record.id,
        record.orgId,
        record.profileId,
        record.actorUserId,
        record.source,
        record.field,
        record.beforeValue,
        record.afterValue,
        record.createdAt
      );
    },

    async createProfileIfAbsent(record) {
      const result = insertProfileIfAbsentStmt.run(
        ...profileInsertArgs(record)
      );

      return result.changes > 0;
    },

    async createRegressionCase(record) {
      createRegressionCaseStmt.run(
        record.id,
        record.orgId,
        record.profileId,
        record.sourceType,
        record.sourceId,
        record.sourceAutomationId,
        record.input,
        record.expectedResult,
        record.createdByUserId,
        record.privateToUserId,
        record.createdAt
      );
    },

    async createRegressionCaseRun(record) {
      createRegressionCaseRunStmt.run(
        record.id,
        record.orgId,
        record.caseId,
        record.status,
        record.output,
        record.error,
        record.verdict,
        record.verdictByUserId,
        record.verdictAt,
        record.createdByUserId,
        record.createdAt
      );
    },

    async createSharedAgentInstance(
      teamOrgId,
      publicationId,
      profileId,
      createdAt
    ) {
      return createSharedAgentInstanceTransaction.immediate(
        teamOrgId,
        publicationId,
        profileId,
        createdAt
      );
    },

    async createSkillProposal(record) {
      createSkillProposalStmt.run(
        record.id,
        record.orgId,
        record.profileId,
        record.sessionId,
        record.proposedByUserId,
        record.action,
        record.skillName,
        record.content,
        record.patchOldString,
        record.patchNewString,
        record.relativePath,
        record.consolidateLoserSkillNames
          ? JSON.stringify(record.consolidateLoserSkillNames)
          : null,
        record.supportingFiles ? JSON.stringify(record.supportingFiles) : null,
        record.status,
        record.reviewerUserId,
        record.reviewedAt,
        record.createdAt
      );
    },

    async createSkillSuggestion(record) {
      createSkillSuggestionStmt.run(
        record.id,
        record.orgId,
        record.profileId,
        record.sessionId,
        record.proposedByUserId,
        record.action,
        record.skillName,
        record.content,
        record.patchOldString,
        record.patchNewString,
        record.status,
        record.source,
        record.warnings ? JSON.stringify(record.warnings) : null,
        record.createdAt,
        record.appliedAt
      );
    },

    async createSkillVersion(record) {
      const row = createSkillVersionStmt.get(
        record.id,
        record.skillId,
        record.kind,
        record.content,
        record.note,
        record.actorUserId,
        record.source,
        record.createdAt,
        record.skillId
      );

      if (!row) {
        throw new Error("Created skill version is missing.");
      }

      return { ...record, version: row.version };
    },

    async createUser(record) {
      runCreateUserStmt(record);
    },
    async deleteArtifactRecord(orgId, profileId, filename) {
      deleteArtifactRecordStmt.run(orgId, profileId, filename);
    },

    async deleteAttachment(id) {
      const result = deleteAttachmentStmt.run(id);

      return result.changes > 0;
    },

    async deleteAutomation(id) {
      const result = deleteAutomationStmt.run(id);

      return result.changes > 0;
    },
    async deleteAutomationWebhookSecret(automationId) {
      deleteAutomationWebhookSecretStmt.run(automationId);
    },
    async deleteAutomationWebhookSecretsForUser(userId, orgId) {
      if (orgId) {
        deleteUserOrgAutomationWebhookSecretsStmt.run(userId, orgId);
      } else {
        deleteUserAutomationWebhookSecretsStmt.run(userId);
      }
    },
    async deleteComposioUserConnection(id) {
      const result = deleteComposioUserConnectionStmt.run(id);

      return result.changes > 0;
    },
    async deleteManagedSecret(scope, name) {
      deleteManagedSecretStmt.run(scope, name);
    },

    async deleteMcpServer(id) {
      const result = deleteMcpServerEverywhereTransaction(id);

      return result.changes > 0;
    },

    async deleteMessagesForSession(sessionId) {
      deleteMessagesForSessionStmt.run(sessionId);
    },
    async deleteMfaBackupCodes(userId) {
      deleteMfaBackupCodesStmt.run(userId);
    },

    async deleteNotificationDestination(id) {
      const result = deleteNotificationDestinationStmt.run(id);

      return result.changes > 0;
    },

    async deleteOrganization(id) {
      return deleteOrganizationWithForeignKeys(id);
    },

    async deleteOrgRole(orgId, id, now) {
      return deleteOrgRoleStmt.run(orgId, id, now).changes > 0;
    },

    async deleteOrgMember(orgId, userId) {
      return db.transaction(() => {
        const deleted = deleteOrgMemberStmt.run(orgId, userId, orgId).changes;

        // A member who is invited back must connect again: an old computer,
        // maybe one they no longer own, does not come back to life.
        if (deleted > 0) {
          revokeComputersForOrgMemberStmt.run(
            new Date().toISOString(),
            orgId,
            userId
          );
          syncAllTeamsMember(orgId, userId);
        }

        return deleted > 0;
      })();
    },

    async deleteOrgPlugin(orgId, pluginId, expectedRevision) {
      return deleteOrgPluginTx(orgId, pluginId, expectedRevision);
    },

    async deleteOrgSharedResource(orgId, id) {
      return deleteOrgSharedResourceStmt.run(orgId, id).changes > 0;
    },

    async deletePasskeys(userId) {
      deletePasskeysStmt.run(userId);
    },

    async deletePluginRelease(pluginId, version) {
      const result = deletePluginReleaseStmt.run(pluginId, version);

      return result.changes > 0;
    },

    async deleteProfile(id) {
      const result = deleteProfileStmt.run(id);

      return result.changes > 0;
    },

    async deleteProfileAndPromoteDefault(id, orgId, successorId) {
      return deleteProfileAndPromoteDefaultTx.immediate(id, orgId, successorId);
    },

    async deleteProfileForOrg(id, orgId) {
      const result = deleteProfileForOrgStmt.run(id, orgId);

      return result.changes > 0;
    },

    async deleteSession(id) {
      return db.transaction(() => {
        db.prepare(
          "UPDATE sessions SET parent_session_id = NULL WHERE parent_session_id = ?"
        ).run(id);
        db.prepare("DELETE FROM session_user_order WHERE session_id = ?").run(
          id
        );

        return deleteSessionStmt.run(id).changes > 0;
      })();
    },

    async deleteSkill(id) {
      // FK cascade is off (PRAGMA foreign_keys = OFF), so versions go too.
      deleteSkillVersionsStmt.run(id);
      const result = deleteSkillStmt.run(id);

      return result.changes > 0;
    },

    async deleteTool(id) {
      // FK cascade is off (PRAGMA foreign_keys = OFF), so unassign + delete
      // must be one transaction or seed/admin delete can leave partial state.
      const result = deleteToolEverywhereTransaction(id);

      return result.changes > 0;
    },

    async disableUserUnlessLastAdmin(id, disabledAt) {
      const result = disableUserUnlessLastAdminStmt.run(
        disabledAt,
        disabledAt,
        id
      );

      return result.changes > 0;
    },

    async enableUser(id) {
      enableUserStmt.run(new Date().toISOString(), id);
    },

    async enrollComputer(record) {
      return db.transaction(() => {
        const existing = getActiveComputerByInstallStmt.get(
          record.orgId,
          record.userId,
          record.installId
        );

        // A confirmed computer keeps its key and stays confirmed.
        if (existing && !existing.pending_code_hash) {
          if (existing.public_key !== record.publicKey) {
            return null;
          }

          updateComputerNameStmt.run(record.name, existing.id);

          return toComputerRecord({ ...existing, name: record.name });
        }

        if (existing) {
          updateComputerKeyStmt.run(
            record.publicKey,
            record.name,
            record.pendingCodeHash,
            record.createdAt,
            existing.id
          );

          return toComputerRecord({
            ...existing,
            created_at: record.createdAt,
            name: record.name,
            pending_code_hash: record.pendingCodeHash,
            public_key: record.publicKey,
          });
        }

        insertComputerStmt.run(
          record.id,
          record.orgId,
          record.userId,
          record.installId,
          record.name,
          record.publicKey,
          record.createdAt,
          record.lastSeenAt,
          record.revokedAt,
          record.pendingCodeHash
        );

        return record;
      })();
    },

    async eraseUser(input) {
      return eraseUserTransaction.immediate(input) > 0;
    },

    async failInterruptedRuns() {
      const completedAt = new Date().toISOString();

      const workflows = failInterruptedWorkflowRunsStmt.run(
        completedAt,
        INTERRUPTED_RUN_ERROR
      );

      // Steps follow their run: a failed run whose steps still read `running`
      // renders as work in progress under a finished run.
      failInterruptedWorkflowRunStepsStmt.run(
        completedAt,
        INTERRUPTED_RUN_ERROR
      );

      const deliveries = failRetryingAutomationDeliveriesStmt.run(
        "(Retry stopped by a restart.)"
      );

      return workflows.changes + deliveries.changes;
    },

    async getActiveArtifactShareByPath(orgId, profileId, sourcePath) {
      const row = getActiveArtifactShareByPathStmt.get(
        orgId,
        profileId,
        sourcePath
      );

      return row ? toArtifactShareRecord(row) : null;
    },

    async getActiveAutomationRun(automationId) {
      const row = getActiveAutomationRunStmt.get(automationId);

      return row ? toAutomationRunRecord(row) : null;
    },

    async getArtifactRecord(orgId, profileId, filename) {
      const row = getArtifactRecordStmt.get(orgId, profileId, filename);

      return row ? toArtifactOwnerRecord(row) : null;
    },

    async getArtifactShareById(orgId, profileId, shareId) {
      const row = getArtifactShareByIdStmt.get(orgId, profileId, shareId);

      return row ? toArtifactShareRecord(row) : null;
    },

    async getArtifactShareByTokenHash(tokenHash) {
      const row = getArtifactShareByTokenHashStmt.get(tokenHash);

      return row ? toArtifactShareRecord(row) : null;
    },

    async getAttachment(id) {
      const row = getAttachmentStmt.get(id);

      return row ? toAttachmentRecord(row) : null;
    },

    async getAutomation(id) {
      const row = getAutomationStmt.get(id);

      return row ? toAutomationRecord(row) : null;
    },

    async getAutomationRun(automationId, runId) {
      const row = getAutomationRunStmt.get(automationId, runId);

      return row ? toAutomationRunRecord(row) : null;
    },

    async getAutomationRunReadThrough(userId, orgId, automationId) {
      const row = getAutomationRunReadThroughStmt.get(
        userId,
        orgId,
        automationId
      );

      return row?.read_through_at ?? null;
    },

    async getAutomationWebhookSecret(automationId) {
      return getAutomationWebhookSecretStmt.get(automationId) ?? null;
    },

    async getBrowserSessionBySessionTokenHash(sessionTokenHash) {
      const row = getBrowserSessionByTokenHashStmt.get(sessionTokenHash);

      return row ? toBrowserSessionRecord(row) : null;
    },

    async getComposioToolkit(id) {
      const row = getComposioToolkitStmt.get(id);

      return row ? toComposioToolkitRecord(row) : null;
    },

    async getComposioToolkitBySlug(orgId, toolkitSlug) {
      const row = getComposioToolkitBySlugStmt.get(orgId, toolkitSlug);

      return row ? toComposioToolkitRecord(row) : null;
    },

    async getComposioUserConnection(userId, toolkitId) {
      const row = getComposioUserConnectionStmt.get(userId, toolkitId);

      return row ? toComposioUserConnectionRecord(row) : null;
    },

    async getComposioUserConnectionById(id) {
      const row = getComposioUserConnectionByIdStmt.get(id);

      return row ? toComposioUserConnectionRecord(row) : null;
    },

    async getComputer(id) {
      const row = getComputerStmt.get(id);

      return row ? toComputerRecord(row) : null;
    },

    async getDefaultProfileForOrg(orgId) {
      const row = getDefaultProfileForOrgStmt.get(orgId);

      return row ? toProfileRecord(row) : null;
    },
    async getLlmUsageStats(orgId) {
      const row = getLlmUsageStatsStmt.get(orgId, LLM_USAGE_STATS_ID);

      return row ? toLlmUsageStatsRecord(row) : null;
    },

    async getManagedSecret(scope, name) {
      // SAFETY: managed_secrets columns and its source constraint match this row type.
      const row = getManagedSecretStmt.get(scope, name) as {
        scope: string;
        name: string;
        source: StoredManagedSecret["source"];
        encrypted_value: string | null;
        version: number;
      } | null;

      return row
        ? {
            encryptedValue: row.encrypted_value,
            name: row.name,
            scope: row.scope,
            source: row.source,
            version: row.version,
          }
        : null;
    },

    async getMcpServer(id) {
      const row = getMcpServerStmt.get(id);

      return row ? await toMcpServerRecord(row) : null;
    },

    async getMcpServerByName(name) {
      const row = getMcpServerByNameStmt.get(name);

      return row ? await toMcpServerRecord(row) : null;
    },

    async getNotificationDestination(id) {
      const row = getNotificationDestinationStmt.get(id);

      return row ? toNotificationDestinationRecord(row) : null;
    },

    async getOrganizationById(id) {
      const row = getOrganizationByIdStmt.get(id);

      return row ? toOrganizationRecord(row) : null;
    },

    async getOrganizationBySlug(slug) {
      const row = getOrganizationBySlugStmt.get(slug);

      return row ? toOrganizationRecord(row) : null;
    },

    async getOrganizationResourceCounts(orgId) {
      return getOrganizationResourceCountsStmt.get(LOCAL_CLIENT_USER_ID, orgId);
    },

    async getOrgInviteByTokenHash(tokenHash) {
      const row = getOrgInviteByTokenHashStmt.get(tokenHash);

      return row ? toOrgInviteRecord(row) : null;
    },

    async getOrgJoinRequest(orgId, userId) {
      const row = getOrgJoinRequestStmt.get(orgId, userId);

      return row ? toOrgJoinRequestRecord(row) : null;
    },

    async getOrgMember(orgId, userId) {
      const row = getOrgMemberStmt.get(orgId, userId);

      if (!row) {
        return null;
      }

      return {
        createdAt: row.created_at,
        orgId: row.org_id,
        // SAFETY: The adapter writes this row value through its typed contract.
        role: row.role as StoredOrgMemberRecord["role"],
        ...toCustomRoleFields(row),
        allTeams: Boolean(row.all_teams),
        fromParent: Boolean(row.from_parent),
        userContext: row.user_context ?? null,
        userId: row.user_id,
      };
    },

    async getOrgMemoryProposal(orgId, id) {
      const row = getOrgMemoryProposalStmt.get(orgId, id);

      return row ? toOrgMemoryProposalRecord(row) : null;
    },

    async getOrgPlugin(orgId, pluginId) {
      const row = getOrgPluginStmt.get(orgId, pluginId);

      return row ? toOrgPluginRecord(row) : null;
    },

    async getOrgSharedResource(orgId, id) {
      return getOrgSharedResourceStmt.get(orgId, id) ?? null;
    },

    async getOrgTeamCreation(parentOrgId, requestId) {
      return getOrgTeamCreationStmt.get(parentOrgId, requestId) ?? null;
    },
    async getPasskey(userId, credentialId) {
      const row = getPasskeyStmt.get(userId, credentialId);

      return row ? toPasskeyRecord(row) : null;
    },
    async getPasskeyByCredentialId(credentialId) {
      const row = getPasskeyByCredentialIdStmt.get(credentialId);

      return row ? toPasskeyRecord(row) : null;
    },

    async getPendingOrgInvite(orgId, email) {
      const row = getPendingOrgInviteStmt.get(
        orgId,
        email.trim().toLowerCase()
      );

      return row ? toOrgInviteRecord(row) : null;
    },

    async getPendingOrgMemoryProposalByBullet(orgId, bullet) {
      const row = getPendingOrgMemoryProposalByBulletStmt.get(orgId, bullet);

      return row ? toOrgMemoryProposalRecord(row) : null;
    },

    async getPendingSkillProposalForPatch(
      orgId,
      profileId,
      skillName,
      patchOldString,
      patchNewString
    ) {
      const row = getPendingSkillProposalForPatchStmt.get(
        orgId,
        profileId,
        skillName,
        patchOldString,
        patchNewString
      );

      return row ? toSkillProposalRecord(row) : null;
    },

    async getPendingSkillProposalForSkill(orgId, profileId, skillName) {
      const row = getPendingSkillProposalForSkillStmt.get(
        orgId,
        profileId,
        skillName
      );

      return row ? toSkillProposalRecord(row) : null;
    },

    async getPluginRelease(pluginId, version) {
      const row = getPluginReleaseStmt.get(pluginId, version);

      return row ? toPluginReleaseRecord(row) : null;
    },

    async getProfile(id) {
      const row = getProfileStmt.get(id);

      return row ? toProfileRecord(row) : null;
    },

    async getProfileForOrg(id, orgId) {
      const row = getProfileForOrgStmt.get(id, orgId);

      return row ? toProfileRecord(row) : null;
    },

    async getRegressionCase(orgId, profileId, caseId) {
      const row = getRegressionCaseStmt.get(orgId, profileId, caseId);

      return row ? toRegressionCaseRecord(row) : null;
    },

    async getRegressionCaseRun(orgId, caseId, runId) {
      const row = getRegressionCaseRunStmt.get(orgId, caseId, runId);

      return row ? toRegressionCaseRunRecord(row) : null;
    },

    async getSession(id) {
      const row = getSessionStmt.get(id);

      return row ? toSessionRecord(row) : null;
    },

    async getSessionPlanReview(sessionId) {
      const row = db
        .query<
          {
            agent_plan_mode: number;
            agent_plan_revision: number;
            agent_plan_ready: number;
            agent_plan_approval: string | null;
            agent_plan_approved_by: string | null;
            agent_plan_dispatched: number;
          },
          [string]
        >(
          `SELECT agent_plan_mode, agent_plan_revision, agent_plan_ready, agent_plan_approval,
            agent_plan_approved_by, agent_plan_dispatched
          FROM sessions WHERE id = ? AND channel = 'code' AND app_user_id IS NULL`
        )
        .get(sessionId);

      return row
        ? {
            approvedBy: row.agent_plan_approved_by,
            approvedPromptId: row.agent_plan_approval,
            buildDispatched: row.agent_plan_dispatched === 1,
            mode: row.agent_plan_mode === 1 ? "plan" : "build",
            ready: row.agent_plan_ready === 1,
            revision: row.agent_plan_revision,
          }
        : null;
    },
    async updateSessionPlanReview(sessionId, expected, next, plan) {
      return (
        db
          .query(
            `UPDATE sessions SET agent_plan_mode = ?, agent_plan_revision = ?, agent_plan_ready = ?,
          agent_plan_approval = ?, agent_plan_approved_by = ?, agent_plan_dispatched = ?,
          agent_plan = CASE WHEN ? THEN ? ELSE agent_plan END
          WHERE id = ? AND channel = 'code' AND app_user_id IS NULL
            AND agent_plan_mode = ? AND agent_plan_revision = ? AND agent_plan_ready = ?
            AND agent_plan_approval IS ? AND agent_plan_dispatched = ?`
          )
          .run(
            next.mode === "plan" ? 1 : 0,
            next.revision,
            next.ready ? 1 : 0,
            next.approvedPromptId,
            next.approvedBy ?? null,
            next.buildDispatched ? 1 : 0,
            plan === undefined ? 0 : 1,
            plan ?? null,
            sessionId,
            expected.mode === "plan" ? 1 : 0,
            expected.revision,
            expected.ready ? 1 : 0,
            expected.approvedPromptId,
            expected.buildDispatched ? 1 : 0
          ).changes > 0
      );
    },
    async getSessionPlan(sessionId) {
      return getSessionPlanStmt.get(sessionId)?.agent_plan ?? null;
    },

    async getSessionQuestionnaire(sessionId) {
      const row = getSessionQuestionnaireStmt.get(sessionId);

      return row ? parseAgentQuestionnaire(row.agent_questionnaire) : null;
    },

    async getSessionTodos(sessionId) {
      const row = getSessionTodosStmt.get(sessionId);

      return row ? parseAgentTodos(row.agent_todos) : [];
    },

    async getSharedAgentInstance(teamOrgId, profileId) {
      return getSharedAgentInstanceStmt.get(teamOrgId, profileId) ?? null;
    },

    async getSkill(id) {
      const row = getSkillStmt.get(id);

      return row ? toSkillRecord(row) : null;
    },

    async getSkillByName(name, orgId) {
      const row = getSkillByNameStmt.get(name, orgId ?? null);

      return row ? toSkillRecord(row) : null;
    },

    async getSkillBySourcePath(sourcePath) {
      const row = getSkillBySourcePathStmt.get(sourcePath);

      return row ? toSkillRecord(row) : null;
    },

    async getSkillProposal(orgId, id) {
      const row = getSkillProposalStmt.get(orgId, id);

      return row ? toSkillProposalRecord(row) : null;
    },

    async getSkillSuggestion(orgId, id) {
      const row = getSkillSuggestionStmt.get(orgId, id);

      return row ? toSkillSuggestionRecord(row) : null;
    },

    async getSkillUsage(profileId, skillId) {
      const row = getSkillUsageStmt.get(profileId, skillId);

      return row ? toSkillUsageRecord(row) : null;
    },

    async getSkillVersion(skillId, versionId) {
      const row = getSkillVersionStmt.get(skillId, versionId);

      return row ? toSkillVersionRecord(row) : null;
    },

    async getTool(id) {
      const row = getToolStmt.get(id);

      return row ? toToolRecord(row) : null;
    },

    async getToolByName(name) {
      const row = getToolByNameStmt.get(name);

      return row ? toToolRecord(row) : null;
    },

    async getToolByNameForOrg(orgId, name) {
      const row = getToolByNameForOrgStmt.get(name, orgId);

      return row ? toToolRecord(row) : null;
    },
    async getUserByEmail(email) {
      const row = getUserByEmailStmt.get(email);

      return row ? toUserRecord(row) : null;
    },

    async getUserById(id) {
      const row = getUserByIdStmt.get(id);

      return row ? toUserRecord(row) : null;
    },

    async getUserContext(orgId, userId) {
      const row = getUserContextStmt.get(orgId, userId);

      return row?.user_context ?? null;
    },

    async getWorkflow(id) {
      const row = getWorkflowStmt.get(id);

      return row ? toWorkflowRecord(row) : null;
    },

    async getWorkspaceSettings() {
      const row = getWorkspaceSettingsStmt.get(WORKSPACE_SETTINGS_ID);

      return row ? toWorkspaceSettingsRecord(row) : null;
    },

    async handOverSharedAttachments(sessionId, orgId) {
      handOverSharedAttachmentsStmt.run(sessionId, orgId);
    },

    async importSharedAgentReference(record) {
      db.transaction(() => {
        const profile = getProfileForOrgStmt.get(
          record.profileId,
          record.teamOrgId
        );

        if (
          !profile ||
          profile.is_default ||
          profile.is_super ||
          getSharedAgentInstanceStmt.get(record.teamOrgId, record.profileId)
        ) {
          throw new Error("Invalid imported shared agent profile");
        }

        insertSharedAgentInstanceStmt.run(
          record.profileId,
          record.teamOrgId,
          record.sourceOrgId,
          record.sourceProfileId,
          record.publicationId,
          record.createdAt
        );
      }).immediate();
    },

    async incrementLlmTurnUsage(orgId, delta) {
      const updatedAt = new Date().toISOString();
      const turns = delta.turns ?? 1;

      incrementLlmTurnUsageStmt.run(
        orgId,
        updatedAt.slice(0, 10),
        // Legacy arm column, see migrateLlmTurnUsageTable.
        "none",
        turns,
        delta.inputTokens,
        delta.outputTokens,
        delta.estimated && turns > 0 ? 1 : 0,
        updatedAt
      );
    },

    async incrementLlmUsageDailyStats(orgId, key, delta) {
      incrementLlmUsageDailyStatsStmt.run(
        orgId,
        key.day,
        key.modelId,
        key.provider,
        delta.requestCount,
        delta.inputTokens,
        delta.outputTokens,
        delta.estimatedCostUsd,
        new Date().toISOString()
      );
    },

    async incrementLlmUsageStats(orgId, delta, trackedSince) {
      const updatedAt = new Date().toISOString();
      incrementLlmUsageStatsStmt.run(
        orgId,
        LLM_USAGE_STATS_ID,
        delta.requestCount,
        delta.inputTokens,
        delta.outputTokens,
        delta.estimatedCostUsd,
        trackedSince,
        updatedAt
      );
    },

    async incrementLlmUsageStatsByActor(orgId, actor, delta, trackedSince) {
      const updatedAt = new Date().toISOString();
      incrementLlmUsageStatsByActorStmt.run(
        orgId,
        actor.profileId?.trim() ?? "",
        actor.userId?.trim() ?? "",
        delta.requestCount,
        delta.inputTokens,
        delta.outputTokens,
        delta.estimatedCostUsd,
        trackedSince,
        updatedAt
      );
    },

    async incrementLlmUsageStatsByModel(orgId, modelId, delta, trackedSince) {
      const updatedAt = new Date().toISOString();
      incrementLlmUsageStatsByModelStmt.run(
        orgId,
        modelId,
        delta.requestCount,
        delta.inputTokens,
        delta.outputTokens,
        delta.estimatedCostUsd,
        trackedSince,
        updatedAt
      );
    },

    async incrementSkillUsage(input) {
      const now = new Date().toISOString();
      incrementSkillUsageStmt.run(
        input.orgId,
        input.profileId,
        input.skillId,
        input.viewDelta ?? 0,
        input.useDelta ?? 0,
        input.patchDelta ?? 0,
        input.viewedAt ?? null,
        input.usedAt ?? null,
        input.patchedAt ?? null,
        now,
        now
      );
    },

    async insertAttachment(record) {
      if (record.sessionId) {
        requireWritableSession(record.sessionId);
      }

      insertAttachmentStmt.run(
        record.id,
        record.orgId,
        record.profileId,
        record.sessionId,
        record.channel,
        record.kind,
        record.filename,
        record.mediaType,
        record.sizeBytes,
        record.storagePath,
        record.createdAt,
        record.ephemeral ? 1 : 0
      );
    },

    async insertAutomationRun(record) {
      insertAutomationRunStmt.run(
        record.id,
        record.automationId,
        record.status,
        record.startedAt,
        record.completedAt,
        record.output,
        record.error,
        record.deliveryStatus ?? null,
        record.deliveryError ?? null,
        record.deliveryAttempts ?? 0,
        record.progress ? JSON.stringify(record.progress) : null,
        record.source ?? null,
        record.input ?? null
      );
    },

    async insertAutomationRunStep(step) {
      insertAutomationRunStepStmt.run(
        step.runId,
        step.toolCallId,
        step.toolGroupId,
        step.toolName,
        step.args,
        step.result,
        step.status,
        step.startedAt,
        step.completedAt,
        step.position
      );
    },

    async insertWorkflowRun(record) {
      insertWorkflowRunStmt.run(
        record.id,
        record.workflowId,
        record.status,
        record.input,
        record.startedAt,
        record.completedAt,
        record.output,
        record.error
      );
    },

    async insertWorkflowRunStep(record) {
      insertWorkflowRunStepStmt.run(
        record.id,
        record.runId,
        record.stepId,
        record.kind,
        record.status,
        record.input,
        record.output,
        record.error,
        record.startedAt,
        record.completedAt,
        record.position
      );
    },
    async listArtifactRecords(orgId, profileId) {
      return listArtifactRecordsStmt
        .all(orgId, profileId)
        .map((row) => toArtifactOwnerRecord(row));
    },

    async listArtifactSharesForProfile(orgId, profileId) {
      return listArtifactSharesForProfileStmt
        .all(orgId, profileId)
        .map((row) => toArtifactShareRecord(row));
    },

    async listAttachmentsForSession(sessionId) {
      return listAttachmentsForSessionStmt
        .all(sessionId)
        .map((row) => toAttachmentRecord(row));
    },

    async listAuditEvents(options = {}) {
      const action = options.action ?? null;
      const category = options.category ?? null;
      const orgId = options.orgId ?? null;
      const outcome = options.outcome ?? null;

      // Wrap in wildcards and escape LIKE metacharacters, so a user-supplied
      // search behaves as a plain substring match.
      const search = options.search ? `%${escapeLike(options.search)}%` : null;

      const filter: AuditEventFilter = {
        $action: action,
        $category: category,
        $categoryLike: category === null ? null : escapeLike(category),
        $limit: options.limit ?? 100,
        $offset: options.offset ?? 0,
        $orgId: orgId,
        $outcome: outcome,
        $search: search,
      };

      const rows = listAuditEventsStmt.all(filter);
      const count = countAuditEventsStmt.get(filter)?.count ?? 0;

      return { events: rows.map(toAuditEventRecord), total: count };
    },

    async listAuditEventCategories(orgId) {
      // SAFETY: The statement selects `DISTINCT action` from `audit_events`.
      const rows = listAuditEventCategoriesStmt.all(
        orgId ?? null,
        orgId ?? null
      ) as Array<{
        action: string;
      }>;

      return [
        ...new Set(rows.map((row) => row.action.split(".")[0] ?? row.action)),
      ].sort();
    },

    async verifyAuditChain() {
      let checked = 0;
      let expectedSeq = 1;
      let prevHash = "";
      let pruneRecorded = false;
      let prunedBefore: { id: string; seq: number | null } | null = null;

      let broken: {
        brokenId: string | null;
        brokenSeq: number | null;
        reason: string;
      } | null = null;

      // Keyset pages with a macrotask yield between them, so a long chain
      // does not hold the event loop (and every chat stream) for the whole
      // table. No statement stays open across the yield.
      // ponytail: a prune that lands mid-verify can drop rows ahead of the
      // cursor and report a seq gap; run verify again if that happens.
      let cursor = 0;
      let page: AuditEventRow[] = [];

      do {
        if (cursor > 0) {
          await new Promise((resolve) => setImmediate(resolve));
        }

        page = verifyAuditChainStmt.all(cursor, AUDIT_VERIFY_PAGE_ROWS);

        for (const row of page) {
          if (broken) {
            break;
          }

          cursor = row.seq ?? cursor;

          // Retention removes the oldest rows, so the chain may start past seq
          // 1. It then links from the first kept row's prev_hash.
          if (checked === 0 && row.seq !== null && row.seq > 1) {
            expectedSeq = row.seq;
            prevHash = row.prev_hash ?? "";
            prunedBefore = { id: row.id, seq: row.seq };
          }

          pruneRecorded ||= row.action === "audit.prune";

          const hash = computeAuditEventHash({
            action: row.action,
            actorMode: row.actor_mode,
            actorUserId: row.actor_user_id,
            clientIp: row.client_ip,
            createdAt: row.created_at,
            forwardedFor: row.forwarded_for,
            id: row.id,
            metadata: row.metadata,
            method: row.method,
            orgId: row.org_id,
            outcome: row.outcome,
            prevHash,
            requestId: row.request_id,
            resourceId: row.resource_id,
            resourceType: row.resource_type,
            route: row.route,
            seq: row.seq ?? 0,
            sessionId: row.session_id,
            status: row.status,
            userAgent: row.user_agent,
          });

          if (row.seq !== expectedSeq) {
            broken = {
              brokenId: row.id,
              brokenSeq: row.seq,
              reason: `expected seq ${expectedSeq}`,
            };
          } else if (row.prev_hash !== prevHash) {
            broken = {
              brokenId: row.id,
              brokenSeq: row.seq,
              reason: "prev_hash does not link to the previous row",
            };
          } else if (hash === row.hash) {
            prevHash = row.hash ?? "";
            expectedSeq += 1;
            checked += 1;
          } else {
            broken = {
              brokenId: row.id,
              brokenSeq: row.seq,
              reason: "stored hash does not match recomputed hash",
            };
          }
        }
      } while (!broken && page.length === AUDIT_VERIFY_PAGE_ROWS);

      // SAFETY: The statement selects `COUNT(*) AS count` from `audit_events`.
      const { count: legacy } = auditLegacyRowCountStmt.get() as {
        count: number;
      };

      // A pruned start is only valid when the prune itself is on the chain.
      if (!broken && prunedBefore && !pruneRecorded) {
        broken = {
          brokenId: prunedBefore.id,
          brokenSeq: prunedBefore.seq,
          reason: "chain starts after seq 1 with no recorded prune",
        };
      }

      if (broken) {
        return { ...broken, checked, legacy, ok: false };
      }

      return {
        brokenId: null,
        brokenSeq: null,
        checked,
        legacy,
        ok: true,
        reason: null,
      };
    },

    async *exportAuditEvents(options = {}) {
      const orgId = options.orgId ?? null;
      const batchSize = options.batchSize ?? 500;

      let cursor = 0;

      while (true) {
        const rows = exportAuditEventsStmt.all(orgId, orgId, cursor, batchSize);

        if (rows.length === 0) {
          return;
        }

        cursor = rows[rows.length - 1].row_id;
        yield rows.map(toAuditEventRecord);

        if (rows.length < batchSize) {
          return;
        }
      }
    },

    async listAutomationRunSteps(runId) {
      return listAutomationRunStepsStmt.all(runId).map((row) => ({
        args: row.args,
        completedAt: row.completed_at,
        position: row.position,
        result: row.result,
        runId: row.run_id,
        startedAt: row.started_at,
        status: row.status,
        toolCallId: row.tool_call_id,
        toolGroupId: row.tool_group_id,
        toolName: row.tool_name,
      }));
    },

    async listAutomationRuns(automationId, limit = 20) {
      return listAutomationRunsStmt
        .all(automationId, limit)
        .map((row) => toAutomationRunRecord(row));
    },

    async listAutomations() {
      return listAutomationsStmt.all().map((row) => toAutomationRecord(row));
    },

    async listAutomationsForOrg(orgId) {
      return listAutomationsForOrgStmt
        .all(orgId)
        .map((row) => toAutomationRecord(row));
    },
    async listAutomationWebhookSecrets() {
      return listAutomationWebhookSecretsStmt.all();
    },

    async listBrowserSessionsForUser(userId, now) {
      const rows = listBrowserSessionsForUserStmt.all(userId, now);

      return rows.map(toBrowserSessionRecord);
    },

    async isCodingWorkspaceInUse(root) {
      return codingWorkspaceInUseStmt.get(root) !== null;
    },

    async listChildSessions(parentSessionId) {
      return listChildSessionsStmt
        .all(parentSessionId)
        .map((row) => toSessionRecord(row));
    },

    async listComposioToolkitsForOrg(orgId) {
      return listComposioToolkitsForOrgStmt
        .all(orgId)
        .map((row) => toComposioToolkitRecord(row));
    },

    async listComposioUserConnectionsForUser(orgId, userId) {
      return listComposioUserConnectionsForUserStmt
        .all(orgId, userId)
        .map((row) => toComposioUserConnectionRecord(row));
    },

    async listComputersForUser(orgId, userId) {
      return listComputersForUserStmt
        .all(orgId, userId)
        .map((row) => toComputerRecord(row));
    },

    async listEphemeralAttachments() {
      return listEphemeralAttachmentsStmt
        .all()
        .map((row) => toAttachmentRecord(row));
    },

    async listFilePins(orgId, userId, profileId) {
      return db
        .query<{ path: string }, SQLQueryBindings[]>(
          "SELECT path FROM file_pins WHERE org_id = ? AND user_id = ? AND profile_id = ? ORDER BY path"
        )
        .all(orgId, userId, profileId)
        .map((row) => row.path);
    },

    async listLatestRegressionCaseRuns(orgId, caseIds) {
      return listLatestRegressionCaseRunsStmt
        .all(orgId, JSON.stringify(caseIds))
        .map((row) => toRegressionCaseRunRecord(row));
    },

    async listLlmTurnUsage(orgId) {
      return listLlmTurnUsageStmt.all(orgId).map((row) => ({
        bucket: row.bucket,
        estimatedTurns: row.estimated_turns,
        inputTokens: row.input_tokens,
        orgId: row.org_id,
        outputTokens: row.output_tokens,
        turns: row.turns,
      }));
    },

    async listLlmUsageDailyStats(orgId, sinceDay) {
      return listLlmUsageDailyStatsStmt
        .all(orgId, sinceDay)
        .map((row) => toLlmUsageDailyStatsRecord(row));
    },

    async listLlmUsageStatsByActor(orgId) {
      return listLlmUsageStatsByActorStmt
        .all(orgId)
        .map((row) => toLlmUsageActorStatsRecord(row));
    },

    async listLlmUsageStatsByModel(orgId) {
      return listLlmUsageStatsByModelStmt
        .all(orgId)
        .map((row) => toLlmUsageModelStatsRecord(row));
    },

    async listManagedSecrets() {
      // SAFETY: managed_secrets columns and its source constraint match this row type.
      const rows = listManagedSecretsStmt.all() as Array<{
        scope: string;
        name: string;
        source: StoredManagedSecret["source"];
        encrypted_value: string | null;
        version: number;
      }>;

      return rows.map((row) => ({
        encryptedValue: row.encrypted_value,
        name: row.name,
        scope: row.scope,
        source: row.source,
        version: row.version,
      }));
    },

    async listMcpServerProfileCounts() {
      const counts: Record<string, number> = {};

      for (const row of listMcpServerProfileCountsStmt.all()) {
        counts[row.server_id] = row.count;
      }

      return counts;
    },

    async listMcpServers() {
      return Promise.all(
        listMcpServersStmt.all().map((row) => toMcpServerRecord(row))
      );
    },

    async listMcpServersForProfile(profileId) {
      return Promise.all(
        listMcpServersForProfileStmt
          .all(profileId)
          .map((row) => toMcpServerRecord(row))
      );
    },

    async listMessagesForSession(sessionId) {
      return listMessagesForSessionStmt
        .all(sessionId)
        .map((row) => toSessionMessageRecord(row));
    },

    async listNotificationDestinationsForOrg(orgId) {
      return listNotificationDestinationsForOrgStmt
        .all(orgId)
        .map((row) => toNotificationDestinationRecord(row));
    },

    async listOrganizations() {
      return listOrganizationsStmt
        .all()
        .map((row) => toOrganizationRecord(row));
    },

    async listOrgJoinRequests(orgId) {
      return listOrgJoinRequestsStmt
        .all(orgId)
        .map((row) => ({ ...toOrgJoinRequestRecord(row), email: row.email }));
    },

    async listOrgRoles(orgId) {
      return listOrgRolesStmt.all(orgId).map(toOrgRoleRecord);
    },

    async listOrgMembers(orgId) {
      return listOrgMembersStmt.all(orgId).map((row) => {
        const member = row;

        return {
          createdAt: member.created_at,
          orgId: member.org_id,
          // SAFETY: The adapter writes this row value through its typed contract.
          role: member.role as StoredOrgMemberRecord["role"],
          ...toCustomRoleFields(member),
          allTeams: Boolean(member.all_teams),
          fromParent: Boolean(member.from_parent),
          userContext: member.user_context ?? null,
          userId: member.user_id,
        };
      });
    },

    async listOrgMemoryProposals(orgId, status) {
      // SAFETY: The adapter writes this row value through its typed contract.
      const rows = (
        status
          ? listOrgMemoryProposalsStmt.all(orgId, status)
          : listAllOrgMemoryProposalsStmt.all(orgId)
      ) as OrgMemoryProposalRow[];

      return rows.map(toOrgMemoryProposalRecord);
    },

    async listOrgPlugins(orgId) {
      const rows =
        orgId === undefined
          ? listOrgPluginsStmt.all()
          : listOrgPluginsForOrgStmt.all(orgId);

      // SAFETY: The adapter writes this row value through its typed contract.
      return rows.map((row) => toOrgPluginRecord(row as OrgPluginRow));
    },

    async listOrgSharedResources(orgId) {
      return listOrgSharedResourcesStmt.all(orgId);
    },
    async listPasskeys(userId) {
      return listPasskeysStmt.all(userId).map((row) => toPasskeyRecord(row));
    },

    async listPendingOrgInvites(orgId, now) {
      return listPendingOrgInvitesStmt.all(orgId, now).map(toOrgInviteRecord);
    },

    async listPlatformAdminUsers() {
      const rows = listPlatformAdminUsersStmt.all();

      return rows.map(toUserRecord);
    },

    async listPluginReleases(pluginId) {
      const rows = pluginId
        ? listPluginReleasesStmt.all(pluginId)
        : listAllPluginReleasesStmt.all();

      // SAFETY: The adapter writes this row value through its typed contract.
      return rows.map((row) => toPluginReleaseRecord(row as PluginReleaseRow));
    },

    async listProfileChangeEvents(orgId, profileId, options = {}) {
      const limit = options.limit ?? 100;
      const offset = options.offset ?? 0;

      const rows = listProfileChangeEventsStmt.all(
        orgId,
        profileId,
        limit,
        offset
      );

      return rows.map(toProfileChangeEventRecord);
    },

    async listProfileChatUsageForUser(orgId, userId) {
      return listProfileChatUsageForUserStmt.all(userId, orgId).map((row) => ({
        chats: row.chats,
        lastUsedAt: row.last_used_at,
        profileId: row.profile_id,
      }));
    },

    async listProfileComposioToolkits(profileId) {
      return listProfileComposioToolkitsStmt
        .all(profileId)
        .map((row) => toProfileComposioToolkitRecord(row));
    },

    async listProfiles() {
      return listProfilesStmt.all().map((row) => toProfileRecord(row));
    },

    async listProfilesForMcpServer(serverId) {
      return listProfilesForMcpServerStmt
        .all(serverId)
        .map((row) => toProfileRecord(row));
    },

    async listProfilesForOrg(orgId) {
      return listProfilesForOrgStmt
        .all(orgId)
        .map((row) => toProfileRecord(row));
    },

    async listRegressionCasesForProfile(orgId, profileId, options = {}) {
      return listRegressionCasesForProfileStmt
        .all(orgId, profileId, options.limit ?? 50, options.offset ?? 0)
        .map((row) => toRegressionCaseRecord(row));
    },

    async listSessionSteps(orgId, sessionId, afterId = 0) {
      return listSessionStepsStmt.all(orgId, sessionId, afterId);
    },

    async listSessionSummaries(profileIds, channels, options = {}) {
      const {
        after,
        codingProjectRoot,
        limit,
        query,
        sessionId,
        sharedChannels,
        userId,
      } = options;

      return listSessionSummariesStmt
        .all(
          JSON.stringify(profileIds),
          JSON.stringify(channels),
          after ? Number(after.pinned) : null,
          after?.updatedAt ?? null,
          after?.createdAt ?? null,
          after?.id ?? null,
          // SQLite reads a negative LIMIT as no limit.
          limit ?? -1,
          sessionId ?? null,
          query ? likeContains(query) : null,
          userId ?? null,
          JSON.stringify(sharedChannels ?? []),
          userId ?? null,
          codingProjectRoot ?? null
        )
        .map((row) => toSessionSummaryRecord(row));
    },

    async listSessions() {
      return listSessionsStmt.all().map((row) => toSessionRecord(row));
    },

    async listSessionsForUser(userId) {
      return listSessionsForUserStmt
        .all(userId)
        .map((row) => toSessionRecord(row));
    },

    async listSkillProposals(orgId, options = {}) {
      const { status, profileId, sessionId } = options;
      let rows: SkillProposalRow[];

      if (status && profileId) {
        rows = listSkillProposalsByStatusAndProfileStmt.all(
          orgId,
          status,
          profileId
        );
      } else if (status) {
        rows = listSkillProposalsByStatusStmt.all(orgId, status);
      } else if (profileId) {
        rows = listAllSkillProposalsForProfileStmt.all(orgId, profileId);
      } else {
        rows = listAllSkillProposalsStmt.all(orgId);
      }

      const records = rows.map(toSkillProposalRecord);

      if (!sessionId) {
        return records;
      }

      return records.filter((proposal) => proposal.sessionId === sessionId);
    },

    async listSkillSuggestions(orgId, options = {}) {
      const { sessionId, status, profileId } = options;
      const sessionFilter = sessionId ?? null;
      const statusFilter = status ?? null;
      const profileFilter = profileId ?? null;

      const rows = listSkillSuggestionsStmt.all(
        orgId,
        sessionFilter,
        sessionFilter,
        statusFilter,
        statusFilter,
        profileFilter,
        profileFilter
      );

      return rows.map(toSkillSuggestionRecord);
    },

    async listSkills() {
      return listSkillsStmt.all().map((row) => toSkillRecord(row));
    },

    async listSkillsForProfile(profileId) {
      return listSkillsForProfileStmt
        .all(profileId)
        .map((row) => toSkillRecord(row));
    },

    async listSkillUsageForProfile(profileId) {
      return listSkillUsageForProfileStmt
        .all(profileId)
        .map((row) => toSkillUsageRecord(row));
    },

    async listSkillVersions(skillId, options = {}) {
      const rows = listSkillVersionsStmt.all(skillId, options.limit ?? 50);

      return rows.map(toSkillVersionRecord);
    },

    async listTools() {
      return listToolsStmt.all().map((row) => toToolRecord(row));
    },

    async listToolsForProfile(profileId) {
      return listToolsForProfileStmt
        .all(profileId)
        .map((row) => toToolRecord(row));
    },

    async listUserOrganizations(userId) {
      return listUserOrganizationsStmt.all(userId).map((row) => {
        // SAFETY: The adapter writes this row value through its typed contract.
        const record = row as OrganizationRow &
          CustomRoleColumns & {
            from_parent: number;
            joined_at: string;
            role: string;
          };

        return {
          fromParent: Boolean(record.from_parent),
          joinedAt: record.joined_at,
          ...toCustomRoleFields(record),
          organization: toOrganizationRecord(record),
          // SAFETY: The adapter writes this row value through its typed contract.
          role: record.role as StoredUserOrganizationRecord["role"],
        };
      });
    },

    async listWorkflowRunSteps(runId) {
      return listWorkflowRunStepsStmt
        .all(runId)
        .map((row) => toWorkflowRunStepRecord(row));
    },

    async listWorkflowRuns(workflowId, limit = 20) {
      return listWorkflowRunsStmt
        .all(workflowId, limit)
        .map((row) => toWorkflowRunRecord(row));
    },

    async listWorkflowsForOrg(orgId) {
      return listWorkflowsForOrgStmt
        .all(orgId)
        .map((row) => toWorkflowRecord(row));
    },

    async markOrgInviteAccepted(id, acceptedAt) {
      markOrgInviteAcceptedStmt.run(acceptedAt, id);
    },

    async markSkillSuggestionApplied(orgId, id, appliedAt) {
      const result = markSkillSuggestionAppliedStmt.run(appliedAt, orgId, id);

      return result.changes > 0;
    },

    async moveProfile(
      profileId,
      sourceOrgId,
      targetOrgId,
      workspaceFrom,
      workspaceTo
    ) {
      moveProfileTransaction.immediate(
        profileId,
        sourceOrgId,
        targetOrgId,
        workspaceFrom,
        workspaceTo
      );
    },

    async pruneAuditEvents(actor: PruneAuditEventsInput = {}) {
      return db.transaction(() => {
        const retentionDays = readAuditRetentionDays();

        if (retentionDays <= 0) {
          return { deleted: 0, hasMore: false, retentionDays };
        }

        let deleted = 0;

        for (let chunk = 0; chunk < AUDIT_MANUAL_PRUNE_MAX_CHUNKS; chunk += 1) {
          const changes = pruneAuditEventsStmt.run({
            $days: retentionDays,
          }).changes;

          deleted += changes;

          if (changes < AUDIT_PRUNE_CHUNK_ROWS) {
            break;
          }
        }

        const remaining =
          countPrunableAuditEventsStmt.get({ $days: retentionDays })?.count ??
          0;

        if (deleted > 0) {
          appendAuditEvent({
            action: "audit.prune",
            actorMode: actor.actorMode ?? "system",
            actorUserId: actor.actorUserId ?? null,
            clientIp: actor.clientIp ?? null,
            createdAt: new Date().toISOString(),
            forwardedFor: actor.forwardedFor ?? null,
            id: `audit_${crypto.randomUUID()}`,
            metadata: { deleted, retentionDays },
            method: actor.method ?? null,
            orgId: null,
            outcome: "success",
            requestId: actor.requestId ?? null,
            resourceType: "audit_event",
            route: actor.route ?? null,
            sessionId: actor.sessionId ?? null,
            status: 200,
            userAgent: actor.userAgent ?? null,
          });
        }

        return { deleted, hasMore: remaining > 0, retentionDays };
      })();
    },

    async publishOrgPluginRelease(input) {
      return publishOrgPluginReleaseTx(input);
    },

    async publishOrgSharedResource(record) {
      return publishOrgSharedResourceTransaction(record);
    },
    async putAutomationWebhookSecret(secret) {
      putAutomationWebhookSecretStmt.run(
        secret.automationId,
        secret.encryptedValue,
        secret.createdByUserId,
        secret.createdAt
      );
    },
    async putManagedSecret(secret) {
      putManagedSecretStmt.run(
        secret.scope,
        secret.name,
        secret.source,
        secret.encryptedValue
      );
    },

    async rejectOrgJoinRequest(orgId, userId) {
      return rejectOrgJoinRequestTransaction.immediate(orgId, userId);
    },

    async releaseAutomationWebhookDelivery(automationId, deliveryId) {
      releaseAutomationWebhookDeliveryStmt.run(automationId, deliveryId);
    },

    async releaseMonthlyLlmQuota(orgId, reservationId) {
      releaseMonthlyLlmQuotaStmt.run(reservationId, orgId);
    },

    async renameFilePins(orgId, profileId, oldPath, newPath) {
      if (oldPath === newPath) {
        return;
      }

      db.transaction(() => {
        db.query(`INSERT OR IGNORE INTO file_pins (org_id, user_id, profile_id, path)
          SELECT org_id, user_id, profile_id, ? || substr(path, length(?) + 1)
          FROM file_pins WHERE org_id = ? AND profile_id = ?
          AND (path = ? OR substr(path, 1, length(?) + 1) = ? || '/')`).run(
          newPath,
          oldPath,
          orgId,
          profileId,
          oldPath,
          oldPath,
          oldPath
        );
        db.query(`DELETE FROM file_pins WHERE org_id = ? AND profile_id = ?
          AND (path = ? OR substr(path, 1, length(?) + 1) = ? || '/')`).run(
          orgId,
          profileId,
          oldPath,
          oldPath,
          oldPath
        );
      })();
    },
    async renameSessionTitle(sessionId, title) {
      const result = renameSessionTitleStmt.run(title, sessionId);

      return result.changes > 0;
    },
    async replaceManagedSecrets(secrets, webhookSecrets) {
      replaceManagedSecretsTransaction(secrets, webhookSecrets);
    },

    async replaceMessagesForSession(sessionId, messages) {
      replaceMessagesForSessionTransaction(sessionId, messages);
    },

    async replaceProfileComposioToolkits(profileId, assignments) {
      replaceProfileComposioToolkitsTransaction(profileId, assignments);
    },

    async revokeArtifactShare(id, revokedAt) {
      const result = revokeArtifactShareStmt.run(revokedAt, id);

      return result.changes > 0;
    },

    async revokeBrowserSessionBySessionTokenHash(sessionTokenHash, revokedAt) {
      const result = revokeBrowserSessionByTokenHashStmt.run(
        revokedAt,
        sessionTokenHash
      );

      return result.changes > 0;
    },

    async revokeBrowserSessionForUser(id, userId, revokedAt) {
      const result = revokeBrowserSessionForUserStmt.run(revokedAt, id, userId);

      return result.changes > 0;
    },

    async revokeBrowserSessionsForUser(userId, revokedAt) {
      return db.transaction(() => {
        revokeComputersForUserStmt.run(revokedAt, userId);

        return revokeBrowserSessionsForUserStmt.run(revokedAt, userId).changes;
      })();
    },

    async revokeBrowserSessionsForUserExcept(userId, sessionId, revokedAt) {
      return db.transaction(() => {
        revokeComputersForUserStmt.run(revokedAt, userId);

        return revokeBrowserSessionsForUserExceptStmt.run(
          revokedAt,
          userId,
          sessionId,
          sessionId
        ).changes;
      })();
    },

    async revokeComputer({ id, orgId, revokedAt, userId }) {
      return revokeComputerStmt.run(revokedAt, id, orgId, userId).changes > 0;
    },

    async revokeOrgInvite(orgId, id, revokedAt) {
      return revokeOrgInviteStmt.run(revokedAt, id, orgId).changes > 0;
    },
    async setComputerLastSeen(id, lastSeenAt) {
      setComputerLastSeenStmt.run(lastSeenAt, id);
    },

    async setFilePinned(orgId, userId, profileId, path, pinned) {
      if (pinned) {
        db.query(
          "INSERT OR IGNORE INTO file_pins (org_id, user_id, profile_id, path) VALUES (?, ?, ?, ?)"
        ).run(orgId, userId, profileId, path);
      } else {
        db.query(
          "DELETE FROM file_pins WHERE org_id = ? AND user_id = ? AND profile_id = ? AND path = ?"
        ).run(orgId, userId, profileId, path);
      }
    },
    async setPendingMfaSecret(id, pendingTotpSecretEnc, updatedAt) {
      setPendingMfaSecretStmt.run(pendingTotpSecretEnc, updatedAt, id);
    },
    async setRegressionCaseRunVerdict(orgId, caseId, runId, mark) {
      const row = setRegressionCaseRunVerdictStmt.get(
        mark.verdict,
        mark.userId,
        mark.at,
        orgId,
        caseId,
        runId
      );

      return row ? toRegressionCaseRunRecord(row) : null;
    },

    async setSessionOrder(userId, sessionIds) {
      db.transaction(() => {
        for (const [index, sessionId] of sessionIds.entries()) {
          setSessionOrderStmt.run(sessionId, userId, index);
        }
      })();
    },

    async setUserContext(orgId, userId, content, _updatedAt) {
      setUserContextStmt.run(content, orgId, userId);
    },

    async tryMarkOrganizationArchived(orgId, archivedAt) {
      const now = new Date().toISOString();

      const result = tryMarkOrganizationArchivedStmt.run(
        archivedAt,
        now,
        orgId
      );

      return result.changes > 0;
    },

    async tryReserveMonthlyLlmQuota(input) {
      const result = tryReserveMonthlyLlmQuotaStmt.run(
        input.orgId,
        input.reservationId,
        input.reservedTokens,
        input.createdAt,
        input.existingTurns,
        input.existingTokens
      );

      return result.changes === 1;
    },

    async unassignMcpServerFromProfile(profileId, serverId) {
      const result = unassignMcpServerStmt.run(profileId, serverId);

      return result.changes > 0;
    },

    async unassignSkillFromProfile(profileId, skillId) {
      const result = unassignSkillStmt.run(profileId, skillId);

      return result.changes > 0;
    },

    async unassignToolFromProfile(profileId, toolId) {
      const result = unassignToolStmt.run(profileId, toolId);

      return result.changes > 0;
    },

    async updateArtifactShareSnapshot(id, snapshot) {
      updateArtifactShareSnapshotStmt.run(
        snapshot.filename,
        snapshot.mimeType,
        snapshot.sizeBytes,
        snapshot.storagePath,
        id
      );
    },

    async updateAutomation(record) {
      const result = updateAutomationStmt.run(
        record.name,
        record.version,
        JSON.stringify(record.definition),
        record.profileId,
        record.orgId ?? null,
        record.enabled ? 1 : 0,
        record.updatedAt,
        record.id
      );

      return result.changes > 0;
    },

    async updateAutomationRun(record) {
      updateAutomationRunStmt.run(
        record.status,
        record.completedAt,
        record.output,
        record.error,
        record.deliveryStatus ?? null,
        record.deliveryError ?? null,
        record.deliveryAttempts ?? 0,
        record.progress ? JSON.stringify(record.progress) : null,
        record.status,
        record.id
      );
    },

    async updateBrowserSessionActiveOrgId(id, activeOrgId) {
      updateBrowserSessionActiveOrgIdStmt.run(activeOrgId, id);
    },

    async updateBrowserSessionLastUsedAt(id, lastUsedAt, userAgent) {
      updateBrowserSessionLastUsedAtStmt.run(
        lastUsedAt,
        capSessionUserAgent(userAgent),
        id
      );
    },

    async updateOrgRole(record) {
      return (
        updateOrgRoleStmt.run(
          record.name,
          JSON.stringify(record.permissions),
          record.updatedAt,
          record.orgId,
          record.id
        ).changes > 0
      );
    },

    async updateOrgMemberRole(orgId, userId, role, customRoleId, allTeams) {
      return db.transaction(() => {
        const updated =
          updateOrgMemberRoleStmt.run(
            role,
            assignableCustomRoleId({ customRoleId, orgId, role }),
            role,
            allTeams === undefined ? null : Number(allTeams),
            orgId,
            userId,
            role,
            orgId
          ).changes > 0;

        if (updated) {
          syncAllTeamsMember(orgId, userId);
        }

        return updated;
      })();
    },

    async updateOrgMemoryProposalStatus(orgId, id, update) {
      const result = updateOrgMemoryProposalStatusStmt.run(
        update.status,
        update.reviewerUserId,
        update.reviewedAt,
        update.pinned ? 1 : 0,
        orgId,
        id
      );

      return result.changes > 0;
    },
    async updatePasskeyCounter(userId, credentialId, counter) {
      updatePasskeyCounterStmt.run(counter, userId, credentialId);
    },

    async updateSessionClosedAt(sessionId, closedAt) {
      return updateSessionClosedAtStmt.run(closedAt, sessionId).changes > 0;
    },

    async updateSessionModel(sessionId, model) {
      const result = updateSessionModelStmt.run(model, sessionId);

      return result.changes > 0;
    },
    async updateSessionParent(sessionId, parentSessionId) {
      return (
        updateSessionParentStmt.run(parentSessionId, sessionId).changes > 0
      );
    },
    async updateSessionPinned(sessionId, pinned) {
      const result = updateSessionPinnedStmt.run(pinned ? 1 : 0, sessionId);

      return result.changes > 0;
    },

    async updateSessionPlan(sessionId, plan) {
      return updateSessionPlanStmt.run(plan, sessionId).changes > 0;
    },

    async updateSessionQuestionnaire(sessionId, questionnaire) {
      updateSessionQuestionnaireStmt.run(
        questionnaire ? JSON.stringify(questionnaire) : null,
        sessionId
      );
    },
    async updateSessionPermissionMode(sessionId, mode) {
      const result = updateSessionPermissionModeStmt.run(mode, sessionId);

      return result.changes > 0;
    },
    async updateSessionThinkingEffort(sessionId, effort) {
      const result = updateSessionThinkingEffortStmt.run(effort, sessionId);

      return result.changes > 0;
    },

    async updateSessionTitle(sessionId, title, currentTitle = null) {
      const result = updateSessionTitleStmt.run(title, sessionId, currentTitle);

      return result.changes > 0;
    },

    async updateSessionTodos(sessionId, todos) {
      updateSessionTodosStmt.run(JSON.stringify(todos), sessionId);
    },

    async updateSessionTurnChanges(sessionId, changes, files) {
      saveSessionTurn(sessionId, changes, files);
    },

    async getSessionTurnFiles(sessionId) {
      const row = getSessionTurnFilesStmt.get(sessionId);

      // SAFETY: only saveSessionTurn writes this column.
      return row ? (JSON.parse(row.files) as CodeSessionTurnFile[]) : null;
    },

    async updateSkillProposalStatus(orgId, id, update) {
      const result = updateSkillProposalStatusStmt.run(
        update.status,
        update.reviewerUserId,
        update.reviewedAt,
        orgId,
        id
      );

      return result.changes > 0;
    },
    async updateUserMfa(id, mfa, updatedAt) {
      updateUserMfaStmt.run(
        mfa.enabled ? 1 : 0,
        mfa.totpSecretEnc,
        mfa.pendingTotpSecretEnc,
        mfa.mfaTotpLastStep,
        updatedAt,
        id
      );
    },

    async updateUserPassword(id, passwordHash, updatedAt) {
      updateUserPasswordStmt.run(passwordHash, updatedAt, id);
    },

    async updateUserProfile(id, profile, updatedAt) {
      updateUserProfileStmt.run(
        profile.name,
        profile.phone,
        profile.email ?? null,
        updatedAt,
        id
      );
    },
    async upsertArtifactRecord(record) {
      upsertArtifactRecordStmt.run(
        record.orgId,
        record.profileId,
        record.filename,
        record.sessionId,
        record.userId,
        record.channel,
        record.createdAt
      );
    },

    async upsertAutomation(record) {
      const existing = await this.getAutomation(record.id);

      upsertAutomationStmt.run(
        record.id,
        record.name,
        record.version,
        JSON.stringify(record.definition),
        record.profileId,
        record.orgId ?? null,
        record.enabled ? 1 : 0,
        existing?.createdAt ?? record.createdAt,
        record.updatedAt
      );
    },

    async upsertAutomationRunReadThrough(
      userId,
      orgId,
      automationId,
      readThroughAt
    ) {
      upsertAutomationRunReadThroughStmt.run(
        userId,
        orgId,
        automationId,
        readThroughAt
      );
    },

    async upsertComposioToolkit(record) {
      upsertComposioToolkitStmt.run(
        record.id,
        record.orgId,
        record.toolkitSlug,
        record.displayName,
        record.status,
        null,
        null,
        null,
        JSON.stringify(record.cachedTools),
        record.lastError,
        record.createdAt,
        record.updatedAt
      );
    },

    async upsertComposioUserConnection(record) {
      upsertComposioUserConnectionStmt.run(
        record.id,
        record.orgId,
        record.userId,
        record.toolkitId,
        record.status,
        record.connectedAccountId,
        record.sessionIdEnc,
        record.oauthStateHash,
        record.lastError,
        record.createdAt,
        record.updatedAt
      );
    },

    async upsertMcpServer(record) {
      upsertMcpServerStmt.run(
        record.id,
        record.name,
        record.transport,
        await encryptMcpConfig(record.id, record.config),
        record.enabled ? 1 : 0,
        record.status,
        record.lastError,
        JSON.stringify(record.cachedTools ?? []),
        record.createdAt,
        record.updatedAt
      );
    },

    async upsertNotificationDestination(record) {
      upsertNotificationDestinationStmt.run(
        record.id,
        record.name,
        record.channel,
        JSON.stringify(record.config),
        record.secretHash,
        record.orgId,
        record.createdAt,
        record.updatedAt
      );
    },

    async upsertOrganization(record) {
      runUpsertOrganizationStmt(record);
    },

    async upsertOrgMember(record) {
      upsertOrgMemberTransaction(record);
    },

    async upsertPluginRelease(record) {
      return upsertPluginReleaseTx(record);
    },

    async upsertProfile(record) {
      if (record.isDefault && record.orgId) {
        upsertDefaultProfileTransaction.immediate(record);

        return;
      }

      runUpsertProfileStmt(record);
    },
    async upsertSession(record) {
      requireWritableSession(record.id);

      // org_id comes from the session's current profile on every upsert;
      // callers do not pass one, so it cannot drift from that profile.
      const orgId = getProfileStmt.get(record.profileId)?.org_id ?? null;

      upsertSessionStmt.run(
        record.id,
        record.profileId,
        record.channel,
        record.createdAt,
        record.createdAt,
        record.userId ?? null,
        record.model,
        orgId,
        record.pinned ? 1 : 0,
        record.parentSessionId ?? null,
        record.branchMessageIndex ?? null,
        record.thinkingEffort ?? null,
        record.codingWorkspaceRoot ?? null,
        record.codingProjectRoot ?? null,
        record.codingAgent ? JSON.stringify(record.codingAgent) : null,
        record.permissionMode ?? null,
        record.title ?? null
      );
    },
    async upsertSkill(record) {
      upsertSkillStmt.run(
        record.id,
        record.name,
        record.description,
        record.sourcePath,
        record.hasTool ? 1 : 0,
        record.disableModelInvocation ? 1 : 0,
        record.enabled ? 1 : 0,
        record.createdBy,
        record.orgId ?? null,
        record.pluginId ?? null,
        record.pluginKey ?? null,
        record.createdAt,
        record.updatedAt
      );
    },

    async upsertTool(record) {
      upsertToolStmt.run(
        record.id,
        record.name,
        record.description,
        record.handlerType,
        JSON.stringify(record.handlerConfig ?? {}),
        record.orgId ?? null,
        record.pluginId ?? null,
        record.pluginKey ?? null,
        record.createdAt,
        record.updatedAt
      );
    },

    async upsertWorkflow(record) {
      const existing = await this.getWorkflow(record.id);

      upsertWorkflowStmt.run(
        record.id,
        record.name,
        record.version,
        JSON.stringify(record.definition),
        record.profileId,
        record.orgId ?? null,
        record.enabled ? 1 : 0,
        existing?.createdAt ?? record.createdAt,
        record.updatedAt
      );
    },

    async upsertWorkspaceSettings(record) {
      upsertWorkspaceSettingsStmt.run(
        WORKSPACE_SETTINGS_ID,
        record.visionModel,
        record.transcriptionModel,
        record.imageModel,
        record.videoModel ?? null,
        record.automationWorkerPollIntervalMs ?? 5 * 60 * 1000,
        record.auditRetentionDays ?? AUDIT_EVENT_RETENTION_DAYS,
        record.updatedAt
      );
    },
  };
}

function toAutomationRecord(row: AutomationRow): StoredAutomationRecord {
  return {
    createdAt: row.created_at,
    definition: parseJson(row.definition),
    enabled: row.enabled !== 0,
    id: row.id,
    name: row.name,
    orgId: row.org_id ?? null,
    profileId: row.profile_id,
    updatedAt: row.updated_at,
    version: row.version,
  };
}

function toAutomationRunRecord(
  row: AutomationRunRow
): StoredAutomationRunRecord {
  return {
    automationId: row.automation_id,
    completedAt: row.completed_at,
    deliveryAttempts: row.delivery_attempts ?? 0,
    deliveryError: row.delivery_error,
    deliveryStatus: row.delivery_status,
    error: row.error,
    id: row.id,
    output: row.output,
    // SAFETY: The adapter writes this row value through its typed contract.
    progress: row.progress
      ? (parseJson(row.progress) as StoredAutomationRunRecord["progress"])
      : undefined,
    source: row.source === "webhook" ? "webhook" : null,
    startedAt: row.started_at,
    // SAFETY: The adapter writes this row value through its typed contract.
    status: row.status as StoredAutomationRunRecord["status"],
  };
}

function toWorkflowRecord(row: WorkflowRow): StoredWorkflowRecord {
  return {
    createdAt: row.created_at,
    definition: parseJson(row.definition),
    enabled: row.enabled !== 0,
    id: row.id,
    name: row.name,
    orgId: row.org_id ?? null,
    profileId: row.profile_id,
    updatedAt: row.updated_at,
    version: row.version,
  };
}

function toWorkflowRunRecord(row: WorkflowRunRow): StoredWorkflowRunRecord {
  return {
    completedAt: row.completed_at,
    error: row.error,
    id: row.id,
    input: row.input,
    output: row.output,
    startedAt: row.started_at,
    // SAFETY: The adapter writes this row value through its typed contract.
    status: row.status as StoredWorkflowRunRecord["status"],
    workflowId: row.workflow_id,
  };
}

function toWorkflowRunStepRecord(
  row: WorkflowRunStepRow
): StoredWorkflowRunStepRecord {
  return {
    completedAt: row.completed_at,
    error: row.error,
    id: row.id,
    input: row.input,
    kind: row.kind,
    output: row.output,
    position: row.position,
    runId: row.run_id,
    startedAt: row.started_at,
    status: row.status,
    stepId: row.step_id,
  };
}

function toProfileRecord(row: ProfileRow): StoredProfileRecord {
  return {
    acpAgent:
      // SAFETY: The adapter writes this column only through JSON.stringify(AcpAgentConfig).
      row.acp_agent == null
        ? null
        : (JSON.parse(row.acp_agent) as AcpAgentConfig),
    acpSettings:
      // SAFETY: The adapter writes this column only through JSON.stringify(Record<string, string>).
      row.acp_settings == null
        ? null
        : (JSON.parse(row.acp_settings) as Record<string, string>),
    automationsEnabled: row.automations_enabled !== 0,
    createdAt: row.created_at,
    groupsEnabled: row.groups_enabled !== 0,
    id: row.id,
    isDefault: row.is_default !== 0,
    isSuper: row.is_super !== 0,
    model: row.model,
    name: row.name,
    orgId: row.org_id ?? null,
    ownerUserId: row.owner_user_id ?? null,
    platformToolsEnabled: row.platform_tools_enabled !== 0,
    sharedWithTeam: row.shared_with_team !== 0,
    skillsCuratorConsolidateEnabled:
      row.skills_curator_consolidate_enabled == null
        ? null
        : row.skills_curator_consolidate_enabled !== 0,
    skillsPostTurnReview:
      row.skills_post_turn_review == null
        ? null
        : row.skills_post_turn_review !== 0,
    skillsWriteApproval:
      row.skills_write_approval == null
        ? null
        : row.skills_write_approval !== 0,
    systemPrompt: row.system_prompt,
    thinkingEffort:
      // SAFETY: The adapter writes this row value through its typed contract.
      row.thinking_effort as StoredProfileRecord["thinkingEffort"],
    thinkingEnabled:
      row.thinking_enabled == null ? null : row.thinking_enabled !== 0,
    updatedAt: row.updated_at,
  };
}

function toSkillRecord(row: SkillRow): StoredSkillRecord {
  return {
    createdAt: row.created_at,
    createdBy: normalizeSkillCreatedBy(row.created_by),
    description: row.description,
    disableModelInvocation: row.disable_model_invocation !== 0,
    enabled: row.enabled !== 0,
    hasTool: row.has_tool !== 0,
    id: row.id,
    name: row.name,
    orgId: row.org_id ?? null,
    pluginId: row.plugin_id ?? null,
    pluginKey: row.plugin_key ?? null,
    sourcePath: row.source_path,
    updatedAt: row.updated_at,
  };
}

function toSkillUsageRecord(row: SkillUsageRow): StoredSkillUsageRecord {
  return {
    createdAt: row.created_at,
    lastPatchedAt: row.last_patched_at,
    lastUsedAt: row.last_used_at,
    lastViewedAt: row.last_viewed_at,
    orgId: row.org_id,
    patchCount: row.patch_count,
    profileId: row.profile_id,
    skillId: row.skill_id,
    updatedAt: row.updated_at,
    useCount: row.use_count,
    viewCount: row.view_count,
  };
}

function normalizeSkillCreatedBy(
  value: string
): StoredSkillRecord["createdBy"] {
  if (value === "agent" || value === "human") {
    return value;
  }

  return "bundled";
}

/**
 * MCP config holds headers, env and OAuth tokens, so it is stored encrypted.
 * Rows saved before encryption stay readable until the next save.
 */
const ENCRYPTED_MCP_CONFIG_PREFIX = "enc:";

function mcpConfigScope(serverId: string): string {
  return `mcp-server:${serverId}`;
}

async function encryptMcpConfig(
  serverId: string,
  config: StoredMcpServerRecord["config"]
): Promise<string> {
  return `${ENCRYPTED_MCP_CONFIG_PREFIX}${await encryptCredential(
    mcpConfigScope(serverId),
    JSON.stringify(config ?? {})
  )}`;
}

async function decryptMcpConfig(row: McpServerRow): Promise<JsonValue> {
  if (!row.config.startsWith(ENCRYPTED_MCP_CONFIG_PREFIX)) {
    return parseJson(row.config);
  }

  return parseJson(
    await decryptCredential(
      mcpConfigScope(row.id),
      row.config.slice(ENCRYPTED_MCP_CONFIG_PREFIX.length)
    )
  );
}

async function toMcpServerRecord(
  row: McpServerRow
): Promise<StoredMcpServerRecord> {
  return {
    // SAFETY: The adapter writes this row value through its typed contract.
    cachedTools: JSON.parse(
      row.cached_tools
    ) as StoredMcpServerRecord["cachedTools"],
    config: await decryptMcpConfig(row),
    createdAt: row.created_at,
    enabled: row.enabled !== 0,
    id: row.id,
    lastError: row.last_error,
    name: row.name,
    // SAFETY: The adapter writes this row value through its typed contract.
    status: row.status as StoredMcpServerRecord["status"],
    // SAFETY: The adapter writes this row value through its typed contract.
    transport: row.transport as StoredMcpServerRecord["transport"],
    updatedAt: row.updated_at,
  };
}

function toToolRecord(row: ToolRow): StoredToolRecord {
  return {
    createdAt: row.created_at,
    description: row.description,
    handlerConfig: parseJson(row.handler_config),
    handlerType: row.handler_type,
    id: row.id,
    name: row.name,
    orgId: row.org_id ?? null,
    pluginId: row.plugin_id ?? null,
    pluginKey: row.plugin_key ?? null,
    updatedAt: row.updated_at,
  };
}

interface PluginReleaseRow {
  created_at: string;
  digest: string | null;
  manifest: string;
  plugin_id: string;
  source: NonNullable<StoredPluginReleaseRecord["source"]>;
  version: string;
}

interface OrgPluginRow {
  created_at: string;
  database_generation: string | null;
  last_lifecycle_error: string | null;
  lifecycle_state: string;
  org_id: string;
  pending_operation: string | null;
  plugin_id: string;
  revision: number;
  selected_version: string | null;
  updated_at: string;
}

function toPluginReleaseRecord(
  row: PluginReleaseRow
): StoredPluginReleaseRecord {
  return {
    createdAt: row.created_at,
    digest: row.digest ?? "",
    // SAFETY: The adapter writes this row value through its typed contract.
    manifest: JSON.parse(row.manifest) as StoredPluginReleaseRecord["manifest"],
    pluginId: row.plugin_id,
    source: row.source ?? "legacy",
    version: row.version,
  };
}

function toOrgPluginRecord(row: OrgPluginRow): StoredOrgPluginRecord {
  return {
    createdAt: row.created_at,
    databaseGeneration: row.database_generation,
    lastLifecycleError: row.last_lifecycle_error,
    lifecycleState:
      // SAFETY: The adapter writes this row value through its typed contract.
      row.lifecycle_state as StoredOrgPluginRecord["lifecycleState"],
    orgId: row.org_id,
    pendingOperation: row.pending_operation,
    pluginId: row.plugin_id,
    revision: row.revision,
    selectedVersion: row.selected_version,
    updatedAt: row.updated_at,
  };
}

type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

type JsonRecord = Record<string, JsonValue>;

function isJsonRecord<Value>(value: Value): value is Value & JsonRecord {
  return value instanceof Object && !Array.isArray(value);
}

function isJsonString(value: unknown): value is string {
  return Object.prototype.toString.call(value) === "[object String]";
}

function isAgentTodo(
  value: unknown
): value is StoredSessionRecord["agentTodos"][number] {
  if (!isJsonRecord(value)) {
    return false;
  }

  return (
    "id" in value &&
    isJsonString(value.id) &&
    "content" in value &&
    isJsonString(value.content) &&
    "status" in value &&
    (value.status === "pending" ||
      value.status === "in_progress" ||
      value.status === "completed" ||
      value.status === "cancelled")
  );
}

function isAgentQuestionChoice(
  value: unknown
): value is AgentQuestionnaire["questions"][number]["choices"][number] {
  return (
    isJsonRecord(value) &&
    "id" in value &&
    isJsonString(value.id) &&
    "label" in value &&
    isJsonString(value.label)
  );
}

function isAgentQuestion(
  value: unknown
): value is AgentQuestionnaire["questions"][number] {
  return (
    isJsonRecord(value) &&
    "id" in value &&
    isJsonString(value.id) &&
    "prompt" in value &&
    isJsonString(value.prompt) &&
    "allowCustomAnswer" in value &&
    (value.allowCustomAnswer === true || value.allowCustomAnswer === false) &&
    "choices" in value &&
    Array.isArray(value.choices) &&
    value.choices.every(isAgentQuestionChoice) &&
    (!("placeholder" in value) ||
      value.placeholder === undefined ||
      isJsonString(value.placeholder))
  );
}

function parseAgentTodos(
  raw: string | null | undefined
): StoredSessionRecord["agentTodos"] {
  if (!raw || raw.trim() === "") {
    return [];
  }

  try {
    const parsed: unknown = JSON.parse(raw);

    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed.filter(isAgentTodo);
  } catch {
    return [];
  }
}

function parseAgentQuestionnaire(
  raw: string | null | undefined
): AgentQuestionnaire | null {
  if (!raw || raw.trim() === "") {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(raw);

    if (!isJsonRecord(parsed)) {
      return null;
    }

    const questions = parsed.questions;

    if (
      !(
        isJsonString(parsed.id) &&
        isJsonString(parsed.title) &&
        Array.isArray(questions)
      )
    ) {
      return null;
    }

    const validQuestions = questions.filter((question) =>
      isAgentQuestion(question)
    );

    if (validQuestions.length !== questions.length) {
      return null;
    }

    return {
      id: parsed.id,
      questions: validQuestions,
      title: parsed.title,
    };
  } catch {
    return null;
  }
}

function parseThinkingEffort(value: string | null | undefined) {
  return isThinkingEffort(value) ? value : null;
}

/** A value this version does not know asks: it must never widen what runs. */
function parsePermissionMode(
  value: string | null | undefined
): StoredSessionRecord["permissionMode"] {
  if (!value) {
    return null;
  }

  return value === "full" ? "full" : "ask";
}

/** Null for a value that does not parse: the chat then cannot run, never runs another agent. */
function parseCodingAgent(
  raw: string | null | undefined
): StoredSessionRecord["codingAgent"] {
  if (!raw) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(raw);

    if (!(isJsonRecord(parsed) && isJsonRecord(parsed.settings))) {
      return null;
    }

    const agent = CODING_AGENT_IDS.find((id) => id === parsed.agent);
    const settings: Record<string, string> = {};

    for (const [key, value] of Object.entries(parsed.settings)) {
      if (!isJsonString(value)) {
        return null;
      }

      settings[key] = value;
    }

    return agent ? { agent, settings } : null;
  } catch {
    return null;
  }
}

function parseTurnChanges(
  raw: string | null | undefined
): StoredSessionRecord["turnChanges"] {
  if (!raw) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(raw);

    if (!isJsonRecord(parsed)) {
      return null;
    }

    const changes = {
      added: Number(parsed.added),
      files: Number(parsed.files),
      removed: Number(parsed.removed),
    };

    return Object.values(changes).every(Number.isSafeInteger) ? changes : null;
  } catch {
    return null;
  }
}

function toSessionRecord(row: SessionRow): StoredSessionRecord {
  return {
    agentQuestionnaire: parseAgentQuestionnaire(row.agent_questionnaire),
    agentTodos: parseAgentTodos(row.agent_todos),
    branchMessageIndex: row.branch_message_index,
    channel: row.channel,
    closedAt: row.closed_at ?? null,
    codingAgent: parseCodingAgent(row.coding_agent),
    codingProjectRoot: row.coding_project_root ?? null,
    codingWorkspaceRoot: row.coding_workspace_root ?? null,
    createdAt: row.created_at,
    id: row.id,
    model: row.model ?? null,
    parentSessionId: row.parent_session_id,
    permissionMode: parsePermissionMode(row.permission_mode),
    pinned: row.pinned === 1,
    profileId: row.profile_id,
    thinkingEffort: parseThinkingEffort(row.thinking_effort),
    title: row.title ?? null,
    turnChanges: parseTurnChanges(row.turn_changes),
    userId: row.user_id ?? null,
  };
}

function toSessionMessageRecord(
  row: SessionMessageRow
): StoredSessionMessageRecord {
  return {
    createdAt: row.created_at,
    id: row.id,
    payload: parseJson(row.payload),
    seq: row.seq,
    sessionId: row.session_id,
  };
}

function toAttachmentRecord(row: AttachmentRow): StoredAttachmentRecord {
  return {
    channel: row.channel,
    createdAt: row.created_at,
    ephemeral: row.ephemeral === 1,
    filename: row.filename,
    id: row.id,
    // SAFETY: The adapter writes this row value through its typed contract.
    kind: row.kind as StoredAttachmentRecord["kind"],
    mediaType: row.media_type,
    orgId: row.org_id,
    profileId: row.profile_id,
    sessionId: row.session_id,
    sizeBytes: row.size_bytes,
    storagePath: row.storage_path,
  };
}

/** A LIKE pattern that matches `text` anywhere, with its wildcards taken literally. */
function likeContains(text: string): string {
  return `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

function previewFromFirstUserPayload(
  payloadJson: string | null
): string | null {
  if (!payloadJson) {
    return null;
  }

  try {
    // SAFETY: The adapter writes this row value through its typed contract.
    const message = parseJson(payloadJson) as ChatMessage;

    if (message.role !== "user") {
      return null;
    }

    const text = getUserMessageText(message.content).trim();

    return text || (Array.isArray(message.content) ? "[image]" : null);
  } catch {
    return null;
  }
}

function toSessionSummaryRecord(
  row: SessionSummaryRow
): StoredSessionSummaryRecord {
  return {
    branchMessageIndex: row.branch_message_index,
    channel: row.channel,
    codingAgent: parseCodingAgent(row.coding_agent)?.agent ?? null,
    createdAt: row.created_at,
    id: row.id,
    messageCount: row.message_count,
    model: row.model,
    parentSessionId: row.parent_session_id,
    pinned: row.pinned === 1,
    position: row.position,
    preview: previewFromFirstUserPayload(row.first_user_payload),
    profileId: row.profile_id,
    profileModel: row.profile_model,
    pullRequestUrl: row.pull_request_url,
    sortPosition: row.sort_position,
    title: row.title ?? null,
    updatedAt: row.updated_at,
  };
}

function toLlmUsageStatsRecord(
  row: LlmUsageStatsRow
): StoredLlmUsageStatsRecord {
  return {
    estimatedCostUsd: row.estimated_cost_usd,
    id: row.id,
    inputTokens: row.input_tokens,
    orgId: row.org_id,
    outputTokens: row.output_tokens,
    requestCount: row.request_count,
    trackedSince: row.tracked_since,
    updatedAt: row.updated_at,
  };
}

function toLlmUsageActorStatsRecord(
  row: LlmUsageActorStatsRow
): StoredLlmUsageActorStatsRecord {
  return {
    estimatedCostUsd: row.estimated_cost_usd,
    inputTokens: row.input_tokens,
    orgId: row.org_id,
    outputTokens: row.output_tokens,
    profileId: row.profile_id || null,
    requestCount: row.request_count,
    trackedSince: row.tracked_since,
    updatedAt: row.updated_at,
    userId: row.user_id || null,
  };
}

function toLlmUsageDailyStatsRecord(
  row: LlmUsageDailyStatsRow
): StoredLlmUsageDailyStatsRecord {
  return {
    day: row.day,
    estimatedCostUsd: row.estimated_cost_usd,
    inputTokens: row.input_tokens,
    modelId: row.model_id,
    orgId: row.org_id,
    outputTokens: row.output_tokens,
    provider: row.provider,
    requestCount: row.request_count,
  };
}

function toLlmUsageModelStatsRecord(
  row: LlmUsageModelStatsRow
): StoredLlmUsageModelStatsRecord {
  return {
    estimatedCostUsd: row.estimated_cost_usd,
    inputTokens: row.input_tokens,
    modelId: row.model_id,
    orgId: row.org_id,
    outputTokens: row.output_tokens,
    requestCount: row.request_count,
    trackedSince: row.tracked_since,
    updatedAt: row.updated_at,
  };
}

function toWorkspaceSettingsRecord(
  row: WorkspaceSettingsRow
): StoredWorkspaceSettingsRecord {
  return {
    auditRetentionDays: row.audit_retention_days,
    automationWorkerPollIntervalMs: row.automation_worker_poll_interval_ms,
    id: row.id,
    imageModel: row.image_model?.trim() || null,
    transcriptionModel: row.transcription_model?.trim() || null,
    updatedAt: row.updated_at,
    videoModel: row.video_model?.trim() || null,
    visionModel: row.vision_model?.trim() || null,
  };
}

function toPasskeyRecord(row: PasskeyRow): StoredPasskeyRecord {
  let transports: string[] = [];

  try {
    // SAFETY: The adapter writes this row value through its typed contract.
    transports = JSON.parse(row.transports) as string[];
  } catch {
    transports = [];
  }

  return {
    counter: row.counter,
    createdAt: row.created_at,
    credentialId: row.credential_id,
    id: row.id,
    name: row.name,
    publicKey: row.public_key,
    transports,
    userId: row.user_id,
  };
}

function toNotificationDestinationRecord(
  row: NotificationDestinationRow
): StoredNotificationDestinationRecord {
  const common = {
    createdAt: row.created_at,
    id: row.id,
    name: row.name,
    orgId: row.org_id,
    secretHash: row.secret_hash,
    updatedAt: row.updated_at,
  };

  switch (row.channel) {
    case "telegram":
      return {
        ...common,
        channel: row.channel,
        // SAFETY: The adapter writes this row value through its typed contract.
        config: JSON.parse(row.config) as Extract<
          StoredNotificationDestinationRecord,
          { channel: "telegram" }
        >["config"],
      };
    case "discord":
      return {
        ...common,
        channel: row.channel,
        // SAFETY: The adapter writes this row value through its typed contract.
        config: JSON.parse(row.config) as Extract<
          StoredNotificationDestinationRecord,
          { channel: "discord" }
        >["config"],
      };
    case "whatsapp":
      return {
        ...common,
        channel: row.channel,
        // SAFETY: The adapter writes this row value through its typed contract.
        config: JSON.parse(row.config) as Extract<
          StoredNotificationDestinationRecord,
          { channel: "whatsapp" }
        >["config"],
      };
    default:
      throw new Error("Unsupported notification destination channel.");
  }
}

function normalizeOrgComposioToolkitStatus(
  status: string
): StoredComposioToolkitRecord["status"] {
  return status === "disabled" ? "disabled" : "enabled";
}

function toComposioToolkitRecord(
  row: ComposioToolkitRow
): StoredComposioToolkitRecord {
  return {
    // SAFETY: The adapter writes this row value through its typed contract.
    cachedTools: JSON.parse(
      row.cached_tools
    ) as StoredComposioToolkitRecord["cachedTools"],
    createdAt: row.created_at,
    displayName: row.display_name,
    id: row.id,
    lastError: row.last_error,
    orgId: row.org_id,
    status: normalizeOrgComposioToolkitStatus(row.status),
    toolkitSlug: row.toolkit_slug,
    updatedAt: row.updated_at,
  };
}

function toComposioUserConnectionRecord(
  row: ComposioUserConnectionRow
): StoredComposioUserConnectionRecord {
  return {
    connectedAccountId: row.connected_account_id,
    createdAt: row.created_at,
    id: row.id,
    lastError: row.last_error,
    oauthStateHash: row.oauth_state_hash,
    orgId: row.org_id,
    sessionIdEnc: row.session_id_enc,
    // SAFETY: The adapter writes this row value through its typed contract.
    status: row.status as StoredComposioUserConnectionRecord["status"],
    toolkitId: row.toolkit_id,
    updatedAt: row.updated_at,
    userId: row.user_id,
  };
}

function toProfileComposioToolkitRecord(
  row: ProfileComposioToolkitRow
): StoredProfileComposioToolkitRecord {
  return {
    // SAFETY: The adapter writes this row value through its typed contract.
    allowedActions: row.allowed_actions
      ? (JSON.parse(
          row.allowed_actions
        ) as StoredProfileComposioToolkitRecord["allowedActions"])
      : null,
    profileId: row.profile_id,
    toolkitId: row.toolkit_id,
  };
}

function toUserRecord(row: UserRow): StoredUserRecord {
  return {
    createdAt: row.created_at,
    disabledAt: row.disabled_at ?? null,
    email: row.email,
    id: row.id,
    isPlatformAdmin: Boolean(row.is_platform_admin),
    mfaEnabled: Boolean(row.mfa_enabled),
    mfaTotpLastStep: row.mfa_totp_last_step ?? null,
    mfaTotpPendingSecretEnc: row.mfa_totp_pending_secret_enc ?? null,
    mfaTotpSecretEnc: row.mfa_totp_secret_enc ?? null,
    name: row.name ?? null,
    passwordHash: row.password_hash,
    phone: row.phone ?? null,
    updatedAt: row.updated_at,
  };
}

const CUSTOM_ROLE_COLUMNS = `
      m.custom_role_id,
      r.name AS custom_role_name,
      r.org_id AS custom_role_org_id,
      r.permissions AS custom_role_permissions,
      r.created_at AS custom_role_created_at,
      r.updated_at AS custom_role_updated_at`;

// A team can use its parent's roles. A role of any other org joins to nothing,
// which gives no permissions.
const CUSTOM_ROLE_JOIN = `
    LEFT JOIN org_roles r ON r.id = m.custom_role_id AND (r.org_id = m.org_id
      OR r.org_id = (SELECT parent_org_id FROM organizations WHERE id = m.org_id))`;

function toOrgRoleRecord(row: OrgRoleRow): StoredOrgRoleRecord {
  // The adapter writes this column through its typed contract.
  const stored = JSON.parse(row.permissions);

  return {
    createdAt: row.created_at,
    id: row.id,
    name: row.name,
    orgId: row.org_id,
    permissions: Array.isArray(stored)
      ? ORG_PERMISSIONS.filter((permission) => stored.includes(permission))
      : [],
    updatedAt: row.updated_at,
  };
}

function toCustomRoleFields(
  row: CustomRoleColumns
): Pick<StoredOrgMemberRecord, "customRole" | "customRoleId"> {
  return {
    customRole:
      row.custom_role_id && row.custom_role_name
        ? toOrgRoleRecord({
            created_at: row.custom_role_created_at ?? "",
            id: row.custom_role_id,
            name: row.custom_role_name,
            org_id: row.custom_role_org_id ?? "",
            permissions: row.custom_role_permissions ?? "[]",
            updated_at: row.custom_role_updated_at ?? "",
          })
        : null,
    customRoleId: row.custom_role_id ?? null,
  };
}

function toOrgJoinRequestRecord(
  row: CustomRoleColumns & {
    created_at: string;
    org_id: string;
    role: string;
    user_id: string;
  }
): StoredOrgJoinRequestRecord {
  return {
    ...toCustomRoleFields(row),
    createdAt: row.created_at,
    orgId: row.org_id,
    // SAFETY: The adapter writes this row value through its typed contract.
    role: row.role as StoredOrgJoinRequestRecord["role"],
    userId: row.user_id,
  };
}

function toOrganizationRecord(row: OrganizationRow): StoredOrganizationRecord {
  return {
    // SAFETY: The adapter writes this row value through its typed contract.
    allowedInviteDomains: JSON.parse(row.allowed_invite_domains) as string[],
    archivedAt: row.archived_at,
    createdAt: row.created_at,
    desktopModelsEnabled: row.desktop_models_enabled !== 0,
    id: row.id,
    memberApprovalRequired: row.member_approval_required !== 0,
    monthlyLlmTokenLimit: row.monthly_llm_token_limit ?? undefined,
    monthlyLlmTurnLimit: row.monthly_llm_turn_limit ?? 0,
    monthlyLlmWarningPercent: row.monthly_llm_warning_percent ?? 80,
    name: row.name,
    parentOrgId: row.parent_org_id,
    setupPending: row.setup_pending === 1,
    skillsCuratorArchiveAfterDays: row.skills_curator_archive_after_days,
    skillsCuratorConsolidateEnabled:
      row.skills_curator_consolidate_enabled !== 0,
    skillsCuratorEnabled: row.skills_curator_enabled !== 0,
    skillsCuratorLastRunAt: row.skills_curator_last_run_at,
    skillsCuratorStaleAfterDays: row.skills_curator_stale_after_days,
    skillsPostTurnReview: row.skills_post_turn_review !== 0,
    skillsWriteApproval: row.skills_write_approval !== 0,
    slug: row.slug,
    updatedAt: row.updated_at,
  };
}

function toAuditEventRecord(row: AuditEventRow): StoredAuditEvent {
  let metadata: StoredAuditEvent["metadata"] = {};

  try {
    // SAFETY: The adapter writes this row value through its typed contract.
    metadata = JSON.parse(row.metadata) as StoredAuditEvent["metadata"];
  } catch {
    metadata = {};
  }

  // SAFETY: The adapter writes `actor_mode` and `outcome` through its typed contract.
  const actorMode = (row.actor_mode as StoredAuditEvent["actorMode"]) ?? null;
  // SAFETY: The adapter writes `outcome` as "success" or "failure", defaulting to "success".
  const outcome = (row.outcome as StoredAuditEvent["outcome"]) ?? "success";

  return {
    action: row.action,
    actorMode,
    actorUserId: row.actor_user_id,
    clientIp: row.client_ip,
    createdAt: row.created_at,
    forwardedFor: row.forwarded_for,
    hash: row.hash || null,
    id: row.id,
    method: row.method,
    metadata,
    orgId: row.org_id,
    outcome,
    prevHash: row.prev_hash || null,
    requestId: row.request_id,
    resourceId: row.resource_id,
    resourceType: row.resource_type,
    route: row.route,
    seq: row.seq,
    sessionId: row.session_id,
    status: row.status,
    userAgent: row.user_agent,
  };
}

/** Non-zero retention never drops below the minimum window; 0 means off. */
function clampAuditRetentionDays(days: number): number {
  return days > 0 ? Math.max(days, AUDIT_EVENT_MIN_RETENTION_DAYS) : days;
}

/** Escapes LIKE metacharacters for use with `ESCAPE '\\'`. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * SHA-256 over a fixed-key-order JSON payload, so any stored change breaks
 * the chain. Metadata goes in verbatim (the serialized string), because a
 * re-canonicalization would re-order keys and break hashes of past rows.
 *
 * The hash is unkeyed and the head lives in the same file, so the chain
 * catches accidental corruption and edits made through the app, not a
 * writer of the SQLite file: one can drop the triggers, edit rows and
 * recompute every later hash, or delete rows from the end.
 * ponytail: unkeyed; HMAC with a secret kept outside the DB, or an external
 * copy of the head, when the ledger must resist DB writers.
 */
function computeAuditEventHash(input: {
  action: string;
  actorMode: string | null;
  actorUserId: string | null;
  clientIp: string | null;
  createdAt: string;
  forwardedFor: string | null;
  id: string;
  metadata: string;
  method: string | null;
  orgId: string | null;
  outcome: string;
  prevHash: string;
  requestId: string | null;
  resourceId: string | null;
  resourceType: string;
  route: string | null;
  seq: number;
  sessionId: string | null;
  status: number | null;
  userAgent: string | null;
}): string {
  const payload = JSON.stringify({
    action: input.action,
    actorMode: input.actorMode ?? "",
    actorUserId: input.actorUserId ?? "",
    clientIp: input.clientIp ?? "",
    createdAt: input.createdAt,
    forwardedFor: input.forwardedFor ?? "",
    id: input.id,
    metadata: input.metadata,
    method: input.method ?? "",
    orgId: input.orgId ?? "",
    outcome: input.outcome,
    prevHash: input.prevHash,
    requestId: input.requestId ?? "",
    resourceId: input.resourceId ?? "",
    resourceType: input.resourceType,
    route: input.route ?? "",
    seq: input.seq,
    sessionId: input.sessionId ?? "",
    status: input.status ?? 0,
    userAgent: input.userAgent ?? "",
  });

  return createHash("sha256").update(payload).digest("hex");
}

function toOrgInviteRecord(row: OrgInviteRow): StoredOrgInviteRecord {
  return {
    acceptedAt: row.accepted_at,
    createdAt: row.created_at,
    ...toCustomRoleFields(row),
    email: row.email,
    expiresAt: row.expires_at,
    id: row.id,
    invitedByUserId: row.invited_by_user_id,
    orgId: row.org_id,
    revokedAt: row.revoked_at,
    // SAFETY: The adapter writes this row value through its typed contract.
    role: row.role as StoredOrgInviteRecord["role"],
    tokenHash: row.token_hash,
  };
}

function parseOrgMemorySourceDocumentIds(raw: string | null): string[] {
  if (!raw) {
    return [];
  }

  try {
    const parsed: JsonValue = JSON.parse(raw);

    if (Array.isArray(parsed) && parsed.every(isJsonString)) {
      return parsed;
    }
  } catch {
    return [];
  }

  return [];
}

function toOrgMemoryProposalRecord(
  row: OrgMemoryProposalRow
): StoredOrgMemoryProposal {
  return {
    bullet: row.bullet,
    createdAt: row.created_at,
    id: row.id,
    orgId: row.org_id,
    pinned: Boolean(row.pinned),
    profileId: row.profile_id,
    proposedByUserId: row.proposed_by_user_id,
    reviewedAt: row.reviewed_at,
    reviewerUserId: row.reviewer_user_id,
    sessionId: row.session_id,
    sourceDocumentIds: parseOrgMemorySourceDocumentIds(row.source_document_ids),
    // SAFETY: The adapter writes this row value through its typed contract.
    status: row.status as OrgMemoryProposalStatus,
  };
}

function toProfileChangeEventRecord(
  row: ProfileChangeEventRow
): StoredProfileChangeEvent {
  return {
    actorUserId: row.actor_user_id,
    afterValue: row.after_value,
    beforeValue: row.before_value,
    createdAt: row.created_at,
    // SAFETY: The adapter writes this row value through its typed contract.
    field: row.field as StoredProfileChangeEvent["field"],
    id: row.id,
    orgId: row.org_id,
    profileId: row.profile_id,
    // SAFETY: The adapter writes this row value through its typed contract.
    source: row.source as StoredProfileChangeEvent["source"],
  };
}

function toSkillVersionRecord(row: SkillVersionRow): StoredSkillVersion {
  return {
    actorUserId: row.actor_user_id,
    content: row.content,
    createdAt: row.created_at,
    id: row.id,
    // SAFETY: The adapter writes this row value through its typed contract.
    kind: row.kind as StoredSkillVersion["kind"],
    note: row.note,
    skillId: row.skill_id,
    // SAFETY: The adapter writes this row value through its typed contract.
    source: row.source as StoredSkillVersion["source"],
    version: row.version,
  };
}

function toSkillProposalRecord(row: SkillProposalRow): StoredSkillProposal {
  let consolidateLoserSkillNames: string[] | null = null;

  if (row.consolidate_loser_skill_names) {
    try {
      const parsed: JsonValue = JSON.parse(row.consolidate_loser_skill_names);

      if (Array.isArray(parsed) && parsed.every(isJsonString)) {
        consolidateLoserSkillNames = parsed;
      }
    } catch {
      consolidateLoserSkillNames = null;
    }
  }

  return {
    // SAFETY: The adapter writes this row value through its typed contract.
    action: row.action as StoredSkillProposal["action"],
    consolidateLoserSkillNames,
    content: row.content,
    createdAt: row.created_at,
    id: row.id,
    orgId: row.org_id,
    patchNewString: row.patch_new_string,
    patchOldString: row.patch_old_string,
    profileId: row.profile_id,
    proposedByUserId: row.proposed_by_user_id,
    relativePath: row.relative_path,
    reviewedAt: row.reviewed_at,
    reviewerUserId: row.reviewer_user_id,
    sessionId: row.session_id,
    skillName: row.skill_name,
    // SAFETY: The adapter writes this row value through its typed contract.
    status: row.status as StoredSkillProposal["status"],
    supportingFiles: row.supporting_files
      ? JSON.parse(row.supporting_files)
      : null,
  };
}

function toSkillSuggestionRecord(
  row: SkillSuggestionRow
): StoredSkillSuggestion {
  return {
    // SAFETY: The adapter writes this row value through its typed contract.
    action: row.action as StoredSkillSuggestion["action"],
    appliedAt: row.applied_at,
    content: row.content,
    createdAt: row.created_at,
    id: row.id,
    orgId: row.org_id,
    patchNewString: row.patch_new_string,
    patchOldString: row.patch_old_string,
    profileId: row.profile_id,
    proposedByUserId: row.proposed_by_user_id,
    sessionId: row.session_id,
    skillName: row.skill_name,
    // SAFETY: The adapter writes this row value through its typed contract.
    source: row.source as StoredSkillSuggestion["source"],
    // SAFETY: The adapter writes this row value through its typed contract.
    status: row.status as StoredSkillSuggestion["status"],
    // SAFETY: The adapter writes this row value through its typed contract.
    warnings: row.warnings ? (JSON.parse(row.warnings) as string[]) : null,
  };
}

function toArtifactOwnerRecord(
  row: ArtifactOwnerRow
): StoredArtifactOwnerRecord {
  return {
    channel: row.channel,
    createdAt: row.created_at,
    filename: row.filename,
    orgId: row.org_id,
    profileId: row.profile_id,
    sessionId: row.session_id,
    userId: row.user_id,
    userName: row.user_name,
  };
}

function toArtifactShareRecord(
  row: ArtifactShareRow
): StoredArtifactShareRecord {
  return {
    createdAt: row.created_at,
    createdByUserId: row.created_by_user_id,
    filename: row.filename,
    id: row.id,
    mimeType: row.mime_type,
    orgId: row.org_id,
    profileId: row.profile_id,
    revokedAt: row.revoked_at,
    sizeBytes: row.size_bytes,
    sourcePath: row.source_path,
    storagePath: row.storage_path,
    tokenHash: row.token_hash,
  };
}

const MAX_SESSION_USER_AGENT_LENGTH = 512;

/** Capped so a client cannot grow the session row with a huge header. */
function capSessionUserAgent(userAgent: string | null | undefined) {
  const trimmed = userAgent?.trim();

  return trimmed ? trimmed.slice(0, MAX_SESSION_USER_AGENT_LENGTH) : null;
}

function toRegressionCaseRecord(
  row: RegressionCaseRow
): StoredRegressionCaseRecord {
  return {
    createdAt: row.created_at,
    createdByUserId: row.created_by_user_id,
    expectedResult: row.expected_result,
    id: row.id,
    input: row.input,
    orgId: row.org_id,
    privateToUserId: row.private_to_user_id,
    profileId: row.profile_id,
    sourceAutomationId: row.source_automation_id,
    sourceId: row.source_id,
    // SAFETY: The table CHECK constrains this column to the union values.
    sourceType: row.source_type as StoredRegressionCaseRecord["sourceType"],
  };
}

function toRegressionCaseRunRecord(
  row: RegressionCaseRunRow
): StoredRegressionCaseRunRecord {
  return {
    caseId: row.case_id,
    createdAt: row.created_at,
    createdByUserId: row.created_by_user_id,
    error: row.error,
    id: row.id,
    orgId: row.org_id,
    output: row.output,
    // SAFETY: The table CHECK constrains this column to the union values.
    status: row.status as StoredRegressionCaseRunRecord["status"],
    // SAFETY: The table CHECK constrains this column to the union values.
    verdict: row.verdict as StoredRegressionCaseRunRecord["verdict"],
    verdictAt: row.verdict_at,
    verdictByUserId: row.verdict_by_user_id,
  };
}

function toBrowserSessionRecord(
  row: BrowserSessionRow
): StoredBrowserSessionRecord {
  return {
    activeOrgId: row.active_org_id ?? null,
    createdAt: row.created_at,
    csrfTokenHash: row.csrf_token_hash,
    expiresAt: row.expires_at,
    id: row.id,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
    sessionTokenHash: row.session_token_hash,
    userAgent: row.user_agent ?? null,
    userId: row.user_id,
  };
}

function parseJson(value: string): JsonValue {
  return JSON.parse(value);
}
