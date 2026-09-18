/**
 * 轮次预算配置。
 *
 * "一轮"（iteration）= run-loop 里的一次 LLM 调用 + 紧随其后的 1~N 个工具
 * 调用（advanceRunLoop 的 for 循环会在同一轮内处理本次 LLM 返回的所有
 * tool_calls）。实测多组件编排时，LLM 倾向于"每轮一个工具调用"以便逐步观察
 * 结果，因此 45+ 次工具调用大致对应 45+ 轮。
 *
 * 旧默认值 30 对这类任务偏小——撞限会把建到一半的编排掐断。新默认提到 60，
 * 在容纳 45+ 工具调用的同时仍给失控循环留一个硬上限。
 *
 * 可用环境变量 COPILOT_MAX_ANALYSIS_ROUNDS 覆盖；无效值（非正整数、非数字、
 * 小数）回退默认；超过硬封顶 MAX_ANALYSIS_ROUNDS_CEILING 时取封顶值——
 * 轮次上限是失控循环的最后一道闸，误配成超大值等于拆掉这道闸。
 */
export const DEFAULT_MAX_ANALYSIS_ROUNDS = 60;

/** env 覆盖的硬封顶：远高于任何真实编排负载，仅防误配拆闸 */
export const MAX_ANALYSIS_ROUNDS_CEILING = 200;

const ENV_KEY = "COPILOT_MAX_ANALYSIS_ROUNDS";

export function resolveMaxAnalysisRounds(): number {
  const raw =
    typeof process !== "undefined" ? process.env?.[ENV_KEY] : undefined;
  if (raw === undefined || raw === null || raw === "") {
    return DEFAULT_MAX_ANALYSIS_ROUNDS;
  }
  const trimmed = String(raw).trim();
  // 只接受正整数。Number 对 "12.5" / "abc" 分别得 12.5 / NaN，统一用整数校验拦掉。
  if (!/^\d+$/.test(trimmed)) {
    return DEFAULT_MAX_ANALYSIS_ROUNDS;
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return DEFAULT_MAX_ANALYSIS_ROUNDS;
  }
  return Math.min(parsed, MAX_ANALYSIS_ROUNDS_CEILING);
}
