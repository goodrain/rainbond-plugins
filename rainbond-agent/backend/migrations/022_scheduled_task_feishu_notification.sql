-- Persist scheduled-task notification policy and freeze it per run.

ALTER TABLE copilot_scheduled_task
  ADD COLUMN notification_policy ENUM(
    'record_only',
    'always',
    'attention_required'
  ) NOT NULL DEFAULT 'record_only' AFTER approval_policy;

ALTER TABLE copilot_scheduled_task_run
  ADD COLUMN notification_policy_snapshot ENUM(
    'record_only',
    'always',
    'attention_required'
  ) NOT NULL DEFAULT 'record_only' AFTER inspection_judge_attempt_id;

ALTER TABLE copilot_feishu_outbox
  MODIFY COLUMN operation ENUM(
    'reply_text',
    'reply_card',
    'create_card',
    'update_card',
    'send_card'
  ) NOT NULL;
