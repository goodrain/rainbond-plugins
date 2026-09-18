-- 001_init.sql
-- Initial schema for the copilot MySQL database.
-- Source of truth: docs/plans/2026-05-07-mysql-persistence-design.md §4 (v3).
-- Keep src/server/db/schema.ts in sync with every column added here.
--
-- Notes:
--  * No FK constraints (design decision 13).
--  * ID columns use ASCII charset; user-content columns use the table default
--    utf8mb4 (decision 6 / schema text in §4).
--  * v3 columns included: cleared_at, prior_turn_token_estimate,
--    cancel_requested.
--  * copilot_migration_history is created here too so the migrator's history
--    table participates in the same audit trail; the migrator's
--    `CREATE TABLE IF NOT EXISTS` for it is idempotent against this DDL.

-- ---------- copilot_session ----------

CREATE TABLE copilot_session (
  tenant_id                     VARCHAR(64)  CHARACTER SET ascii NOT NULL,
  session_id                    VARCHAR(64)  CHARACTER SET ascii NOT NULL,
  user_id                       VARCHAR(64)  CHARACTER SET ascii NOT NULL,
  username                      VARCHAR(128) NULL,
  source_system                 VARCHAR(32)  CHARACTER SET ascii NULL,
  auth_mode                     VARCHAR(32)  CHARACTER SET ascii NULL,
  team_name                     VARCHAR(128) NULL,

  context                       JSON         NULL,
  context_signature             VARCHAR(128) CHARACTER SET ascii NULL,
  last_verified_scope_signature VARCHAR(128) CHARACTER SET ascii NULL,
  verified_scope                JSON         NULL,

  prior_turn_messages           JSON         NULL,
  prior_turn_messages_raw       JSON         NULL,
  prior_turn_chars              INT          NOT NULL DEFAULT 0,
  prior_turn_token_estimate     INT          NULL,
  compaction_state              ENUM('none','compacted') NOT NULL DEFAULT 'none',
  compaction_count              INT          NOT NULL DEFAULT 0,

  pending_llm_continuation      JSON         NULL,
  pending_workflow_action       JSON         NULL,
  pending_workflow_continuation JSON         NULL,

  latest_run_id                 VARCHAR(64)  CHARACTER SET ascii NULL,

  cleared_at                    DATETIME(3)  NULL,

  created_at                    DATETIME(3)  NOT NULL,
  updated_at                    DATETIME(3)  NOT NULL,

  PRIMARY KEY (tenant_id, session_id),
  UNIQUE KEY uk_tenant_user (tenant_id, user_id),
  KEY idx_user_updated (tenant_id, user_id, updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 ROW_FORMAT=DYNAMIC;

-- ---------- copilot_run ----------

CREATE TABLE copilot_run (
  tenant_id        VARCHAR(64) CHARACTER SET ascii NOT NULL,
  run_id           VARCHAR(64) CHARACTER SET ascii NOT NULL,
  session_id       VARCHAR(64) CHARACTER SET ascii NOT NULL,
  message_text     TEXT         NULL,
  execution_state  JSON         NULL,
  status           ENUM('pending','running','waiting_approval','completed','failed','cancelled') NOT NULL,
  cancel_requested TINYINT(1)   NOT NULL DEFAULT 0,
  error_message    TEXT         NULL,
  started_at       DATETIME(3)  NOT NULL,
  finished_at      DATETIME(3)  NULL,

  PRIMARY KEY (tenant_id, run_id),
  KEY idx_session (tenant_id, session_id, started_at),
  KEY idx_tenant_status_started (tenant_id, status, started_at),
  KEY idx_cancel_requested (cancel_requested, status, started_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 ROW_FORMAT=DYNAMIC;

-- ---------- copilot_approval ----------

CREATE TABLE copilot_approval (
  tenant_id    VARCHAR(64)  CHARACTER SET ascii NOT NULL,
  approval_id  VARCHAR(64)  CHARACTER SET ascii NOT NULL,
  session_id   VARCHAR(64)  CHARACTER SET ascii NOT NULL,
  run_id       VARCHAR(64)  CHARACTER SET ascii NOT NULL,
  skill_id     VARCHAR(128) CHARACTER SET ascii NOT NULL,
  description  TEXT         NULL,
  risk         ENUM('low','medium','high') NOT NULL,
  scope        JSON         NULL,
  status       ENUM('pending','approved','rejected') NOT NULL,
  requested_by VARCHAR(64)  CHARACTER SET ascii NOT NULL,
  requested_at DATETIME(3)  NOT NULL,
  resolved_by  VARCHAR(64)  CHARACTER SET ascii NULL,
  resolved_at  DATETIME(3)  NULL,
  comment      TEXT         NULL,

  PRIMARY KEY (tenant_id, approval_id),
  KEY idx_session_pending (tenant_id, session_id, status),
  KEY idx_run (tenant_id, run_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 ROW_FORMAT=DYNAMIC;

-- ---------- copilot_event ----------

CREATE TABLE copilot_event (
  tenant_id   VARCHAR(64) CHARACTER SET ascii NOT NULL,
  run_id      VARCHAR(64) CHARACTER SET ascii NOT NULL,
  sequence    INT         NOT NULL,
  session_id  VARCHAR(64) CHARACTER SET ascii NOT NULL,
  event_type  VARCHAR(64) CHARACTER SET ascii NOT NULL,
  payload     JSON        NULL,
  created_at  DATETIME(3) NOT NULL,

  PRIMARY KEY (tenant_id, run_id, sequence),
  KEY idx_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 ROW_FORMAT=DYNAMIC;

-- ---------- copilot_run_event_seq ----------

CREATE TABLE copilot_run_event_seq (
  tenant_id VARCHAR(64) CHARACTER SET ascii NOT NULL,
  run_id    VARCHAR(64) CHARACTER SET ascii NOT NULL,
  last_seq  INT         NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, run_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------- copilot_migration_history ----------

CREATE TABLE IF NOT EXISTS copilot_migration_history (
  version    VARCHAR(64) CHARACTER SET ascii NOT NULL,
  applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  checksum   VARCHAR(64) CHARACTER SET ascii NULL,
  PRIMARY KEY (version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
