CREATE TABLE IF NOT EXISTS copilot_feishu_runtime_config (
  enterprise_id VARCHAR(64) NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  app_id VARCHAR(128) NOT NULL,
  app_secret_encrypted TEXT NOT NULL,
  config_revision BIGINT NOT NULL DEFAULT 1,
  created_by VARCHAR(64) NOT NULL,
  updated_by VARCHAR(64) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (enterprise_id),
  KEY idx_feishu_runtime_config_updated (updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
