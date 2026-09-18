ALTER TABLE copilot_kube_cluster_credential
  ADD COLUMN credential_profile ENUM('ops','readonly') NOT NULL DEFAULT 'ops' AFTER context_id,
  DROP INDEX uniq_region_context,
  ADD UNIQUE KEY uniq_region_context_profile (
    tenant_id,
    enterprise_id,
    region_name,
    context_id,
    credential_profile
  );
