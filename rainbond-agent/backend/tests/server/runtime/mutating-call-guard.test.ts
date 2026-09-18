// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  createMutatingCallGuardState,
  recordSuccessfulMutatingCall,
  recordUnknownMutatingCall,
  enforceMutatingCallDedupGuard,
  createCurrentUserCacheState,
  readCachedCurrentUser,
  recordCurrentUser,
  CURRENT_USER_TOOL_NAME,
} from "../../../src/server/runtime/mutating-call-guard";

describe("enforceMutatingCallDedupGuard", () => {
  it("blocks an identical mutating call after a prior success", () => {
    const state = createMutatingCallGuardState();
    const toolName = "rainbond_manage_component_dependency";
    const args = { service_id: "svc-1", dep_service_id: "svc-2" };

    // First call: not yet recorded → allowed.
    expect(
      enforceMutatingCallDedupGuard(state, toolName, args, "call-1")
    ).toBeNull();

    // Record success, then an identical repeat must be intercepted.
    recordSuccessfulMutatingCall(state, toolName, args, "ok: dependency linked");
    const blocked = enforceMutatingCallDedupGuard(
      state,
      toolName,
      args,
      toolName
    );

    expect(blocked).not.toBeNull();
    const payload = JSON.parse(blocked!.content);
    expect(payload.isError).toBe(true);
    expect(payload.error).toContain("已成功执行");
    expect(payload.tool_name).toBe(toolName);
    expect(payload.previous_result_summary).toContain("dependency linked");
    expect(blocked!.toolName).toBe(toolName);
  });

  it("treats key-order differences as the same call", () => {
    const state = createMutatingCallGuardState();
    const toolName = "rainbond_manage_component_dependency";

    recordSuccessfulMutatingCall(
      state,
      toolName,
      { service_id: "svc-1", dep_service_id: "svc-2" },
      "done"
    );

    // Same values, different key order → must be treated as identical.
    const blocked = enforceMutatingCallDedupGuard(
      state,
      toolName,
      { dep_service_id: "svc-2", service_id: "svc-1" },
      "call-2"
    );

    expect(blocked).not.toBeNull();
  });

  it("allows a repeat when the prior attempt was not recorded as success", () => {
    const state = createMutatingCallGuardState();
    const toolName = "rainbond_manage_component_dependency";
    const args = { service_id: "svc-1", dep_service_id: "svc-2" };

    // No recordSuccessfulMutatingCall → represents a prior failure.
    expect(
      enforceMutatingCallDedupGuard(state, toolName, args, "call-1")
    ).toBeNull();
    expect(
      enforceMutatingCallDedupGuard(state, toolName, args, "call-2")
    ).toBeNull();
  });

  it("blocks every later replay of a mutation whose transport result is unknown", () => {
    const state = createMutatingCallGuardState();
    const toolName = "rainbond_create_ai_engine_instance";
    recordUnknownMutatingCall(state, toolName);

    for (const args of [
      { instance_name: "qwen-a" },
      { instance_name: "qwen-a", retry: true },
    ]) {
      const blocked = enforceMutatingCallDedupGuard(state, toolName, args, toolName);
      expect(blocked).not.toBeNull();
      expect(JSON.parse(blocked!.content)).toMatchObject({
        isError: true,
        reason: "mutation_result_unknown",
        next_operation: "read_status_only",
      });
    }
    expect(enforceMutatingCallDedupGuard(
      state,
      "rainbond_get_ai_engine_instance",
      { instance_id: "inst-1" },
      "rainbond_get_ai_engine_instance"
    )).toBeNull();
  });

  it("does not intercept read-only tool calls", () => {
    const state = createMutatingCallGuardState();
    const toolName = "rainbond_get_component_summary";
    const args = { service_id: "svc-1" };

    recordSuccessfulMutatingCall(state, toolName, args, "summary");

    // Even if (hypothetically) recorded, the guard skips read-only names.
    expect(
      enforceMutatingCallDedupGuard(state, toolName, args, "call-2")
    ).toBeNull();
  });

  it("scopes dedup per tool name", () => {
    const state = createMutatingCallGuardState();
    const args = { service_id: "svc-1" };

    recordSuccessfulMutatingCall(state, "rainbond_build_component", args, "built");

    // A different mutating tool with the same args is unaffected.
    expect(
      enforceMutatingCallDedupGuard(
        state,
        "rainbond_restart_component",
        args,
        "call-2"
      )
    ).toBeNull();
  });

  it("does not record read-only tools as dedup targets", () => {
    const state = createMutatingCallGuardState();
    const toolName = "rainbond_query_components";
    const args = { query: "demo" };

    recordSuccessfulMutatingCall(state, toolName, args, "items");

    // Read-only names are never recorded, so a repeat stays allowed.
    expect(
      enforceMutatingCallDedupGuard(state, toolName, args, "call-2")
    ).toBeNull();
  });
});

describe("current-user per-run cache", () => {
  it("caches the first successful get_current_user result", () => {
    const cache = createCurrentUserCacheState();
    expect(readCachedCurrentUser(cache)).toBeNull();

    recordCurrentUser(cache, { user_id: "u-1", nick_name: "alice" });
    const cached = readCachedCurrentUser(cache);

    expect(cached).not.toBeNull();
    const payload = JSON.parse(cached!.content);
    expect(payload.structuredContent.user_id).toBe("u-1");
    expect(payload.cache_note).toContain("缓存结果");
    expect(cached!.toolName).toBe(CURRENT_USER_TOOL_NAME);
  });

  it("returns null before the first result is recorded", () => {
    const cache = createCurrentUserCacheState();
    expect(readCachedCurrentUser(cache)).toBeNull();
  });

  it("keeps the first result and ignores later overwrites", () => {
    const cache = createCurrentUserCacheState();
    recordCurrentUser(cache, { user_id: "u-1" });
    recordCurrentUser(cache, { user_id: "u-2" });

    const cached = readCachedCurrentUser(cache);
    const payload = JSON.parse(cached!.content);
    expect(payload.structuredContent.user_id).toBe("u-1");
  });
});
