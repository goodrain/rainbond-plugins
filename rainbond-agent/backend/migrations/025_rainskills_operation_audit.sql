ALTER TABLE copilot_operation_log
  MODIFY COLUMN source ENUM('chat','scheduled_task','scheduled_task_test','feishu','rainskills_cli') NOT NULL;

ALTER TABLE copilot_operation_trace
  ADD COLUMN root_skill_id VARCHAR(128) NULL AFTER skill_id,
  ADD COLUMN skill_version VARCHAR(64) NULL AFTER root_skill_id,
  ADD COLUMN skill_revision VARCHAR(128) NULL AFTER skill_version,
  ADD COLUMN skill_digest CHAR(64) NULL AFTER skill_revision,
  ADD COLUMN skill_bundle_digest CHAR(64) NULL AFTER skill_digest,
  ADD COLUMN skill_profile VARCHAR(16) NULL AFTER skill_bundle_digest,
  ADD COLUMN skill_provenance VARCHAR(32) NULL AFTER skill_profile,
  ADD COLUMN confirmation_type VARCHAR(32) NULL AFTER skill_provenance,
  ADD COLUMN external_event_id VARCHAR(128) NULL AFTER confirmation_type,
  ADD UNIQUE KEY uk_external_event (tenant_id, external_event_id);

CREATE TABLE IF NOT EXISTS copilot_external_audit_cursor (
  tenant_id VARCHAR(64) NOT NULL,
  enterprise_id VARCHAR(64) NOT NULL,
  source VARCHAR(32) NOT NULL,
  last_cursor BIGINT NOT NULL DEFAULT 0,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (tenant_id, enterprise_id, source)
);
