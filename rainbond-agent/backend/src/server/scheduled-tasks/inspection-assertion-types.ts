import type { ScheduledTaskInspectionStatus } from "./inspection-result-analyzer.js";

export type ScheduledTaskAssertionSubject =
  | "component"
  | "app"
  | "team"
  | "cluster"
  | "pod"
  | "port"
  | "workload"
  | "resource"
  | "unknown";

export type ScheduledTaskAssertionOperator =
  | "equals"
  | "not_equals"
  | "in"
  | "not_in"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "exists"
  | "not_exists"
  | "contains"
  | "not_contains";

export type ScheduledTaskResultMode = "assertion" | "report";
export type ScheduledTaskJsonPrimitive = string | number | boolean | null;
export type ScheduledTaskJsonValue =
  | ScheduledTaskJsonPrimitive
  | ScheduledTaskJsonValue[]
  | { [key: string]: ScheduledTaskJsonValue };
export type ScheduledTaskReadonlyJsonValue =
  | ScheduledTaskJsonPrimitive
  | readonly ScheduledTaskReadonlyJsonValue[]
  | { readonly [key: string]: ScheduledTaskReadonlyJsonValue };
export type ScheduledTaskAssertionValueType =
  | "string"
  | "number"
  | "boolean"
  | "object";
export type ScheduledTaskAssertionQuantifier =
  | "single"
  | "all"
  | "any"
  | "count"
  | "max"
  | "min";
export type ScheduledTaskAssertionSeverityPolicy = "critical" | "warning";
export type ScheduledTaskAssertionExtractionStatus =
  | "compiling"
  | "resolved"
  | "unresolved"
  | "manual_confirmation_required";

export interface ScheduledTaskAssertionExtractionSnapshot {
  [key: string]: ScheduledTaskJsonValue | undefined;
  status: ScheduledTaskAssertionExtractionStatus;
  compiler_version?: string;
  catalog_snapshot_id?: string;
  warnings?: string[];
  extracted_at?: string;
  contract_hash?: string;
  compile_request_id?: string;
  requested_enabled?: boolean;
  source?: "rule" | "llm" | "health_profile" | "manual" | "mixed" | "report";
}
export type ScheduledTaskMetricQuality =
  | "observed"
  | "not_found"
  | "unsupported"
  | "ambiguous"
  | "stale";

export interface ScheduledTaskAssertionSelector {
  cluster?: string;
  namespace?: string;
  kind?: string;
  name?: string;
  labels?: Record<string, string>;
  dimensions?: Record<string, string>;
}

export interface ScheduledTaskAssertion {
  schema_version?: 1 | 2;
  field_catalog_version?: string;
  catalog_snapshot_id?: string;
  catalog_field_ref_id?: string;
  assertion_id: string;
  subject: ScheduledTaskAssertionSubject;
  field: string;
  metric_key?: string;
  value_type?: ScheduledTaskAssertionValueType;
  unit?: string;
  selector?: ScheduledTaskAssertionSelector;
  quantifier?: ScheduledTaskAssertionQuantifier;
  operator: ScheduledTaskAssertionOperator;
  expected: unknown;
  severity: "high" | "medium" | "low";
  severity_policy?: ScheduledTaskAssertionSeverityPolicy;
  confidence: "high" | "medium" | "low";
  extraction_confidence?: "high" | "medium" | "low";
  extraction_status?: ScheduledTaskAssertionExtractionStatus;
  confirmed_at?: string;
  source: "rule" | "llm" | "health_profile" | "manual";
  prompt_evidence?: string;
  description: string;
}

export interface ScheduledTaskMetricSubject {
  kind?: string;
  uid?: string;
  cluster?: string;
  name?: string;
  namespace?: string | null;
}

export interface ScheduledTaskMetricRef {
  metric_ref_id: string;
  event_sequence: number;
  metric_key: string;
  subject?: ScheduledTaskMetricSubject;
  value: unknown;
  source_path?: string;
}

export interface ScheduledTaskObservationProvenance {
  source_tool: string;
  event_sequence: number;
  metric_ref_id?: string;
  source_path?: string;
  adapter_id?: string;
}

export interface ScheduledTaskObservation {
  evidence_kind?: "metric" | "batch";
  subject: string;
  subject_uid?: string;
  subject_name?: string;
  subject_namespace?: string | null;
  subject_cluster?: string;
  field: string;
  metric_key?: string;
  metric_ref_id?: string;
  catalog_field_ref_id?: string;
  canonicalization_deferred?: boolean;
  candidate_catalog_field_ref_ids?: string[];
  identity_conflict_reason?: string;
  catalog_validation_error?: string;
  logical_metric_id?: string;
  evidence_ref_id?: string;
  labels?: Record<string, string>;
  dimensions?: Record<string, string>;
  actual: unknown;
  value_type?: ScheduledTaskAssertionValueType;
  unit?: string;
  observed_at?: string;
  quality?: ScheduledTaskMetricQuality;
  batch_id?: string;
  batch_complete?: boolean;
  batch_metric_keys?: string[];
  batch_scope?: Record<string, string>;
  subject_count?: number;
  observed_subject_count?: number;
  provenance?: ScheduledTaskObservationProvenance[];
  value_digest?: string;
  source_path?: string;
  source_tool: string;
  source_event_sequence: number;
  message: string;
}

export interface ScheduledTaskSummaryMetric {
  schema_version?: string;
  metric_id?: string;
  evidence_ref_id?: string;
  metric_key?: string;
  field_ref_id?: string;
  subject?: string | ScheduledTaskMetricSubject;
  subject_uid?: string;
  subject_cluster?: string;
  subject_name?: string;
  subject_namespace?: string | null;
  dimensions?: Record<string, string>;
  batch_id?: string;
  batch_complete?: boolean;
  subject_count?: number;
  observed_subject_count?: number;
  continue?: string;
  continuation?: string;
  field?: string;
  value?: unknown;
  actual?: unknown;
  type?: "string" | "number" | "boolean" | "object";
  value_type?: "string" | "number" | "boolean" | "object";
  unit?: string;
  observed_at?: string;
  quality?: ScheduledTaskMetricQuality;
  message?: string;
  source_path?: string;
}

export interface AssertionFieldCatalogSnapshotField {
  field_ref_id?: string;
  metric_key: string;
  subject: ScheduledTaskAssertionSubject;
  value_type: ScheduledTaskAssertionValueType;
  unit?: string;
  allowed_operators: ScheduledTaskAssertionOperator[];
  allowed_quantifiers: ScheduledTaskAssertionQuantifier[];
  value_domain?: ScheduledTaskJsonValue[];
  source_catalog_version?: string;
  quality?: "current" | "legacy";
}

export interface AssertionFieldCatalogSnapshot {
  snapshot_id: string;
  catalog_version: string;
  fields: AssertionFieldCatalogSnapshotField[];
}

export interface ScheduledTaskAssertionResult {
  assertion_id: string;
  description: string;
  field: string;
  operator: ScheduledTaskAssertionOperator;
  expected: unknown;
  actual?: unknown;
  matched: boolean | null;
  severity: "high" | "medium" | "low";
  confidence: "high" | "medium" | "low";
  source_tool?: string;
  source_event_sequence?: number;
  metric_refs?: ScheduledTaskMetricRef[];
  message: string;
}

export interface ScheduledTaskAssertionEvaluation {
  status: ScheduledTaskInspectionStatus;
  label: string;
  confidence: "high" | "medium" | "low";
  reason: string;
  assertionResults: ScheduledTaskAssertionResult[];
}
