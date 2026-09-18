import type { ScheduledTaskRunEventRecord } from "../stores/scheduled-task-store.js";
import type {
  AssertionFieldCatalogSnapshot,
  ScheduledTaskMetricQuality,
  ScheduledTaskMetricSubject,
  ScheduledTaskObservation,
  ScheduledTaskSummaryMetric,
} from "./inspection-assertion-types.js";
import {
  applyScheduledTaskMetricAdapters,
  resolveScheduledTaskAdapterSubjectBundle,
  type ScheduledTaskResolvedSubjectBundle,
} from "./inspection-metric-adapter-registry.js";
import { deduplicateScheduledTaskObservations } from "./inspection-observation-deduplicator.js";

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readString(value: unknown): string {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return String(value);
  return "";
}

function extractStructuredContent(event: ScheduledTaskRunEventRecord): Record<string, unknown> | null {
  const data = event.eventData || {};
  const outputSummary = asRecord(data.output_summary);
  const fromSummary = asRecord(outputSummary?.structuredContent);
  if (fromSummary) return fromSummary;
  const output = asRecord(data.output);
  const fromOutput = asRecord(output?.structuredContent);
  if (fromOutput) return fromOutput;
  return null;
}

function readToolName(event: ScheduledTaskRunEventRecord): string {
  const data = event.eventData || {};
  return readString(data.tool_name || data.toolName) || event.eventType;
}

function readSummaryMetricActual(metric: Record<string, unknown>): unknown {
  if ("value" in metric) return metric.value;
  if ("actual" in metric) return metric.actual;
  return undefined;
}

function readMetricQuality(value: unknown): ScheduledTaskMetricQuality {
  return value === "not_found" ||
    value === "unsupported" ||
    value === "ambiguous" ||
    value === "stale" ||
    value === "observed"
    ? value
    : "observed";
}

function readMetricSubject(metric: ScheduledTaskSummaryMetric): {
  kind: string;
  uid?: string;
  cluster?: string;
  name?: string;
  namespace?: string | null;
} {
  const raw = metric.subject;
  if (typeof raw === "string" && raw.trim()) {
    return {
      kind: raw.trim(),
      uid: readString(metric.subject_uid) || undefined,
      cluster: readString(metric.subject_cluster) || undefined,
      name: readString(metric.subject_name) || undefined,
      namespace:
        metric.subject_namespace === null
          ? null
          : readString(metric.subject_namespace) || undefined,
    };
  }
  const subject = asRecord(raw) as ScheduledTaskMetricSubject | null;
  if (subject) {
    return {
      kind: readString(subject.kind) || "resource",
      uid: readString(subject.uid) || readString(metric.subject_uid) || undefined,
      cluster:
        readString(subject.cluster) ||
        readString(metric.subject_cluster) ||
        undefined,
      name: readString(subject.name) || readString(metric.subject_name) || undefined,
      namespace:
        subject.namespace === null || metric.subject_namespace === null
          ? null
          : readString(subject.namespace) ||
            readString(metric.subject_namespace) ||
            undefined,
    };
  }
  return {
    kind: readString(metric.subject_name) ? "resource" : "resource",
    uid: readString(metric.subject_uid) || undefined,
    cluster: readString(metric.subject_cluster) || undefined,
    name: readString(metric.subject_name) || undefined,
    namespace:
      metric.subject_namespace === null
        ? null
        : readString(metric.subject_namespace) || undefined,
  };
}

function readMetricKey(metric: ScheduledTaskSummaryMetric): string {
  return readString(metric.metric_key) || readString(metric.field);
}

function readSubjectCluster(
  structured: Record<string, unknown>,
  targetContext?: Record<string, unknown>
): string | undefined {
  return (
    readString(
      structured.context_id ||
        structured.contextId ||
        structured.region_name ||
        structured.regionName ||
        structured.cluster
    ) ||
    readString(
      targetContext?.context_id ||
        targetContext?.contextId ||
        targetContext?.region_name ||
        targetContext?.regionName ||
        targetContext?.cluster
    ) ||
    undefined
  );
}

function mapSummaryMetrics(
  structured: Record<string, unknown>,
  event: ScheduledTaskRunEventRecord,
  sourceTool: string
): ScheduledTaskObservation[] {
  const metrics = structured.summary_metrics;
  if (!Array.isArray(metrics)) return [];
  const observations: ScheduledTaskObservation[] = [];
  for (const [index, item] of metrics.entries()) {
    const metric = asRecord(item) as (ScheduledTaskSummaryMetric & Record<string, unknown>) | null;
    if (!metric) {
      continue;
    }
    const metricKey = readMetricKey(metric);
    if (!metricKey) continue;
    const actual = readSummaryMetricActual(metric);
    if (actual === undefined || actual === null) continue;
    const quality = readMetricQuality(metric.quality);
    if (quality !== "observed") continue;
    const subject = readMetricSubject(metric);
    const metricId = readString(metric.metric_id) || String(index);
    const metricRefId = `${event.sequence}:${metricId}`;
    const sourcePath =
      readString(metric.source_path) ||
      `/summary_metrics/${index}/${"value" in metric ? "value" : "actual"}`;
    observations.push({
      subject: subject.kind || "resource",
      subject_uid: subject.uid,
      subject_cluster: subject.cluster,
      subject_name: subject.name,
      subject_namespace: subject.namespace,
      field: metricKey,
      metric_key: metricKey,
      metric_ref_id: metricRefId,
      catalog_field_ref_id: readString(metric.field_ref_id) || undefined,
      evidence_ref_id: readString(metric.evidence_ref_id) || undefined,
      dimensions: metric.dimensions,
      actual,
      value_type:
        metric.type ||
        (metric.value_type === "string" ||
        metric.value_type === "number" ||
        metric.value_type === "boolean" ||
        metric.value_type === "object"
          ? metric.value_type
          : undefined),
      unit: metric.unit,
      observed_at: readString(metric.observed_at) || event.createdAt,
      quality,
      batch_id:
        readString(metric.batch_id) || readString(structured.batch_id) || undefined,
      batch_complete: (() => {
        const metadata = asRecord(structured.metadata);
        const continuation = readString(
          metric.continue ||
            metric.continuation ||
            structured.continue ||
            structured.continuation ||
            metadata?.continue
        );
        if (continuation) return false;
        return typeof metric.batch_complete === "boolean"
          ? metric.batch_complete
          : typeof structured.batch_complete === "boolean"
            ? structured.batch_complete
            : undefined;
      })(),
      subject_count:
        Number.isInteger(metric.subject_count) && Number(metric.subject_count) >= 0
          ? Number(metric.subject_count)
          : undefined,
      observed_subject_count:
        Number.isInteger(metric.observed_subject_count) &&
        Number(metric.observed_subject_count) >= 0
          ? Number(metric.observed_subject_count)
          : undefined,
      provenance: [
        {
          source_tool: sourceTool,
          event_sequence: event.sequence,
          metric_ref_id: metricRefId,
          source_path: sourcePath,
        },
      ],
      source_path: sourcePath,
      source_tool: sourceTool,
      source_event_sequence: event.sequence,
      message:
        readString(metric.message) ||
        `${metricKey} 实际值为 ${String(actual)}`,
    });
  }
  return observations;
}

function mapSummaryBatches(
  structured: Record<string, unknown>,
  event: ScheduledTaskRunEventRecord,
  sourceTool: string
): ScheduledTaskObservation[] {
  if (!Array.isArray(structured.summary_batches)) return [];
  const observations: ScheduledTaskObservation[] = [];
  for (const [index, item] of structured.summary_batches.entries()) {
    const batch = asRecord(item);
    if (!batch) continue;
    const batchId = readString(batch.batch_id);
    const metricKeys = Array.isArray(batch.batch_metric_keys)
      ? batch.batch_metric_keys
          .map((metricKey) => readString(metricKey))
          .filter(Boolean)
      : [];
    if (!batchId || typeof batch.batch_complete !== "boolean") continue;
    const rawScope = asRecord(batch.scope) || {};
    const scope = Object.fromEntries(
      Object.entries(rawScope)
        .map(([key, value]) => [key, readString(value)] as const)
        .filter((entry): entry is [string, string] => Boolean(entry[1]))
    );
    const continuation = readString(batch.continue || batch.continuation);
    const batchComplete = continuation ? false : batch.batch_complete;
    const subjectCount =
      Number.isInteger(batch.subject_count) && Number(batch.subject_count) >= 0
        ? Number(batch.subject_count)
        : undefined;
    const observedSubjectCount =
      Number.isInteger(batch.observed_subject_count) &&
      Number(batch.observed_subject_count) >= 0
        ? Number(batch.observed_subject_count)
        : undefined;
    const metricRefId = `${event.sequence}:batch:${batchId}`;
    const sourcePath = `/summary_batches/${index}`;
    observations.push({
      evidence_kind: "batch",
      subject: "batch",
      subject_cluster:
        scope.cluster || readSubjectCluster(structured),
      subject_namespace: scope.namespace,
      subject_name: batchId,
      field: "inspection.batch",
      metric_ref_id: metricRefId,
      actual: {
        batch_metric_keys: metricKeys,
        scope,
        subject_count: subjectCount,
        observed_subject_count: observedSubjectCount,
      },
      value_type: "object",
      observed_at: event.createdAt,
      quality: "observed",
      batch_id: batchId,
      batch_complete: batchComplete,
      batch_metric_keys: metricKeys,
      batch_scope: scope,
      subject_count: subjectCount,
      observed_subject_count: observedSubjectCount,
      dimensions: scope,
      provenance: [
        {
          source_tool: sourceTool,
          event_sequence: event.sequence,
          metric_ref_id: metricRefId,
          source_path: sourcePath,
        },
      ],
      source_path: sourcePath,
      source_tool: sourceTool,
      source_event_sequence: event.sequence,
      message: batchComplete
        ? `批次 ${batchId} 已完整观测。`
        : `批次 ${batchId} 仍有后续数据。`,
    });
  }
  return observations;
}

export function mapScheduledTaskObservations(
  events: ScheduledTaskRunEventRecord[] = [],
  targetContext?: Record<string, unknown>,
  fieldCatalogSnapshot?: AssertionFieldCatalogSnapshot
): ScheduledTaskObservation[] {
  const observations: ScheduledTaskObservation[] = [];

  for (const event of events) {
    if (event.eventType !== "tool.finished") continue;
    const structured = extractStructuredContent(event);
    if (!structured) continue;
    const sourceTool = readToolName(event);
    observations.push(...mapSummaryBatches(structured, event, sourceTool));
    const summaryObservations = mapSummaryMetrics(
      structured,
      event,
      sourceTool
    );
    observations.push(...summaryObservations);
    const subjectBundles = new Map<
      string,
      ScheduledTaskResolvedSubjectBundle
    >();
    const ambiguousSubjectMetrics = new Set<string>();
    const summaryByMetric = new Map<string, ScheduledTaskObservation[]>();
    for (const observation of summaryObservations) {
      const metricKey = observation.metric_key || observation.field;
      const candidates = summaryByMetric.get(metricKey) || [];
      candidates.push(observation);
      summaryByMetric.set(metricKey, candidates);
    }
    for (const [metricKey, candidates] of summaryByMetric) {
      if (candidates.length !== 1) {
        const structuredCluster = readSubjectCluster(structured);
        for (const candidate of candidates) {
          candidate.subject_cluster =
            candidate.subject_cluster || structuredCluster;
        }
        ambiguousSubjectMetrics.add(metricKey);
        continue;
      }
      const bundle = resolveScheduledTaskAdapterSubjectBundle({
        metricKey,
        sourceTool,
        structured,
        targetContext,
        summaryObservation: candidates[0],
        requireSingleObject: true,
      });
      if (!bundle) {
        candidates[0].subject_cluster =
          candidates[0].subject_cluster || readSubjectCluster(structured);
        continue;
      }
      candidates[0].subject = bundle.kind;
      candidates[0].subject_uid = bundle.uid;
      candidates[0].subject_cluster = bundle.cluster;
      candidates[0].subject_namespace = bundle.namespace;
      candidates[0].subject_name = bundle.name;
      candidates[0].identity_conflict_reason = bundle.identityConflictReason;
      if (bundle.identityConflictReason) {
        candidates[0].quality = "ambiguous";
        candidates[0].message = bundle.identityConflictReason;
      }
      subjectBundles.set(metricKey, bundle);
    }
    observations.push(
      ...applyScheduledTaskMetricAdapters({
        structured,
        sourceTool,
        eventSequence: event.sequence,
        observedAt: event.createdAt,
        targetContext,
        subjectBundles,
        ambiguousSubjectMetrics,
      })
    );

    const ports = structured.ports;
    if (Array.isArray(ports)) {
      const service = asRecord(structured.service);
      const component = asRecord(structured.component);
      const componentBundle =
        subjectBundles.get("component.status") ||
        resolveScheduledTaskAdapterSubjectBundle({
          metricKey: "component.status",
          sourceTool,
          structured,
          targetContext,
          requireSingleObject: true,
        });
      const componentSubjectUid =
        componentBundle?.uid ||
        readString(service?.service_uid || component?.uid) ||
        undefined;
      const componentSubjectName =
        componentBundle?.name ||
        readString(
          service?.service_id ||
            service?.service_cname ||
            service?.service_alias ||
            component?.name
        ) ||
        undefined;
      for (const [portIndex, item] of ports.entries()) {
        const port = asRecord(item);
        if (!port) continue;
        const containerPort = readString(port.container_port || port.port || port.containerPort);
        if (!containerPort) continue;
        if (typeof port.is_inner_service === "boolean") {
          observations.push({
            subject: "component",
            subject_uid: componentSubjectUid,
            subject_cluster:
              componentBundle?.cluster ||
              readSubjectCluster(structured, targetContext),
            subject_name: componentSubjectName,
            subject_namespace: componentBundle?.namespace,
            identity_conflict_reason:
              componentBundle?.identityConflictReason,
            field: `component.port.${containerPort}.inner_service`,
            metric_key: `component.port.${containerPort}.inner_service`,
            metric_ref_id: `${event.sequence}:component.port.${containerPort}.inner_service`,
            actual: port.is_inner_service,
            value_type: "boolean",
            observed_at: event.createdAt,
            quality: componentBundle?.identityConflictReason
              ? "ambiguous"
              : "observed",
            source_path: `/ports/${portIndex}/is_inner_service`,
            source_tool: sourceTool,
            source_event_sequence: event.sequence,
            message:
              componentBundle?.identityConflictReason ||
              `${containerPort} 端口对内访问为 ${port.is_inner_service}`,
          });
        }
        if (typeof port.is_outer_service === "boolean") {
          observations.push({
            subject: "component",
            subject_uid: componentSubjectUid,
            subject_cluster:
              componentBundle?.cluster ||
              readSubjectCluster(structured, targetContext),
            subject_name: componentSubjectName,
            subject_namespace: componentBundle?.namespace,
            identity_conflict_reason:
              componentBundle?.identityConflictReason,
            field: `component.port.${containerPort}.outer_service`,
            metric_key: `component.port.${containerPort}.outer_service`,
            metric_ref_id: `${event.sequence}:component.port.${containerPort}.outer_service`,
            actual: port.is_outer_service,
            value_type: "boolean",
            observed_at: event.createdAt,
            quality: componentBundle?.identityConflictReason
              ? "ambiguous"
              : "observed",
            source_path: `/ports/${portIndex}/is_outer_service`,
            source_tool: sourceTool,
            source_event_sequence: event.sequence,
            message:
              componentBundle?.identityConflictReason ||
              `${containerPort} 端口对外访问为 ${port.is_outer_service}`,
          });
        }
      }
    }
  }

  return deduplicateScheduledTaskObservations(
    observations,
    fieldCatalogSnapshot
  );
}
