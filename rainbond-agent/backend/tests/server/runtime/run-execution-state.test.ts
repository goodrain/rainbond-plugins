// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  createRunExecutionState,
  buildDestructiveTargetKey,
  recordFailedDestructiveTarget,
  getFailedDestructiveTarget,
} from "../../../src/server/runtime/run-execution-state";

describe("createRunExecutionState", () => {
  it("stores run-scoped next step, approvals, and continuation messages", () => {
    const state = createRunExecutionState({
      runId: "run_1",
      sessionId: "cs_1",
      tenantId: "t_1",
      initialMessage: "start app and then snapshot",
    });

    state.nextStep = { type: "run_again" };
    state.pendingApprovals = [
      {
        toolName: "rainbond_operate_app",
        toolCallId: "call_1",
        risk: "high",
        arguments: { action: "start" },
      },
    ];

    expect(state.messages).toEqual([
      {
        role: "user",
        content: "start app and then snapshot",
      },
    ]);
    expect(state.iteration).toBe(0);
    expect(state.status).toBe("running");
    expect(state.completedToolCallIds).toEqual([]);
    expect(state.pendingApprovals[0].toolCallId).toBe("call_1");
    expect(state.nextStep.type).toBe("run_again");
  });
});

describe("failed destructive target tracking (C4b: don't retry non-retryable)", () => {
  function freshState() {
    return createRunExecutionState({
      runId: "run_1",
      sessionId: "cs_1",
      tenantId: "t_1",
      initialMessage: "delete the component",
    });
  }

  it("keys by service_id, falling back to service_ids then component name", () => {
    expect(
      buildDestructiveTargetKey("rainbond_delete_component", {
        service_id: "717a30",
      })
    ).toBe("service_id:717a30");
    expect(
      buildDestructiveTargetKey("rainbond_manage_component_ports", {
        service_ids: ["b", "a"],
      })
    ).toBe("service_ids:a,b");
    expect(
      buildDestructiveTargetKey("rainbond_delete_component", {
        component_id: "backend",
      })
    ).toBe("service_cname:backend");
    expect(buildDestructiveTargetKey("rainbond_delete_component", {})).toBe("");
  });

  it("records a failed target and reports it on a repeat of the same (tool, target)", () => {
    const state = freshState();
    const input = { service_id: "717a30" };

    expect(getFailedDestructiveTarget(state, "rainbond_delete_component", input)).toBeUndefined();

    recordFailedDestructiveTarget(
      state,
      "rainbond_delete_component",
      input,
      "dependency_conflict"
    );

    const hit = getFailedDestructiveTarget(state, "rainbond_delete_component", input);
    expect(hit?.reason).toBe("dependency_conflict");
    expect(state.failedDestructiveTargets).toHaveLength(1);
  });

  it("scopes the failure to the exact tool + target, not other tools or targets", () => {
    const state = freshState();
    recordFailedDestructiveTarget(
      state,
      "rainbond_delete_component",
      { service_id: "717a30" },
      "not_found"
    );

    expect(
      getFailedDestructiveTarget(state, "rainbond_delete_component", {
        service_id: "other",
      })
    ).toBeUndefined();
    expect(
      getFailedDestructiveTarget(state, "rainbond_manage_component_ports", {
        service_id: "717a30",
      })
    ).toBeUndefined();
  });

  it("does not record when the target is unidentifiable, and dedupes repeats", () => {
    const state = freshState();
    recordFailedDestructiveTarget(state, "rainbond_delete_component", {}, "not_found");
    expect(state.failedDestructiveTargets ?? []).toHaveLength(0);

    const input = { service_id: "717a30" };
    recordFailedDestructiveTarget(state, "rainbond_delete_component", input, "not_found");
    recordFailedDestructiveTarget(state, "rainbond_delete_component", input, "not_found");
    expect(state.failedDestructiveTargets).toHaveLength(1);
  });
});
