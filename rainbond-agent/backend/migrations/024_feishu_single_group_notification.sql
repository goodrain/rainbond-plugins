-- Enforce one current Feishu group per enterprise and freeze the target per run.
-- Adding the unique key intentionally fails when legacy duplicate current groups
-- exist, so operators can resolve the conflicting authorization explicitly.

ALTER TABLE copilot_feishu_group_policy
  ADD COLUMN current_enterprise_id VARCHAR(64)
    GENERATED ALWAYS AS (
      CASE
        WHEN status IN ('pending', 'active', 'disabled') THEN enterprise_id
        ELSE NULL
      END
    ) STORED AFTER enterprise_id,
  ADD UNIQUE KEY uk_feishu_group_current_enterprise (current_enterprise_id);

ALTER TABLE copilot_scheduled_task_run
  ADD COLUMN notification_group_policy_id_snapshot VARCHAR(64) NULL
    AFTER notification_policy_snapshot,
  ADD COLUMN notification_chat_id_snapshot VARCHAR(128) NULL
    AFTER notification_group_policy_id_snapshot;
