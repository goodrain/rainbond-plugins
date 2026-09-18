/**
 * Kysely TypeScript types for the copilot MySQL schema.
 *
 * Mirror of `migrations/001_init.sql` (design doc §4 v3). Keep this file in sync
 * with the SQL: every column added in a numbered migration must also be added
 * here. The migrator does NOT introspect — Kysely relies on these types alone.
 *
 * Design notes referenced (see docs/plans/2026-05-07-mysql-persistence-design.md):
 *  - §3 decision 1: Kysely + zod, types are manually maintained.
 *  - §3 decision 11: in-memory store stays; this DB layer is dormant until step 3.
 *  - §3 decision 13: no FK constraints — these are plain VARCHAR refs.
 *  - v3 additions: cleared_at, prior_turn_token_estimate, cancel_requested.
 *
 * JSON columns are typed as `unknown` placeholders. Step 3 (store implementations)
 * will tighten these to concrete shapes via zod-validated row schemas at the
 * SELECT boundary; we deliberately do NOT couple this file to existing record
 * types (SessionRecord/RunRecord/...) so that schema and runtime types can
 * evolve independently.
 */

import type { ColumnType, Generated } from "kysely";
import type { ScheduledTaskResultMode } from "../scheduled-tasks/inspection-assertion-types.js";

/**
 * Placeholder for any JSON-typed column. Each store implementation in step 3
 * will narrow this at the row-validation layer (zod), not here.
 */
export type JsonValue = unknown;

/**
 * DATETIME(3) columns. mysql2 returns these as `Date` by default; we accept
 * `Date | string` on insert/update to allow callers to pass ISO strings.
 */
export type DateTime3 = ColumnType<Date, Date | string, Date | string>;

// ---------- copilot_session ----------

export type SessionCompactionState = "none" | "compacted";

export interface CopilotSessionTable {
  tenant_id: string;
  session_id: string;
  user_id: string;
  channel: "web" | "feishu";
  conversation_key: string;
  username: string | null;
  source_system: string | null;
  auth_mode: string | null;
  team_name: string | null;

  context: JsonValue | null;
  context_signature: string | null;
  last_verified_scope_signature: string | null;
  verified_scope: JsonValue | null;

  // Compaction (decision 12)
  prior_turn_messages: JsonValue | null;
  prior_turn_messages_raw: JsonValue | null;
  prior_turn_chars: ColumnType<number, number | undefined, number>;
  prior_turn_token_estimate: number | null;
  compaction_state: ColumnType<
    SessionCompactionState,
    SessionCompactionState | undefined,
    SessionCompactionState
  >;
  compaction_count: ColumnType<number, number | undefined, number>;

  pending_llm_continuation: JsonValue | null;
  pending_workflow_action: JsonValue | null;
  pending_workflow_continuation: JsonValue | null;

  latest_run_id: string | null;

  // P0-3 v2 soft-delete marker; all session reads MUST filter cleared_at IS NULL.
  cleared_at: DateTime3 | null;

  created_at: DateTime3;
  updated_at: DateTime3;
}

// ---------- copilot_run ----------

export type RunStatus =
  | "pending"
  | "running"
  | "waiting_approval"
  | "completed"
  | "failed"
  | "cancelled";

export interface CopilotRunTable {
  tenant_id: string;
  run_id: string;
  session_id: string;
  message_text: string | null;
  execution_state: JsonValue | null;
  status: RunStatus;
  cancel_requested: ColumnType<number, number | undefined, number>;
  error_message: string | null;
  started_at: DateTime3;
  finished_at: DateTime3 | null;
}

// ---------- copilot_approval ----------

export type ApprovalRisk = "low" | "medium" | "high";
export type ApprovalStatus = "pending" | "approved" | "rejected";

export interface CopilotApprovalTable {
  tenant_id: string;
  approval_id: string;
  session_id: string;
  run_id: string;
  skill_id: string;
  description: string | null;
  risk: ApprovalRisk;
  scope: JsonValue | null;
  status: ApprovalStatus;
  requested_by: string;
  requested_at: DateTime3;
  resolved_by: string | null;
  resolved_at: DateTime3 | null;
  comment: string | null;
  source: OperationSource;
  task_id: string | null;
  task_run_id: string | null;
  approver_policy: JsonValue | null;
  decision_source: string | null;
  policy_id: string | null;
  resume_state: string | null;
  resume_owner: string | null;
  resume_lease_until: DateTime3 | null;
  resume_attempts: ColumnType<number, number | undefined, number>;
  resume_error: string | null;
}

// ---------- copilot_event ----------

export interface CopilotEventTable {
  tenant_id: string;
  run_id: string;
  sequence: number;
  session_id: string;
  event_type: string;
  payload: JsonValue | null;
  created_at: DateTime3;
}

// ---------- copilot_run_event_seq ----------

export interface CopilotRunEventSeqTable {
  tenant_id: string;
  run_id: string;
  last_seq: ColumnType<number, number | undefined, number>;
}

// ---------- copilot_operation_log ----------

export type OperationSource =
  | "chat"
  | "scheduled_task"
  | "scheduled_task_test"
  | "feishu"
  | "rainskills_cli";
export type OperationStatus =
  | "pending"
  | "running"
  | "waiting_approval"
  | "completed"
  | "failed"
  | "cancelled"
  | "rejected";
export type OperationRisk = "none" | "low" | "medium" | "high";
export type OperationApprovalStatus =
  | "none"
  | "pending"
  | "approved"
  | "rejected";
export type OperationApprovalMode = "manual" | "auto" | "unknown";

export interface CopilotOperationLogTable {
  tenant_id: string;
  operation_id: string;
  session_id: string;
  run_id: string;
  task_id: string | null;
  task_run_id: string | null;
  user_id: string;
  username: string | null;
  enterprise_id: string | null;
  source: OperationSource;
  operation_type: string;
  operation_content: string | null;
  question: string | null;
  target_context: JsonValue | null;
  status: OperationStatus;
  risk: OperationRisk;
  tool_count: ColumnType<number, number | undefined, number>;
  approval_count: ColumnType<number, number | undefined, number>;
  sensitive_redacted: ColumnType<number, number | undefined, number>;
  created_at: DateTime3;
  finished_at: DateTime3 | null;
}

// ---------- copilot_operation_trace ----------

export interface CopilotOperationTraceTable {
  tenant_id: string;
  trace_id: string;
  operation_id: string;
  run_id: string;
  sequence: number;
  event_type: string;
  skill_id: string | null;
  root_skill_id: string | null;
  skill_version: string | null;
  skill_revision: string | null;
  skill_digest: string | null;
  skill_bundle_digest: string | null;
  skill_profile: string | null;
  skill_provenance: string | null;
  confirmation_type: string | null;
  external_event_id: string | null;
  tool_name: string | null;
  tool_call_id: string | null;
  risk: OperationRisk;
  requires_approval: ColumnType<number, number | undefined, number>;
  approval_id: string | null;
  approval_status: OperationApprovalStatus;
  approval_mode: OperationApprovalMode | null;
  decision_source: string | null;
  approval_policy_id: string | null;
  resolved_by: string | null;
  input_json: JsonValue | null;
  output_summary: string | null;
  output_truncated: ColumnType<number, number | undefined, number>;
  error_message: string | null;
  context_snapshot: JsonValue | null;
  event_id: string | null;
  created_at: DateTime3;
}

export interface CopilotExternalAuditCursorTable {
  tenant_id: string;
  enterprise_id: string;
  source: "rainskills_cli";
  last_cursor: number;
  updated_at: DateTime3;
}

// ---------- copilot_approval_policy ----------

export interface CopilotApprovalPolicyTable {
  tenant_id: string;
  policy_id: string;
  enterprise_id: string;
  user_id: string;
  session_id: string;
  kind: import("../stores/approval-policy-store.js").ApprovalPolicyKind;
  target_key: string | null;
  operation_key: string | null;
  max_risk: ApprovalRisk;
  source: import("../stores/approval-policy-store.js").ApprovalPolicySource;
  created_by: string;
  expires_at: DateTime3;
  revoked_at: DateTime3 | null;
  created_at: DateTime3;
}

// ---------- copilot_kube_cluster_credential ----------

export type KubeCredentialSource =
  | "in_cluster"
  | "bootstrap"
  | "manual_import"
  | "sync";
export type KubeCredentialStatus =
  | "active"
  | "expired"
  | "invalid"
  | "disabled";
export type KubeCredentialProfile = "ops" | "readonly";

export interface CopilotKubeClusterCredentialTable {
  tenant_id: string;
  credential_id: string;
  enterprise_id: string;
  region_name: string;
  region_alias: string | null;
  context_id: string;
  credential_profile: KubeCredentialProfile;
  cluster_server: string;
  default_namespace: string | null;
  ca_data_encrypted: string | null;
  token_encrypted: string | null;
  client_cert_encrypted: string | null;
  client_key_encrypted: string | null;
  insecure_skip_tls_verify: ColumnType<number, number | undefined, number>;
  token_expires_at: DateTime3 | null;
  source: KubeCredentialSource;
  status: KubeCredentialStatus;
  last_validated_at: DateTime3 | null;
  last_sync_at: DateTime3 | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: DateTime3;
  updated_at: DateTime3;
}

// ---------- copilot_admin_identity_snapshot ----------

export type AdminIdentitySnapshotSource = "console" | "manual" | "im_binding";

export interface CopilotAdminIdentitySnapshotTable {
  tenant_id: string;
  user_id: string;
  username: string | null;
  enterprise_id: string;
  roles: JsonValue;
  source: AdminIdentitySnapshotSource;
  valid_until: DateTime3 | null;
  last_sync_at: DateTime3;
  created_at: DateTime3;
  updated_at: DateTime3;
}

// ---------- copilot_scheduled_task ----------

export type ScheduledTaskType = "kubernetes" | "rainbond_mcp" | "prompt";
export type ScheduledTaskConcurrencyPolicy = "forbid" | "replace" | "allow";
export type ScheduledTaskNotificationPolicy =
  | "record_only"
  | "always"
  | "attention_required";

export interface CopilotScheduledTaskTable {
  tenant_id: string;
  task_id: string;
  enterprise_id: string;
  name: string;
  description: string | null;
  cron_expr: string;
  timezone: string;
  enabled: ColumnType<number, number | undefined, number>;
  task_type: ScheduledTaskType;
  prompt: string;
  target_context: JsonValue;
  result_mode: ScheduledTaskResultMode;
  field_catalog_version: string | null;
  field_catalog_snapshot: JsonValue | null;
  assertion_extraction: JsonValue | null;
  inspection_engine_version: string | null;
  assertions: JsonValue | null;
  approval_policy: JsonValue | null;
  notification_policy: ScheduledTaskNotificationPolicy;
  concurrency_policy: ScheduledTaskConcurrencyPolicy;
  timeout_seconds: number;
  created_by: string;
  updated_by: string | null;
  created_at: DateTime3;
  updated_at: DateTime3;
}

export type ScheduledTaskRunStatus =
  | "pending"
  | "running"
  | "waiting_approval"
  | "completed"
  | "failed"
  | "cancelled"
  | "rejected"
  | "skipped";
export type ScheduledTaskTriggerType = "schedule" | "manual_test" | "retry";

export interface CopilotScheduledTaskRunTable {
  tenant_id: string;
  task_run_id: string;
  task_id: string;
  run_id: string | null;
  session_id: string | null;
  status: ScheduledTaskRunStatus;
  trigger_type: ScheduledTaskTriggerType;
  scheduled_at: DateTime3 | null;
  started_at: DateTime3 | null;
  finished_at: DateTime3 | null;
  actor_snapshot: JsonValue;
  target_context: JsonValue;
  input_prompt: string;
  result_mode: ScheduledTaskResultMode;
  assertions: JsonValue | null;
  field_catalog_version: string | null;
  field_catalog_snapshot: JsonValue | null;
  assertion_extraction: JsonValue | null;
  inspection_engine_version: string | null;
  inspection_conclusion: JsonValue | null;
  inspection_concluded_at: DateTime3 | null;
  inspection_finalization_owner: string | null;
  inspection_finalization_started_at: DateTime3 | null;
  inspection_judge_attempt_id: string | null;
  notification_policy_snapshot: ScheduledTaskNotificationPolicy;
  notification_group_policy_id_snapshot: string | null;
  notification_chat_id_snapshot: string | null;
  result_summary: string | null;
  error_message: string | null;
  created_at: DateTime3;
  updated_at: DateTime3;
}

export interface CopilotScheduledTaskRunEventTable {
  tenant_id: string;
  task_run_id: string;
  sequence: number;
  event_type: string;
  event_key: string | null;
  event_data: JsonValue | null;
  created_at: DateTime3;
}

// ---------- Feishu channel ----------

export type FeishuBindingStatus = "active" | "disabled";
export type FeishuInboundEventStatus =
  | "pending"
  | "processing"
  | "done"
  | "failed";
export type FeishuOutboxOperation =
  | "reply_text"
  | "reply_card"
  | "create_card"
  | "update_card"
  | "send_card";
export type FeishuOutboxStatus = "pending" | "sending" | "sent" | "failed";

export interface CopilotFeishuBindingCodeTable {
  code_id: string;
  code_hash: string;
  tenant_id: string;
  user_id: string;
  username: string;
  enterprise_id: string;
  team_name: string | null;
  active_slot: number | null;
  roles_snapshot: JsonValue;
  region_name: string | null;
  expires_at: DateTime3;
  consumed_at: DateTime3 | null;
  created_at: DateTime3;
}

export interface CopilotFeishuUserBindingTable {
  binding_id: string;
  tenant_key: string;
  open_id: string;
  user_id: string;
  username: string;
  enterprise_id: string;
  team_name: string | null;
  roles_snapshot: JsonValue;
  region_name: string | null;
  status: FeishuBindingStatus;
  snapshot_expires_at: DateTime3;
  bound_at: DateTime3;
  updated_at: DateTime3;
}

export interface CopilotFeishuGroupPolicyTable {
  policy_id: string;
  enterprise_id: string;
  current_enterprise_id: Generated<string | null>;
  tenant_key: string;
  chat_id: string;
  display_name: string | null;
  status: "pending" | "active" | "disabled" | "revoked";
  grant_mode: "enterprise_admin_equivalent";
  enabled_by_user_id: string;
  expires_at: DateTime3 | null;
  revision: number;
  created_at: DateTime3;
  updated_at: DateTime3;
}

export interface CopilotFeishuGroupMemberGrantTable {
  grant_id: string;
  group_policy_id: string;
  enterprise_id: string;
  user_id: string;
  binding_id: string | null;
  status: "pending_binding" | "active" | "disabled" | "revoked";
  granted_by_user_id: string;
  expires_at: DateTime3 | null;
  created_at: DateTime3;
  updated_at: DateTime3;
}

export interface CopilotFeishuRunActorTable {
  run_id: string;
  session_id: string;
  binding_id: string;
  user_id: string;
  open_id: string;
  group_policy_id: string;
  member_grant_id: string;
  delegated_by_user_id: string;
  policy_revision: number;
  authorization_mode: "group_admin_delegate";
  created_at: DateTime3;
}

export interface CopilotFeishuInboundEventTable {
  app_id: string;
  event_id: string;
  event_type: string;
  tenant_key: string;
  open_id: string;
  chat_id: string;
  message_id: string;
  payload: JsonValue;
  status: FeishuInboundEventStatus;
  attempts: ColumnType<number, number | undefined, number>;
  available_at: DateTime3;
  lease_until: DateTime3 | null;
  last_error: string | null;
  created_at: DateTime3;
  updated_at: DateTime3;
}

export interface CopilotFeishuConversationTable {
  tenant_key: string;
  open_id: string;
  chat_id: string;
  session_id: string;
  active_run_id: string | null;
  card_id: string | null;
  message_id: string | null;
  card_sequence: ColumnType<number, number | undefined, number>;
  last_event_sequence: ColumnType<number, number | undefined, number>;
  created_at: DateTime3;
  updated_at: DateTime3;
}

export interface CopilotFeishuOutboxTable {
  outbox_id: string;
  dedupe_key: string;
  operation: FeishuOutboxOperation;
  target: JsonValue;
  payload: JsonValue;
  sequence: number;
  status: FeishuOutboxStatus;
  attempts: ColumnType<number, number | undefined, number>;
  available_at: DateTime3;
  lease_until: DateTime3 | null;
  last_error: string | null;
  created_at: DateTime3;
  updated_at: DateTime3;
}

// ---------- copilot_feishu_runtime_config ----------

export interface CopilotFeishuRuntimeConfigTable {
  enterprise_id: string;
  enabled: ColumnType<number, number | boolean, number | boolean>;
  app_id: string;
  app_secret_encrypted: string;
  identity_snapshot_ttl_days: number;
  config_revision: number;
  created_by: string;
  updated_by: string;
  created_at: DateTime3;
  updated_at: DateTime3;
}

// ---------- copilot_migration_history ----------

export interface CopilotMigrationHistoryTable {
  version: string;
  applied_at: Generated<DateTime3>;
  checksum: string | null;
}

// ---------- Database root ----------

export interface Database {
  copilot_session: CopilotSessionTable;
  copilot_run: CopilotRunTable;
  copilot_approval: CopilotApprovalTable;
  copilot_approval_policy: CopilotApprovalPolicyTable;
  copilot_event: CopilotEventTable;
  copilot_run_event_seq: CopilotRunEventSeqTable;
  copilot_operation_log: CopilotOperationLogTable;
  copilot_operation_trace: CopilotOperationTraceTable;
  copilot_external_audit_cursor: CopilotExternalAuditCursorTable;
  copilot_kube_cluster_credential: CopilotKubeClusterCredentialTable;
  copilot_admin_identity_snapshot: CopilotAdminIdentitySnapshotTable;
  copilot_scheduled_task: CopilotScheduledTaskTable;
  copilot_scheduled_task_run: CopilotScheduledTaskRunTable;
  copilot_scheduled_task_run_event: CopilotScheduledTaskRunEventTable;
  copilot_feishu_binding_code: CopilotFeishuBindingCodeTable;
  copilot_feishu_user_binding: CopilotFeishuUserBindingTable;
  copilot_feishu_group_policy: CopilotFeishuGroupPolicyTable;
  copilot_feishu_group_member_grant: CopilotFeishuGroupMemberGrantTable;
  copilot_feishu_run_actor: CopilotFeishuRunActorTable;
  copilot_feishu_inbound_event: CopilotFeishuInboundEventTable;
  copilot_feishu_conversation: CopilotFeishuConversationTable;
  copilot_feishu_outbox: CopilotFeishuOutboxTable;
  copilot_feishu_runtime_config: CopilotFeishuRuntimeConfigTable;
  copilot_migration_history: CopilotMigrationHistoryTable;
}
