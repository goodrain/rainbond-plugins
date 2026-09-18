ALTER TABLE copilot_approval
  ADD COLUMN resume_state VARCHAR(16) NULL AFTER policy_id,
  ADD COLUMN resume_owner VARCHAR(64) NULL AFTER resume_state,
  ADD COLUMN resume_lease_until DATETIME(3) NULL AFTER resume_owner,
  ADD COLUMN resume_attempts INT NOT NULL DEFAULT 0 AFTER resume_lease_until,
  ADD COLUMN resume_error VARCHAR(2048) NULL AFTER resume_attempts,
  ADD KEY idx_approval_resume (
    status, resume_state, resume_lease_until, resume_attempts, requested_at
  );
