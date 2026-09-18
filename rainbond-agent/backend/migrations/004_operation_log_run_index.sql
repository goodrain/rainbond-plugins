SET @drop_uk_run := (
  SELECT IF(
    COUNT(*) > 0,
    'ALTER TABLE copilot_operation_log DROP INDEX uk_run',
    'SELECT 1'
  )
  FROM information_schema.statistics
  WHERE table_schema = DATABASE()
    AND table_name = 'copilot_operation_log'
    AND index_name = 'uk_run'
);
PREPARE drop_uk_run_stmt FROM @drop_uk_run;
EXECUTE drop_uk_run_stmt;
DEALLOCATE PREPARE drop_uk_run_stmt;

SET @create_idx_run_created := (
  SELECT IF(
    COUNT(*) = 0,
    'CREATE INDEX idx_run_created ON copilot_operation_log (tenant_id, run_id, created_at)',
    'SELECT 1'
  )
  FROM information_schema.statistics
  WHERE table_schema = DATABASE()
    AND table_name = 'copilot_operation_log'
    AND index_name = 'idx_run_created'
);
PREPARE create_idx_run_created_stmt FROM @create_idx_run_created;
EXECUTE create_idx_run_created_stmt;
DEALLOCATE PREPARE create_idx_run_created_stmt;
