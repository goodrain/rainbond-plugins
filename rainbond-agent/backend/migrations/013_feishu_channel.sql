-- Feishu channel persistence. Session channel scoping is already handled by
-- 012_channel_scoped_sessions.sql; this migration intentionally only creates
-- the five Feishu-owned tables.

CREATE TABLE IF NOT EXISTS copilot_feishu_binding_code (
  code_id VARCHAR(64) NOT NULL,
  code_hash CHAR(64) NOT NULL,
  tenant_id VARCHAR(64) NOT NULL,
  user_id VARCHAR(64) NOT NULL,
  username VARCHAR(128) NOT NULL,
  enterprise_id VARCHAR(64) NOT NULL,
  team_name VARCHAR(64) NOT NULL,
  active_slot TINYINT NULL DEFAULT 1,
  roles_snapshot JSON NOT NULL,
  region_name VARCHAR(64) NULL,
  expires_at DATETIME(3) NOT NULL,
  consumed_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (code_id),
  UNIQUE KEY uk_feishu_binding_code_hash (code_hash),
  UNIQUE KEY uk_feishu_binding_code_active (enterprise_id, user_id, active_slot),
  KEY idx_feishu_binding_code_owner (tenant_id, user_id, created_at),
  KEY idx_feishu_binding_code_expiry (expires_at, consumed_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS copilot_feishu_user_binding (
  binding_id VARCHAR(64) NOT NULL,
  tenant_key VARCHAR(64) NOT NULL,
  open_id VARCHAR(128) NOT NULL,
  user_id VARCHAR(64) NOT NULL,
  username VARCHAR(128) NOT NULL,
  enterprise_id VARCHAR(64) NOT NULL,
  team_name VARCHAR(64) NOT NULL,
  roles_snapshot JSON NOT NULL,
  region_name VARCHAR(64) NULL,
  status ENUM('active', 'disabled') NOT NULL DEFAULT 'active',
  snapshot_expires_at DATETIME(3) NOT NULL,
  bound_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (binding_id),
  UNIQUE KEY uk_feishu_binding_identity (tenant_key, open_id),
  UNIQUE KEY uk_feishu_binding_user (enterprise_id, user_id),
  KEY idx_feishu_binding_status (status, snapshot_expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS copilot_feishu_inbound_event (
  app_id VARCHAR(64) NOT NULL,
  event_id VARCHAR(128) NOT NULL,
  event_type VARCHAR(64) NOT NULL,
  tenant_key VARCHAR(64) NOT NULL,
  open_id VARCHAR(128) NOT NULL,
  chat_id VARCHAR(128) NOT NULL,
  message_id VARCHAR(128) NOT NULL,
  payload JSON NOT NULL,
  status ENUM('pending', 'processing', 'done', 'failed') NOT NULL DEFAULT 'pending',
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  available_at DATETIME(3) NOT NULL,
  lease_until DATETIME(3) NULL,
  last_error TEXT NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (app_id, event_id),
  UNIQUE KEY uk_feishu_event_id (event_id),
  KEY idx_feishu_inbound_lease (status, available_at, lease_until)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS copilot_feishu_conversation (
  tenant_key VARCHAR(64) NOT NULL,
  open_id VARCHAR(128) NOT NULL,
  chat_id VARCHAR(128) NOT NULL,
  session_id VARCHAR(64) NOT NULL,
  active_run_id VARCHAR(64) NULL,
  card_id VARCHAR(128) NULL,
  message_id VARCHAR(128) NULL,
  card_sequence INT UNSIGNED NOT NULL DEFAULT 0,
  last_event_sequence INT UNSIGNED NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (tenant_key, open_id, chat_id),
  UNIQUE KEY uk_feishu_conversation_session (session_id),
  KEY idx_feishu_conversation_run (active_run_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS copilot_feishu_outbox (
  outbox_id VARCHAR(64) NOT NULL,
  dedupe_key VARCHAR(191) NOT NULL,
  operation ENUM('reply_text', 'create_card', 'update_card') NOT NULL,
  target JSON NOT NULL,
  payload JSON NOT NULL,
  sequence INT UNSIGNED NOT NULL,
  status ENUM('pending', 'sending', 'sent', 'failed') NOT NULL DEFAULT 'pending',
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  available_at DATETIME(3) NOT NULL,
  lease_until DATETIME(3) NULL,
  last_error TEXT NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (outbox_id),
  UNIQUE KEY uk_feishu_outbox_dedupe (dedupe_key),
  KEY idx_feishu_outbox_lease (status, available_at, lease_until)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
