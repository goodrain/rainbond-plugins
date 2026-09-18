-- Migration 025 introduced RainSkills CLI audit rows before Console timestamps
-- carried an explicit timezone. Those values represent Asia/Shanghai wall time,
-- but the UTC-configured Agent MySQL client stored them as UTC. Correct only the
-- already-imported external source; chat, Feishu, and scheduled task rows remain
-- untouched.
UPDATE copilot_operation_trace AS trace
INNER JOIN copilot_operation_log AS log
  ON log.tenant_id = trace.tenant_id
 AND log.operation_id = trace.operation_id
SET trace.created_at = DATE_SUB(trace.created_at, INTERVAL 8 HOUR)
WHERE log.source = 'rainskills_cli';

UPDATE copilot_operation_log
SET created_at = DATE_SUB(created_at, INTERVAL 8 HOUR),
    finished_at = CASE
      WHEN finished_at IS NULL THEN NULL
      ELSE DATE_SUB(finished_at, INTERVAL 8 HOUR)
    END
WHERE source = 'rainskills_cli';
