import type {
  ScheduledTaskAssertionValueType,
  ScheduledTaskObservation,
} from "./inspection-assertion-types.js";

type MetricAdapterOperation = "copy" | "ratio_percent";

interface MetricAdapterSubjectRecipe {
  kind: string;
  uid_paths?: string[];
  name_paths?: string[];
  namespace_paths?: string[];
  target_uid_keys?: string[];
  target_name_keys?: string[];
}

interface MetricAdapterRecipe {
  recipe_id: string;
  operation: MetricAdapterOperation;
  source_paths?: string[];
  numerator_path?: string;
  denominator_path?: string;
  dimensions?: Record<string, string>;
  value_type: ScheduledTaskAssertionValueType;
  unit?: string;
  subject: MetricAdapterSubjectRecipe;
}

interface MetricAdapterDefinition {
  adapter_id: string;
  source_tool: string | readonly string[];
  metric_key: string;
  batch_contract: "single_target" | "complete_recipe_set";
  recipes: MetricAdapterRecipe[];
}

export const scheduledTaskMetricAdapterRegistry: readonly MetricAdapterDefinition[] = [
  {
    adapter_id: "rainbond.component.status-copy.v1",
    source_tool: [
      "rainbond_get_component_summary",
      "rainbond_get_component_detail",
      "rainbond_get_service",
      "rainbond_check_component",
    ],
    metric_key: "component.status",
    batch_contract: "single_target",
    recipes: [
      {
        recipe_id: "status",
        operation: "copy",
        source_paths: [
          "/service/status",
          "/service/service_status",
          "/component/status",
          "/serviceStatus",
          "/status",
        ],
        value_type: "string",
        subject: {
          kind: "component",
          uid_paths: ["/service/service_uid", "/component/uid"],
          name_paths: [
            "/service/service_id",
            "/service/service_cname",
            "/service/service_alias",
            "/component/id",
            "/component/name",
          ],
          namespace_paths: [
            "/service/namespace",
            "/component/namespace",
          ],
          target_uid_keys: ["component_uid", "service_uid"],
          target_name_keys: [
            "component_id",
            "componentId",
            "component_alias",
            "componentAlias",
            "component_name",
            "componentName",
            "service_id",
            "serviceId",
            "service_alias",
            "serviceAlias",
          ],
        },
      },
    ],
  },
  {
    adapter_id: "rainbond.node.disk.partition-usage.v1",
    source_tool: "rainbond_get_region_node_detail",
    metric_key: "node.disk.usage_percent",
    batch_contract: "complete_recipe_set",
    recipes: [
      {
        recipe_id: "root",
        operation: "ratio_percent",
        numerator_path: "/req_root_partition",
        denominator_path: "/cap_root_partition",
        dimensions: { partition: "root" },
        value_type: "number",
        unit: "%",
        subject: {
          kind: "node",
          uid_paths: ["/uid"],
          name_paths: ["/name"],
          target_uid_keys: ["node_uid"],
          target_name_keys: ["node_name", "nodeName"],
        },
      },
      {
        recipe_id: "docker",
        operation: "ratio_percent",
        numerator_path: "/req_docker_partition",
        denominator_path: "/cap_docker_partition",
        dimensions: { partition: "docker" },
        value_type: "number",
        unit: "%",
        subject: {
          kind: "node",
          uid_paths: ["/uid"],
          name_paths: ["/name"],
          target_uid_keys: ["node_uid"],
          target_name_keys: ["node_name", "nodeName"],
        },
      },
    ],
  },
] as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readPointer(root: Record<string, unknown>, pointer: string): unknown {
  if (!pointer.startsWith("/")) return undefined;
  let current: unknown = root;
  for (const rawPart of pointer.slice(1).split("/")) {
    const part = rawPart.replace(/~1/g, "/").replace(/~0/g, "~");
    const record = asRecord(current);
    if (!record || !(part in record)) return undefined;
    current = record[part];
  }
  return current;
}

function readString(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

function firstStringFromPaths(
  structured: Record<string, unknown>,
  paths: string[] = []
): string | undefined {
  for (const path of paths) {
    const value = readString(readPointer(structured, path));
    if (value) return value;
  }
  return undefined;
}

function firstTargetString(
  targetContext: Record<string, unknown> | undefined,
  keys: string[] = []
): string | undefined {
  for (const key of keys) {
    const value = readString(targetContext?.[key]);
    if (value) return value;
  }
  return undefined;
}

function targetAliasValues(
  targetContext: Record<string, unknown> | undefined,
  keys: string[] = []
): Set<string> {
  return new Set(
    keys
      .map((key) => readString(targetContext?.[key]))
      .filter((value): value is string => Boolean(value))
  );
}

function structuredSubjectCluster(
  structured: Record<string, unknown>
): string | undefined {
  return readString(
      structured.context_id ||
        structured.contextId ||
        structured.region_name ||
        structured.regionName ||
        structured.cluster
    );
}

function targetSubjectCluster(
  targetContext?: Record<string, unknown>
): string | undefined {
  return readString(
      targetContext?.context_id ||
        targetContext?.contextId ||
        targetContext?.region_name ||
        targetContext?.regionName ||
        targetContext?.cluster
    );
}

function adapterMatchesSource(
  adapter: MetricAdapterDefinition,
  sourceTool: string
): boolean {
  return Array.isArray(adapter.source_tool)
    ? adapter.source_tool.includes(sourceTool)
    : adapter.source_tool === sourceTool;
}

export interface ScheduledTaskResolvedSubjectBundle {
  kind: string;
  uid?: string;
  cluster?: string;
  namespace?: string | null;
  name?: string;
  identityConflictReason?: string;
}

export function resolveScheduledTaskAdapterSubjectBundle(input: {
  metricKey: string;
  sourceTool: string;
  structured: Record<string, unknown>;
  targetContext?: Record<string, unknown>;
  summaryObservation?: ScheduledTaskObservation;
  requireSingleObject?: boolean;
}): ScheduledTaskResolvedSubjectBundle | null {
  const adapter = scheduledTaskMetricAdapterRegistry.find(
    (candidate) =>
      candidate.metric_key === input.metricKey &&
      adapterMatchesSource(candidate, input.sourceTool) &&
      (!input.requireSingleObject ||
        candidate.batch_contract === "single_target")
  );
  const subjectRecipe = adapter?.recipes[0]?.subject;
  if (!adapter || !subjectRecipe) return null;
  const rawUid = firstStringFromPaths(
    input.structured,
    subjectRecipe.uid_paths
  );
  const rawName = firstStringFromPaths(
    input.structured,
    subjectRecipe.name_paths
  );
  const rawNamespace = firstStringFromPaths(
    input.structured,
    subjectRecipe.namespace_paths
  );
  const summaryUid = input.summaryObservation?.subject_uid;
  const summaryNamespace = input.summaryObservation?.subject_namespace;
  const summaryCluster = input.summaryObservation?.subject_cluster;
  const rawCluster = structuredSubjectCluster(input.structured);
  const conflicts: string[] = [];
  const summaryKind = input.summaryObservation?.subject;
  if (summaryKind && summaryKind !== subjectRecipe.kind) {
    conflicts.push(`kind(${summaryKind} != ${subjectRecipe.kind})`);
  }
  if (summaryUid && rawUid && summaryUid !== rawUid) {
    conflicts.push(`uid(${summaryUid} != ${rawUid})`);
  }
  if (
    summaryNamespace !== undefined &&
    rawNamespace !== undefined &&
    summaryNamespace !== rawNamespace
  ) {
    conflicts.push(`namespace(${String(summaryNamespace)} != ${rawNamespace})`);
  }
  if (summaryCluster && rawCluster && summaryCluster !== rawCluster) {
    conflicts.push(`cluster(${summaryCluster} != ${rawCluster})`);
  }
  const summaryName = input.summaryObservation?.subject_name;
  const aliases = targetAliasValues(
    input.targetContext,
    subjectRecipe.target_name_keys
  );
  const stableUidMatch = Boolean(
    summaryUid && rawUid && summaryUid === rawUid
  );
  if (
    summaryName &&
    rawName &&
    summaryName !== rawName &&
    !stableUidMatch &&
    !(aliases.has(summaryName) && aliases.has(rawName))
  ) {
    conflicts.push(`name(${summaryName} != ${rawName})`);
  }
  const uidConflict = conflicts.some((item) => item.startsWith("uid("));
  return {
    kind: input.summaryObservation?.subject || subjectRecipe.kind,
    uid:
      uidConflict
        ? undefined
        : summaryUid ||
          rawUid ||
          firstTargetString(input.targetContext, subjectRecipe.target_uid_keys),
    cluster:
      summaryCluster || rawCluster || targetSubjectCluster(input.targetContext),
    namespace:
      input.summaryObservation?.subject_namespace !== undefined
        ? input.summaryObservation.subject_namespace
        : rawNamespace,
    name:
      summaryName ||
      rawName ||
      firstTargetString(input.targetContext, subjectRecipe.target_name_keys) ||
      subjectRecipe.kind,
    identityConflictReason:
      conflicts.length > 0
        ? `显式 subject identity 冲突: ${conflicts.join(", ")}`
        : undefined,
  };
}

function calculateRecipe(
  recipe: MetricAdapterRecipe,
  structured: Record<string, unknown>
): { actual: unknown; sourcePath: string } | null {
  if (recipe.operation === "copy") {
    for (const path of recipe.source_paths || []) {
      const actual = readPointer(structured, path);
      const valid =
        (recipe.value_type === "string" && typeof actual === "string" && !!actual.trim()) ||
        (recipe.value_type === "number" &&
          typeof actual === "number" &&
          Number.isFinite(actual)) ||
        (recipe.value_type === "boolean" && typeof actual === "boolean") ||
        (recipe.value_type === "object" &&
          !!actual &&
          typeof actual === "object");
      if (valid) {
        return { actual, sourcePath: path };
      }
    }
    return null;
  }

  const numeratorPath = recipe.numerator_path || "";
  const denominatorPath = recipe.denominator_path || "";
  const rawNumerator = readPointer(structured, numeratorPath);
  const rawDenominator = readPointer(structured, denominatorPath);
  const numericInput = (value: unknown): number | null => {
    if (typeof value === "number") return Number.isFinite(value) ? value : null;
    if (typeof value !== "string" || !value.trim()) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const numerator = numericInput(rawNumerator);
  const denominator = numericInput(rawDenominator);
  if (numerator === null || denominator === null || denominator <= 0) {
    return null;
  }
  return {
    actual: Math.round((numerator / denominator) * 10000) / 100,
    sourcePath: `${numeratorPath},${denominatorPath}`,
  };
}

export function applyScheduledTaskMetricAdapters(input: {
  structured: Record<string, unknown>;
  sourceTool: string;
  eventSequence: number;
  observedAt: string;
  targetContext?: Record<string, unknown>;
  subjectBundles?: ReadonlyMap<string, ScheduledTaskResolvedSubjectBundle>;
  ambiguousSubjectMetrics?: ReadonlySet<string>;
}): ScheduledTaskObservation[] {
  const observations: ScheduledTaskObservation[] = [];
  for (const adapter of scheduledTaskMetricAdapterRegistry) {
    if (!adapterMatchesSource(adapter, input.sourceTool)) {
      continue;
    }
    if (
      adapter.batch_contract === "single_target" &&
      input.ambiguousSubjectMetrics?.has(adapter.metric_key)
    ) {
      continue;
    }
    const resolvedRecipes = adapter.recipes
      .map((recipe) => ({
        recipe,
        calculated: calculateRecipe(recipe, input.structured),
      }))
      .filter(
        (item): item is {
          recipe: MetricAdapterRecipe;
          calculated: { actual: unknown; sourcePath: string };
        } => item.calculated !== null
      );
    const complete =
      adapter.batch_contract === "single_target" ||
      resolvedRecipes.length === adapter.recipes.length;
    const subjectBundle =
      input.subjectBundles?.get(adapter.metric_key) ||
      resolveScheduledTaskAdapterSubjectBundle({
        metricKey: adapter.metric_key,
        sourceTool: input.sourceTool,
        structured: input.structured,
        targetContext: input.targetContext,
      });
    for (const { recipe, calculated } of resolvedRecipes) {
      const subjectUid = subjectBundle?.uid;
      const subjectName = subjectBundle?.name || recipe.subject.kind;
      const cluster = subjectBundle?.cluster;
      const subjectScope = subjectUid ||
        [cluster || "", recipe.subject.kind, subjectName].join("/");
      const batchId = `batch:${input.eventSequence}:${adapter.adapter_id}:${subjectScope}`;
      const metricRefId = `${input.eventSequence}:${adapter.metric_key}:${recipe.recipe_id}`;
      observations.push({
        subject: subjectBundle?.kind || recipe.subject.kind,
        subject_uid: subjectUid,
        subject_cluster: cluster,
        subject_name: subjectName,
        subject_namespace: subjectBundle?.namespace,
        identity_conflict_reason: subjectBundle?.identityConflictReason,
        field: adapter.metric_key,
        metric_key: adapter.metric_key,
        metric_ref_id: metricRefId,
        dimensions: recipe.dimensions,
        actual: calculated.actual,
        value_type: recipe.value_type,
        unit: recipe.unit,
        observed_at: input.observedAt,
        quality: subjectBundle?.identityConflictReason
          ? "ambiguous"
          : "observed",
        batch_id: batchId,
        batch_complete: complete,
        provenance: [
          {
            source_tool: input.sourceTool,
            event_sequence: input.eventSequence,
            metric_ref_id: metricRefId,
            source_path: calculated.sourcePath,
            adapter_id: adapter.adapter_id,
          },
        ],
        source_path: calculated.sourcePath,
        source_tool: input.sourceTool,
        source_event_sequence: input.eventSequence,
        message:
          subjectBundle?.identityConflictReason ||
          `${adapter.metric_key} 实际值为 ${String(calculated.actual)}`,
      });
    }
  }
  return observations;
}
