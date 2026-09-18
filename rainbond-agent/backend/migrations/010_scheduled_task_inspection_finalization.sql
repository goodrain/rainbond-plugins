ALTER TABLE copilot_scheduled_task_run
  ADD COLUMN inspection_finalization_owner VARCHAR(128) NULL AFTER inspection_concluded_at,
  ADD COLUMN inspection_finalization_started_at DATETIME(3) NULL AFTER inspection_finalization_owner,
  ADD COLUMN inspection_judge_attempt_id VARCHAR(128) NULL AFTER inspection_finalization_started_at;

ALTER TABLE copilot_scheduled_task_run_event
  ADD COLUMN event_key VARCHAR(191) NULL AFTER event_type,
  ADD UNIQUE KEY uk_scheduled_task_run_event_key (tenant_id, task_run_id, event_key);
