import { isReadOnlyMcpToolName } from "../integrations/rainbond-mcp/query-tools.js";
import type { RunLoopToolOutput } from "./run-loop.js";

/**
 * 轮次预算治理 - mutating 调用去重守卫与 get_current_user 缓存。
 *
 * 真实会话证据（多组件编排）暴露：同一条 mutating 调用（如
 * rainbond_manage_component_dependency，参数一字不差）成功后被重复执行，
 * rainbond_get_current_user 被无意义重复调用 7+ 次。这些重复白白消耗轮次预算。
 *
 * 本模块提供两个 per-run 的轻量状态：
 *   1. MutatingCallGuardState —— 记录"上次成功执行过"的 mutating 调用
 *      （工具名 + 规范化参数哈希）。出现完全相同的重复调用时拦截，返回
 *      remediation 结果告知 LLM 勿重复。仅拦截上次成功；上次失败允许重试。
 *   2. CurrentUserCacheState —— 缓存首次成功的 get_current_user 结果，
 *      后续调用直接返回缓存。
 *
 * mutating 判定复用只读前缀分类（query-tools.ts 的 isReadOnlyMcpToolName）：
 * 以 rainbond_get_ / rainbond_query_ / rainbond_list_ 为前缀的工具是只读，
 * 其余视为 mutating。
 */

export const CURRENT_USER_TOOL_NAME = "rainbond_get_current_user";

// remediation 摘要里附带的原结果最大长度，避免把整段大 payload 塞回上下文。
const PREVIOUS_RESULT_SUMMARY_MAX_CHARS = 600;

interface RecordedMutatingCall {
  /** 原成功结果的精简摘要，回填给 LLM 作为"此前已完成"的证据。 */
  resultSummary: string;
}

export interface MutatingCallGuardState {
  /** key = `${toolName}::${normalizedArgsHash}`，value = 成功记录。 */
  successByKey: Map<string, RecordedMutatingCall>;
  /** Mutation tools whose transport failed after dispatch; only reads may follow. */
  unknownToolNames: Set<string>;
}

export function createMutatingCallGuardState(): MutatingCallGuardState {
  return { successByKey: new Map(), unknownToolNames: new Set() };
}

export function recordUnknownMutatingCall(
  state: MutatingCallGuardState,
  toolName: string
): void {
  if (!isReadOnlyMcpToolName(toolName)) state.unknownToolNames.add(toolName);
}

/**
 * 规范化参数：键排序后序列化，忽略键顺序差异，使 {a,b} 与 {b,a} 产生相同字符串。
 * server-llm-executor.ts 等调用方统一从这里导入，避免实现分叉。
 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(",")}}`;
}

function buildMutatingCallKey(
  toolName: string,
  args: Record<string, unknown>
): string {
  return `${toolName}::${stableStringify(args || {})}`;
}

function truncateSummary(summary: string): string {
  if (summary.length <= PREVIOUS_RESULT_SUMMARY_MAX_CHARS) {
    return summary;
  }
  return `${summary.slice(0, PREVIOUS_RESULT_SUMMARY_MAX_CHARS)}…（已截断）`;
}

/**
 * 记录一次成功执行的 mutating 调用。只读工具不记录（去重对只读无意义，
 * 只读结果由 toolResultCache 处理）。
 */
export function recordSuccessfulMutatingCall(
  state: MutatingCallGuardState,
  toolName: string,
  args: Record<string, unknown>,
  resultSummary: string
): void {
  if (isReadOnlyMcpToolName(toolName)) {
    return;
  }
  state.successByKey.set(buildMutatingCallKey(toolName, args), {
    resultSummary: truncateSummary(resultSummary),
  });
}

/**
 * 去重守卫：当某条 mutating 调用此前已成功执行过（工具名 + 规范化参数完全
 * 相同）时，拦截重复调用，直接返回一条 remediation 结果，不再真正调 MCP。
 *
 * - 只拦截上次成功的重复；上次失败的（未 record）放行重试。
 * - 只读工具一律放行（永远没有记录）。
 * - 参数键顺序不同视为相同。
 */
export function enforceMutatingCallDedupGuard(
  state: MutatingCallGuardState,
  toolName: string,
  args: Record<string, unknown>,
  toolCallName: string
): RunLoopToolOutput | null {
  if (isReadOnlyMcpToolName(toolName)) {
    return null;
  }
  if (state.unknownToolNames.has(toolName)) {
    return {
      type: "tool_output",
      content: JSON.stringify({
        isError: true,
        error: `变更操作 '${toolName}' 的上次执行结果未知，禁止自动重放。`,
        remediation: "只调用对应查询工具核实真实资源状态；不要再次调用该变更工具。",
        tool_name: toolName,
        reason: "mutation_result_unknown",
        next_operation: "read_status_only",
      }),
      toolName: toolCallName,
    };
  }
  const recorded = state.successByKey.get(buildMutatingCallKey(toolName, args));
  if (!recorded) {
    return null;
  }
  return {
    type: "tool_output",
    content: JSON.stringify({
      isError: true,
      error: `该操作此前已成功执行：'${toolName}'（参数完全相同）。`,
      remediation:
        "请勿重复执行同一条变更操作。该调用本会话内已成功完成（见 previous_result_summary）。" +
        "若你确实需要再次执行，请先向用户说明原因，并调整参数后再发起；否则继续后续步骤即可。",
      tool_name: toolName,
      previous_result_summary: recorded.resultSummary,
      deduplicated: true,
    }),
    toolName: toolCallName,
  };
}

export interface CurrentUserCacheState {
  /** 首次成功结果；null 表示尚未缓存。 */
  result: Record<string, unknown> | null;
}

export function createCurrentUserCacheState(): CurrentUserCacheState {
  return { result: null };
}

/**
 * 记录首次成功的 get_current_user 结果。仅记录第一次，后续覆盖被忽略
 * （本会话内身份不变）。
 */
export function recordCurrentUser(
  cache: CurrentUserCacheState,
  result: Record<string, unknown>
): void {
  if (cache.result === null) {
    cache.result = result;
  }
}

/**
 * 返回缓存的 get_current_user 结果（已包装成 tool_output 并附缓存说明）。
 * 未缓存时返回 null，调用方据此决定是否真正调 MCP。
 */
export function readCachedCurrentUser(
  cache: CurrentUserCacheState
): RunLoopToolOutput | null {
  if (cache.result === null) {
    return null;
  }
  return {
    type: "tool_output",
    content: JSON.stringify({
      isError: false,
      structuredContent: cache.result,
      cache_note: "（缓存结果，本会话内身份不变，无需重复查询）",
    }),
    toolName: CURRENT_USER_TOOL_NAME,
  };
}
