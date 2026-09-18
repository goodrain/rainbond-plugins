ALTER TABLE copilot_scheduled_task
  ADD COLUMN result_mode ENUM('assertion','report') NOT NULL DEFAULT 'assertion' AFTER target_context,
  ADD COLUMN field_catalog_version VARCHAR(64) NULL AFTER result_mode;

ALTER TABLE copilot_scheduled_task_run
  ADD COLUMN result_mode ENUM('assertion','report') NOT NULL DEFAULT 'assertion' AFTER input_prompt,
  ADD COLUMN assertions JSON NULL AFTER result_mode,
  ADD COLUMN field_catalog_version VARCHAR(64) NULL AFTER assertions,
  ADD COLUMN inspection_conclusion JSON NULL AFTER field_catalog_version,
  ADD COLUMN inspection_concluded_at DATETIME(3) NULL AFTER inspection_conclusion;
