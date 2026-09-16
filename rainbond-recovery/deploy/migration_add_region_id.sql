-- Migration: Add region_id and target_region_id columns
-- Date: 2026-01-09
-- Description: Add region_id to backups table and target_region_id to restore_tasks table for multi-cluster support

-- Add region_id column to backups table
ALTER TABLE backups
ADD COLUMN region_id VARCHAR(64) DEFAULT '' COMMENT '集群ID（Region UUID）';

-- Add index for region_id
ALTER TABLE backups
ADD INDEX idx_region_id (region_id);

-- Add target_region_id column to restore_tasks table
ALTER TABLE restore_tasks
ADD COLUMN target_region_id VARCHAR(64) DEFAULT '' COMMENT '目标集群ID（Region UUID）';

-- Add index for target_region_id
ALTER TABLE restore_tasks
ADD INDEX idx_target_region_id (target_region_id);
