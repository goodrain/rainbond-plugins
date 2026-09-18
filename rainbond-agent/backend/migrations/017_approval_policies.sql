CREATE TABLE IF NOT EXISTS copilot_approval_policy (
  tenant_id VARCHAR(64) NOT NULL,
  policy_id VARCHAR(64) NOT NULL,
  enterprise_id VARCHAR(64) NOT NULL,
  user_id VARCHAR(64) NOT NULL,
  session_id VARCHAR(64) NOT NULL,
  kind VARCHAR(32) NOT NULL,
  target_key VARCHAR(512) NULL,
  operation_key VARCHAR(255) NULL,
  max_risk VARCHAR(16) NOT NULL,
  source VARCHAR(16) NOT NULL,
  created_by VARCHAR(64) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  revoked_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (tenant_id, policy_id),
  KEY idx_approval_policy_match (
    tenant_id, enterprise_id, user_id, session_id, revoked_at, expires_at
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE copilot_approval
  ADD COLUMN decision_source VARCHAR(32) NULL AFTER approver_policy,
  ADD COLUMN policy_id VARCHAR(64) NULL AFTER decision_source,
  ADD KEY idx_approval_policy_id (tenant_id, policy_id);

ALTER TABLE copilot_operation_trace
  ADD COLUMN decision_source VARCHAR(32) NULL AFTER approval_mode,
  ADD COLUMN approval_policy_id VARCHAR(64) NULL AFTER decision_source,
  ADD COLUMN resolved_by VARCHAR(64) NULL AFTER approval_policy_id;
