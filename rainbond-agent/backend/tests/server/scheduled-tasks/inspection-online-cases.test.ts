// @vitest-environment node
import { describe, expect, it } from "vitest";
import { analyzeScheduledTaskInspection } from "../../../src/server/scheduled-tasks/inspection-result-analyzer";
import type {
  ScheduledTaskRunEventRecord,
  ScheduledTaskRunRecord,
} from "../../../src/server/stores/scheduled-task-store";

function run(overrides: Partial<ScheduledTaskRunRecord> = {}): ScheduledTaskRunRecord {
  return {
    tenantId: "t1",
    taskRunId: "tr-online",
    taskId: "task-online",
    status: "completed",
    triggerType: "manual_test",
    actorSnapshot: {},
    targetContext: {
      region_name: "rainbond",
      component_id: "gr-demo",
      component_name: "demo",
    },
    inputPrompt: "组件是否运行正常",
    resultMode: "assertion",
    assertions: [],
    createdAt: "2026-07-20T00:00:00.000Z",
    updatedAt: "2026-07-20T00:00:00.000Z",
    ...overrides,
  };
}

function toolFinished(
  sequence: number,
  toolName: string,
  structuredContent: Record<string, unknown>
): ScheduledTaskRunEventRecord {
  return {
    tenantId: "t1",
    taskRunId: "tr-online",
    sequence,
    eventType: "tool.finished",
    eventData: {
      tool_name: toolName,
      output_summary: { structuredContent },
    },
    createdAt: "2026-07-20T00:00:01.000Z",
  };
}

describe("scheduled inspection online regression cases", () => {
  it("marks 组件是否运行正常 abnormal for closed component with no pods", () => {
    const caseRun = run({
      inputPrompt: "组件是否运行正常",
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
          source: "llm",
          description: "组件应处于运行状态",
        },
      ],
    });
    const result = analyzeScheduledTaskInspection({
      run: caseRun,
      assertions: caseRun.assertions,
      events: [
        toolFinished(1, "rainbond_get_component_summary", {
          service: { service_alias: "gr-demo", status: "closed" },
          pods: [],
        }),
      ],
    });

    expect(result).toMatchObject({
      status: "abnormal",
      assertionResults: [
        expect.objectContaining({
          assertion_id: "ast_component_status_running",
          matched: false,
          actual: "closed",
        }),
      ],
    });
  });

  it("marks 组件是否关闭 normal with duplicate summary and legacy status shapes", () => {
    const caseRun = run({
      inputPrompt: "组件是否关闭",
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
          description: "组件应处于关闭状态",
        },
      ],
    });
    const result = analyzeScheduledTaskInspection({
      run: caseRun,
      assertions: caseRun.assertions,
      events: [
        toolFinished(2, "rainbond_get_component_summary", {
          summary_metrics: [
            {
              metric_id: "component-status",
              metric_key: "component.status",
              subject: { kind: "component", name: "gr-demo" },
              value: "closed",
            },
          ],
          service: { service_alias: "gr-demo", status: "closed" },
        }),
      ],
    });

    expect(result).toMatchObject({
      status: "normal",
      assertionResults: [
        expect.objectContaining({
          matched: true,
          actual: "closed",
        }),
      ],
    });
    expect(result.assertionResults?.[0].metric_refs).toHaveLength(1);
  });

  it("marks disk 85.68 percent abnormal from legacy partition inputs", () => {
    const caseRun = run({
      inputPrompt: "查看集群磁盘占用是否超过 80%",
      targetContext: { region_name: "rainbond" },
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
          source: "rule",
          description: "节点磁盘使用率应不超过 80%",
        },
      ],
    });
    const result = analyzeScheduledTaskInspection({
      run: caseRun,
      assertions: caseRun.assertions,
      events: [
        toolFinished(3, "rainbond_get_region_node_detail", {
          req_root_partition: 126.25462341308594,
          cap_root_partition: 147.3513221740723,
          req_docker_partition: 126.25462341308594,
          cap_docker_partition: 147.3513221740723,
          summary_metrics: [],
        }),
      ],
    });

    expect(result.status).toBe("abnormal");
    expect(result.assertionResults?.[0]).toMatchObject({
      matched: false,
      actual: expect.closeTo(85.68, 2),
    });
  });
});
