-- Feishu is an enterprise-scoped entrypoint. Team and region are selected per
-- query and validated by Rainbond Console instead of being fixed at bind time.

ALTER TABLE copilot_feishu_binding_code
  MODIFY COLUMN team_name VARCHAR(64) NULL;

ALTER TABLE copilot_feishu_user_binding
  MODIFY COLUMN team_name VARCHAR(64) NULL;

UPDATE copilot_feishu_binding_code
SET team_name = NULL, region_name = NULL;

UPDATE copilot_feishu_user_binding
SET team_name = NULL, region_name = NULL;
