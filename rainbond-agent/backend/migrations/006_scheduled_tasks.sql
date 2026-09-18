ALTER TABLE copilot_approval
  ADD COLUMN source ENUM('chat','scheduled_task','scheduled_task_test','feishu') NOT NULL DEFAULT 'chat' AFTER comment,
  ADD COLUMN task_id VARCHAR(64) NULL AFTER source,
  ADD COLUMN task_run_id VARCHAR(64) NULL AFTER task_id,
  ADD COLUMN approver_policy JSON NULL AFTER task_run_id,
  ADD KEY idx_source_status (tenant_id, source, status, requested_at),
  ADD KEY idx_task_run (tenant_id, task_run_id);

CREATE TABLE IF NOT EXISTS copilot_scheduled_task (
  tenant_id VARCHAR(64) NOT NULL,
  task_id VARCHAR(64) NOT NULL,
  enterprise_id VARCHAR(64) NOT NULL,
  name VARCHAR(128) NOT NULL,
  description TEXT NULL,
  cron_expr VARCHAR(128) NOT NULL,
  timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Shanghai',
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  task_type ENUM('kubernetes','rainbond_mcp','prompt') NOT NULL,
  prompt TEXT NOT NULL,
  target_context JSON NOT NULL,
  approval_policy JSON NULL,
  concurrency_policy ENUM('forbid','replace','allow') NOT NULL DEFAULT 'forbid',
  timeout_seconds INT NOT NULL DEFAULT 600,
  created_by VARCHAR(64) NOT NULL,
  updated_by VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (tenant_id, task_id),
  KEY idx_enabled_updated (tenant_id, enabled, updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 ROW_FORMAT=DYNAMIC;

CREATE TABLE IF NOT EXISTS copilot_scheduled_task_run (
  tenant_id VARCHAR(64) NOT NULL,
  task_run_id VARCHAR(64) NOT NULL,
  task_id VARCHAR(64) NOT NULL,
  run_id VARCHAR(64) NULL,
  session_id VARCHAR(64) NULL,
  status ENUM('pending','running','waiting_approval','completed','failed','cancelled','rejected','skipped') NOT NULL,
  trigger_type ENUM('schedule','manual_test','retry') NOT NULL,
  scheduled_at DATETIME(3) NULL,
  started_at DATETIME(3) NULL,
  finished_at DATETIME(3) NULL,
  actor_snapshot JSON NOT NULL,
  target_context JSON NOT NULL,
  input_prompt TEXT NOT NULL,
  result_summary TEXT NULL,
  error_message TEXT NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (tenant_id, task_run_id),
  KEY idx_task_created (tenant_id, task_id, created_at),
  KEY idx_status_created (tenant_id, status, created_at),
  KEY idx_run (tenant_id, run_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 ROW_FORMAT=DYNAMIC;

CREATE TABLE IF NOT EXISTS copilot_scheduled_task_run_event (
  tenant_id VARCHAR(64) NOT NULL,
  task_run_id VARCHAR(64) NOT NULL,
  sequence INT NOT NULL,
  event_type VARCHAR(64) NOT NULL,
  event_data JSON NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (tenant_id, task_run_id, sequence),
  KEY idx_task_run_created (tenant_id, task_run_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 ROW_FORMAT=DYNAMIC;
