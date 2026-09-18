CREATE TABLE IF NOT EXISTS copilot_feishu_group_policy (
  policy_id VARCHAR(64) NOT NULL,
  enterprise_id VARCHAR(64) NOT NULL,
  tenant_key VARCHAR(64) NOT NULL,
  chat_id VARCHAR(128) NOT NULL,
  display_name VARCHAR(191) NULL,
  status ENUM('pending','active','disabled','revoked') NOT NULL DEFAULT 'pending',
  grant_mode VARCHAR(64) NOT NULL DEFAULT 'enterprise_admin_equivalent',
  enabled_by_user_id VARCHAR(64) NOT NULL,
  expires_at DATETIME(3) NULL,
  revision INT UNSIGNED NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (policy_id),
  UNIQUE KEY uk_feishu_group_chat (tenant_key, chat_id),
  KEY idx_feishu_group_enterprise (enterprise_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS copilot_feishu_group_member_grant (
  grant_id VARCHAR(64) NOT NULL,
  group_policy_id VARCHAR(64) NOT NULL,
  enterprise_id VARCHAR(64) NOT NULL,
  user_id VARCHAR(64) NOT NULL,
  binding_id VARCHAR(64) NULL,
  status ENUM('pending_binding','active','disabled','revoked') NOT NULL,
  granted_by_user_id VARCHAR(64) NOT NULL,
  expires_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (grant_id),
  UNIQUE KEY uk_feishu_group_member (group_policy_id, user_id),
  KEY idx_feishu_group_member_active (group_policy_id, status, expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS copilot_feishu_run_actor (
  run_id VARCHAR(64) NOT NULL,
  session_id VARCHAR(64) NOT NULL,
  binding_id VARCHAR(64) NOT NULL,
  user_id VARCHAR(64) NOT NULL,
  open_id VARCHAR(128) NOT NULL,
  group_policy_id VARCHAR(64) NOT NULL,
  member_grant_id VARCHAR(64) NOT NULL,
  delegated_by_user_id VARCHAR(64) NOT NULL,
  policy_revision INT UNSIGNED NOT NULL,
  authorization_mode VARCHAR(64) NOT NULL DEFAULT 'group_admin_delegate',
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (run_id),
  KEY idx_feishu_run_actor_session (session_id, created_at),
  KEY idx_feishu_run_actor_group (group_policy_id, member_grant_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
