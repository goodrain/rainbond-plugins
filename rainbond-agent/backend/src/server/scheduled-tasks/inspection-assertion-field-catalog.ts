import { createHash } from "node:crypto";
import type {
  AssertionFieldCatalogSnapshot,
  AssertionFieldCatalogSnapshotField,
  ScheduledTaskAssertionOperator,
  ScheduledTaskAssertionQuantifier,
  ScheduledTaskAssertionSubject,
  ScheduledTaskAssertionValueType,
  ScheduledTaskJsonValue,
  ScheduledTaskReadonlyJsonValue,
} from "./inspection-assertion-types.js";

export const SCHEDULED_TASK_ASSERTION_SCHEMA_VERSION = 1;
export const SCHEDULED_TASK_ASSERTION_FIELD_CATALOG_VERSION = "2026-07-17";

export interface ScheduledTaskAssertionFieldDefinition {
  readonly field: string;
  readonly metricKey?: string;
  readonly subject: ScheduledTaskAssertionSubject;
  readonly valueType: ScheduledTaskAssertionValueType;
  readonly label: string;
  readonly aliases: readonly string[];
  readonly operators: readonly ScheduledTaskAssertionOperator[];
  readonly allowedQuantifiers: readonly ScheduledTaskAssertionQuantifier[];
  readonly unit?: string;
  readonly valueDomain?: readonly ScheduledTaskReadonlyJsonValue[];
}

const commonComparisonOperators: readonly ScheduledTaskAssertionOperator[] = [
  "equals",
  "not_equals",
  "in",
  "not_in",
  "exists",
  "not_exists",
  "contains",
  "not_contains",
];

const numericOperators: readonly ScheduledTaskAssertionOperator[] = [
  "equals",
  "not_equals",
  "gt",
  "gte",
  "lt",
  "lte",
  "exists",
  "not_exists",
];

const categoricalQuantifiers: readonly ScheduledTaskAssertionQuantifier[] = [
  "single",
  "all",
  "any",
  "count",
];

const numericQuantifiers: readonly ScheduledTaskAssertionQuantifier[] = [
  ...categoricalQuantifiers,
  "max",
  "min",
];

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value as Record<string, unknown>)) {
      deepFreeze(nested);
    }
    Object.freeze(value);
  }
  return value;
}

const assertionFieldCatalog: ScheduledTaskAssertionFieldDefinition[] = [
  {
    field: "component.status",
    subject: "component",
    valueType: "string",
    label: "组件运行状态",
    aliases: ["组件状态", "运行状态", "是否运行", "是否关闭", "是否停止", "是否健康"],
    operators: commonComparisonOperators,
    allowedQuantifiers: categoricalQuantifiers,
    valueDomain: ["running", "ready", "healthy", "closed", "stopped"],
  },
  {
    field: "component.replicas.desired",
    subject: "component",
    valueType: "number",
    label: "组件期望实例数",
    aliases: ["组件实例数", "组件副本数", "实例数", "副本数"],
    operators: numericOperators,
    allowedQuantifiers: numericQuantifiers,
  },
  {
    field: "component.replicas.ready",
    subject: "component",
    valueType: "number",
    label: "组件就绪实例数",
    aliases: ["就绪实例数", "就绪副本数", "ready 实例", "ready 副本"],
    operators: numericOperators,
    allowedQuantifiers: numericQuantifiers,
  },
  {
    field: "node.disk.usage_percent",
    subject: "cluster",
    valueType: "number",
    label: "节点磁盘使用率",
    aliases: ["磁盘占用", "磁盘使用率", "磁盘占用率", "disk usage", "disk used"],
    operators: numericOperators,
    allowedQuantifiers: numericQuantifiers,
    unit: "%",
  },
  {
    field: "node.memory.usage_percent",
    subject: "cluster",
    valueType: "number",
    label: "节点内存使用率",
    aliases: ["内存占用", "内存使用率", "memory usage", "memory used"],
    operators: numericOperators,
    allowedQuantifiers: numericQuantifiers,
    unit: "%",
  },
  {
    field: "node.cpu.usage_percent",
    subject: "cluster",
    valueType: "number",
    label: "节点 CPU 使用率",
    aliases: ["CPU占用", "CPU 使用率", "cpu usage", "cpu used"],
    operators: numericOperators,
    allowedQuantifiers: numericQuantifiers,
    unit: "%",
  },
  {
    field: "node.ready",
    subject: "cluster",
    valueType: "boolean",
    label: "节点 Ready 状态",
    aliases: ["节点 Ready", "节点是否正常", "节点是否就绪"],
    operators: commonComparisonOperators,
    allowedQuantifiers: categoricalQuantifiers,
    valueDomain: [true, false],
  },
  {
    field: "pod.phase",
    subject: "pod",
    valueType: "string",
    label: "Pod 阶段",
    aliases: ["Pod 状态", "Pod phase", "pod status"],
    operators: commonComparisonOperators,
    allowedQuantifiers: categoricalQuantifiers,
    valueDomain: ["Pending", "Running", "Succeeded", "Failed", "Unknown"],
  },
  {
    field: "pod.ready",
    subject: "pod",
    valueType: "boolean",
    label: "Pod Ready 状态",
    aliases: ["Pod Ready", "Pod 是否就绪", "pod ready"],
    operators: commonComparisonOperators,
    allowedQuantifiers: categoricalQuantifiers,
    valueDomain: [true, false],
  },
  {
    field: "pod.restart_count",
    subject: "pod",
    valueType: "number",
    label: "Pod 容器重启次数",
    aliases: ["重启次数", "restart count", "restarts"],
    operators: numericOperators,
    allowedQuantifiers: numericQuantifiers,
  },
  {
    field: "workload.desired_replicas",
    subject: "workload",
    valueType: "number",
    label: "工作负载期望副本数",
    aliases: ["Deployment 副本数", "StatefulSet 副本数", "工作负载副本数"],
    operators: numericOperators,
    allowedQuantifiers: numericQuantifiers,
  },
  {
    field: "workload.ready_replicas",
    subject: "workload",
    valueType: "number",
    label: "工作负载就绪副本数",
    aliases: ["Deployment Ready 副本", "工作负载 Ready 副本"],
    operators: numericOperators,
    allowedQuantifiers: numericQuantifiers,
  },
  {
    field: "resource.exists",
    subject: "resource",
    valueType: "boolean",
    label: "资源存在性",
    aliases: ["是否存在", "资源存在", "存在"],
    operators: ["equals", "not_equals", "exists", "not_exists"],
    allowedQuantifiers: categoricalQuantifiers,
    valueDomain: [true, false],
  },
  {
    field: "operation.status",
    subject: "resource",
    valueType: "string",
    label: "操作执行状态",
    aliases: ["操作结果", "执行结果", "是否成功"],
    operators: commonComparisonOperators,
    allowedQuantifiers: categoricalQuantifiers,
  },
];

export const SCHEDULED_TASK_ASSERTION_FIELD_CATALOG: readonly ScheduledTaskAssertionFieldDefinition[] =
  deepFreeze(assertionFieldCatalog);

export function findAssertionFieldDefinition(
  field: string
): ScheduledTaskAssertionFieldDefinition | undefined {
  return SCHEDULED_TASK_ASSERTION_FIELD_CATALOG.find(
    (item) => item.field === field || item.metricKey === field
  );
}

export function isAllowedAssertionOperator(
  field: string,
  operator: ScheduledTaskAssertionOperator
): boolean {
  const definition = findAssertionFieldDefinition(field);
  return Boolean(definition && definition.operators.includes(operator));
}

function requireAssertionFieldDefinition(
  metricKey: string
): ScheduledTaskAssertionFieldDefinition {
  const definition = findAssertionFieldDefinition(metricKey);
  if (!definition) {
    throw new Error(
      `Unknown scheduled task assertion metric key "${metricKey}"`
    );
  }
  return definition;
}

function canonicalJson(value: ScheduledTaskJsonValue): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError("Catalog snapshot semantics must contain finite numbers");
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    .join(",")}}`;
}

function canonicalSnapshotFields(
  fields: readonly AssertionFieldCatalogSnapshotField[]
): ScheduledTaskJsonValue[] {
  return fields
    .map((field): ScheduledTaskJsonValue => ({
      ...(field.field_ref_id !== undefined
        ? { field_ref_id: field.field_ref_id }
        : {}),
      metric_key: field.metric_key,
      subject: field.subject,
      value_type: field.value_type,
      ...(field.unit !== undefined ? { unit: field.unit } : {}),
      allowed_operators: [...field.allowed_operators].sort(),
      allowed_quantifiers: [...field.allowed_quantifiers].sort(),
      ...(field.value_domain !== undefined
        ? { value_domain: structuredClone(field.value_domain) }
        : {}),
      ...(field.source_catalog_version !== undefined
        ? { source_catalog_version: field.source_catalog_version }
        : {}),
      ...(field.quality !== undefined ? { quality: field.quality } : {}),
    }))
    .sort((a, b) => canonicalJson(a).localeCompare(canonicalJson(b)));
}

export function buildAssertionFieldCatalogSnapshotId(
  catalogVersion: string,
  fields: readonly AssertionFieldCatalogSnapshotField[]
): string {
  const semantics: ScheduledTaskJsonValue = {
    catalog_version: catalogVersion,
    fields: canonicalSnapshotFields(fields),
  };
  const digest = createHash("sha256")
    .update(canonicalJson(semantics), "utf8")
    .digest("hex");
  return `${catalogVersion}:sha256:${digest}`;
}

export function buildAssertionFieldCatalogSnapshot(
  metricKeys: string[]
): AssertionFieldCatalogSnapshot {
  const definitionsByMetricKey = new Map<
    string,
    ScheduledTaskAssertionFieldDefinition
  >();
  for (const metricKey of metricKeys) {
    const definition = requireAssertionFieldDefinition(metricKey);
    definitionsByMetricKey.set(
      definition.metricKey || definition.field,
      definition
    );
  }

  const keys = [...definitionsByMetricKey.keys()].sort();
  const fields: AssertionFieldCatalogSnapshotField[] = keys.map((metricKey) => {
    const definition = definitionsByMetricKey.get(metricKey)!;
    return {
      metric_key: metricKey,
      subject: definition.subject,
      value_type: definition.valueType,
      ...(definition.unit !== undefined ? { unit: definition.unit } : {}),
      allowed_operators: [...definition.operators],
      allowed_quantifiers: [...definition.allowedQuantifiers],
      ...(definition.valueDomain !== undefined
        ? {
            value_domain: structuredClone(
              definition.valueDomain
            ) as ScheduledTaskJsonValue[],
          }
        : {}),
    };
  });
  return {
    snapshot_id: buildAssertionFieldCatalogSnapshotId(
      SCHEDULED_TASK_ASSERTION_FIELD_CATALOG_VERSION,
      fields
    ),
    catalog_version: SCHEDULED_TASK_ASSERTION_FIELD_CATALOG_VERSION,
    fields,
  };
}

export function buildAssertionFieldCatalogPrompt(): string {
  return SCHEDULED_TASK_ASSERTION_FIELD_CATALOG.map((item) => {
    const unit = item.unit ? `, unit=${item.unit}` : "";
    return `- ${item.field}: ${item.label}, subject=${item.subject}, type=${item.valueType}${unit}, aliases=${item.aliases.join("/")}`;
  }).join("\n");
}
