import { evaluateScheduledTaskAssertions } from "./inspection-assertion-evaluator.js";
import type {
  ScheduledTaskAssertion,
  ScheduledTaskAssertionEvaluation,
  ScheduledTaskMetricRef,
  ScheduledTaskObservation,
} from "./inspection-assertion-types.js";
import type { ScheduledTaskSanitizedEvidence } from "./inspection-evidence-sanitizer.js";

export interface ScheduledTaskAiJudgeClaim {
  assertion_id: string;
  proposed_match: boolean | null;
  evidence_ref_ids: string[];
  explanation?: string;
  actual?: unknown;
}

export interface ScheduledTaskAiJudgeClaims {
  schema_version: 2;
  claims: ScheduledTaskAiJudgeClaim[];
  missing_evidence?: string[];
  advisory_status?: "normal" | "abnormal" | "warning" | "needs_confirmation";
  reason?: string;
  confidence?: "high" | "medium" | "low";
}

export interface ValidatedScheduledTaskJudgeClaims {
  claims: ScheduledTaskAiJudgeClaim[];
  observations: ScheduledTaskObservation[];
  evaluation: ScheduledTaskAssertionEvaluation;
}

export type ScheduledTaskJudgeClaimValidationResult =
  | ValidatedScheduledTaskJudgeClaims
  | { invalidReason: string };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function sameValue(left: unknown, right: unknown): boolean {
  if (left === null || left === undefined || right === null || right === undefined) {
    return left === right;
  }
  return String(left).toLowerCase() === String(right).toLowerCase();
}

function isAdvisoryStatus(
  value: unknown
): value is ScheduledTaskAiJudgeClaims["advisory_status"] {
  return (
    value === "normal" ||
    value === "abnormal" ||
    value === "warning" ||
    value === "needs_confirmation"
  );
}

function normalizeClaim(raw: unknown): ScheduledTaskAiJudgeClaim | { invalidReason: string } {
  const record = asRecord(raw);
  if (!record || typeof record.assertion_id !== "string") {
    return { invalidReason: "AI Judge claim 缺少 assertion_id。" };
  }
  if (
    typeof record.proposed_match !== "boolean" &&
    record.proposed_match !== null
  ) {
    return { invalidReason: `AI Judge claim ${record.assertion_id} 缺少 proposed_match。` };
  }
  if (!Array.isArray(record.evidence_ref_ids)) {
    return { invalidReason: `AI Judge claim ${record.assertion_id} 缺少 evidence_ref_ids。` };
  }
  const evidenceRefIds = record.evidence_ref_ids.filter(
    (item): item is string => typeof item === "string" && item.trim().length > 0
  );
  if (evidenceRefIds.length !== record.evidence_ref_ids.length) {
    return { invalidReason: `AI Judge claim ${record.assertion_id} 包含无效 evidence_ref_id。` };
  }
  return {
    assertion_id: record.assertion_id,
    proposed_match: record.proposed_match,
    evidence_ref_ids: evidenceRefIds,
    explanation:
      typeof record.explanation === "string"
        ? record.explanation.slice(0, 500)
        : undefined,
    actual: Object.prototype.hasOwnProperty.call(record, "actual")
      ? record.actual
      : undefined,
  };
}

export function parseScheduledTaskJudgeClaims(
  parsed: unknown
): ScheduledTaskAiJudgeClaims | { invalidReason: string } {
  const record = asRecord(parsed);
  if (!record || record.schema_version !== 2 || !Array.isArray(record.claims)) {
    return { invalidReason: "AI Judge 输出不是有效 claims JSON schema。" };
  }
  const claims: ScheduledTaskAiJudgeClaim[] = [];
  for (const raw of record.claims) {
    const claim = normalizeClaim(raw);
    if ("invalidReason" in claim) return claim;
    claims.push(claim);
  }
  return {
    schema_version: 2,
    claims,
    missing_evidence: Array.isArray(record.missing_evidence)
      ? record.missing_evidence.filter((item): item is string => typeof item === "string")
      : undefined,
    advisory_status: isAdvisoryStatus(record.advisory_status)
      ? record.advisory_status
      : undefined,
    reason: typeof record.reason === "string" ? record.reason.slice(0, 1000) : undefined,
    confidence:
      record.confidence === "high" ||
      record.confidence === "medium" ||
      record.confidence === "low"
        ? record.confidence
        : undefined,
  };
}

function evidenceToObservation(
  evidence: ScheduledTaskSanitizedEvidence
): ScheduledTaskObservation {
  return {
    subject: evidence.subject?.kind || "unknown",
    subject_uid: evidence.subject?.uid,
    subject_cluster: evidence.subject?.cluster,
    subject_name: evidence.subject?.name,
    subject_namespace: evidence.subject?.namespace,
    field: evidence.metric_key,
    metric_key: evidence.metric_key,
    metric_ref_id: evidence.metric_ref_id,
    evidence_ref_id: evidence.evidence_ref_id,
    actual: evidence.value,
    quality: "observed",
    value_digest: evidence.value_digest,
    source_path: evidence.source_path,
    source_tool: "ai_judge_evidence",
    source_event_sequence: evidence.event_sequence,
    message: evidence.message || `${evidence.metric_key} = ${String(evidence.value)}`,
  };
}

function evidenceToMetricRef(
  evidence: ScheduledTaskSanitizedEvidence
): ScheduledTaskMetricRef {
  return {
    metric_ref_id: evidence.metric_ref_id,
    event_sequence: evidence.event_sequence,
    metric_key: evidence.metric_key,
    subject: evidence.subject,
    value: evidence.value,
    source_path: evidence.source_path,
  };
}

export function validateScheduledTaskJudgeClaims(input: {
  claims: ScheduledTaskAiJudgeClaims;
  assertions: ScheduledTaskAssertion[];
  evidence: ScheduledTaskSanitizedEvidence[];
}): ScheduledTaskJudgeClaimValidationResult {
  const assertionIds = input.assertions.map((item) => item.assertion_id);
  const expectedSet = new Set(assertionIds);
  const seenClaims = new Set<string>();

  if (input.claims.claims.length !== assertionIds.length) {
    return { invalidReason: "AI Judge claim 数量与待判定断言数量不一致。" };
  }

  const evidenceByRef = new Map(
    input.evidence.flatMap((item) => [
      [item.evidence_ref_id, item] as const,
      [item.metric_ref_id, item] as const,
    ])
  );
  const selectedEvidence = new Map<string, ScheduledTaskSanitizedEvidence>();

  for (const claim of input.claims.claims) {
    if (!expectedSet.has(claim.assertion_id)) {
      return { invalidReason: `AI Judge 引用了未知断言 ${claim.assertion_id}。` };
    }
    if (seenClaims.has(claim.assertion_id)) {
      return { invalidReason: `AI Judge 重复返回断言 ${claim.assertion_id}。` };
    }
    seenClaims.add(claim.assertion_id);

    if (claim.proposed_match !== null && claim.evidence_ref_ids.length === 0) {
      return { invalidReason: `AI Judge 断言 ${claim.assertion_id} 缺少证据引用。` };
    }

    for (const evidenceRefId of claim.evidence_ref_ids) {
      const evidence = evidenceByRef.get(evidenceRefId);
      if (!evidence) {
        return { invalidReason: `AI Judge 引用了无法验证的 evidence_ref_id ${evidenceRefId}。` };
      }
      selectedEvidence.set(evidence.evidence_ref_id, evidence);
      if (claim.actual !== undefined && !sameValue(claim.actual, evidence.value)) {
        return {
          invalidReason: `AI Judge 断言 ${claim.assertion_id} 的 actual 与引用证据不一致。`,
        };
      }
    }
  }

  for (const assertionId of assertionIds) {
    if (!seenClaims.has(assertionId)) {
      return { invalidReason: `AI Judge 缺少断言 ${assertionId} 的 claim。` };
    }
  }

  const observations = [...selectedEvidence.values()].map(evidenceToObservation);
  const evaluation = evaluateScheduledTaskAssertions({
    assertions: input.assertions,
    observations,
  });

  return {
    claims: input.claims.claims,
    observations,
    evaluation: {
      ...evaluation,
      assertionResults: evaluation.assertionResults.map((result) => {
        const claim = input.claims.claims.find(
          (item) => item.assertion_id === result.assertion_id
        );
        const refs = (claim?.evidence_ref_ids || [])
          .map((refId) => evidenceByRef.get(refId))
          .filter(Boolean)
          .map((evidence) => evidenceToMetricRef(evidence as ScheduledTaskSanitizedEvidence));
        return {
          ...result,
          metric_refs: refs.length > 0 ? refs : result.metric_refs,
          message: claim?.explanation || result.message,
        };
      }),
    },
  };
}
