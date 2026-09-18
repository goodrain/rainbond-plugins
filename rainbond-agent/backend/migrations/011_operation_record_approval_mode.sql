ALTER TABLE copilot_operation_trace
  ADD COLUMN approval_mode VARCHAR(16) NULL AFTER approval_status,
  ADD KEY idx_approval_mode (tenant_id, event_type, approval_mode, created_at);
