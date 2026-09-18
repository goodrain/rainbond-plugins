import { createHash } from "node:crypto";
import type {
  AssertionFieldCatalogSnapshot,
  ScheduledTaskObservation,
  ScheduledTaskObservationProvenance,
} from "./inspection-assertion-types.js";

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, canonicalize(item)])
    );
  }
  return value;
}

function canonicalValue(value: unknown): string {
  const serialized = JSON.stringify(canonicalize(value));
  return serialized === undefined ? String(value) : serialized;
}

interface CanonicalizationResolution {
  value: unknown;
  deferred: boolean;
  candidateFieldRefIds: string[];
  catalogValidationError?: string;
}

function fieldCanonicalSemantics(field: {
  value_type: string;
  unit?: string;
  value_domain?: unknown[];
}): string {
  return canonicalValue({
    value_type: field.value_type,
    unit: field.unit || null,
    value_domain: field.value_domain
      ? [...field.value_domain].sort((left, right) =>
          canonicalValue(left).localeCompare(canonicalValue(right))
        )
      : null,
  });
}

function resolveCanonicalMetricActual(
  observation: ScheduledTaskObservation,
  fieldCatalogSnapshot?: AssertionFieldCatalogSnapshot
): CanonicalizationResolution {
  const value = observation.actual;
  const metricKey = observation.metric_key || observation.field;
  const metricFields =
    fieldCatalogSnapshot?.fields?.filter(
      (field) => field.metric_key === metricKey
    ) || [];
  const candidateFieldRefIds = metricFields
    .map((field) => field.field_ref_id)
    .filter((fieldRef): fieldRef is string => Boolean(fieldRef));
  const exactDefinition = observation.catalog_field_ref_id
    ? metricFields.find(
        (field) => field.field_ref_id === observation.catalog_field_ref_id
      )
    : undefined;
  const catalogValidationError = observation.catalog_field_ref_id && !exactDefinition
    ? `目录字段引用 ${observation.catalog_field_ref_id} 不存在于冻结快照，或与指标 ${String(
        metricKey
      )} 不匹配。`
    : undefined;
  const canonicalSemantics = new Set(
    metricFields.map(fieldCanonicalSemantics)
  );
  const definition = exactDefinition ||
    (!observation.catalog_field_ref_id && canonicalSemantics.size === 1
      ? metricFields[0]
      : undefined);
  const deferred =
    !observation.catalog_field_ref_id &&
    metricFields.length > 1 &&
    canonicalSemantics.size > 1;
  if (typeof value !== "string") {
    return {
      value: canonicalize(value),
      deferred,
      candidateFieldRefIds:
        deferred || catalogValidationError ? candidateFieldRefIds : [],
      catalogValidationError,
    };
  }
  const trimmed = value.trim();
  const canonicalDomainValue = definition?.value_domain?.find(
    (domainValue) =>
      typeof domainValue === "string" &&
      domainValue.toLowerCase() === trimmed.toLowerCase()
  );
  return {
    value:
      typeof canonicalDomainValue === "string"
        ? canonicalDomainValue
        : trimmed,
    deferred,
    candidateFieldRefIds:
      deferred || catalogValidationError ? candidateFieldRefIds : [],
    catalogValidationError,
  };
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function observationProvenance(
  observation: ScheduledTaskObservation
): ScheduledTaskObservationProvenance[] {
  if (observation.provenance?.length) return observation.provenance;
  return [
    {
      source_tool: observation.source_tool,
      event_sequence: observation.source_event_sequence,
      metric_ref_id: observation.metric_ref_id,
      source_path: observation.source_path,
    },
  ];
}

function mergeProvenance(
  groups: ScheduledTaskObservation[]
): ScheduledTaskObservationProvenance[] {
  const result: ScheduledTaskObservationProvenance[] = [];
  const seen = new Set<string>();
  for (const observation of groups) {
    for (const provenance of observationProvenance(observation)) {
      const identity = canonicalValue(provenance);
      if (seen.has(identity)) continue;
      seen.add(identity);
      result.push(provenance);
    }
  }
  return result;
}

function isSummaryObservation(observation: ScheduledTaskObservation): boolean {
  return observationProvenance(observation).some(
    (provenance) => !provenance.adapter_id
  );
}

function hasOrdinaryMetadataConflict(
  group: ScheduledTaskObservation[]
): boolean {
  const hasConflictingDefinedValues = (
    read: (observation: ScheduledTaskObservation) => unknown
  ): boolean => {
    const values = new Set(
      group
        .map(read)
        .filter((value) => value !== undefined)
        .map(canonicalValue)
    );
    return values.size > 1;
  };
  return (
    hasConflictingDefinedValues((item) => item.unit) ||
    hasConflictingDefinedValues((item) => item.value_type) ||
    hasConflictingDefinedValues(
      (item) => item.evidence_kind || "metric"
    ) ||
    hasConflictingDefinedValues((item) => item.batch_complete) ||
    hasConflictingDefinedValues((item) => item.subject_count) ||
    hasConflictingDefinedValues((item) => item.observed_subject_count) ||
    hasConflictingDefinedValues((item) => item.batch_metric_keys) ||
    hasConflictingDefinedValues((item) => item.batch_scope)
  );
}

function ordinaryPartitionSignature(
  group: ScheduledTaskObservation[]
): string[] {
  return [
    ...new Set(
      group.map((item) =>
        canonicalValue([
          item.unit ?? null,
          item.value_type ?? null,
          item.evidence_kind || "metric",
          item.batch_id ?? null,
          item.batch_complete ?? null,
          item.subject_count ?? null,
          item.observed_subject_count ?? null,
          item.batch_metric_keys || [],
          item.batch_scope || {},
        ])
      )
    ),
  ].sort();
}

function mergeObservationGroup(
  group: ScheduledTaskObservation[],
  options: {
    logicalMetricId: string;
    evidenceRefId?: string;
    evidenceCollision?: boolean;
    fieldCatalogSnapshot?: AssertionFieldCatalogSnapshot;
  }
): ScheduledTaskObservation {
  const primary = group.find(isSummaryObservation) || group[0];
  const canonicalValues = [
    ...new Set(
      group.map((item) =>
        canonicalValue(
          resolveCanonicalMetricActual(item, options.fieldCatalogSnapshot).value
        )
      )
    ),
  ];
  const conflict = canonicalValues.length > 1;
  const metadataConflict = hasOrdinaryMetadataConflict(group);
  const ambiguous = Boolean(
    options.evidenceCollision || conflict || metadataConflict
  );
  const valueDigest = digest(
    ambiguous ? canonicalValue(canonicalValues.sort()) : canonicalValues[0]
  );
  const batchCarrier =
    (primary.batch_id ? primary : undefined) ||
    group.find((observation) => observation.batch_id);
  const batchComplete = group.some(
    (observation) => observation.batch_complete === false
  )
    ? false
    : group.some((observation) => observation.batch_complete === true)
      ? true
      : undefined;
  const nonObservedQuality = group.find(
    (observation) =>
      observation.quality && observation.quality !== "observed"
  )?.quality;
  const identityConflictReason = group.find(
    (observation) => observation.identity_conflict_reason
  )?.identity_conflict_reason;
  const catalogValidationError = group.find(
    (observation) => observation.catalog_validation_error
  )?.catalog_validation_error;
  const canonicalizationDeferred = group.some(
    (observation) =>
      resolveCanonicalMetricActual(
        observation,
        options.fieldCatalogSnapshot
      ).deferred
  );
  const candidateCatalogFieldRefIds = [
    ...new Set(
      group.flatMap(
        (observation) =>
          resolveCanonicalMetricActual(
            observation,
            options.fieldCatalogSnapshot
          ).candidateFieldRefIds
      )
    ),
  ];
  const evidenceRefId =
    options.evidenceRefId ||
    primary.evidence_ref_id ||
    `evidence:${digest(
      canonicalValue([
        primary.source_event_sequence,
        options.logicalMetricId,
        valueDigest,
        ordinaryPartitionSignature(group),
      ])
    )}`;

  return {
    ...primary,
    logical_metric_id: options.logicalMetricId,
    evidence_ref_id: evidenceRefId,
    quality: ambiguous || identityConflictReason
      ? "ambiguous"
      : catalogValidationError
        ? "unsupported"
      : nonObservedQuality || primary.quality || "observed",
    batch_id: batchCarrier?.batch_id,
    batch_complete:
      ambiguous || identityConflictReason ? false : batchComplete,
    canonicalization_deferred: canonicalizationDeferred || undefined,
    candidate_catalog_field_ref_ids:
      candidateCatalogFieldRefIds.length > 0
        ? candidateCatalogFieldRefIds
        : undefined,
    identity_conflict_reason: identityConflictReason,
    catalog_validation_error: catalogValidationError,
    provenance: mergeProvenance([
      primary,
      ...group.filter((observation) => observation !== primary),
    ]),
    value_digest: valueDigest,
    message: options.evidenceCollision
      ? `证据引用 ${evidenceRefId} 的来源、值或逻辑指标不兼容，存在 evidence ref collision。`
      : metadataConflict
        ? `${primary.metric_key || primary.field} 的 observation metadata 存在冲突。`
      : identityConflictReason
        ? identityConflictReason
      : catalogValidationError
        ? catalogValidationError
      : conflict
        ? `${primary.metric_key || primary.field} 在同一对象上存在冲突值。`
        : primary.message,
  };
}

export function buildLogicalMetricId(
  observation: ScheduledTaskObservation,
  anonymousOccurrence?: number
): string {
  if (observation.evidence_kind === "batch") {
    return JSON.stringify([
      "batch",
      observation.batch_id || observation.metric_ref_id || "unknown",
      Object.entries(observation.batch_scope || {}).sort(([left], [right]) =>
        left.localeCompare(right)
      ),
    ]);
  }
  const metricKey = observation.metric_key || observation.field;
  const subjectIdentity = observation.subject_uid
    ? ["uid", observation.subject_uid]
    : observation.subject_name ||
        (observation.subject === "cluster" && observation.subject_cluster)
      ? [
          "coordinates",
          observation.subject_cluster || "",
          observation.subject || "",
          observation.subject_namespace ?? "",
          observation.subject_name || "",
        ]
      : [
          "anonymous",
          observation.subject || "",
          observation.source_path
            ? ["source_path", observation.source_path]
            : [
                "reference",
                observation.metric_ref_id ||
                  observation.evidence_ref_id ||
                  "unidentified",
                anonymousOccurrence ?? "unknown-occurrence",
              ],
        ];
  const dimensions = Object.entries(observation.dimensions || {}).sort(
    ([left], [right]) => left.localeCompare(right)
  );
  return JSON.stringify([metricKey, subjectIdentity, dimensions]);
}

export function deduplicateScheduledTaskObservations(
  items: ScheduledTaskObservation[],
  fieldCatalogSnapshot?: AssertionFieldCatalogSnapshot
): ScheduledTaskObservation[] {
  const prepared = items.map((item, index) => {
    const canonicalization = resolveCanonicalMetricActual(
      item,
      fieldCatalogSnapshot
    );
    return {
      ...item,
      logical_metric_id: buildLogicalMetricId(item, index),
      canonicalization_deferred:
        canonicalization.deferred || item.canonicalization_deferred || undefined,
      candidate_catalog_field_ref_ids: canonicalization.deferred
        ? canonicalization.candidateFieldRefIds
        : canonicalization.catalogValidationError
          ? canonicalization.candidateFieldRefIds
          : item.candidate_catalog_field_ref_ids,
      catalog_validation_error: canonicalization.catalogValidationError,
      quality: canonicalization.catalogValidationError
        ? "unsupported"
        : item.quality,
      message: canonicalization.catalogValidationError || item.message,
    };
  });
  const explicitRefGroups = new Map<string, ScheduledTaskObservation[]>();
  for (const item of prepared) {
    if (!item.evidence_ref_id) continue;
    const group = explicitRefGroups.get(item.evidence_ref_id) || [];
    group.push(item);
    explicitRefGroups.set(item.evidence_ref_id, group);
  }

  const afterEvidenceRefPass: ScheduledTaskObservation[] = [];
  const handledRefs = new Set<string>();
  for (const item of prepared) {
    const evidenceRefId = item.evidence_ref_id;
    if (!evidenceRefId) {
      afterEvidenceRefPass.push(item);
      continue;
    }
    if (handledRefs.has(evidenceRefId)) continue;
    handledRefs.add(evidenceRefId);
    const group = explicitRefGroups.get(evidenceRefId) || [item];
    if (group.length === 1) {
      afterEvidenceRefPass.push(item);
      continue;
    }
    const compatibilitySignatures = new Set(
      group.map((observation) =>
        canonicalValue([
          observation.source_event_sequence,
          observation.source_tool,
          observation.source_path || "",
          digest(
            canonicalValue(
              resolveCanonicalMetricActual(
                observation,
                fieldCatalogSnapshot
              ).value
            )
          ),
          observation.logical_metric_id || buildLogicalMetricId(observation),
          observation.unit || "",
          observation.value_type || "",
          observation.evidence_kind || "metric",
          observation.batch_id || "",
          observation.batch_complete ?? null,
          observation.batch_metric_keys || [],
          observation.batch_scope || {},
          observation.subject_count ?? null,
          observation.observed_subject_count ?? null,
          observation.catalog_field_ref_id || "",
          resolveCanonicalMetricActual(
            observation,
            fieldCatalogSnapshot
          ).catalogValidationError || "",
        ])
      )
    );
    const evidenceCollision = compatibilitySignatures.size > 1;
    const logicalMetricId = evidenceCollision
      ? JSON.stringify(["evidence_ref_collision", evidenceRefId])
      : group[0].logical_metric_id || buildLogicalMetricId(group[0]);
    afterEvidenceRefPass.push(
      mergeObservationGroup(group, {
        logicalMetricId,
        evidenceRefId,
        evidenceCollision,
        fieldCatalogSnapshot,
      })
    );
  }

  const groups = new Map<string, ScheduledTaskObservation[]>();
  const order: string[] = [];

  for (const item of afterEvidenceRefPass) {
    const logicalMetricId = item.logical_metric_id || buildLogicalMetricId(item);
    const canonicalization = resolveCanonicalMetricActual(
      item,
      fieldCatalogSnapshot
    );
    const groupId = JSON.stringify([
      item.source_event_sequence,
      logicalMetricId,
      canonicalization.catalogValidationError
        ? ["catalog_ref_invalid", item.catalog_field_ref_id || "unknown"]
        : item.catalog_field_ref_id
          ? ["catalog_ref_valid", item.catalog_field_ref_id]
          : "catalog_ref_unbound",
      canonicalization.deferred
        ? ["canonicalization_deferred", canonicalValue(canonicalization.value)]
        : "canonicalized",
    ]);
    if (!groups.has(groupId)) {
      groups.set(groupId, []);
      order.push(groupId);
    }
    groups.get(groupId)?.push(item);
  }

  return order.flatMap((groupId) => {
    const group = groups.get(groupId) || [];
    const definedBatchIds = new Set(
      group
        .map((observation) => observation.batch_id)
        .filter((batchId): batchId is string => Boolean(batchId))
    );
    const partitions: ScheduledTaskObservation[][] = [];
    if (definedBatchIds.size <= 1) {
      partitions.push(group);
    } else {
      const byBatchId = new Map<string, ScheduledTaskObservation[]>();
      for (const observation of group) {
        const key = observation.batch_id || "__unbound_batch__";
        const partition = byBatchId.get(key) || [];
        partition.push(observation);
        byBatchId.set(key, partition);
      }
      partitions.push(...byBatchId.values());
    }
    return partitions.map((partition) => {
      if (
        partition.length === 1 &&
        partition[0].logical_metric_id &&
        partition[0].evidence_ref_id &&
        partition[0].value_digest &&
        partition[0].provenance?.length
      ) {
        return partition[0];
      }
      const logicalMetricId =
        partition[0].logical_metric_id || buildLogicalMetricId(partition[0]);
      return mergeObservationGroup(partition, {
        logicalMetricId,
        fieldCatalogSnapshot,
      });
    });
  });
}
