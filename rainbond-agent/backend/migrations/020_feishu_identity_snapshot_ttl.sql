-- Binding authorization duration is configured per Feishu application.
-- Existing bindings keep their persisted snapshot_expires_at unchanged.

ALTER TABLE copilot_feishu_runtime_config
  ADD COLUMN identity_snapshot_ttl_days TINYINT UNSIGNED NOT NULL DEFAULT 1
  AFTER app_secret_encrypted;
