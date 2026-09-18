/**
 * Per-tool timeout overrides for MCP fetch calls.
 *
 * Default 30s is fine for query tools, but Rainbond has many legitimate
 * long operations (build, install from market, deploy). Without overrides
 * the timeout would race a real successful build and falsely abort it.
 *
 * timeout and abort signal are parallel — either triggers fetch abort.
 * Users can still abort a 5-minute build via signal at any moment.
 *
 * See design doc §5.4 for the policy.
 */

export const DEFAULT_TOOL_TIMEOUT_MS = 30_000;

export const TOOL_TIMEOUT_OVERRIDES: Record<string, number> = {
  rainbond_install_platform_plugin: 300_000,
  rainbond_build_component: 300_000, // 5 min
  rainbond_install_app_by_market: 180_000, // 3 min
  rainbond_create_app_from_yaml: 120_000, // 2 min
  rainbond_create_component_from_source: 120_000, // 2 min — auto repo type detection + create region service can exceed 30s
  rainbond_get_component_build_logs: 60_000,
  rainbond_get_component_logs: 60_000,
  rainbond_query_app_monitor_range: 60_000,
  rainbond_install_app_model: 180_000,
  rainbond_kube_wait_condition: 310_000,
};

export function resolveToolTimeout(
  toolName: string,
  override?: number
): number {
  if (typeof override === "number" && override > 0) return override;
  return TOOL_TIMEOUT_OVERRIDES[toolName] ?? DEFAULT_TOOL_TIMEOUT_MS;
}
