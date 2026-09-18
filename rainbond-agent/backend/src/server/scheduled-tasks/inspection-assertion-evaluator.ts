import type {
  ScheduledTaskAssertion,
  ScheduledTaskAssertionEvaluation,
  ScheduledTaskAssertionResult,
  ScheduledTaskMetricRef,
  ScheduledTaskObservation,
} from "./inspection-assertion-types.js";

function sameValue(left: unknown, right: unknown): boolean {
  if (left === null || left === undefined || right === null || right === undefined) {
    return left === right;
  }
  return String(left).toLowerCase() === String(right).toLowerCase();
}

function compare(
  assertion: ScheduledTaskAssertion,
  actual: unknown,
  observation?: ScheduledTaskObservation
): boolean | null {
  if (
    assertion.unit &&
    observation?.unit &&
    assertion.unit.toLowerCase() !== observation.unit.toLowerCase()
  ) {
    return null;
  }

  const needsNumber = ["gt", "gte", "lt", "lte"].includes(assertion.operator);
  if (needsNumber || assertion.value_type === "number") {
    const actualNumber = Number(actual);
    const expectedNumber = Number(assertion.expected);
    if (!Number.isFinite(actualNumber) || !Number.isFinite(expectedNumber)) {
      return null;
    }
    if (needsNumber) {
      switch (assertion.operator) {
        case "gt":
          return actualNumber > expectedNumber;
        case "gte":
          return actualNumber >= expectedNumber;
        case "lt":
          return actualNumber < expectedNumber;
        case "lte":
          return actualNumber <= expectedNumber;
      }
    }
  }

  if (assertion.value_type === "boolean" && typeof actual !== "boolean") {
    return null;
  }

  switch (assertion.operator) {
    case "equals":
      return sameValue(actual, assertion.expected);
    case "not_equals":
      return !sameValue(actual, assertion.expected);
    case "in":
      return Array.isArray(assertion.expected)
        ? assertion.expected.some((item) => sameValue(actual, item))
        : sameValue(actual, assertion.expected);
    case "not_in":
      return Array.isArray(assertion.expected)
        ? !assertion.expected.some((item) => sameValue(actual, item))
        : !sameValue(actual, assertion.expected);
    case "exists":
      return actual !== undefined && actual !== null && actual !== "";
    case "not_exists":
      return actual === undefined || actual === null || actual === "";
    case "contains":
      return String(actual).includes(String(assertion.expected));
    case "not_contains":
      return !String(actual).includes(String(assertion.expected));
    default:
      return null;
  }
}

function formatExpected(expected: unknown): string {
  return Array.isArray(expected) ? expected.join("/") : String(expected);
}

function assertionMetricKey(assertion: ScheduledTaskAssertion): string {
  return assertion.metric_key || assertion.field;
}

function observationMetricKey(observation: ScheduledTaskObservation): string {
  return observation.metric_key || observation.field;
}

function severityPolicy(assertion: ScheduledTaskAssertion): "critical" | "warning" {
  if (assertion.severity_policy) return assertion.severity_policy;
  return assertion.severity === "high" ? "critical" : "warning";
}

function observationMatchesSelector(
  assertion: ScheduledTaskAssertion,
  observation: ScheduledTaskObservation
): boolean {
  const selector = assertion.selector;
  if (!selector) return true;
  if (selector.cluster && observation.subject_cluster !== selector.cluster) {
    return false;
  }
  if (selector.kind && observation.subject !== selector.kind) return false;
  if (selector.name && observation.subject_name !== selector.name) return false;
  if (
    selector.namespace &&
    observation.subject_namespace !== selector.namespace
  ) {
    return false;
  }
  if (selector.labels) {
    const labels = observation.labels || {};
    for (const [key, value] of Object.entries(selector.labels)) {
      if (labels[key] !== value) return false;
    }
  }
  if (selector.dimensions) {
    const dimensions = observation.dimensions || {};
    for (const [key, value] of Object.entries(selector.dimensions)) {
      if (dimensions[key] !== value) return false;
    }
  }
  return true;
}

function toMetricRef(observation: ScheduledTaskObservation): ScheduledTaskMetricRef {
  return {
    metric_ref_id:
      observation.metric_ref_id ||
      `${observation.source_event_sequence}:${observationMetricKey(observation)}`,
    event_sequence: observation.source_event_sequence,
    metric_key: observationMetricKey(observation),
    subject: {
      kind: observation.subject,
      uid: observation.subject_uid,
      name: observation.subject_name,
      namespace: observation.subject_namespace,
    },
    value: observation.actual,
    source_path: observation.source_path,
  };
}

interface UniqueObservation {
  key: string;
  observation: ScheduledTaskObservation;
  metricRefs: ScheduledTaskMetricRef[];
  ambiguous: boolean;
}

function dimensionsKey(dimensions: Record<string, string> | undefined): string {
  if (!dimensions) return "";
  return Object.entries(dimensions)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${value}`)
    .join(",");
}

function logicalMetricKey(observation: ScheduledTaskObservation): string {
  if (observation.logical_metric_id) return observation.logical_metric_id;
  const subject = [
    observation.subject_cluster || "",
    observation.subject_namespace || "",
    observation.subject_uid || observation.subject_name || "",
  ].join("/");
  const dimensions = dimensionsKey(observation.dimensions);
  const metricKey = observationMetricKey(observation);
  if (subject.replace(/\//g, "") || dimensions) {
    return `${metricKey}:${subject}:${dimensions}`;
  }
  return observation.metric_ref_id || `${observation.source_event_sequence}:${metricKey}`;
}

function uniqueObservations(
  observations: ScheduledTaskObservation[]
): UniqueObservation[] {
  const byKey = new Map<string, UniqueObservation>();
  for (const observation of observations) {
    const key = logicalMetricKey(observation);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, {
        key,
        observation,
        metricRefs: [toMetricRef(observation)],
        ambiguous: false,
      });
      continue;
    }
    existing.metricRefs.push(toMetricRef(observation));
    if (!sameValue(existing.observation.actual, observation.actual)) {
      existing.ambiguous = true;
    }
  }
  return [...byKey.values()];
}

function batchIsComplete(candidates: ScheduledTaskObservation[]): boolean {
  const batchAware = candidates.filter((item) => item.batch_id || item.batch_complete !== undefined);
  if (batchAware.length === 0) return true;
  return batchAware.every((item) => item.batch_complete !== false);
}

function firstObservation(items: UniqueObservation[]): ScheduledTaskObservation | undefined {
  return items[0]?.observation;
}

function allMetricRefs(items: UniqueObservation[]): ScheduledTaskMetricRef[] {
  return items.flatMap((item) => item.metricRefs);
}

function invalidUniqueObservation(items: UniqueObservation[]): UniqueObservation | undefined {
  return items.find((item) => item.ambiguous);
}

function chooseObservation(params: {
  assertion: ScheduledTaskAssertion;
  observations: ScheduledTaskObservation[];
}): {
  observation?: ScheduledTaskObservation;
  matched: boolean | null;
  message?: string;
  metricRefs: ScheduledTaskMetricRef[];
} {
  const metricKey = assertionMetricKey(params.assertion);
  const candidates = params.observations.filter(
    (item) =>
      observationMetricKey(item) === metricKey &&
      (item.quality || "observed") === "observed" &&
      observationMatchesSelector(params.assertion, item)
  );

  if (candidates.length === 0) {
    return { matched: null, metricRefs: [] };
  }

  const unique = uniqueObservations(candidates);
  const ambiguous = invalidUniqueObservation(unique);
  if (ambiguous) {
    return {
      observation: ambiguous.observation,
      matched: null,
      metricRefs: ambiguous.metricRefs,
      message: `同一指标对象 ${ambiguous.key} 出现多个不同实际值，无法确定应使用哪一个。`,
    };
  }

  const quantifier = params.assertion.quantifier || "single";
  if (quantifier === "single") {
    if (unique.length !== 1) {
      return {
        matched: null,
        metricRefs: allMetricRefs(unique),
        message: `匹配到多个实际值（${unique.length} 个），无法确定应使用哪一个。`,
      };
    }
    const [selected] = unique;
    const observation = selected.observation;
    return {
      observation,
      matched: compare(params.assertion, observation.actual, observation),
      metricRefs: selected.metricRefs,
    };
  }

  if (quantifier === "all") {
    const comparisons = unique.map((item) =>
      compare(params.assertion, item.observation.actual, item.observation)
    );
    if (comparisons.some((item) => item === false)) {
      return {
        observation: unique[comparisons.findIndex((item) => item === false)].observation,
        matched: false,
        metricRefs: allMetricRefs(unique),
      };
    }
    if (comparisons.some((item) => item === null) || !batchIsComplete(candidates)) {
      return {
        observation: firstObservation(unique),
        matched: null,
        metricRefs: allMetricRefs(unique),
        message: "匹配到批量指标，但结果不完整或存在无法比较的实际值。",
      };
    }
    return {
      observation: firstObservation(unique),
      matched: true,
      metricRefs: allMetricRefs(unique),
    };
  }

  if (quantifier === "any") {
    const comparisons = unique.map((item) =>
      compare(params.assertion, item.observation.actual, item.observation)
    );
    if (comparisons.some((item) => item === true)) {
      return {
        observation: unique[comparisons.findIndex((item) => item === true)].observation,
        matched: true,
        metricRefs: allMetricRefs(unique),
      };
    }
    if (comparisons.some((item) => item === null) || !batchIsComplete(candidates)) {
      return {
        observation: firstObservation(unique),
        matched: null,
        metricRefs: allMetricRefs(unique),
        message: "匹配到批量指标，但结果不完整或存在无法比较的实际值。",
      };
    }
    return {
      observation: firstObservation(unique),
      matched: false,
      metricRefs: allMetricRefs(unique),
    };
  }

  if (quantifier === "count") {
    const synthetic = {
      ...unique[0].observation,
      actual: unique.length,
      message: `匹配到 ${unique.length} 个 ${metricKey} 指标。`,
    };
    const matched = compare(params.assertion, unique.length, synthetic);
    if (matched === true && !batchIsComplete(candidates)) {
      return {
        observation: synthetic,
        matched: null,
        metricRefs: allMetricRefs(unique),
        message: "匹配到批量指标，但结果不完整，无法确认数量条件已满足。",
      };
    }
    if (
      matched === false &&
      !batchIsComplete(candidates) &&
      ["gt", "gte"].includes(params.assertion.operator)
    ) {
      return {
        observation: synthetic,
        matched: null,
        metricRefs: allMetricRefs(unique),
        message: "匹配到批量指标，但结果不完整，无法确认数量条件不满足。",
      };
    }
    return {
      observation: synthetic,
      matched,
      metricRefs: allMetricRefs(unique),
    };
  }

  if (quantifier === "max" || quantifier === "min") {
    const numeric = unique
      .map((item) => ({ item, value: Number(item.observation.actual) }))
      .filter((item) => Number.isFinite(item.value));
    if (numeric.length === 0) {
      return {
        matched: null,
        metricRefs: allMetricRefs(unique),
        message: "匹配到指标，但实际值不是有效数字。",
      };
    }
    const selected = numeric.reduce((acc, item) => {
      if (quantifier === "max") return item.value > acc.value ? item : acc;
      return item.value < acc.value ? item : acc;
    }, numeric[0]);
    const matched = compare(
      params.assertion,
      selected.item.observation.actual,
      selected.item.observation
    );
    if (matched === true && !batchIsComplete(candidates)) {
      return {
        observation: selected.item.observation,
        matched: null,
        metricRefs: allMetricRefs(unique),
        message: "匹配到批量指标，但结果不完整，无法确认聚合条件已满足。",
      };
    }
    return {
      observation: selected.item.observation,
      matched,
      metricRefs: selected.item.metricRefs,
    };
  }

  return { matched: null, metricRefs: allMetricRefs(unique) };
}

function buildMessage(
  assertion: ScheduledTaskAssertion,
  observation: ScheduledTaskObservation | undefined,
  matched: boolean | null
): string {
  if (!observation) {
    return `未获取到 ${assertion.description} 对应的实际状态。`;
  }
  if (matched === true) {
    return `${assertion.description}，实际为 ${String(observation.actual)}，符合期望。`;
  }
  if (matched === null) {
    return `${assertion.description}，实际为 ${String(observation.actual)}，无法确认是否符合期望。`;
  }
  return `${assertion.description}，期望 ${formatExpected(assertion.expected)}，实际为 ${String(observation.actual)}。`;
}

export function evaluateScheduledTaskAssertions(input: {
  assertions: ScheduledTaskAssertion[];
  observations: ScheduledTaskObservation[];
}): ScheduledTaskAssertionEvaluation {
  const assertionResults: ScheduledTaskAssertionResult[] = input.assertions.map(
    (assertion) => {
      const observation = input.observations.find(
        (item) => observationMetricKey(item) === assertionMetricKey(assertion)
      );
      const selected = chooseObservation({
        assertion,
        observations: input.observations,
      });
      const selectedObservation = selected.observation || observation;
      const matched = selected.matched;
      return {
        assertion_id: assertion.assertion_id,
        description: assertion.description,
        field: assertionMetricKey(assertion),
        operator: assertion.operator,
        expected: assertion.expected,
        actual: selectedObservation?.actual,
        matched,
        severity: assertion.severity,
        confidence: assertion.confidence,
        source_tool: selectedObservation?.source_tool,
        source_event_sequence: selectedObservation?.source_event_sequence,
        metric_refs: selected.metricRefs,
        message:
          selected.message ||
          buildMessage(assertion, selectedObservation, matched),
      };
    }
  );

  const hasCriticalFailure = assertionResults.some((item, index) => {
    const assertion = input.assertions[index];
    return item.matched === false && severityPolicy(assertion) === "critical";
  });
  if (hasCriticalFailure) {
    return {
      status: "abnormal",
      label: "异常",
      confidence: "high",
      reason: "实际状态不符合任务中的高风险判断标准。",
      assertionResults,
    };
  }

  const hasUnresolvedCritical = assertionResults.some((item, index) => {
    const assertion = input.assertions[index];
    return item.matched === null && severityPolicy(assertion) === "critical";
  });
  if (hasUnresolvedCritical) {
    return {
      status: "needs_confirmation",
      label: "需确认",
      confidence: "medium",
      reason: "高风险判断标准缺少足够结构化证据，无法确认巡检结论。",
      assertionResults,
    };
  }

  if (assertionResults.some((item) => item.matched === false)) {
    return {
      status: "warning",
      label: "风险",
      confidence: "medium",
      reason: "实际状态不符合任务中的部分判断标准。",
      assertionResults,
    };
  }

  if (assertionResults.some((item) => item.matched === null)) {
    return {
      status: "needs_confirmation",
      label: "需确认",
      confidence: "medium",
      reason: "未获取到足够的结构化结果，无法确认任务判断标准是否满足。",
      assertionResults,
    };
  }

  return {
    status: "normal",
    label: "正常",
    confidence: "high",
    reason: "结构化结果符合任务中的判断标准。",
    assertionResults,
  };
}
