import { describe, expect, it } from "vitest";
import {
  FAILURE_CONTEXT_TOOL_NAME,
  extractFailureContextSignals,
} from "./failure-context-signals.js";

describe("extractFailureContextSignals", () => {
  it("reads classified_reason and verification_level from structuredContent", () => {
    const output = {
      structuredContent: {
        classified_reason: "image_pull_failed",
        verification_level: "pod_evidence",
        event: { event_id: "ev1" },
      },
    };
    expect(
      extractFailureContextSignals(FAILURE_CONTEXT_TOOL_NAME, output)
    ).toEqual({
      classified_reason: "image_pull_failed",
      verification_level: "pod_evidence",
    });
  });

  it("falls back to JSON in the first text content block", () => {
    const output = {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            classified_reason: "config_file_configmap_missing",
            verification_level: "event_only",
          }),
        },
      ],
    };
    expect(
      extractFailureContextSignals(FAILURE_CONTEXT_TOOL_NAME, output)
    ).toEqual({
      classified_reason: "config_file_configmap_missing",
      verification_level: "event_only",
    });
  });

  it("omits verification_level when absent but keeps classified_reason", () => {
    const output = {
      structuredContent: { classified_reason: "unknown" },
    };
    expect(
      extractFailureContextSignals(FAILURE_CONTEXT_TOOL_NAME, output)
    ).toEqual({ classified_reason: "unknown" });
  });

  it("returns undefined for other tools", () => {
    const output = {
      structuredContent: { classified_reason: "crash_loop" },
    };
    expect(
      extractFailureContextSignals("rainbond_get_component_events", output)
    ).toBeUndefined();
  });

  it("returns undefined for malformed output", () => {
    expect(
      extractFailureContextSignals(FAILURE_CONTEXT_TOOL_NAME, undefined)
    ).toBeUndefined();
    expect(
      extractFailureContextSignals(FAILURE_CONTEXT_TOOL_NAME, "oops")
    ).toBeUndefined();
    expect(
      extractFailureContextSignals(FAILURE_CONTEXT_TOOL_NAME, {
        structuredContent: { classified_reason: "" },
      })
    ).toBeUndefined();
    expect(
      extractFailureContextSignals(FAILURE_CONTEXT_TOOL_NAME, {
        content: [{ type: "text", text: "not json" }],
      })
    ).toBeUndefined();
  });
});
