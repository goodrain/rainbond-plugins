// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createScheduledTaskResultCard } from "./scheduled-task-card.js";

describe("scheduled task Feishu result card", () => {
  it("renders a visibly distinct read-only scheduled result", () => {
    const card = createScheduledTaskResultCard({
      taskName: "Pod 健康巡检",
      taskRunId: "tr-1",
      triggerType: "manual_test",
      runStatus: "completed",
      conclusion: {
        status: "abnormal",
        label: "异常",
        confidence: "high",
        reason: "检测到 Pod 未就绪。",
        handoffAction: "handle_issue",
        handoffLabel: "让 AI 处理",
        evidence: [],
      },
      finishedAt: "2026-07-23T08:00:00.000Z",
      targetContext: { region_alias: "测试集群", namespace: "zqh" },
      resultSummary: "Pod ai-kube-smoke-test 未就绪。",
    });
    const serialized = JSON.stringify(card);

    expect(card).toMatchObject({
      schema: "2.0",
      header: {
        template: "red",
        title: {
          tag: "plain_text",
          content: expect.stringContaining("定时任务 · Pod 健康巡检 ·"),
        },
        icon: { tag: "standard_icon" },
      },
    });
    expect(serialized).toContain("2026/07/23");
    expect(serialized).toContain("测试执行");
    expect(serialized).toContain("异常");
    expect(serialized).not.toContain("判断依据");
    expect(serialized).not.toContain("检测到 Pod 未就绪");
    expect(serialized).not.toContain("scheduled_task_handoff");
    expect(serialized).not.toContain("tr-1");
    expect(serialized).not.toContain('"tag":"button"');
  });

  it("does not render a handoff button for a normal result", () => {
    const card = createScheduledTaskResultCard({
        taskName: "日报",
        taskRunId: "tr-2",
        triggerType: "schedule",
        runStatus: "completed",
        conclusion: {
          status: "normal",
          label: "正常",
          confidence: "high",
          reason: "全部检查项正常。",
          handoffAction: "view_analysis",
          handoffLabel: "查看分析",
          evidence: [],
        },
        finishedAt: "2026-07-23T08:00:00.000Z",
        targetContext: {},
        resultSummary: "全部正常。",
      });
    const serialized = JSON.stringify(card);

    expect(card).toMatchObject({ header: { template: "green" } });
    expect(serialized).toContain("定时执行");
    expect(serialized).not.toContain("scheduled_task_handoff");
  });

  it("uses a yellow header for results that need attention", () => {
    const card = createScheduledTaskResultCard({
      taskName: "资源使用率巡检",
      taskRunId: "tr-warning",
      triggerType: "schedule",
      runStatus: "completed",
      conclusion: {
        status: "needs_confirmation",
        label: "待确认",
        confidence: "medium",
        reason: "监控数据不足。",
        handoffAction: "continue_analysis",
        handoffLabel: "继续分析",
        evidence: [],
      },
      finishedAt: "2026-07-23T08:00:00.000Z",
      targetContext: { region_alias: "生产集群" },
      resultSummary: "需要补充数据后确认。",
    });

    expect(card).toMatchObject({ header: { template: "yellow" } });
    expect(JSON.stringify(card)).not.toContain("继续分析");
    expect(JSON.stringify(card)).not.toContain('"tag":"button"');
  });

  it("uses a red header when execution fails without a conclusion", () => {
    const card = createScheduledTaskResultCard({
      taskName: "组件状态巡检",
      taskRunId: "tr-failed",
      triggerType: "schedule",
      runStatus: "failed",
      finishedAt: "2026-07-23T08:00:00.000Z",
      targetContext: {},
      errorMessage: "连接 Kubernetes API 失败。",
    });

    expect(card).toMatchObject({ header: { template: "red" } });
  });

  it("keeps a long diagnostic markdown table intact in a default-expanded panel", () => {
    const report = [
      "## 集群健康巡检报告",
      "",
      "| 组件 | Pod 状态 | 重启次数 | 备注 |",
      "| --- | --- | --- | --- |",
      ...Array.from(
        { length: 40 },
        (_, index) => `| component-${index} | Running | 0 | 健康，无异常事件 |`
      ),
      "",
      "全部平台组件均 Running，重启次数为 0。",
    ].join("\n");
    expect(report.length).toBeGreaterThan(1200);

    const card = createScheduledTaskResultCard({
      taskName: "集群健康巡检",
      taskRunId: "tr-long-report",
      triggerType: "schedule",
      runStatus: "completed",
      conclusion: {
        status: "abnormal",
        label: "异常",
        confidence: "high",
        reason: "发现异常项。",
        handoffAction: "handle_issue",
        handoffLabel: "让 AI 处理",
        evidence: [],
      },
      finishedAt: "2026-07-30T07:27:39.000Z",
      targetContext: { region_alias: "Built-in Cluster" },
      resultSummary: report,
    }) as {
      body: { elements: Array<Record<string, unknown>> };
    };
    const panel = card.body.elements.find(
      (element) => element.tag === "collapsible_panel"
    );

    expect(panel).toEqual({
      tag: "collapsible_panel",
      expanded: true,
      header: {
        title: { tag: "plain_text", content: "诊断详情" },
      },
      elements: [{ tag: "markdown", content: report }],
    });
    expect(JSON.stringify(panel)).toContain("| --- | --- | --- | --- |");
    expect(JSON.stringify(panel)).toContain("全部平台组件均 Running，重启次数为 0。");
  });

  it("truncates oversized diagnostics at a complete line with an explicit capacity notice", () => {
    const report = Array.from(
      { length: 1500 },
      (_, index) => `| component-${index} | Running | 组件运行正常，无重启记录 |`
    ).join("\n");
    const card = createScheduledTaskResultCard({
      taskName: "超大巡检报告",
      taskRunId: "tr-oversized-report",
      triggerType: "schedule",
      runStatus: "completed",
      targetContext: {},
      resultSummary: report,
    }) as {
      body: { elements: Array<Record<string, unknown>> };
    };
    const panel = card.body.elements.find(
      (element) => element.tag === "collapsible_panel"
    ) as { elements: Array<{ content: string }> };
    const content = panel.elements[0].content;
    const populatedLines = content.split("\n").filter(Boolean);

    expect(Buffer.byteLength(JSON.stringify(card), "utf8")).toBeLessThan(30_000);
    expect(content).toContain("诊断详情超过飞书卡片容量，已按完整行截断。");
    expect(populatedLines[populatedLines.length - 2]).toMatch(
      /^\| component-\d+ \| Running \|/
    );
  });

  it("bounds user-controlled card text", () => {
    const serialized = JSON.stringify(
      createScheduledTaskResultCard({
        taskName: "x".repeat(1000),
        taskRunId: "tr-3",
        triggerType: "schedule",
        runStatus: "failed",
        finishedAt: "2026-07-23T08:00:00.000Z",
        targetContext: {},
        resultSummary: "y".repeat(10000),
        errorMessage: "z".repeat(10000),
      })
    );

    expect(Buffer.byteLength(serialized, "utf8")).toBeLessThan(30_000);
    expect(serialized).toContain("y".repeat(2000));
  });
});
