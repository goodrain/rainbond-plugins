// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSourceProfileRepeatCallGuardState,
  createSourceProfileGateState,
  enforceSourceProfileRepeatCallGuard,
  enforceSourceProfileGate,
  ServerLlmExecutor,
} from "../../../src/server/runtime/server-llm-executor";

const GATED_TOOL = "rainbond_create_component_from_source";
const SOURCE_PROFILE_TOOL = "rainbond_get_project_source_profile";

afterEach(() => {
  delete process.env.COPILOT_SOURCE_PROFILE_GATE;
});

describe("enforceSourceProfileGate", () => {
  it("rejects source-component creation before any profile attempt", () => {
    const state = createSourceProfileGateState();

    const result = enforceSourceProfileGate(
      GATED_TOOL,
      state,
      GATED_TOOL,
      "https://github.com/acme/widget.git"
    );

    expect(result).not.toBeNull();
    const payload = JSON.parse(result!.content);
    expect(payload.isError).toBe(true);
    expect(payload.gated_tool).toBe(GATED_TOOL);
    expect(payload.required_tool).toBe("rainbond_get_project_source_profile");
    // remediation must echo the git_url the LLM was about to deploy.
    expect(payload.remediation).toContain(
      "https://github.com/acme/widget.git"
    );
    expect(payload.remediation).toContain(
      "rainbond_get_project_source_profile FIRST"
    );
  });

  it("uses a placeholder when no git_url is supplied", () => {
    const state = createSourceProfileGateState();

    const result = enforceSourceProfileGate(GATED_TOOL, state, GATED_TOOL);

    expect(result).not.toBeNull();
    const payload = JSON.parse(result!.content);
    expect(payload.remediation).toContain(
      "<the git_url you are about to deploy>"
    );
  });

  it("allows creation once a profile attempt has been recorded (success)", () => {
    const state = createSourceProfileGateState();
    state.attempted = true;

    expect(
      enforceSourceProfileGate(GATED_TOOL, state, GATED_TOOL, "https://x.git")
    ).toBeNull();
  });

  it("allows creation after a failed profile attempt (degradation path)", () => {
    // A failed profile still flips `attempted` — the gate only requires that
    // the LLM tried, not that the profile returned data.
    const state = createSourceProfileGateState();
    state.attempted = true;

    expect(
      enforceSourceProfileGate(GATED_TOOL, state, GATED_TOOL)
    ).toBeNull();
  });

  it("is disabled when COPILOT_SOURCE_PROFILE_GATE=off", () => {
    process.env.COPILOT_SOURCE_PROFILE_GATE = "off";
    const state = createSourceProfileGateState();

    expect(
      enforceSourceProfileGate(GATED_TOOL, state, GATED_TOOL, "https://x.git")
    ).toBeNull();
  });

  it("does not gate non-source creation tools", () => {
    const state = createSourceProfileGateState();

    expect(
      enforceSourceProfileGate(
        "rainbond_create_component_from_image",
        state,
        "rainbond_create_component_from_image"
      )
    ).toBeNull();
    expect(
      enforceSourceProfileGate(
        "rainbond_create_component_from_package",
        state,
        "rainbond_create_component_from_package"
      )
    ).toBeNull();
  });
});

describe("enforceSourceProfileRepeatCallGuard", () => {
  it("allows two identical source-profile calls and rejects the third", () => {
    const state = createSourceProfileRepeatCallGuardState();
    const args = {
      git_url: " https://github.com/goharbor/harbor.git ",
      ref: "",
      subdirectory: " ",
    };

    expect(
      enforceSourceProfileRepeatCallGuard(state, args, "call-1")
    ).toBeNull();
    expect(
      enforceSourceProfileRepeatCallGuard(
        state,
        { git_url: "https://github.com/goharbor/harbor.git" },
        "call-2"
      )
    ).toBeNull();

    const result = enforceSourceProfileRepeatCallGuard(
      state,
      args,
      "call-3"
    );

    expect(result).not.toBeNull();
    const payload = JSON.parse(result!.content);
    expect(payload.isError).toBe(true);
    expect(payload.error).toContain("called repeatedly");
    expect(payload.tool_name).toBe("rainbond_get_project_source_profile");
    expect(payload.attempts_so_far).toBe(2);
    expect(payload.capability_mismatch).toContain("raw file contents");
    expect(payload.remediation).toContain("Stop calling");
  });

  it("counts different effective arguments independently", () => {
    const state = createSourceProfileRepeatCallGuardState();

    expect(
      enforceSourceProfileRepeatCallGuard(
        state,
        { git_url: "https://x/repo.git", ref: "main" },
        "call-1"
      )
    ).toBeNull();
    expect(
      enforceSourceProfileRepeatCallGuard(
        state,
        { git_url: "https://x/repo.git", ref: "dev" },
        "call-2"
      )
    ).toBeNull();
    expect(
      enforceSourceProfileRepeatCallGuard(
        state,
        { git_url: "https://x/repo.git", ref: "main" },
        "call-3"
      )
    ).toBeNull();
  });
});

describe("ServerLlmExecutor source-profile repeat guard integration", () => {
  it("returns a tool error from the executor on the third identical source-profile call", async () => {
    const publish = vi.fn(async () => undefined);
    const executor = new ServerLlmExecutor({
      broker: { replay: vi.fn(async () => []) },
      eventPublisher: { publish },
    } as any) as any;
    const executeParams = {
      actor: { tenantId: "tenant-1", userId: "user-1" },
      sessionId: "session-1",
      runId: "run-1",
      message: "inspect source",
      sessionContext: {},
    };
    const gateState = createSourceProfileGateState();
    const repeatGuardState = createSourceProfileRepeatCallGuardState();

    const call = (id: string) =>
      executor.handleInspectProjectSourceToolCall(
        executeParams,
        {
          toolCall: {
            id,
            type: "function",
            function: {
              name: SOURCE_PROFILE_TOOL,
              arguments: "{}",
            },
          },
        },
        gateState,
        repeatGuardState
      );

    await call("call-1");
    await call("call-2");
    const result = await call("call-3");

    expect(result.type).toBe("tool_output");
    const payload = JSON.parse(result.content);
    expect(payload.isError).toBe(true);
    expect(payload.tool_name).toBe(SOURCE_PROFILE_TOOL);
    expect(payload.capability_mismatch).toContain("official deployment docs");
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "chat.trace",
        data: expect.objectContaining({
          tool_call_id: "call-3",
          output: expect.objectContaining({ isError: true }),
        }),
      })
    );
  });
});
