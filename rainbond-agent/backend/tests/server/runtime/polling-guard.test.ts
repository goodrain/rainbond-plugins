// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  createPollingGuardState,
  recordPollingObservation,
  shouldDeferPollingToolCall,
} from "../../../src/server/runtime/polling-guard";

describe("polling guard", () => {
  it("allows the first status check after build starts and annotates in-flight output", () => {
    const state = createPollingGuardState();

    const observation = recordPollingObservation(state, {
      toolName: "rainbond_get_component_summary",
      input: { service_id: "svc-react" },
      output: {
        structuredContent: {
          service: { service_cname: "react-app" },
          status: { status: "building" },
        },
      },
    });

    expect(observation).toMatchObject({
      inFlight: true,
      output: {
        structuredContent: {
          polling_advice: {
            should_stop_polling: true,
            message_to_user: expect.stringContaining("正在构建"),
          },
        },
      },
    });
  });

  it("defers a repeated MCP call of the same polling type for the same component", () => {
    const state = createPollingGuardState();

    recordPollingObservation(state, {
      toolName: "rainbond_get_component_build_logs",
      input: { service_id: "svc-react", event_id: "event-1" },
      output: {
        structuredContent: {
          pending: true,
          logs: [],
        },
      },
    });

    const decision = shouldDeferPollingToolCall(state, {
      toolName: "rainbond_get_component_build_logs",
      input: { service_id: "svc-react", event_id: "event-1" },
    });

    expect(decision).toMatchObject({
      defer: true,
      output: {
        polling_deferred: true,
        polling_type: "build_logs",
        service_id: "svc-react",
        event_id: "event-1",
        last_phase: "building",
        next_check_after_seconds: 90,
      },
    });
  });

  it("allows a different polling type once for the same in-flight component", () => {
    const state = createPollingGuardState();

    recordPollingObservation(state, {
      toolName: "rainbond_get_component_build_logs",
      input: { service_id: "svc-react", event_id: "event-1" },
      output: {
        structuredContent: {
          pending: true,
          logs: [],
        },
      },
    });

    const decision = shouldDeferPollingToolCall(state, {
      toolName: "rainbond_get_component_summary",
      input: { service_id: "svc-react" },
    });

    expect(decision.defer).toBe(false);
  });

  it("clears the guard when terminal failure evidence appears", () => {
    const state = createPollingGuardState();

    recordPollingObservation(state, {
      toolName: "rainbond_get_component_events",
      input: { service_id: "svc-react" },
      output: {
        structuredContent: {
          event_status: "building",
        },
      },
    });
    recordPollingObservation(state, {
      toolName: "rainbond_get_component_events",
      input: { service_id: "svc-react" },
      output: {
        structuredContent: {
          event_status: "failure",
          message: "BUILD FAILED",
        },
      },
    });

    expect(
      shouldDeferPollingToolCall(state, {
        toolName: "rainbond_get_component_events",
        input: { service_id: "svc-react" },
      }).defer
    ).toBe(false);
  });
});
