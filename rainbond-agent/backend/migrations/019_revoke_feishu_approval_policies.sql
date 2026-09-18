UPDATE copilot_approval_policy
SET revoked_at = CURRENT_TIMESTAMP(3)
WHERE source = 'feishu'
  AND revoked_at IS NULL;
