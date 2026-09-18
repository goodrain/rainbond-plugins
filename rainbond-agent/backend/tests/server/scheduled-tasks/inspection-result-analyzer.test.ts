// @vitest-environment node
import { describe, expect, it } from "vitest";
import { analyzeScheduledTaskInspection } from "../../../src/server/scheduled-tasks/inspection-result-analyzer";

function baseRun(overrides = {}) {
  return {
    tenantId: "t1",
    taskRunId: "str-1",
    taskId: "task-1",
    status: "completed",
    triggerType: "manual_test",
    actorSnapshot: {},
    targetContext: {
      region_name: "rainbond",
      team_name: "team-a",
      app_id: 778,
      component_id: "gr-demo",
      component_name: "demo",
    },
    inputPrompt: "巡检这个组件",
    createdAt: "2026-07-16T00:00:00.000Z",
    updatedAt: "2026-07-16T00:00:00.000Z",
    ...overrides,
  } as any;
}

describe("analyzeScheduledTaskInspection", () => {
  it("marks component runtime health abnormal from structured service status without relying on prompt keywords", () => {
    const result = analyzeScheduledTaskInspection({
      run: baseRun({ resultMode: "assertion" }),
      assertions: [
        {
          assertion_id: "ast_component_status_running",
          subject: "component",
          field: "component.status",
          metric_key: "component.status",
          operator: "in",
          expected: ["running", "ready", "healthy"],
          severity: "high",
          severity_policy: "critical",
          confidence: "high",
          extraction_confidence: "high",
          source: "rule",
          description: "组件应处于运行状态",
        },
      ],
      events: [
        {
          tenantId: "t1",
          taskRunId: "str-1",
          sequence: 1,
          eventType: "tool.finished",
          eventData: {
            tool_name: "rainbond_get_component_summary",
            output_summary: {
              structuredContent: {
                service: {
                  service_alias: "gr-demo",
                  service_cname: "demo",
                  status: "closed",
                },
              },
            },
          },
          createdAt: "2026-07-16T00:00:01.000Z",
        },
      ],
    });

    expect(result.status).toBe("abnormal");
    expect(result.label).toBe("异常");
    expect(result.evidence).toEqual([
      expect.objectContaining({
        source: "rainbond_get_component_summary",
        field: "component.status",
        expected: "running/ready/healthy",
        actual: "closed",
      }),
    ]);
  });

  it("marks component runtime health normal when structured service status is running", () => {
    const result = analyzeScheduledTaskInspection({
      run: baseRun({ resultMode: "assertion" }),
      assertions: [
        {
          assertion_id: "ast_component_status_running",
          subject: "component",
          field: "component.status",
          metric_key: "component.status",
          operator: "in",
          expected: ["running", "ready", "healthy"],
          severity: "high",
          severity_policy: "critical",
          confidence: "high",
          extraction_confidence: "high",
          source: "rule",
          description: "组件应处于运行状态",
        },
      ],
      events: [
        {
          tenantId: "t1",
          taskRunId: "str-1",
          sequence: 1,
          eventType: "tool.finished",
          eventData: {
            tool_name: "rainbond_get_component_summary",
            output_summary: {
              structuredContent: {
                service: {
                  status: "running",
                },
              },
            },
          },
          createdAt: "2026-07-16T00:00:01.000Z",
        },
      ],
    });

    expect(result.status).toBe("normal");
    expect(result.evidence).toEqual([
      expect.objectContaining({
        field: "component.status",
        expected: "running/ready/healthy",
        actual: "running",
      }),
    ]);
  });

  it("treats duplicate summary and legacy closed status as one observation", () => {
    const result = analyzeScheduledTaskInspection({
      run: baseRun({ resultMode: "assertion" }),
      assertions: [
        {
          assertion_id: "ast_component_status_closed",
          subject: "component",
          field: "component.status",
          metric_key: "component.status",
          operator: "in",
          expected: ["closed", "stopped"],
          severity: "high",
          severity_policy: "critical",
          confidence: "high",
          source: "rule",
          description: "组件应处于关闭状态",
        },
      ],
      events: [
        {
          tenantId: "t1",
          taskRunId: "str-1",
          sequence: 1,
          eventType: "tool.finished",
          eventData: {
            tool_name: "rainbond_get_component_summary",
            output_summary: {
              structuredContent: {
                summary_metrics: [
                  {
                    metric_id: "status",
                    metric_key: "component.status",
                    subject: { kind: "component", name: "demo" },
                    value: "closed",
                  },
                ],
                service: { status: "closed" },
              },
            },
          },
          createdAt: "2026-07-16T00:00:01.000Z",
        },
      ],
    });

    expect(result.status).toBe("normal");
    expect(result.assertionResults?.[0].metric_refs).toHaveLength(1);
  });

  it("uses the run field catalog snapshot when normalizing observations", () => {
    const result = analyzeScheduledTaskInspection({
      run: baseRun({
        resultMode: "assertion",
        fieldCatalogSnapshot: {
          snapshot_id: "historical-snapshot",
          catalog_version: "historical-v1",
          fields: [
            {
              field_ref_id: "historical:custom-status",
              metric_key: "custom.status",
              subject: "resource",
              value_type: "string",
              allowed_operators: ["equals"],
              allowed_quantifiers: ["single"],
              value_domain: ["ONLINE", "OFFLINE"],
            },
          ],
        },
      }),
      assertions: [
        {
          assertion_id: "ast_custom_online",
          subject: "resource",
          field: "custom.status",
          metric_key: "custom.status",
          operator: "equals",
          expected: "ONLINE",
          severity: "high",
          confidence: "high",
          source: "manual",
          description: "资源应在线",
        },
      ],
      events: [
        {
          tenantId: "t1",
          taskRunId: "str-1",
          sequence: 1,
          eventType: "tool.finished",
          eventData: {
            tool_name: "custom_tool",
            output_summary: {
              structuredContent: {
                summary_metrics: [
                  {
                    metric_id: "a",
                    metric_key: "custom.status",
                    field_ref_id: "historical:custom-status",
                    subject: { kind: "resource", name: "resource-a" },
                    value: "online",
                  },
                  {
                    metric_id: "b",
                    metric_key: "custom.status",
                    field_ref_id: "historical:custom-status",
                    subject: { kind: "resource", name: "resource-a" },
                    value: "ONLINE",
                  },
                ],
              },
            },
          },
          createdAt: "2026-07-16T00:00:01.000Z",
        },
      ],
    });

    expect(result.status).toBe("normal");
  });

  it("marks a completed task abnormal when assertions expect closed but actual status is running", () => {
    const result = analyzeScheduledTaskInspection({
      run: baseRun({
        inputPrompt: "检查当前组件是否是关闭状态",
      }),
      assertions: [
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
      ],
      events: [
        {
          tenantId: "t1",
          taskRunId: "str-1",
          sequence: 1,
          eventType: "tool.finished",
          eventData: {
            tool_name: "rainbond_get_component_summary",
            output_summary: {
              structuredContent: {
                service: {
                  status: "running",
                },
              },
            },
          },
          createdAt: "2026-07-16T00:00:01.000Z",
        },
      ],
    });

    expect(result.status).toBe("abnormal");
    expect(result.reason).toContain("不符合");
    expect(result.assertionResults).toEqual([
      expect.objectContaining({
        field: "component.status",
        expected: ["closed", "stopped"],
        actual: "running",
        matched: false,
      }),
    ]);
  });

  it("marks a completed assertion task failed when it has no assertions", () => {
    const result = analyzeScheduledTaskInspection({
      run: baseRun({
        resultMode: "assertion",
        inputPrompt: "查看组件当前状态",
      }),
      assertions: [],
      events: [
        {
          tenantId: "t1",
          taskRunId: "str-1",
          sequence: 1,
          eventType: "tool.finished",
          eventData: {
            tool_name: "rainbond_get_component_summary",
            output_summary: {
              structuredContent: {
                service: {
                  status: "running",
                },
              },
            },
          },
          createdAt: "2026-07-16T00:00:01.000Z",
        },
      ],
    });

    expect(result.status).toBe("check_failed");
    expect(result.label).toBe("检查失败");
    expect(result.reason).toContain("未生成可验证判断标准");
  });

  it("returns report for completed report-mode tasks without applying assertions", () => {
    const result = analyzeScheduledTaskInspection({
      run: baseRun({
        resultMode: "report",
        inputPrompt: "每天汇总 nginx 组件状态",
      }),
      assertions: [],
      events: [],
    });

    expect(result.status).toBe("report");
    expect(result.label).toBe("已完成");
    expect(result.reason).toContain("未设置异常判断标准");
  });
});
