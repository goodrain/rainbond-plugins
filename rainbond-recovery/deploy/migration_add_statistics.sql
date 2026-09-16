-- Migration: Add statistics columns to backups table
-- Date: 2026-01-09
-- Description: Add user_count, plugin_count, config_group_count, and gateway_rule_count columns to backups table

-- Add user_count column
ALTER TABLE backups
ADD COLUMN user_count INT DEFAULT 0 COMMENT '用户数量';

-- Add plugin_count column
ALTER TABLE backups
ADD COLUMN plugin_count INT DEFAULT 0 COMMENT '插件数量';

-- Add config_group_count column
ALTER TABLE backups
ADD COLUMN config_group_count INT DEFAULT 0 COMMENT '配置组数量';

-- Add gateway_rule_count column
ALTER TABLE backups
ADD COLUMN gateway_rule_count INT DEFAULT 0 COMMENT '网关规则数量';
