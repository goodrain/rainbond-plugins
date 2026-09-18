import type { ServerChatClient } from "../runtime/server-llm-executor.js";
import { BadRequestError } from "../errors.js";
import {
  buildAssertionFieldCatalogSnapshot,
  buildAssertionFieldCatalogPrompt,
  findAssertionFieldDefinition,
  isAllowedAssertionOperator,
  SCHEDULED_TASK_ASSERTION_FIELD_CATALOG_VERSION,
  SCHEDULED_TASK_ASSERTION_SCHEMA_VERSION,
} from "./inspection-assertion-field-catalog.js";
import type {
  ScheduledTaskAssertion,
  ScheduledTaskAssertionOperator,
  ScheduledTaskAssertionQuantifier,
  ScheduledTaskAssertionSeverityPolicy,
  ScheduledTaskAssertionSubject,
  ScheduledTaskObservation,
} from "./inspection-assertion-types.js";

export const SCHEDULED_TASK_ASSERTION_COMPILER_VERSION = "2.0.0";
export const SCHEDULED_TASK_ASSERTION_LLM_TIMEOUT_MS = 5_000;

function hasTargetContext(context: Record<string, unknown> | undefined): boolean {
  return Boolean(context && Object.keys(context).length > 0);
}

function hasComponentTarget(context: Record<string, unknown> | undefined): boolean {
  if (!context) return false;
  return [
    "component_id",
    "componentId",
    "component_alias",
    "componentAlias",
    "service_id",
    "serviceId",
    "service_alias",
    "serviceAlias",
  ].some((key) => {
    const value = context[key];
    return typeof value === "string" ? value.trim() : value !== undefined && value !== null;
  });
}

function includesAny(text: string, keywords: string[]): boolean {
  const normalized = text.toLowerCase();
  return keywords.some((keyword) => normalized.includes(keyword.toLowerCase()));
}

function createAssertion(input: {
  id: string;
  subject: ScheduledTaskAssertionSubject;
  field: string;
  quantifier?: ScheduledTaskAssertionQuantifier;
  operator: ScheduledTaskAssertionOperator;
  expected: unknown;
  severity?: "high" | "medium" | "low";
  severityPolicy?: ScheduledTaskAssertionSeverityPolicy;
  confidence?: "high" | "medium" | "low";
  source?: "rule" | "llm" | "manual";
  promptEvidence?: string;
  description: string;
}): ScheduledTaskAssertion {
  const definition = findAssertionFieldDefinition(input.field);
  const catalogSnapshot = definition
    ? buildAssertionFieldCatalogSnapshot([definition.metricKey || definition.field])
    : undefined;
  const severity = input.severity || "high";
  const confidence = input.confidence || "high";
  return {
    schema_version: SCHEDULED_TASK_ASSERTION_SCHEMA_VERSION,
    field_catalog_version: SCHEDULED_TASK_ASSERTION_FIELD_CATALOG_VERSION,
    catalog_snapshot_id: catalogSnapshot?.snapshot_id,
    assertion_id: input.id,
    subject: input.subject,
    field: input.field,
    metric_key: input.field,
    value_type: input.quantifier === "count" ? "number" : definition?.valueType,
    unit: input.quantifier === "count" ? undefined : definition?.unit,
    quantifier: input.quantifier || "single",
    operator: input.operator,
    expected: input.expected,
    severity,
    severity_policy:
      input.severityPolicy || (severity === "high" ? "critical" : "warning"),
    confidence,
    extraction_confidence: confidence,
    extraction_status: "resolved",
    source: input.source || "rule",
    prompt_evidence: input.promptEvidence,
    description: input.description,
  };
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(",")}}`;
}

function assertionSemanticKey(assertion: ScheduledTaskAssertion): string {
  const metricKey =
    findAssertionFieldDefinition(assertion.metric_key || assertion.field)?.metricKey ||
    assertion.metric_key ||
    assertion.field;
  return [
    assertion.catalog_field_ref_id || "",
    metricKey,
    canonicalJson(assertion.selector || {}),
    assertion.quantifier || "single",
    assertion.operator,
  ].join("|");
}

const sourcePriority: Record<ScheduledTaskAssertion["source"], number> = {
  llm: 1,
  health_profile: 2,
  rule: 3,
  manual: 4,
};

export function mergeScheduledTaskAssertions(
  ...groups: ScheduledTaskAssertion[][]
): ScheduledTaskAssertion[] {
  const merged = new Map<string, ScheduledTaskAssertion>();
  for (const assertion of groups.flat()) {
    const key = assertionSemanticKey(assertion);
    const current = merged.get(key);
    if (!current || sourcePriority[assertion.source] > sourcePriority[current.source]) {
      merged.set(key, assertion);
    }
  }
  return ensureUniqueAssertionIds([...merged.values()]);
}

function stableStringHash(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function ensureUniqueAssertionIds(
  assertions: ScheduledTaskAssertion[]
): ScheduledTaskAssertion[] {
  const used = new Set<string>();
  return assertions.map((assertion) => {
    const requested = String(assertion.assertion_id || "").trim();
    if (requested && !used.has(requested)) {
      used.add(requested);
      return requested === assertion.assertion_id
        ? assertion
        : { ...assertion, assertion_id: requested };
    }
    const base = `ast_${assertion.source}_${stableStringHash(assertionSemanticKey(assertion))}`;
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${base}_${suffix}`;
      suffix += 1;
    }
    used.add(candidate);
    return { ...assertion, assertion_id: candidate };
  });
}

function normalizePercent(value: string): number {
  return Number(value.replace("%", "").trim());
}

function extractThresholdAssertion(prompt: string): ScheduledTaskAssertion[] {
  const normalized = prompt.replace(/\s+/g, "");
  const match = normalized.match(/(\d+(?:\.\d+)?)%?/);
  if (!match) return [];
  const threshold = normalizePercent(match[1]);
  if (!Number.isFinite(threshold)) return [];

  const field = includesAny(normalized, ["磁盘", "disk"])
    ? "node.disk.usage_percent"
    : includesAny(normalized, ["内存", "memory"])
      ? "node.memory.usage_percent"
      : includesAny(normalized, ["cpu", "CPU"])
        ? "node.cpu.usage_percent"
        : "";
  if (!field) return [];

  const definition = findAssertionFieldDefinition(field);
  if (!definition) return [];

  if (includesAny(normalized, ["不超过", "小于等于", "低于等于", "<=", "≤"])) {
    return [
      createAssertion({
        id: `ast_${field.replace(/\W+/g, "_")}_lte_${threshold}`,
        subject: definition.subject,
        field,
        quantifier: "max",
        operator: "lte",
        expected: threshold,
        promptEvidence: match[0],
        description: `${definition.label}应不超过 ${threshold}%`,
      }),
    ];
  }

  if (includesAny(normalized, ["超过", "高于", "大于", "超出", ">", "是否超"])) {
    return [
      createAssertion({
        id: `ast_${field.replace(/\W+/g, "_")}_lte_${threshold}`,
        subject: definition.subject,
        field,
        quantifier: "max",
        operator: "lte",
        expected: threshold,
        promptEvidence: match[0],
        description: `${definition.label}应不超过 ${threshold}%`,
      }),
    ];
  }

  if (includesAny(normalized, ["低于", "小于", "少于", "<"])) {
    return [
      createAssertion({
        id: `ast_${field.replace(/\W+/g, "_")}_lt_${threshold}`,
        subject: definition.subject,
        field,
        quantifier: "max",
        operator: "lt",
        expected: threshold,
        promptEvidence: match[0],
        description: `${definition.label}应低于 ${threshold}%`,
      }),
    ];
  }

  return [];
}

function extractComponentStatusAssertion(
  prompt: string,
  targetContext?: Record<string, unknown>
): ScheduledTaskAssertion[] {
  if (!hasComponentTarget(targetContext)) return [];

  if (
    includesAny(prompt, [
      "是否关闭",
      "是否是关闭",
      "是否已关闭",
      "是否停止",
      "是否已停止",
      "关闭状态",
      "停止状态",
      "stopped",
      "closed",
    ])
  ) {
    return [
      createAssertion({
        id: "ast_component_status_closed",
        subject: "component",
        field: "component.status",
        operator: "in",
        expected: ["closed", "stopped"],
        promptEvidence: prompt,
        description: "组件应处于关闭状态",
      }),
    ];
  }

  if (
    includesAny(prompt, [
      "正常运行",
      "是否正常",
      "是否健康",
      "运行是否正常",
      "健康状态",
      "健康巡检",
      "running",
      "ready",
    ])
  ) {
    return [
      createAssertion({
        id: "ast_component_status_running",
        subject: "component",
        field: "component.status",
        operator: "in",
        expected: ["running", "ready", "healthy"],
        promptEvidence: prompt,
        description: "组件应处于运行状态",
      }),
    ];
  }

  return [];
}

export function extractScheduledTaskAssertions(input: {
  prompt: string;
  targetContext?: Record<string, unknown>;
}): ScheduledTaskAssertion[] {
  const prompt = String(input.prompt || "").trim();
  if (!prompt || !hasTargetContext(input.targetContext)) return [];
  return [
    ...extractComponentStatusAssertion(prompt, input.targetContext),
    ...extractThresholdAssertion(prompt),
  ];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseJsonValue(content: string): unknown {
  const trimmed = content.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const source = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(source);
  } catch {
    const objectMatch = source.match(/\{[\s\S]*\}/);
    if (!objectMatch) return null;
    try {
      return JSON.parse(objectMatch[0]);
    } catch {
      return null;
    }
  }
}

function normalizeConfidence(value: unknown): "high" | "medium" | "low" {
  return value === "low" || value === "medium" || value === "high"
    ? value
    : "medium";
}

function normalizeSelector(
  value: unknown
): ScheduledTaskAssertion["selector"] | undefined | null {
  if (value === undefined) return undefined;
  const record = asRecord(value);
  if (!record) return null;
  if (Object.keys(record).length === 0) return null;
  const supportedKeys = new Set(["kind", "name", "namespace"]);
  if (Object.keys(record).some((key) => !supportedKeys.has(key))) return null;
  const selector: NonNullable<ScheduledTaskAssertion["selector"]> = {};
  for (const key of ["kind", "name", "namespace"] as const) {
    if (record[key] === undefined) continue;
    if (typeof record[key] !== "string") return null;
    const normalized = record[key].trim();
    if (!normalized) return null;
    selector[key] = normalized;
  }
  return Object.keys(selector).length > 0 ? selector : undefined;
}

function valueMatchesType(
  value: unknown,
  valueType: "string" | "number" | "boolean" | "object"
): boolean {
  if (valueType === "number") return typeof value === "number" && Number.isFinite(value);
  if (valueType === "object") {
    return Boolean(value && typeof value === "object" && !Array.isArray(value));
  }
  return typeof value === valueType;
}

function isAllowedExpectedValue(params: {
  expected: unknown;
  operator: ScheduledTaskAssertionOperator;
  quantifier: ScheduledTaskAssertionQuantifier;
  definition: NonNullable<ReturnType<typeof findAssertionFieldDefinition>>;
}): boolean {
  if (params.quantifier === "count") {
    return (
      ["equals", "not_equals", "gt", "gte", "lt", "lte"].includes(
        params.operator
      ) &&
      typeof params.expected === "number" &&
      Number.isInteger(params.expected) &&
      params.expected >= 0
    );
  }
  if (params.operator === "exists" || params.operator === "not_exists") return true;
  const expectedType = params.definition.valueType;
  const values =
    params.operator === "in" || params.operator === "not_in"
      ? Array.isArray(params.expected)
        ? params.expected
        : null
      : [params.expected];
  if (!values || values.length === 0) return false;
  if (!values.every((value) => valueMatchesType(value, expectedType))) return false;
  if (!params.definition.valueDomain) return true;
  return values.every((value) =>
    params.definition.valueDomain?.some(
      (domainValue) => canonicalJson(domainValue) === canonicalJson(value)
    )
  );
}

function isAllowedOperatorForQuantifier(params: {
  field: string;
  operator: ScheduledTaskAssertionOperator;
  quantifier: ScheduledTaskAssertionQuantifier;
}): boolean {
  return params.quantifier === "count"
    ? ["equals", "not_equals", "gt", "gte", "lt", "lte"].includes(
        params.operator
      )
    : isAllowedAssertionOperator(params.field, params.operator);
}

function normalizeOperator(value: unknown): ScheduledTaskAssertionOperator | "" {
  const raw = typeof value === "string" ? value.trim() : "";
  const aliases: Record<string, ScheduledTaskAssertionOperator> = {
    eq: "equals",
    "==": "equals",
    "=": "equals",
    ne: "not_equals",
    neq: "not_equals",
    "!=": "not_equals",
    "<>": "not_equals",
    greater_than: "gt",
    greaterthan: "gt",
    more_than: "gt",
    morethan: "gt",
    less_than: "lt",
    lessthan: "lt",
    greater_than_or_equal: "gte",
    greaterthanorequal: "gte",
    greater_or_equal: "gte",
    ge: "gte",
    ">=": "gte",
    "≥": "gte",
    less_than_or_equal: "lte",
    lessthanorequal: "lte",
    less_or_equal: "lte",
    le: "lte",
    "<=": "lte",
    "≤": "lte",
  };
  const operator = aliases[raw.toLowerCase()] || raw;
  return [
    "equals",
    "not_equals",
    "in",
    "not_in",
    "gt",
    "gte",
    "lt",
    "lte",
    "exists",
    "not_exists",
    "contains",
    "not_contains",
  ].includes(operator)
    ? (operator as ScheduledTaskAssertionOperator)
    : "";
}

function normalizeExpectedValue(params: {
  expected: unknown;
  operator: ScheduledTaskAssertionOperator;
}): unknown {
  if (
    (params.operator === "in" || params.operator === "not_in") &&
    !Array.isArray(params.expected)
  ) {
    return [params.expected];
  }
  return params.expected;
}

function normalizeQuantifier(value: unknown): ScheduledTaskAssertionQuantifier | undefined {
  if (value === undefined) return undefined;
  const raw = typeof value === "string" ? value.trim().toLowerCase() : value;
  return raw === "single" ||
    raw === "all" ||
    raw === "any" ||
    raw === "count" ||
    raw === "max" ||
    raw === "min"
    ? raw
    : undefined;
}

function defaultLlmQuantifier(params: {
  definition: NonNullable<ReturnType<typeof findAssertionFieldDefinition>>;
  operator: ScheduledTaskAssertionOperator;
}): ScheduledTaskAssertionQuantifier {
  if (
    params.definition.valueType === "number" &&
    ["gt", "gte", "lt", "lte"].includes(params.operator) &&
    params.definition.allowedQuantifiers.includes("max")
  ) {
    return "max";
  }
  return params.definition.allowedQuantifiers.includes("single")
    ? "single"
    : params.definition.allowedQuantifiers[0] || "single";
}

function normalizeLlmQuantifier(params: {
  value: unknown;
  definition: NonNullable<ReturnType<typeof findAssertionFieldDefinition>>;
  operator: ScheduledTaskAssertionOperator;
}): ScheduledTaskAssertionQuantifier {
  const normalized = normalizeQuantifier(params.value);
  if (
    normalized &&
    params.definition.allowedQuantifiers.includes(normalized) &&
    isAllowedOperatorForQuantifier({
      field: params.definition.metricKey || params.definition.field,
      operator: params.operator,
      quantifier: normalized,
    })
  ) {
    return normalized;
  }
  return defaultLlmQuantifier({
    definition: params.definition,
    operator: params.operator,
  });
}

export function parseScheduledTaskAssertionsFromLlmContent(
  content: string
): ScheduledTaskAssertion[] {
  const parsed = parseJsonValue(content);
  const parsedRecord = asRecord(parsed);
  const rawAssertions = Array.isArray(parsedRecord?.assertions)
    ? parsedRecord?.assertions
    : Array.isArray(parsed)
      ? parsed
      : [];
  const assertions: ScheduledTaskAssertion[] = [];

  for (const raw of rawAssertions) {
    const item = asRecord(raw);
    if (!item) continue;
    const field =
      typeof item.metric_key === "string" && item.metric_key.trim()
        ? item.metric_key.trim()
        : typeof item.field === "string"
          ? item.field.trim()
          : "";
    const definition = field ? findAssertionFieldDefinition(field) : undefined;
    if (!definition) continue;
    const operator = normalizeOperator(item.operator);
    if (!operator) continue;
    const requestedQuantifier = normalizeQuantifier(item.quantifier);
    if (
      requestedQuantifier &&
      definition.allowedQuantifiers.includes(requestedQuantifier) &&
      !isAllowedOperatorForQuantifier({
        field,
        operator,
        quantifier: requestedQuantifier,
      })
    ) {
      continue;
    }
    const quantifier = normalizeLlmQuantifier({
      value: item.quantifier,
      definition,
      operator,
    });
    if (!definition.allowedQuantifiers.includes(quantifier)) continue;
    if (!isAllowedOperatorForQuantifier({ field, operator, quantifier })) continue;
    if (item.unit !== undefined && item.unit !== definition.unit) continue;
    const expected = normalizeExpectedValue({
      expected: item.expected,
      operator,
    });
    if (
      !isAllowedExpectedValue({
        expected,
        operator,
        quantifier,
        definition,
      })
    ) {
      continue;
    }
    const selector = normalizeSelector(item.selector);
    if (selector === null) continue;
    assertions.push(
      createAssertion({
        id:
          typeof item.assertion_id === "string" && item.assertion_id.trim()
            ? item.assertion_id.trim()
            : `ast_llm_${field.replace(/\W+/g, "_")}_${operator}_${assertions.length + 1}`,
        subject: definition.subject,
        field,
        quantifier,
        operator,
        expected:
          operator === "exists" || operator === "not_exists"
            ? undefined
            : expected,
        severity: "high",
        severityPolicy: "critical",
        confidence: normalizeConfidence(item.confidence),
        source: "llm",
        promptEvidence:
          typeof item.prompt_evidence === "string" ? item.prompt_evidence : undefined,
        description:
          typeof item.description === "string" && item.description.trim()
            ? item.description.trim()
            : `${definition.label}应符合任务期望`,
      })
    );
    if (selector) assertions[assertions.length - 1].selector = selector;
  }

  return ensureUniqueAssertionIds(assertions);
}

export function normalizeManualScheduledTaskAssertions(
  value: unknown
): ScheduledTaskAssertion[] {
  if (!Array.isArray(value)) {
    throw new BadRequestError("assertions must be an array");
  }
  const assertions: ScheduledTaskAssertion[] = [];
  const assertionIds = new Set<string>();

  for (const raw of value) {
    const item = asRecord(raw);
    if (!item) throw new BadRequestError("assertion must be an object");
    const assertionId =
      typeof item.assertion_id === "string" ? item.assertion_id.trim() : "";
    if (!assertionId) throw new BadRequestError("assertion_id is required");
    if (assertionIds.has(assertionId)) {
      throw new BadRequestError(`duplicate assertion_id: ${assertionId}`);
    }
    assertionIds.add(assertionId);

    const requestedField =
      typeof item.metric_key === "string" && item.metric_key.trim()
        ? item.metric_key.trim()
        : typeof item.field === "string"
          ? item.field.trim()
          : "";
    const definition = findAssertionFieldDefinition(requestedField);
    if (!definition) {
      throw new BadRequestError(`unknown assertion metric: ${requestedField}`);
    }
    const field = definition.metricKey || definition.field;
    const operator = normalizeOperator(item.operator);
    if (!operator) throw new BadRequestError(`invalid assertion operator: ${String(item.operator)}`);
    const quantifier = normalizeQuantifier(item.quantifier) || "single";
    if (item.quantifier !== undefined && !normalizeQuantifier(item.quantifier)) {
      throw new BadRequestError(`invalid assertion quantifier: ${String(item.quantifier)}`);
    }
    if (!definition.allowedQuantifiers.includes(quantifier)) {
      throw new BadRequestError(`quantifier ${quantifier} is not allowed for ${field}`);
    }
    if (!isAllowedOperatorForQuantifier({ field, operator, quantifier })) {
      throw new BadRequestError(`operator ${operator} is not allowed for ${field}`);
    }
    if (item.unit !== undefined && item.unit !== definition.unit) {
      throw new BadRequestError(`unit does not match catalog for ${field}`);
    }
    if (
      !isAllowedExpectedValue({
        expected: item.expected,
        operator,
        quantifier,
        definition,
      })
    ) {
      throw new BadRequestError(`expected value is invalid for ${field}`);
    }
    const selector = normalizeSelector(item.selector);
    if (selector === null) throw new BadRequestError("selector is invalid");
    const normalized = createAssertion({
      id: assertionId,
      subject: definition.subject,
      field,
      quantifier,
      operator,
      expected:
        operator === "exists" || operator === "not_exists"
          ? undefined
          : item.expected,
      severity: "high",
      severityPolicy: "critical",
      confidence: "high",
      source: "manual",
      promptEvidence:
        typeof item.prompt_evidence === "string"
          ? item.prompt_evidence.trim() || undefined
          : undefined,
      description:
        typeof item.description === "string" && item.description.trim()
          ? item.description.trim()
          : `${definition.label}应符合任务期望`,
    });
    if (selector) normalized.selector = selector;
    assertions.push(normalized);
  }

  return assertions;
}

function summarizeObservationForCompilation(
  observation: ScheduledTaskObservation
): Record<string, unknown> {
  return {
    metric_key: observation.metric_key || observation.field,
    value: observation.actual,
    subject: {
      kind: observation.subject,
      uid: observation.subject_uid,
      name: observation.subject_name,
      namespace: observation.subject_namespace,
      cluster: observation.subject_cluster,
    },
    source_tool: observation.source_tool,
    source_event_sequence: observation.source_event_sequence,
    source_path: observation.source_path,
    message: observation.message,
  };
}

function buildObservationCompilationHints(
  observations: ScheduledTaskObservation[] | undefined
): Record<string, unknown>[] {
  if (!observations?.length) return [];
  const seen = new Set<string>();
  const result: Record<string, unknown>[] = [];
  for (const observation of observations) {
    const metricKey = observation.metric_key || observation.field;
    const key = [
      metricKey,
      observation.subject,
      observation.subject_uid || "",
      observation.subject_name || "",
      JSON.stringify(observation.actual),
    ].join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(summarizeObservationForCompilation(observation));
    if (result.length >= 30) break;
  }
  return result;
}

export async function extractScheduledTaskAssertionsWithLlmDetails(input: {
  prompt: string;
  targetContext?: Record<string, unknown>;
  llmClient?: Pick<ServerChatClient, "chat"> | null;
  manualAssertions?: ScheduledTaskAssertion[];
  observations?: ScheduledTaskObservation[];
}): Promise<{
  assertions: ScheduledTaskAssertion[];
  healthProfileId: string | null;
}> {
  const deterministic = extractScheduledTaskAssertions(input);
  if (!input.llmClient) {
    return {
      assertions: mergeScheduledTaskAssertions(
        deterministic,
        input.manualAssertions || []
      ),
      healthProfileId: null,
    };
  }

  const availableEvidence = buildObservationCompilationHints(input.observations);
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    SCHEDULED_TASK_ASSERTION_LLM_TIMEOUT_MS
  );

  try {
    const response = await input.llmClient.chat(
      [
        {
          role: "system",
          content:
            "你是 Rainbond 定时巡检断言提取器。你的职责是把用户巡检意图转换成可验证 assertions，不输出最终正常/异常结论。" +
            "当本提取器被调用时，表示当前任务需要 assertion 判定；必须优先产出至少一个可验证 assertion，不能把空 assertions 当作成功结果。" +
            "巡检任务中的疑问句也可能表达期望状态，例如“是否运行正常/是否健康”应提取为期望资源处于健康或运行状态；" +
            "“是否关闭/是否停止”应提取为期望资源处于关闭或停止状态；“是否超过 80%”应提取为正常条件不超过 80%。" +
            "如果用户只是要求查看、汇总、列出、分析，且没有健康、异常、阈值、存在性或目标状态意图，也要先结合 target_context 和 available_evidence 选择最接近的可验证字段；" +
            "只有在完全找不到任何可审计字段时才返回 {\"assertions\":[]}，这代表断言编译失败而不是成功。" +
            "如果用户表达的是组件默认健康检查但无法直接生成 assertion，可以额外返回 health_profile_id=component.default_health；其他意图不得选择该 profile。" +
            "如果输入包含 available_evidence，只能用它帮助选择字段和主体，不能把 evidence 当前值当作 expected，不能输出判定结论。" +
            "只输出 JSON，不要输出解释。可用字段如下：\n" +
            buildAssertionFieldCatalogPrompt(),
        },
        {
          role: "user",
          content: JSON.stringify({
            prompt: input.prompt,
            target_context: input.targetContext || {},
            available_evidence: availableEvidence,
            output_schema: {
              health_profile_id: "component.default_health",
              assertions: [
                {
                  field: "node.disk.usage_percent",
                  metric_key: "node.disk.usage_percent",
                  quantifier: "max",
                  operator: "lte",
                  expected: 80,
                  severity_policy: "critical",
                  severity: "high",
                  confidence: "medium",
                  prompt_evidence: "不超过 80%",
                  description: "节点磁盘使用率应不超过 80%",
                },
              ],
            },
          }),
        },
      ],
      undefined,
      { signal: controller.signal }
    );
    const llm = parseScheduledTaskAssertionsFromLlmContent(response.content || "");
    const parsed = asRecord(parseJsonValue(response.content || ""));
    const healthProfileId =
      parsed?.health_profile_id === "component.default_health"
        ? "component.default_health"
        : null;
    return {
      assertions: mergeScheduledTaskAssertions(
        llm,
        deterministic,
        input.manualAssertions || []
      ),
      healthProfileId,
    };
  } catch {
    return {
      assertions: mergeScheduledTaskAssertions(
        deterministic,
        input.manualAssertions || []
      ),
      healthProfileId: null,
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function extractScheduledTaskAssertionsWithLlm(
  input: Parameters<typeof extractScheduledTaskAssertionsWithLlmDetails>[0]
): Promise<ScheduledTaskAssertion[]> {
  return (await extractScheduledTaskAssertionsWithLlmDetails(input)).assertions;
}
