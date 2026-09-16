-- Migration: 004_create_gray_releases
-- Description: Create gray_releases table for tracking gray release records
-- Author: System
-- Date: 2024-01-29

-- Create gray_releases table
CREATE TABLE IF NOT EXISTS gray_releases (
    id BIGINT AUTO_INCREMENT PRIMARY KEY COMMENT 'Primary key',

    -- Workflow reference
    workflow_execution_id BIGINT COMMENT 'Associated workflow execution ID',
    workflow_name VARCHAR(255) NOT NULL COMMENT 'Workflow name',
    task_name VARCHAR(255) NOT NULL COMMENT 'Gray release task name',

    -- Application information
    app_id BIGINT NOT NULL COMMENT 'Original application ID',
    app_name VARCHAR(255) COMMENT 'Original application name',

    -- Team and region
    team_id VARCHAR(255) NOT NULL COMMENT 'Team ID',
    team_name VARCHAR(255) COMMENT 'Team name',
    region_name VARCHAR(255) NOT NULL COMMENT 'Region/cluster name',

    -- Template information
    template_id VARCHAR(255) NOT NULL COMMENT 'Application template ID',
    template_version VARCHAR(100) COMMENT 'Template version',

    -- Gray release specific information
    gray_app_id BIGINT COMMENT 'Gray application ID',
    gray_app_name VARCHAR(255) COMMENT 'Gray application name',
    domain_name VARCHAR(255) NOT NULL COMMENT 'Domain for gray release',
    gray_ratio INT NOT NULL COMMENT 'Gray ratio (0-100)',
    original_app_weight INT COMMENT 'Original app weight percentage',
    gray_app_weight INT COMMENT 'Gray app weight percentage',

    -- Status tracking
    status VARCHAR(50) NOT NULL DEFAULT 'active' COMMENT 'Status: active, completed, rolled_back, failed',
    last_gray_ratio INT COMMENT 'Last gray ratio before rollback or completion',

    -- Additional information
    market_name VARCHAR(255) COMMENT 'Market name (if installed from cloud)',
    install_from_cloud BOOLEAN DEFAULT FALSE COMMENT 'Whether installed from cloud market',

    -- Error handling
    error_message TEXT COMMENT 'Error message if failed',

    -- Time information
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP COMMENT 'Record creation timestamp',
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT 'Last update timestamp',
    completed_at TIMESTAMP NULL COMMENT 'Completion timestamp',

    -- Foreign key constraint
    FOREIGN KEY (workflow_execution_id) REFERENCES workflow_executions(id) ON DELETE SET NULL,

    -- Indexes
    INDEX idx_workflow_execution_id (workflow_execution_id),
    INDEX idx_workflow_name (workflow_name),
    INDEX idx_app_id (app_id),
    INDEX idx_gray_app_id (gray_app_id),
    INDEX idx_team_id (team_id),
    INDEX idx_region_name (region_name),
    INDEX idx_status (status),
    INDEX idx_domain_name (domain_name),
    INDEX idx_created_at (created_at),

    -- Unique constraint: one active gray release per app and domain
    UNIQUE KEY unique_active_gray (app_id, domain_name, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Gray release records for tracking active and historical gray releases';

-- Notes:
-- - Only records with gray_ratio < 100 should be inserted (non-full gray releases)
-- - status 'active' means the gray release is currently in progress
-- - status 'completed' means the gray release was promoted to full release (100%)
-- - status 'rolled_back' means the gray release was rolled back
-- - status 'failed' means the gray release failed
-- - The unique constraint ensures only one active gray release per app and domain
