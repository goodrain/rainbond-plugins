-- Migration: 001_create_workflow_templates
-- Description: Create workflow_templates table for storing pipeline template definitions
-- Author: System
-- Date: 2024-01-26

-- Create workflow_templates table
CREATE TABLE IF NOT EXISTS workflow_templates (
    id BIGINT AUTO_INCREMENT PRIMARY KEY COMMENT 'Primary key',
    uuid VARCHAR(36) UNIQUE NOT NULL COMMENT 'Template UUID (globally unique identifier)',
    name VARCHAR(255) NOT NULL COMMENT 'Template name',
    description TEXT COMMENT 'Template description',

    -- Pipeline definition (JSON format storing stages array)
    stages JSON NOT NULL COMMENT 'Stage definitions in JSON format',

    -- Metadata
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP COMMENT 'Creation timestamp',
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT 'Last update timestamp',
    created_by VARCHAR(255) COMMENT 'Creator user ID or name',

    -- Soft delete
    deleted_at TIMESTAMP NULL DEFAULT NULL COMMENT 'Soft delete timestamp',

    -- Indexes
    INDEX idx_uuid (uuid),
    INDEX idx_name (name),
    INDEX idx_created_at (created_at),
    INDEX idx_deleted_at (deleted_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Workflow pipeline templates';

-- Example stages JSON structure:
-- [
--   {
--     "name": "开发环境部署",
--     "taskLayout": "parallel",
--     "tasks": [
--       {
--         "type": "deploy",
--         "name": "部署前端",
--         "config": {
--           "team": "team-1",
--           "templateId": "template-2",
--           "applicationName": "frontend-web"
--         }
--       }
--     ]
--   }
-- ]
