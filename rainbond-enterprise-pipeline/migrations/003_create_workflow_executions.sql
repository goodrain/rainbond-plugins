-- Migration: 003_create_workflow_executions
-- Description: Create workflow_executions table for indexing workflow execution records
-- Author: System
-- Date: 2024-01-26

-- Create workflow_executions table
CREATE TABLE IF NOT EXISTS workflow_executions (
    id BIGINT AUTO_INCREMENT PRIMARY KEY COMMENT 'Primary key',
    workflow_cr_name VARCHAR(255) UNIQUE NOT NULL COMMENT 'Workflow CR name in Kubernetes',
    template_id BIGINT NOT NULL COMMENT 'Associated template ID (foreign key)',

    -- Execution information
    trigger_type VARCHAR(50) NOT NULL COMMENT 'Trigger type: manual, schedule, template_version, webhook',
    triggered_by VARCHAR(255) COMMENT 'Triggering user or source',

    -- Status information (synced from Workflow CR)
    phase VARCHAR(50) NOT NULL DEFAULT 'Pending' COMMENT 'Execution phase: Pending, Running, Succeeded, Failed, Cancelled',
    current_stage INT COMMENT 'Current stage index',

    -- Time information
    started_at TIMESTAMP NULL COMMENT 'Start time',
    completed_at TIMESTAMP NULL COMMENT 'Completion time',

    -- Log storage path
    log_path VARCHAR(500) COMMENT 'Object storage log path (e.g., s3://logs/workflows/exec-xxx/executor.log)',

    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP COMMENT 'Record creation timestamp',
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT 'Last update timestamp',

    -- Foreign key constraint
    FOREIGN KEY (template_id) REFERENCES workflow_templates(id),

    -- Indexes
    INDEX idx_workflow_cr_name (workflow_cr_name),
    INDEX idx_template_id (template_id),
    INDEX idx_phase (phase),
    INDEX idx_started_at (started_at),
    INDEX idx_trigger_type (trigger_type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Workflow execution history index';

-- Note: The detailed execution status (stages, tasks) is stored in Kubernetes Workflow CR.
-- This table serves as an index for quick queries and historical records.
