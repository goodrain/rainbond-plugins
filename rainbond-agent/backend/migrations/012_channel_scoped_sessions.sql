-- 012_channel_scoped_sessions.sql
-- Expand the user singleton session slot into a trusted channel scope.
-- Existing rows receive web/default through the column defaults.

ALTER TABLE copilot_session
  ADD COLUMN channel VARCHAR(32) CHARACTER SET ascii NOT NULL DEFAULT 'web'
    AFTER user_id,
  ADD COLUMN conversation_key VARCHAR(191) CHARACTER SET ascii NOT NULL DEFAULT 'default'
    AFTER channel;

UPDATE copilot_session
SET channel = 'web', conversation_key = 'default'
WHERE channel = '' OR conversation_key = '';

ALTER TABLE copilot_session
  DROP INDEX uk_tenant_user,
  DROP INDEX idx_user_updated,
  ADD UNIQUE KEY uk_tenant_user_channel_conversation
    (tenant_id, user_id, channel, conversation_key),
  ADD KEY idx_user_channel_updated
    (tenant_id, user_id, channel, updated_at);
