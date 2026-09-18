-- Allow durable delivery of the interactive /clear confirmation card.

ALTER TABLE copilot_feishu_outbox
  MODIFY COLUMN operation ENUM(
    'reply_text',
    'reply_card',
    'create_card',
    'update_card'
  ) NOT NULL;
