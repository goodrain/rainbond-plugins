ALTER TABLE copilot_scheduled_task
  ADD COLUMN assertions JSON NULL AFTER target_context;
