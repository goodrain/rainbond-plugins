// @vitest-environment node
import { describe, expect, it } from "vitest";
import { evaluateScheduledTaskAssertions } from "../../../src/server/scheduled-tasks/inspection-assertion-evaluator";
import type {
  ScheduledTaskAssertion,
  ScheduledTaskObservation,
} from "../../../src/server/scheduled-tasks/inspection-assertion-types";

describe("evaluateScheduledTaskAssertions", () => {
  it("marks a component status assertion abnormal when expected closed but actual running", () => {
    const assertions: ScheduledTaskAssertion[] = [
      {
        assertion_id: "ast_component_status_closed",
        subject: "component",
        field: "component.status",
        operator: "in",
        expected: ["closed", "stopped"],
        severity: "high",
        confidence: "high",
        source: "rule",
        description: "组件应处于关闭状态",
      },
    ];
    const observations: ScheduledTaskObservation[] = [
      {
        subject: "component",
        field: "component.status",
        actual: "running",
        source_tool: "rainbond_get_component_summary",
        source_event_sequence: 1,
        message: "组件当前状态为 running",
      },
    ];

    const result = evaluateScheduledTaskAssertions({ assertions, observations });

    expect(result.status).toBe("abnormal");
    expect(result.assertionResults).toEqual([
      expect.objectContaining({
        matched: false,
        field: "component.status",
        expected: ["closed", "stopped"],
        actual: "running",
      }),
    ]);
  });

  it("marks a component status assertion normal when expected running and actual running", () => {
    const result = evaluateScheduledTaskAssertions({
      assertions: [
        {
          assertion_id: "ast_component_status_running",
          subject: "component",
          field: "component.status",
          operator: "in",
          expected: ["running", "ready", "healthy"],
          severity: "high",
          confidence: "high",
          source: "rule",
          description: "组件应处于运行状态",
        },
      ],
      observations: [
        {
          subject: "component",
          field: "component.status",
          actual: "running",
          source_tool: "rainbond_get_component_summary",
          source_event_sequence: 1,
          message: "组件当前状态为 running",
        },
      ],
    });

    expect(result.status).toBe("normal");
    expect(result.assertionResults[0]).toMatchObject({
      matched: true,
      actual: "running",
    });
  });

  it("returns needs_confirmation when the required observation is missing", () => {
    const result = evaluateScheduledTaskAssertions({
      assertions: [
        {
          assertion_id: "ast_outer_port",
          subject: "component",
          field: "component.port.80.outer_service",
          operator: "equals",
          expected: true,
          severity: "medium",
          confidence: "high",
          source: "rule",
          description: "80 端口应开启对外访问",
        },
      ],
      observations: [],
    });

    expect(result.status).toBe("needs_confirmation");
    expect(result.assertionResults[0]).toMatchObject({
      matched: null,
      actual: undefined,
    });
  });

  it("marks threshold assertions abnormal when usage exceeds the allowed maximum", () => {
    const result = evaluateScheduledTaskAssertions({
      assertions: [
        {
          assertion_id: "ast_node_disk_usage_percent_lte_80",
          subject: "cluster",
          field: "node.disk.usage_percent",
          operator: "lte",
          expected: 80,
          severity: "high",
          confidence: "high",
          source: "rule",
          description: "节点磁盘使用率应不超过 80%",
        },
      ],
      observations: [
        {
          subject: "node",
          field: "node.disk.usage_percent",
          actual: 85.6,
          source_tool: "rainbond_get_region_node_detail",
          source_event_sequence: 2,
          message: "节点磁盘使用率为 85.6%",
        },
      ],
    });

    expect(result.status).toBe("abnormal");
    expect(result.assertionResults[0]).toMatchObject({
      matched: false,
      actual: 85.6,
    });
  });

  it("returns needs_confirmation for single quantifier when multiple observations match", () => {
    const result = evaluateScheduledTaskAssertions({
      assertions: [
        {
          assertion_id: "ast_pod_ready",
          subject: "pod",
          field: "pod.ready",
          metric_key: "pod.ready",
          quantifier: "single",
          operator: "equals",
          expected: true,
          severity: "high",
          severity_policy: "critical",
          confidence: "high",
          extraction_confidence: "high",
          source: "rule",
          description: "Pod 应处于 Ready 状态",
        },
      ],
      observations: [
        {
          subject: "pod",
          field: "pod.ready",
          metric_key: "pod.ready",
          actual: true,
          source_tool: "rainbond_kube_list_resources",
          source_event_sequence: 1,
          metric_ref_id: "1:0",
          quality: "observed",
          message: "pod-a Ready",
        },
        {
          subject: "pod",
          field: "pod.ready",
          metric_key: "pod.ready",
          actual: false,
          source_tool: "rainbond_kube_list_resources",
          source_event_sequence: 1,
          metric_ref_id: "1:1",
          quality: "observed",
          message: "pod-b NotReady",
        },
      ],
    });

    expect(result.status).toBe("needs_confirmation");
    expect(result.assertionResults[0]).toMatchObject({
      matched: null,
      message: expect.stringContaining("匹配到多个实际值"),
    });
  });

  it("uses max quantifier to compare the worst numeric observation", () => {
    const result = evaluateScheduledTaskAssertions({
      assertions: [
        {
          assertion_id: "ast_node_disk_lte_80",
          subject: "cluster",
          field: "node.disk.usage_percent",
          metric_key: "node.disk.usage_percent",
          quantifier: "max",
          operator: "lte",
          expected: 80,
          severity: "high",
          severity_policy: "critical",
          confidence: "high",
          extraction_confidence: "high",
          source: "rule",
          description: "节点磁盘使用率应不超过 80%",
        },
      ],
      observations: [
        {
          subject: "node",
          field: "node.disk.usage_percent",
          metric_key: "node.disk.usage_percent",
          actual: 62,
          source_tool: "rainbond_get_region_node_detail",
          source_event_sequence: 2,
          metric_ref_id: "2:0",
          quality: "observed",
          message: "node-a 磁盘使用率为 62%",
        },
        {
          subject: "node",
          field: "node.disk.usage_percent",
          metric_key: "node.disk.usage_percent",
          actual: 85.6,
          source_tool: "rainbond_get_region_node_detail",
          source_event_sequence: 2,
          metric_ref_id: "2:1",
          quality: "observed",
          message: "node-b 磁盘使用率为 85.6%",
        },
      ],
    });

    expect(result.status).toBe("abnormal");
    expect(result.assertionResults[0]).toMatchObject({
      actual: 85.6,
      matched: false,
      metric_refs: [
        expect.objectContaining({
          metric_ref_id: "2:1",
          value: 85.6,
        }),
      ],
    });
  });

  it("returns needs_confirmation rather than abnormal for invalid numeric evidence", () => {
    const result = evaluateScheduledTaskAssertions({
      assertions: [
        {
          assertion_id: "ast_node_disk_lte_80",
          subject: "cluster",
          field: "node.disk.usage_percent",
          metric_key: "node.disk.usage_percent",
          value_type: "number",
          quantifier: "single",
          operator: "lte",
          expected: 80,
          severity: "high",
          severity_policy: "critical",
          confidence: "high",
          source: "rule",
          description: "节点磁盘使用率应不超过 80%",
        },
      ],
      observations: [
        {
          subject: "node",
          field: "node.disk.usage_percent",
          metric_key: "node.disk.usage_percent",
          value_type: "number",
          actual: "unknown",
          source_tool: "rainbond_get_region_node_detail",
          source_event_sequence: 2,
          metric_ref_id: "2:0",
          logical_metric_id: "node.disk.usage_percent:node-a",
          quality: "observed",
          message: "node-a 磁盘使用率未知",
        },
      ],
    });

    expect(result.status).toBe("needs_confirmation");
    expect(result.assertionResults[0]).toMatchObject({
      matched: null,
      actual: "unknown",
    });
  });

  it("supports cluster namespace labels and dimensions selectors", () => {
    const result = evaluateScheduledTaskAssertions({
      assertions: [
        {
          assertion_id: "ast_pod_ready_selected",
          subject: "pod",
          field: "pod.ready",
          metric_key: "pod.ready",
          value_type: "boolean",
          selector: {
            cluster: "region-a",
            namespace: "ns-a",
            kind: "pod",
            name: "api-0",
            labels: { app: "demo", tier: "api" },
            dimensions: { container: "web" },
          },
          quantifier: "single",
          operator: "equals",
          expected: true,
          severity: "high",
          severity_policy: "critical",
          confidence: "high",
          source: "rule",
          description: "指定 Pod 应 Ready",
        },
      ],
      observations: [
        {
          subject: "pod",
          subject_cluster: "region-a",
          subject_namespace: "ns-a",
          subject_name: "api-0",
          field: "pod.ready",
          metric_key: "pod.ready",
          value_type: "boolean",
          actual: true,
          labels: { app: "demo", tier: "api", version: "v1" },
          dimensions: { container: "web", condition: "Ready" },
          source_tool: "rainbond_kube_list_resources",
          source_event_sequence: 3,
          metric_ref_id: "3:0",
          logical_metric_id: "pod.ready:region-a/ns-a/api-0/web",
          quality: "observed",
          message: "api-0 Ready",
        },
        {
          subject: "pod",
          subject_cluster: "region-a",
          subject_namespace: "ns-a",
          subject_name: "api-1",
          field: "pod.ready",
          metric_key: "pod.ready",
          value_type: "boolean",
          actual: false,
          labels: { app: "demo", tier: "api" },
          dimensions: { container: "web" },
          source_tool: "rainbond_kube_list_resources",
          source_event_sequence: 3,
          metric_ref_id: "3:1",
          logical_metric_id: "pod.ready:region-a/ns-a/api-1/web",
          quality: "observed",
          message: "api-1 NotReady",
        },
      ],
    });

    expect(result.status).toBe("normal");
    expect(result.assertionResults[0]).toMatchObject({
      matched: true,
      actual: true,
      metric_refs: [
        expect.objectContaining({
          metric_ref_id: "3:0",
        }),
      ],
    });
  });

  it("does not mark all or count satisfied when batch evidence is incomplete", () => {
    const result = evaluateScheduledTaskAssertions({
      assertions: [
        {
          assertion_id: "ast_all_pods_ready",
          subject: "pod",
          field: "pod.ready",
          metric_key: "pod.ready",
          value_type: "boolean",
          quantifier: "all",
          operator: "equals",
          expected: true,
          severity: "high",
          severity_policy: "critical",
          confidence: "high",
          source: "rule",
          description: "所有 Pod 应 Ready",
        },
        {
          assertion_id: "ast_pod_count_gte_1",
          subject: "pod",
          field: "pod.ready",
          metric_key: "pod.ready",
          quantifier: "count",
          operator: "gte",
          expected: 1,
          severity: "medium",
          severity_policy: "warning",
          confidence: "high",
          source: "rule",
          description: "至少应有 1 个 Pod",
        },
      ],
      observations: [
        {
          subject: "pod",
          field: "pod.ready",
          metric_key: "pod.ready",
          value_type: "boolean",
          actual: true,
          batch_id: "pods-page-1",
          batch_complete: false,
          source_tool: "rainbond_kube_list_resources",
          source_event_sequence: 4,
          metric_ref_id: "4:0",
          logical_metric_id: "pod.ready:pod-a",
          quality: "observed",
          message: "pod-a Ready",
        },
      ],
    });

    expect(result.status).toBe("needs_confirmation");
    expect(result.assertionResults.map((item) => item.matched)).toEqual([
      null,
      null,
    ]);
  });

  it("does not mark max satisfied when batch evidence is incomplete", () => {
    const result = evaluateScheduledTaskAssertions({
      assertions: [
        {
          assertion_id: "ast_node_disk_lte_80",
          subject: "cluster",
          field: "node.disk.usage_percent",
          metric_key: "node.disk.usage_percent",
          value_type: "number",
          quantifier: "max",
          operator: "lte",
          expected: 80,
          severity: "high",
          severity_policy: "critical",
          confidence: "high",
          source: "rule",
          description: "节点磁盘使用率应不超过 80%",
        },
      ],
      observations: [
        {
          subject: "node",
          field: "node.disk.usage_percent",
          metric_key: "node.disk.usage_percent",
          value_type: "number",
          actual: 62,
          batch_id: "nodes-page-1",
          batch_complete: false,
          source_tool: "rainbond_get_region_node_detail",
          source_event_sequence: 5,
          metric_ref_id: "5:0",
          logical_metric_id: "node.disk.usage_percent:node-a",
          quality: "observed",
          message: "node-a 磁盘使用率为 62%",
        },
      ],
    });

    expect(result.status).toBe("needs_confirmation");
    expect(result.assertionResults[0]).toMatchObject({
      matched: null,
      actual: 62,
    });
  });

  it("proves max lte false from a violating witness even when batch evidence is incomplete", () => {
    const result = evaluateScheduledTaskAssertions({
      assertions: [
        {
          assertion_id: "ast_node_disk_lte_80",
          subject: "cluster",
          field: "node.disk.usage_percent",
          metric_key: "node.disk.usage_percent",
          value_type: "number",
          quantifier: "max",
          operator: "lte",
          expected: 80,
          severity: "high",
          severity_policy: "critical",
          confidence: "high",
          source: "rule",
          description: "节点磁盘使用率应不超过 80%",
        },
      ],
      observations: [
        {
          subject: "node",
          field: "node.disk.usage_percent",
          metric_key: "node.disk.usage_percent",
          value_type: "number",
          actual: 85.6,
          batch_id: "nodes-page-1",
          batch_complete: false,
          source_tool: "rainbond_get_region_node_detail",
          source_event_sequence: 6,
          metric_ref_id: "6:0",
          logical_metric_id: "node.disk.usage_percent:node-a",
          quality: "observed",
          message: "node-a 磁盘使用率为 85.6%",
        },
      ],
    });

    expect(result.status).toBe("abnormal");
    expect(result.assertionResults[0]).toMatchObject({
      matched: false,
      actual: 85.6,
    });
  });

  it("keeps a confirmed critical failure abnormal when another assertion is unknown", () => {
    const result = evaluateScheduledTaskAssertions({
      assertions: [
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
          description: "组件应运行",
        },
        {
          assertion_id: "ast_pod_ready",
          subject: "pod",
          field: "pod.ready",
          metric_key: "pod.ready",
          value_type: "boolean",
          operator: "equals",
          expected: true,
          severity: "high",
          severity_policy: "critical",
          confidence: "high",
          source: "rule",
          description: "Pod 应 Ready",
        },
      ],
      observations: [
        {
          subject: "component",
          field: "component.status",
          metric_key: "component.status",
          actual: "closed",
          source_tool: "rainbond_get_component_summary",
          source_event_sequence: 7,
          metric_ref_id: "7:0",
          logical_metric_id: "component.status:svc-a",
          quality: "observed",
          message: "组件已关闭",
        },
      ],
    });

    expect(result.status).toBe("abnormal");
    expect(result.assertionResults.map((item) => item.matched)).toEqual([
      false,
      null,
    ]);
  });

  it("returns needs_confirmation for warning failure plus unknown critical assertion", () => {
    const result = evaluateScheduledTaskAssertions({
      assertions: [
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
          description: "组件应运行",
        },
        {
          assertion_id: "ast_restart_count",
          subject: "pod",
          field: "pod.restart_count",
          metric_key: "pod.restart_count",
          value_type: "number",
          operator: "lte",
          expected: 3,
          severity: "medium",
          severity_policy: "warning",
          confidence: "high",
          source: "rule",
          description: "Pod 重启次数不应超过 3",
        },
      ],
      observations: [
        {
          subject: "pod",
          field: "pod.restart_count",
          metric_key: "pod.restart_count",
          value_type: "number",
          actual: 5,
          source_tool: "rainbond_kube_list_resources",
          source_event_sequence: 8,
          metric_ref_id: "8:0",
          logical_metric_id: "pod.restart_count:pod-a",
          quality: "observed",
          message: "pod-a 重启 5 次",
        },
      ],
    });

    expect(result.status).toBe("needs_confirmation");
    expect(result.assertionResults.map((item) => item.matched)).toEqual([
      null,
      false,
    ]);
  });

  it("does not treat duplicate same logical metric identity and value as multiple single values", () => {
    const result = evaluateScheduledTaskAssertions({
      assertions: [
        {
          assertion_id: "ast_component_status_closed",
          subject: "component",
          field: "component.status",
          metric_key: "component.status",
          quantifier: "single",
          operator: "in",
          expected: ["closed", "stopped"],
          severity: "high",
          severity_policy: "critical",
          confidence: "high",
          source: "rule",
          description: "组件应关闭",
        },
      ],
      observations: [
        {
          subject: "component",
          subject_name: "svc-a",
          field: "component.status",
          metric_key: "component.status",
          actual: "closed",
          source_tool: "rainbond_get_component_summary",
          source_event_sequence: 9,
          metric_ref_id: "9:summary",
          logical_metric_id: "component.status:svc-a",
          quality: "observed",
          message: "summary_metrics: closed",
        },
        {
          subject: "component",
          subject_name: "svc-a",
          field: "component.status",
          metric_key: "component.status",
          actual: "closed",
          source_tool: "rainbond_get_component_summary",
          source_event_sequence: 9,
          metric_ref_id: "9:derived",
          logical_metric_id: "component.status:svc-a",
          quality: "observed",
          message: "service.status: closed",
        },
      ],
    });

    expect(result.status).toBe("normal");
    expect(result.assertionResults[0]).toMatchObject({
      matched: true,
      actual: "closed",
    });
    expect(result.assertionResults[0].metric_refs).toHaveLength(2);
  });
});
