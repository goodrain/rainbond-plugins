import { createHash } from "node:crypto";
import type {
  ScheduledTaskMetricRef,
  ScheduledTaskObservation,
} from "./inspection-assertion-types.js";

export interface ScheduledTaskSanitizedEvidence {
  evidence_ref_id: string;
  metric_ref_id: string;
  metric_key: string;
  value: unknown;
  value_digest: string;
  subject?: ScheduledTaskMetricRef["subject"];
  event_sequence: number;
  source_path?: string;
  message?: string;
}

function metricKey(observation: ScheduledTaskObservation): string {
  return observation.metric_key || observation.field;
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(",")}]`;
  }
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
    .join(",")}}`;
}

export function digestScheduledTaskEvidenceValue(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

function metricRefId(observation: ScheduledTaskObservation): string {
  return (
    observation.metric_ref_id ||
    observation.evidence_ref_id ||
    `${observation.source_event_sequence}:${metricKey(observation)}`
  );
}

function evidenceRefId(observation: ScheduledTaskObservation): string {
  return observation.evidence_ref_id || metricRefId(observation);
}

function truncateText(value: string | undefined, maxLength: number): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (trimmed.length <= maxLength) return trimmed;
  return `${trimmed.slice(0, maxLength)}...`;
}

export function sanitizeScheduledTaskJudgeEvidence(
  observations: ScheduledTaskObservation[]
): ScheduledTaskSanitizedEvidence[] {
  const result: ScheduledTaskSanitizedEvidence[] = [];
  const seen = new Set<string>();
  for (const observation of observations) {
    if ((observation.quality || "observed") !== "observed") continue;
    const valueDigest =
      observation.value_digest ||
      digestScheduledTaskEvidenceValue(observation.actual);
    const evidenceRef = evidenceRefId(observation);
    if (seen.has(evidenceRef)) continue;
    seen.add(evidenceRef);
    result.push({
      evidence_ref_id: evidenceRef,
      metric_ref_id: metricRefId(observation),
      metric_key: metricKey(observation),
      value: observation.actual,
      value_digest: valueDigest,
      subject: {
        kind: observation.subject,
        uid: observation.subject_uid,
        cluster: observation.subject_cluster,
        name: observation.subject_name,
        namespace: observation.subject_namespace,
      },
      event_sequence: observation.source_event_sequence,
      source_path: observation.source_path,
      message: truncateText(observation.message, 300),
    });
  }
  return result;
}
