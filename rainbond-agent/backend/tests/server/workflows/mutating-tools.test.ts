// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  MUTATING_TOOL_NAMES,
  isMutatingTool,
} from "../../../src/server/workflows/mutating-tools";

describe("mutating tool registry", () => {
  it("classifies known mutating tools", () => {
    const expected = [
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
    ];
    for (const name of expected) {
      expect(MUTATING_TOOL_NAMES.has(name)).toBe(true);
      expect(isMutatingTool(name)).toBe(true);
    }
  });

  it("classifies read-only tools as non-mutating", () => {
    const readOnly = [
      "rainbond_get_app_detail",
      "rainbond_query_components",
      "rainbond_get_component_summary",
      "rainbond_get_component_events",
      "rainbond_get_component_pods",
      "rainbond_get_pod_detail",
      "rainbond_get_component_logs",
      "rainbond_get_component_build_logs",
    ];
    for (const name of readOnly) {
      expect(isMutatingTool(name)).toBe(false);
    }
  });
});
