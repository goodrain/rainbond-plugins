export const MUTATING_TOOL_NAMES: ReadonlySet<string> = new Set([
  "rainbond_manage_component_envs",
  "rainbond_manage_component_connection_envs",
  "rainbond_manage_component_probe",
  "rainbond_manage_component_dependency",
  "rainbond_install_app_model",
  "rainbond_create_app_share_record",
  "rainbond_create_app_version_snapshot",
  "rainbond_rollback_app_version_snapshot",
  "rainbond_operate_app",
  "rainbond_build_component",
  "rainbond_check_component",
  "rainbond_update_component_build_source",
]);

export function isMutatingTool(name: string): boolean {
  return MUTATING_TOOL_NAMES.has(name);
}
