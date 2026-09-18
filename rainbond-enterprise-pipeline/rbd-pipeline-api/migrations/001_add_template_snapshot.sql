-- 添加模板快照字段到 workflow_executions 表
-- 用于保存执行时的完整模板配置，避免模板更新或删除后丢失历史现场

-- MySQL
ALTER TABLE workflow_executions
ADD COLUMN template_snapshot JSON NOT NULL COMMENT '执行时的模板快照（完整配置）';

-- SQLite (如果使用 SQLite)
-- SQLite 不支持直接 ALTER TABLE ADD COLUMN，需要重建表：
--
-- CREATE TABLE workflow_executions_new (
--     id INTEGER PRIMARY KEY AUTOINCREMENT,
--     workflow_cr_name VARCHAR(255) UNIQUE NOT NULL,
--     template_id INTEGER NOT NULL,
--     template_snapshot TEXT NOT NULL,  -- JSON 存储为 TEXT
--     trigger_type VARCHAR(50) NOT NULL,
--     triggered_by VARCHAR(255),
--     phase VARCHAR(50) NOT NULL DEFAULT 'Pending',
--     current_stage INTEGER,
--     started_at TIMESTAMP,
--     completed_at TIMESTAMP,
--     log_path VARCHAR(500),
--     created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
--     updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
-- );
--
-- INSERT INTO workflow_executions_new
-- SELECT id, workflow_cr_name, template_id, '{}', trigger_type, triggered_by, phase,
--        current_stage, started_at, completed_at, log_path, created_at, updated_at
-- FROM workflow_executions;
--
-- DROP TABLE workflow_executions;
-- ALTER TABLE workflow_executions_new RENAME TO workflow_executions;

-- 注意：已存在的执行记录的 template_snapshot 字段会为空 JSON '{}'
-- 这些历史记录无法追溯原始配置，但不影响新的执行记录
