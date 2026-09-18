import type {
  ScheduledTaskRunEventRecord,
  ScheduledTaskRunRecord,
} from "../stores/scheduled-task-store.js";
import { evaluateScheduledTaskAssertions } from "./inspection-assertion-evaluator.js";
import type {
  ScheduledTaskAssertion,
  ScheduledTaskAssertionResult,
  ScheduledTaskResultMode,
} from "./inspection-assertion-types.js";
import { mapScheduledTaskObservations } from "./inspection-observation-mapper.js";

export type ScheduledTaskInspectionStatus =
  | "normal"
  | "abnormal"
  | "warning"
  | "processing"
  | "needs_confirmation"
  | "check_failed"
  | "report";

export interface ScheduledTaskPendingApprovalSummary {
  count: number;
  approvalId: string;
  taskRunId: string;
  description: string;
  risk: string;
  requestedAt: string;
}

export interface ScheduledTaskInspectionEvidence {
  source: string;
  field: string;
  expected?: string;
  actual?: string;
  message: string;
}

export interface ScheduledTaskInspectionConclusion {
  status: ScheduledTaskInspectionStatus;
  label: string;
  confidence: "high" | "medium" | "low";
  reason: string;
  handoffAction:
    | "view_analysis"
    | "continue_analysis"
    | "handle_issue"
    | "troubleshoot_failure";
  handoffLabel: string;
  evidence: ScheduledTaskInspectionEvidence[];
  assertionResults?: ScheduledTaskAssertionResult[];
  decisionSource?: "deterministic" | "ai_judge" | "report";
}

export interface AnalyzeScheduledTaskInspectionInput {
  run: ScheduledTaskRunRecord;
  events?: ScheduledTaskRunEventRecord[];
  pendingApproval?: ScheduledTaskPendingApprovalSummary | null;
  assertions?: ScheduledTaskAssertion[];
}

interface ToolObservation {
  source: string;
  structured: Record<string, unknown>;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readString(value: unknown): string {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return String(value);
  return "";
}

function readContextString(
  context: Record<string, unknown> | undefined,
  ...keys: string[]
): string {
  if (!context) return "";
  for (const key of keys) {
    const value = readString(context[key]);
    if (value) return value;
  }
  return "";
}

function readPath(root: Record<string, unknown>, path: string): string {
  const parts = path.split(".");
  let current: unknown = root;
  for (const part of parts) {
    const record = asRecord(current);
    if (!record) return "";
    current = record[part];
  }
  return readString(current);
}

function includesAny(haystack: string, needles: string[]): boolean {
  const normalized = haystack.toLowerCase();
  return needles.some((needle) => normalized.includes(needle.toLowerCase()));
}

function statusIsRunning(status: string): boolean {
  return ["running", "run", "ready", "healthy", "success", "succeeded"].includes(
    status.toLowerCase()
  );
}

function statusIsStopped(status: string): boolean {
  return [
    "closed",
    "close",
    "stopped",
    "stop",
    "failed",
    "error",
    "not ready",
    "notrunning",
    "not running",
    "停止",
    "已停止",
    "已关闭",
    "未运行",
  ].includes(status.toLowerCase());
}

function statusIsTransitional(status: string): boolean {
  return [
    "waiting",
    "pending",
    "initiating",
    "starting",
    "creating",
    "building",
    "deploying",
    "初始化",
    "等待中",
  ].includes(status.toLowerCase());
}

function extractStructuredContent(event: ScheduledTaskRunEventRecord): Record<string, unknown> | null {
  const data = event.eventData || {};
  const outputSummary = asRecord(data.output_summary);
  const fromSummary = asRecord(outputSummary?.structuredContent);
  if (fromSummary) return fromSummary;
  const output = asRecord(data.output);
  const fromOutput = asRecord(output?.structuredContent);
  if (fromOutput) return fromOutput;
  return null;
}

function collectToolObservations(
  events: ScheduledTaskRunEventRecord[] = []
): ToolObservation[] {
  return events
    .map((event) => {
      const structured = extractStructuredContent(event);
      if (!structured) return null;
      const source =
        readContextString(event.eventData, "tool_name", "toolName") ||
        event.eventType;
      return { source, structured };
    })
    .filter(Boolean) as ToolObservation[];
}
void collectToolObservations;

function inferInspectionIntent(run: ScheduledTaskRunRecord): string {
  const context = run.targetContext || {};
  const explicit = readContextString(
    context,
    "inspection_intent",
    "inspectionIntent"
  );
  if (explicit) return explicit;
  const componentId = readContextString(
    context,
    "component_id",
    "componentId",
    "component_alias",
    "componentAlias",
    "service_id",
    "serviceId",
    "service_alias",
    "serviceAlias"
  );
  if (componentId) return "component_runtime_health";
  const appId = readContextString(context, "app_id", "appId", "group_id", "groupId");
  if (appId) return "app_runtime_health";
  return "generic_inspection";
}
void inferInspectionIntent;

function componentStatusEvidence(
  observations: ToolObservation[]
): ScheduledTaskInspectionEvidence | null {
  const candidatePaths = [
    "service.status",
    "service.service_status",
    "serviceStatus",
    "component.status",
    "status.status",
    "status",
  ];
  for (const observation of observations) {
    for (const path of candidatePaths) {
      const actual = readPath(observation.structured, path);
      if (!actual) continue;
      return {
        source: observation.source,
        field: path,
        expected: "running",
        actual,
        message: `组件运行状态为 ${actual}`,
      };
    }
  }
  return null;
}

function podEvidence(
  observations: ToolObservation[]
): ScheduledTaskInspectionEvidence | null {
  for (const observation of observations) {
    const pods = observation.structured.pods || observation.structured.items;
    if (!Array.isArray(pods) || pods.length === 0) continue;
    const unhealthy = pods.find((pod) => {
      const record = asRecord(pod);
      if (!record) return false;
      const ready = record.ready;
      const phase = readString(record.phase || record.status || record.pod_status);
      return ready === false || (!!phase && !statusIsRunning(phase));
    });
    if (!unhealthy) {
      return {
        source: observation.source,
        field: "pods.ready",
        expected: "ready",
        actual: "ready",
        message: "组件实例均处于就绪状态",
      };
    }
    const record = asRecord(unhealthy) || {};
    const actual =
      readString(record.phase || record.status || record.pod_status) ||
      (record.ready === false ? "not ready" : "unknown");
    return {
      source: observation.source,
      field: "pods.ready",
      expected: "ready",
      actual,
      message: `存在未就绪实例，当前状态为 ${actual}`,
    };
  }
  return null;
}

function makeConclusion(params: {
  status: ScheduledTaskInspectionStatus;
  label: string;
  confidence: "high" | "medium" | "low";
  reason: string;
  handoffAction: ScheduledTaskInspectionConclusion["handoffAction"];
  handoffLabel: string;
  evidence?: ScheduledTaskInspectionEvidence[];
  assertionResults?: ScheduledTaskAssertionResult[];
  decisionSource?: "deterministic" | "ai_judge" | "report";
}): ScheduledTaskInspectionConclusion {
  return {
    status: params.status,
    label: params.label,
    confidence: params.confidence,
    reason: params.reason,
    handoffAction: params.handoffAction,
    handoffLabel: params.handoffLabel,
    evidence: params.evidence || [],
    assertionResults: params.assertionResults,
    decisionSource: params.decisionSource,
  };
}

function evidenceFromAssertionResults(
  results: ScheduledTaskAssertionResult[]
): ScheduledTaskInspectionEvidence[] {
  return results.map((result) => ({
    source: result.source_tool || "scheduled_task_assertion",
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

function analyzeComponentRuntimeHealth(params: {
  run: ScheduledTaskRunRecord;
  observations: ToolObservation[];
}): ScheduledTaskInspectionConclusion | null {
  const evidence = [
    componentStatusEvidence(params.observations),
    podEvidence(params.observations),
  ].filter(Boolean) as ScheduledTaskInspectionEvidence[];

  const statusEvidence = evidence.find((item) => item.field.includes("status"));
  if (statusEvidence?.actual) {
    if (statusIsStopped(statusEvidence.actual)) {
      return makeConclusion({
        status: "abnormal",
        label: "异常",
        confidence: "high",
        reason: "组件期望正常运行，但结构化巡检结果显示组件处于停止或异常状态。",
        handoffAction: "handle_issue",
        handoffLabel: "让 AI 处理",
        evidence,
      });
    }
    if (statusIsTransitional(statusEvidence.actual)) {
      return makeConclusion({
        status: "processing",
        label: "处理中",
        confidence: "high",
        reason: "组件处于启动、构建或等待等过渡状态，暂时不能判断最终健康状态。",
        handoffAction: "view_analysis",
        handoffLabel: "查看分析",
        evidence,
      });
    }
  }

  const unhealthyPod = evidence.find(
    (item) => item.field === "pods.ready" && item.actual && item.actual !== "ready"
  );
  if (unhealthyPod) {
    return makeConclusion({
      status: "abnormal",
      label: "异常",
      confidence: "high",
      reason: "组件期望正常运行，但结构化巡检结果显示存在未就绪实例。",
      handoffAction: "handle_issue",
      handoffLabel: "让 AI 处理",
      evidence,
    });
  }

  if (statusEvidence && statusIsRunning(statusEvidence.actual || "")) {
    return makeConclusion({
      status: "normal",
      label: "正常",
      confidence: "high",
      reason: "结构化巡检结果显示组件处于运行状态。",
      handoffAction: "view_analysis",
      handoffLabel: "查看分析",
      evidence,
    });
  }

  if (evidence.length > 0) {
    return makeConclusion({
      status: "needs_confirmation",
      label: "需确认",
      confidence: "medium",
      reason: "已获取结构化巡检结果，但没有足够证据判断组件是否健康。",
      handoffAction: "continue_analysis",
      handoffLabel: "继续分析",
      evidence,
    });
  }

  return null;
}
void analyzeComponentRuntimeHealth;

function readResultMode(run: ScheduledTaskRunRecord): ScheduledTaskResultMode {
  return run.resultMode === "report" ? "report" : "assertion";
}

function noAssertionConclusion(): ScheduledTaskInspectionConclusion {
  return makeConclusion({
    status: "check_failed",
    label: "检查失败",
    confidence: "high",
    reason: "当前 assertion 定时任务未生成可验证判断标准，巡检结论无法形成。请调整任务描述或切换为报告模式。",
    handoffAction: "troubleshoot_failure",
    handoffLabel: "排查失败原因",
    decisionSource: "deterministic",
  });
}

function reportConclusion(): ScheduledTaskInspectionConclusion {
  return makeConclusion({
    status: "report",
    label: "已完成",
    confidence: "high",
    reason: "任务已执行完成，未设置异常判断标准。",
    handoffAction: "view_analysis",
    handoffLabel: "查看分析",
    decisionSource: "report",
  });
}

function textFallback(run: ScheduledTaskRunRecord): ScheduledTaskInspectionConclusion {
  const text = `${run.resultSummary || ""}\n${run.errorMessage || ""}`.toLowerCase();
  if (
    includesAny(text, [
      "crashloopbackoff",
      "imagepullbackoff",
      "errimagepull",
      "failed",
      "error",
      "异常",
      "失败",
      "报错",
      "不可用",
    ])
  ) {
    return makeConclusion({
      status: "abnormal",
      label: "异常",
      confidence: "low",
      reason: "未获取到可判定的结构化巡检结果，但执行摘要中包含异常或失败信号。",
      handoffAction: "handle_issue",
      handoffLabel: "让 AI 处理",
      decisionSource: "deterministic",
    });
  }

  return noAssertionConclusion();
}

export function analyzeScheduledTaskInspection(
  input: AnalyzeScheduledTaskInspectionInput
): ScheduledTaskInspectionConclusion {
  const { run, pendingApproval } = input;
  if (pendingApproval) {
    return makeConclusion({
      status: "needs_confirmation",
      label: "需确认",
      confidence: "high",
      reason: "当前执行存在待处理审批，需要管理员确认后才能继续。",
      handoffAction: "continue_analysis",
      handoffLabel: "继续分析",
    });
  }

  if (["pending", "running", "waiting_approval"].includes(run.status)) {
    return makeConclusion({
      status: "processing",
      label: "处理中",
      confidence: "high",
      reason: "任务仍在执行中，暂时不能判断最终巡检结果。",
      handoffAction: "view_analysis",
      handoffLabel: "查看分析",
    });
  }

  if (["failed", "cancelled", "rejected", "skipped"].includes(run.status)) {
    return makeConclusion({
      status: "check_failed",
      label: "检查失败",
      confidence: "high",
      reason: run.errorMessage || "任务未正常完成，无法形成有效巡检结论。",
      handoffAction: "troubleshoot_failure",
      handoffLabel: "排查失败原因",
    });
  }

  const assertions = input.assertions || [];
  if (readResultMode(run) === "report") {
    return reportConclusion();
  }
  if (assertions.length > 0) {
    const assertionEvaluation = evaluateScheduledTaskAssertions({
      assertions,
      observations: mapScheduledTaskObservations(
        input.events || [],
        run.targetContext,
        run.fieldCatalogSnapshot
      ),
    });
    return makeConclusion({
      status: assertionEvaluation.status,
      label: assertionEvaluation.label,
      confidence: assertionEvaluation.confidence,
      reason: assertionEvaluation.reason,
      handoffAction:
        assertionEvaluation.status === "abnormal" ||
        assertionEvaluation.status === "warning"
          ? "handle_issue"
          : assertionEvaluation.status === "needs_confirmation"
            ? "continue_analysis"
            : "view_analysis",
      handoffLabel:
        assertionEvaluation.status === "abnormal" ||
        assertionEvaluation.status === "warning"
          ? "让 AI 处理"
          : assertionEvaluation.status === "needs_confirmation"
            ? "继续分析"
            : "查看分析",
      evidence: evidenceFromAssertionResults(assertionEvaluation.assertionResults),
      assertionResults: assertionEvaluation.assertionResults,
      decisionSource: "deterministic",
    });
  }

  if (readResultMode(run) === "assertion") {
    return noAssertionConclusion();
  }

  return textFallback(run);
}
