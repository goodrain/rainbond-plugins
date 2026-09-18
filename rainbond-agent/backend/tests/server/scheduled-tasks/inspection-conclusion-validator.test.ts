// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  parseScheduledTaskJudgeClaims,
  validateScheduledTaskJudgeClaims,
} from "../../../src/server/scheduled-tasks/inspection-conclusion-validator";
import type { ScheduledTaskAssertion } from "../../../src/server/scheduled-tasks/inspection-assertion-types";
import type { ScheduledTaskSanitizedEvidence } from "../../../src/server/scheduled-tasks/inspection-evidence-sanitizer";

const assertions: ScheduledTaskAssertion[] = [
  {
    assertion_id: "ast_component_running",
    subject: "component",
    field: "component.status",
    metric_key: "component.status",
    operator: "in",
    expected: ["running", "ready", "healthy"],
    severity: "high",
    severity_policy: "critical",
    confidence: "high",
    source: "rule",
    description: "组件应处于运行状态",
  },
  {
    assertion_id: "ast_pod_ready",
    subject: "pod",
    field: "pod.ready",
    metric_key: "pod.ready",
    operator: "equals",
    expected: true,
    severity: "medium",
    severity_policy: "warning",
    confidence: "high",
    source: "rule",
    description: "Pod 应 Ready",
  },
];

const evidence: ScheduledTaskSanitizedEvidence[] = [
  {
    evidence_ref_id: "evidence:component-status",
    metric_ref_id: "1:0",
    metric_key: "component.status",
    value: "closed",
    value_digest: "digest-status",
    subject: { kind: "component", name: "demo" },
    event_sequence: 1,
    source_path: "$.service.status",
    message: "组件状态 closed",
  },
  {
    evidence_ref_id: "evidence:pod-ready",
    metric_ref_id: "2:0",
    metric_key: "pod.ready",
    value: true,
    value_digest: "digest-ready",
    subject: { kind: "pod", name: "demo-0" },
    event_sequence: 2,
    source_path: "$.pods[0].ready",
    message: "Pod Ready",
  },
];

describe("validateScheduledTaskJudgeClaims", () => {
  it("requires one unique claim for every unresolved assertion", () => {
    const parsed = parseScheduledTaskJudgeClaims({
      schema_version: 2,
      claims: [
        {
          assertion_id: "ast_component_running",
          proposed_match: false,
          evidence_ref_ids: ["evidence:component-status"],
        },
      ],
    });
    expect(parsed).not.toHaveProperty("invalidReason");

    const result = validateScheduledTaskJudgeClaims({
      claims: parsed as any,
      assertions,
      evidence,
    });

    expect(result).toMatchObject({
      invalidReason: expect.stringContaining("claim 数量"),
    });
  });

  it("rejects duplicate assertion claims", () => {
    const parsed = parseScheduledTaskJudgeClaims({
      schema_version: 2,
      claims: [
        {
          assertion_id: "ast_component_running",
          proposed_match: false,
          evidence_ref_ids: ["evidence:component-status"],
        },
        {
          assertion_id: "ast_component_running",
          proposed_match: false,
          evidence_ref_ids: ["evidence:component-status"],
        },
      ],
    });

    const result = validateScheduledTaskJudgeClaims({
      claims: parsed as any,
      assertions,
      evidence,
    });

    expect(result).toMatchObject({
      invalidReason: expect.stringContaining("重复返回断言"),
    });
  });

  it("rejects unknown evidence refs", () => {
    const parsed = parseScheduledTaskJudgeClaims({
      schema_version: 2,
      claims: [
        {
          assertion_id: "ast_component_running",
          proposed_match: false,
          evidence_ref_ids: ["evidence:missing"],
        },
        {
          assertion_id: "ast_pod_ready",
          proposed_match: true,
          evidence_ref_ids: ["evidence:pod-ready"],
        },
      ],
    });

    const result = validateScheduledTaskJudgeClaims({
      claims: parsed as any,
      assertions,
      evidence,
    });

    expect(result).toMatchObject({
      invalidReason: expect.stringContaining("无法验证的 evidence_ref_id"),
    });
  });

  it("recomputes final evaluation from cited metric evidence", () => {
    const parsed = parseScheduledTaskJudgeClaims({
      schema_version: 2,
      advisory_status: "normal",
      claims: [
        {
          assertion_id: "ast_component_running",
          proposed_match: true,
          evidence_ref_ids: ["evidence:component-status"],
          explanation: "模型声称正常，但证据是 closed。",
        },
        {
          assertion_id: "ast_pod_ready",
          proposed_match: true,
          evidence_ref_ids: ["evidence:pod-ready"],
          explanation: "Pod Ready。",
        },
      ],
    });

    const result = validateScheduledTaskJudgeClaims({
      claims: parsed as any,
      assertions,
      evidence,
    });

    expect(result).toMatchObject({
      evaluation: {
        status: "abnormal",
        assertionResults: [
          expect.objectContaining({
            assertion_id: "ast_component_running",
            matched: false,
            actual: "closed",
          }),
          expect.objectContaining({
            assertion_id: "ast_pod_ready",
            matched: true,
            actual: true,
          }),
        ],
      },
    });
  });
});
