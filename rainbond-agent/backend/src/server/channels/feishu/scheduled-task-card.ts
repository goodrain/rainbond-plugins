import type {
  ScheduledTaskRunStatus,
  ScheduledTaskTriggerType,
} from "../../stores/scheduled-task-store.js";
import type { ScheduledTaskInspectionConclusion } from "../../scheduled-tasks/inspection-result-analyzer.js";

const SUMMARY_BYTE_LIMIT = 20_000;
const SUMMARY_PANEL_THRESHOLD = 500;
const ERROR_LIMIT = 600;
const TARGET_LIMIT = 240;
const HEADER_TASK_NAME_LIMIT = 48;
const CARD_LIMIT_NOTICE = "\n\n> 诊断详情超过飞书卡片容量，已按完整行截断。";

interface ScheduledTaskCardVisualState {
  template: "green" | "yellow" | "red";
  iconColor: "green" | "yellow" | "red";
}

function bounded(value: unknown, limit: number): string {
  const text = String(value ?? "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim();
  return text.length <= limit ? text : `${text.slice(0, limit)}...`;
}

function boundedCardDetail(value: unknown, limit: number): string {
  const text = String(value ?? "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim();
  if (Buffer.byteLength(text, "utf8") <= limit) return text;

  const contentBudget = limit - Buffer.byteLength(CARD_LIMIT_NOTICE, "utf8");
  let bytes = 0;
  let end = 0;
  for (const character of text) {
    const characterBytes = Buffer.byteLength(character, "utf8");
    if (bytes + characterBytes > contentBudget) break;
    bytes += characterBytes;
    end += character.length;
  }
  let prefix = text.slice(0, end);
  const lastCompleteLine = prefix.lastIndexOf("\n");
  if (lastCompleteLine > prefix.length / 2) {
    prefix = prefix.slice(0, lastCompleteLine);
  }
  return `${prefix.trimEnd()}${CARD_LIMIT_NOTICE}`;
}

function triggerLabel(triggerType: ScheduledTaskTriggerType): string {
  if (triggerType === "manual_test") return "测试执行";
  if (triggerType === "retry") return "重试执行";
  return "定时执行";
}

function runStatusLabel(status: ScheduledTaskRunStatus): string {
  const labels: Record<ScheduledTaskRunStatus, string> = {
    pending: "等待执行",
    running: "执行中",
    waiting_approval: "等待审批",
    completed: "执行完成",
    failed: "执行失败",
    cancelled: "已取消",
    rejected: "已拒绝",
    skipped: "已跳过",
  };
  return labels[status];
}

function formatTarget(context: Record<string, unknown>): string {
  const values = [
    context.region_alias || context.region_name || context.cluster,
    context.team_display_name || context.team_name || context.namespace,
    context.app_name || context.app_id,
    context.component_name || context.component_alias || context.component_id,
  ]
    .map((value) => bounded(value, 80))
    .filter(Boolean);
  return bounded(values.join(" / ") || "平台范围", TARGET_LIMIT);
}

function formatFinishedAt(value: string | undefined): string {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return bounded(value, 64);
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
}

function cardVisualState(
  status: ScheduledTaskRunStatus,
  conclusion?: ScheduledTaskInspectionConclusion,
  errorMessage?: string
): ScheduledTaskCardVisualState {
  if (
    status === "failed" ||
    Boolean(errorMessage) ||
    conclusion?.status === "abnormal" ||
    conclusion?.status === "check_failed"
  ) {
    return { template: "red", iconColor: "red" };
  }
  if (
    status === "completed" &&
    (conclusion?.status === "normal" || conclusion?.status === "report")
  ) {
    return { template: "green", iconColor: "green" };
  }
  return { template: "yellow", iconColor: "yellow" };
}

function cardIcon(
  token: string,
  color: ScheduledTaskCardVisualState["iconColor"]
): Record<string, unknown> {
  return { tag: "standard_icon", token, color };
}

export interface ScheduledTaskResultCardInput {
  taskName: string;
  taskRunId: string;
  triggerType: ScheduledTaskTriggerType;
  runStatus: ScheduledTaskRunStatus;
  conclusion?: ScheduledTaskInspectionConclusion;
  finishedAt?: string;
  targetContext: Record<string, unknown>;
  resultSummary?: string;
  errorMessage?: string;
}

export function createScheduledTaskResultCard(
  input: ScheduledTaskResultCardInput
): Record<string, unknown> {
  const conclusionLabel = bounded(input.conclusion?.label || "未形成结论", 64);
  const finishedAt = formatFinishedAt(input.finishedAt);
  const visual = cardVisualState(
    input.runStatus,
    input.conclusion,
    input.errorMessage
  );
  const summary = boundedCardDetail(input.resultSummary, SUMMARY_BYTE_LIMIT);
  const error = bounded(input.errorMessage, ERROR_LIMIT);
  const resultText =
    summary ||
    (error
      ? "任务执行过程中发生错误，请查看下方错误详情。"
      : `本次巡检结论为${conclusionLabel}。`);

  const useDetailPanel = summary.length > SUMMARY_PANEL_THRESHOLD;
  const elements: Record<string, unknown>[] = [
    {
      tag: "div",
      icon: cardIcon("pa-calibration-report_outlined", visual.iconColor),
      text: {
        tag: "lark_md",
        content: useDetailPanel
          ? `**${conclusionLabel}**`
          : `**${conclusionLabel}**\n${resultText}`,
      },
    },
    ...(useDetailPanel
      ? [
          {
            tag: "collapsible_panel",
            expanded: true,
            header: {
              title: { tag: "plain_text", content: "诊断详情" },
            },
            elements: [{ tag: "markdown", content: resultText }],
          },
        ]
      : []),
    {
      tag: "column_set",
      flex_mode: "bisect",
      background_style: "grey",
      columns: [
        {
          tag: "column",
          width: "weighted",
          weight: 1,
          elements: [
            {
              tag: "div",
              text: {
                tag: "lark_md",
                content: `<font color='grey'>触发方式</font>\n**${triggerLabel(input.triggerType)}**`,
              },
            },
          ],
        },
        {
          tag: "column",
          width: "weighted",
          weight: 1,
          elements: [
            {
              tag: "div",
              text: {
                tag: "lark_md",
                content: `<font color='grey'>执行状态</font>\n**${runStatusLabel(input.runStatus)}**`,
              },
            },
          ],
        },
      ],
    },
    { tag: "hr" },
    {
      tag: "div",
      icon: cardIcon("frame-selection_outlined", visual.iconColor),
      text: {
        tag: "lark_md",
        content: `**巡检目标**\n${formatTarget(input.targetContext)}`,
      },
    },
  ];
  if (error) {
    elements.push({
      tag: "div",
      icon: cardIcon("chat-forbidden_outlined", "red"),
      text: {
        tag: "lark_md",
        content: `**错误详情**\n${error}`,
      },
    });
  }
  return {
    schema: "2.0",
    header: {
      template: visual.template,
      title: {
        tag: "plain_text",
        content: `定时任务 · ${bounded(input.taskName, HEADER_TASK_NAME_LIMIT)} · ${finishedAt}`,
      },
      icon: cardIcon("pa-calibration-report_outlined", visual.iconColor),
    },
    config: {
      streaming_mode: false,
      summary: {
        content: `定时任务 ${bounded(input.taskName, 64)}：${conclusionLabel}`,
      },
    },
    body: {
      vertical_spacing: "12px",
      elements,
    },
  };
}

export function createScheduledTaskHandoffRetryCard(
  taskRunId: string
): Record<string, unknown> {
  return {
    schema: "2.0",
    config: {
      streaming_mode: false,
      summary: { content: "定时任务处置对话启动失败" },
    },
    body: {
      elements: [
        {
          tag: "markdown",
          content: "**未能启动处置对话**\n\n请确认当前没有其他请求正在执行，然后重新发起。",
        },
        {
          tag: "column_set",
          flex_mode: "none",
          columns: [
            {
              tag: "column",
              width: "auto",
              elements: [
                {
                  tag: "button",
                  element_id: "scheduled_task_handoff_retry",
                  type: "primary",
                  text: { tag: "plain_text", content: "重新发起" },
                  behaviors: [
                    {
                      type: "callback",
                      value: {
                        version: 1,
                        action: "scheduled_task_handoff",
                        task_run_id: taskRunId,
                      },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  };
}
