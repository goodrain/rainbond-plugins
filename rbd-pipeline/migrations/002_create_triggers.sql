-- Migration: 002_create_triggers
-- Description: Create triggers table for storing workflow trigger configurations
-- Author: System
-- Date: 2024-01-26

-- Create triggers table
CREATE TABLE IF NOT EXISTS triggers (
    id BIGINT AUTO_INCREMENT PRIMARY KEY COMMENT 'Primary key',
    template_id BIGINT NOT NULL COMMENT 'Associated template ID (foreign key)',

    type VARCHAR(50) NOT NULL COMMENT 'Trigger type: schedule, template_version, webhook',
    name VARCHAR(255) NOT NULL COMMENT 'Trigger name',
    enabled BOOLEAN DEFAULT TRUE COMMENT 'Whether the trigger is enabled',

    -- Trigger configuration (JSON format, content varies by type)
    config JSON NOT NULL COMMENT 'Trigger configuration in JSON format',

    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP COMMENT 'Creation timestamp',
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT 'Last update timestamp',

    -- Foreign key constraint
    FOREIGN KEY (template_id) REFERENCES workflow_templates(id) ON DELETE CASCADE,

    -- Indexes
    INDEX idx_template_id (template_id),
    INDEX idx_type_enabled (type, enabled)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Workflow trigger configurations';

-- Example config JSON structures:
--
-- For type = "schedule":
-- {
--   "cron": "0 2 * * *",
--   "timezone": "Asia/Shanghai"
-- }
--
-- For type = "template_version":
-- {
--   "templateId": "tpl-001",
--   "autoTrigger": true
-- }
--
-- For type = "webhook":
-- {
--   "secret": "webhook-secret-token",
--   "allowedIPs": ["192.168.1.0/24"]
-- }
