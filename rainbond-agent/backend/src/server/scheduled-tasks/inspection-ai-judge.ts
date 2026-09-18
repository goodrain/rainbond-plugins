import type { ServerChatClient } from "../runtime/server-llm-executor.js";
import {
  parseScheduledTaskJudgeClaims,
  validateScheduledTaskJudgeClaims,
} from "./inspection-conclusion-validator.js";
import { sanitizeScheduledTaskJudgeEvidence } from "./inspection-evidence-sanitizer.js";
import type {
  ScheduledTaskAssertion,
  ScheduledTaskAssertionResult,
  ScheduledTaskObservation,
} from "./inspection-assertion-types.js";
import type {
  ScheduledTaskInspectionConclusion,
  ScheduledTaskInspectionEvidence,
  ScheduledTaskInspectionStatus,
} from "./inspection-result-analyzer.js";

type JudgeStatus = Exclude<
  ScheduledTaskInspectionStatus,
  "processing" | "check_failed" | "report"
>;

export interface RunScheduledTaskAiJudgeInput {
  llmClient?: Pick<ServerChatClient, "chat"> | null;
  prompt: string;
  targetContext?: Record<string, unknown>;
  assertions: ScheduledTaskAssertion[];
  observations: ScheduledTaskObservation[];
  assistantOutput?: string;
  signal?: AbortSignal;
}

function parseJson(content: string): unknown {
  const trimmed = content.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const source = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(source);
  } catch {
    const objectMatch = source.match(/\{[\s\S]*\}/);
    if (!objectMatch) return null;
    try {
      return JSON.parse(objectMatch[0]);
    } catch {
      return null;
    }
  }
}

function labelForStatus(status: JudgeStatus): string {
  switch (status) {
    case "normal":
      return "正常";
    case "abnormal":
      return "异常";
    case "warning":
      return "风险";
    case "needs_confirmation":
      return "需确认";
  }
}

function handoffForStatus(status: JudgeStatus): {
  handoffAction: ScheduledTaskInspectionConclusion["handoffAction"];
  handoffLabel: string;
} {
  if (status === "abnormal" || status === "warning") {
    return { handoffAction: "handle_issue", handoffLabel: "让 AI 处理" };
  }
  if (status === "needs_confirmation") {
    return { handoffAction: "continue_analysis", handoffLabel: "继续分析" };
  }
  return { handoffAction: "view_analysis", handoffLabel: "查看分析" };
}

function invalidConclusion(reason: string): ScheduledTaskInspectionConclusion {
  return {
    status: "needs_confirmation",
    label: "需确认",
    confidence: "low",
    reason: `AI Judge 结果无法验证：${reason}`,
    handoffAction: "continue_analysis",
    handoffLabel: "继续分析",
    evidence: [],
    assertionResults: [],
    decisionSource: "ai_judge",
  };
}

function evidenceFromAssertionResults(
  results: ScheduledTaskAssertionResult[]
): ScheduledTaskInspectionEvidence[] {
  return results.map((result) => ({
    source: result.source_tool || "ai_judge_evidence",
    field: result.field,
    expected: Array.isArray(result.expected)
      ? result.expected.join("/")
      : result.expected === undefined
        ? ""
        : String(result.expected),
    actual: result.actual === undefined ? "" : String(result.actual),
    message: result.message,
  }));
}

function redactContext(context: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!context) return {};
  const allowed = [
    "region_name",
    "regionName",
    "team_name",
    "teamName",
    "app_id",
    "appId",
    "app_name",
    "appName",
    "component_id",
    "componentId",
    "component_name",
    "componentName",
    "namespace",
  ];
  return Object.fromEntries(
    allowed
      .filter((key) => Object.prototype.hasOwnProperty.call(context, key))
      .map((key) => [key, context[key]])
  );
}

function truncateText(value: string | undefined, maxLength: number): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (trimmed.length <= maxLength) return trimmed;
  return `${trimmed.slice(0, maxLength)}...`;
}

export async function runScheduledTaskAiJudge(
  input: RunScheduledTaskAiJudgeInput
): Promise<ScheduledTaskInspectionConclusion | null> {
  if (!input.llmClient || input.assertions.length === 0 || input.observations.length === 0) {
    return null;
  }

  const evidence = sanitizeScheduledTaskJudgeEvidence(input.observations);
  if (evidence.length === 0) return null;

  try {
    const response = await input.llmClient.chat(
      [
        {
          role: "system",
          content:
            "你是 Rainbond AI 定时任务巡检结果 Judge。你只能判定 assertions 与 evidence 的关系，不能调用工具、不能执行操作、不能审批、不能修复资源。" +
            "只允许引用输入中的 evidence_ref_id。final assistant output 只可作为 advisory context，不可作为事实证据。" +
            "不知道或证据不足时 proposed_match 返回 null。只输出 JSON。",
        },
        {
          role: "user",
          content: JSON.stringify({
            prompt: input.prompt,
            target_context: redactContext(input.targetContext),
            assertions: input.assertions,
            evidence,
            advisory_context: truncateText(input.assistantOutput, 1000),
            output_schema: {
              schema_version: 2,
              claims: [
                {
                  assertion_id: "string",
                  proposed_match: "boolean | null",
                  evidence_ref_ids: ["evidence_ref_id"],
                  explanation: "string",
                },
              ],
              missing_evidence: ["string"],
              advisory_status: "normal | abnormal | warning | needs_confirmation",
              reason: "string",
              confidence: "high | medium | low",
            },
          }),
        },
      ],
      [],
      { signal: input.signal }
    );

    const parsed = parseScheduledTaskJudgeClaims(parseJson(response.content || ""));
    if ("invalidReason" in parsed) {
      return invalidConclusion(parsed.invalidReason);
    }
    const validated = validateScheduledTaskJudgeClaims({
      claims: parsed,
      assertions: input.assertions,
      evidence,
    });
    if ("invalidReason" in validated) {
      return invalidConclusion(validated.invalidReason);
    }

    const status = validated.evaluation.status as JudgeStatus;
    const handoff = handoffForStatus(status);
    return {
      status,
      label: labelForStatus(status),
      confidence: validated.evaluation.confidence,
      reason:
        validated.evaluation.reason ||
        parsed.reason ||
        "AI Judge claim 已通过证据校验，服务端完成结构化判定。",
      handoffAction: handoff.handoffAction,
      handoffLabel: handoff.handoffLabel,
      evidence: evidenceFromAssertionResults(validated.evaluation.assertionResults),
      assertionResults: validated.evaluation.assertionResults,
      decisionSource: "ai_judge",
    };
  } catch (error) {
    return invalidConclusion(error instanceof Error ? error.message : String(error));
  }
}
