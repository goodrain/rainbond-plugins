ALTER TABLE copilot_scheduled_task
  ADD COLUMN field_catalog_snapshot JSON NULL AFTER field_catalog_version,
  ADD COLUMN assertion_extraction JSON NULL AFTER field_catalog_snapshot,
  ADD COLUMN inspection_engine_version VARCHAR(64) NULL AFTER assertion_extraction;

ALTER TABLE copilot_scheduled_task_run
  ADD COLUMN field_catalog_snapshot JSON NULL AFTER field_catalog_version,
  ADD COLUMN assertion_extraction JSON NULL AFTER field_catalog_snapshot,
  ADD COLUMN inspection_engine_version VARCHAR(64) NULL AFTER assertion_extraction;
