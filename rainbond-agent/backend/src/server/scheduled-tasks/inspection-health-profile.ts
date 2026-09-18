import type { ScheduledTaskAssertion } from "./inspection-assertion-types.js";
import { SCHEDULED_TASK_ASSERTION_FIELD_CATALOG_VERSION } from "./inspection-assertion-field-catalog.js";

export const SCHEDULED_TASK_HEALTH_PROFILE_VERSION = "2026-07-20";
export const COMPONENT_DEFAULT_HEALTH_PROFILE_ID = "component.default_health";

function hasComponentTarget(targetContext?: Record<string, unknown>): boolean {
  if (!targetContext) return false;
  return [
    "component_id",
    "componentId",
    "service_id",
    "serviceId",
    "service_cname",
    "serviceCname",
    "component_name",
    "componentName",
  ].some((key) => typeof targetContext[key] === "string" && targetContext[key] !== "");
}

export function buildDefaultHealthProfileAssertions(input: {
  profileId?: string | null;
  targetContext?: Record<string, unknown>;
}): ScheduledTaskAssertion[] {
  if (
    input.profileId !== COMPONENT_DEFAULT_HEALTH_PROFILE_ID ||
    !hasComponentTarget(input.targetContext)
  ) {
    return [];
  }

  return [
    {
      schema_version: 1,
      field_catalog_version: SCHEDULED_TASK_ASSERTION_FIELD_CATALOG_VERSION,
      assertion_id: `health_component_status_${SCHEDULED_TASK_HEALTH_PROFILE_VERSION}`,
      subject: "component",
      field: "component.status",
      metric_key: "component.status",
      value_type: "string",
      quantifier: "single",
      operator: "in",
      expected: ["running", "ready", "healthy"],
      severity: "high",
      severity_policy: "critical",
      confidence: "high",
      extraction_confidence: "high",
      extraction_status: "resolved",
      source: "health_profile",
      description: "组件应处于运行或健康状态",
    },
  ];
}
