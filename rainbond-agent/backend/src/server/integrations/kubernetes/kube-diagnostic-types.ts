export type KubernetesDiagnosticStatus =
  | "healthy"
  | "root_cause_confirmed"
  | "root_cause_probable"
  | "blocked_by_missing_capability"
  | "blocked_by_kube_api"
  | "node_host_layer_unobservable"
  | "insufficient_evidence";

export interface KubernetesResourceRef {
  kind: string;
  name: string;
  namespace?: string;
  uid?: string;
}

export interface KubernetesDiagnosticEvidence {
  id: string;
  source: "condition" | "event" | "status" | "log" | "metric" | "probe";
  resource: KubernetesResourceRef;
  observed_at: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface KubernetesDiagnosticFinding {
  code: string;
  severity: "critical" | "warning" | "info";
  confidence: "confirmed" | "probable" | "possible";
  resource: KubernetesResourceRef;
  message: string;
  evidence_refs: string[];
  remediation_class: "automatic" | "approval_required" | "manual" | "unsupported";
}

export interface KubernetesDiagnosticReport {
  context_id: string;
  status: KubernetesDiagnosticStatus;
  summary: string;
  impact: string[];
  findings: KubernetesDiagnosticFinding[];
  evidence: KubernetesDiagnosticEvidence[];
  excluded_causes: string[];
  capability_gaps: string[];
  proposed_repairs: Array<Record<string, unknown>>;
  manual_checks: string[];
  verification: Record<string, unknown> | null;
  truncated: boolean;
  checked_scopes: string[];
}
