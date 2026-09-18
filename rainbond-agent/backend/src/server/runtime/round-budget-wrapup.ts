import type {
  ChatCompletionResponse,
  ChatMessage,
} from "../../llm/types.js";

/**
 * 轮次预算治理 - 撞限收尾轮（wrap-up turn）。
 *
 * 旧行为：撞轮次上限直接返回一句固定文案，组件建了一半、依赖只连了一条、
 * 进度全丢，用户无法续跑。新行为：撞限时追加一次"禁用工具"的 LLM 调用
 * （只许文本输出），让它输出"进度快照"——已完成 / 待办 / 如何继续 三段。
 * 由于对话历史持久化，用户下一条说"继续"时 LLM 能从待办清单接续，无需额外
 * 断点存储（YAGNI）。
 *
 * 收尾调用自身失败（或返回空）时回退到原固定文案，绝不让收尾把整个 run 搞挂。
 */

export const ROUND_BUDGET_FALLBACK_MESSAGE =
  "本次分析轮次已达上限，请尝试缩小问题范围后重新提问。";

const WRAP_UP_INSTRUCTION = [
  "【系统指令｜本轮已达分析轮次上限】",
  "你不能再调用任何工具，只能输出一段文本作为本轮最终回复。",
  "请基于以上完整对话历史，给用户一份清晰的「进度快照」，严格按以下三段组织：",
  "",
  "已完成：逐条列出本次会话中已经成功执行的操作（已创建的组件、已连接的依赖、已部署的服务等），尽量带上名称/标识。",
  "待办：逐条列出还没做完、需要接着做的事情（未创建的组件、未连接的依赖、未触发的部署、未验证的状态等）。",
  "如何继续：明确告诉用户——直接回复「继续」，我就会从上面的待办清单接着往下做，无需重新描述需求。",
  "",
  "要求：用中文；只输出这三段，不要寒暄、不要道歉式长篇说明、不要编造未做过的操作。",
].join("\n");

export function buildWrapUpInstructionMessage(): ChatMessage {
  return { role: "system", content: WRAP_UP_INSTRUCTION };
}

export interface RunWrapUpTurnParams {
  /** 撞限时 run-loop 的完整消息历史（不会被本函数修改）。 */
  messages: ChatMessage[];
  /**
   * 发起一次 LLM 调用。收尾轮故意不传 tools，让模型只能输出文本。
   * 与 advanceRunLoop 的 chat 签名一致。
   */
  chat: (
    messages: ChatMessage[],
    tools?: undefined
  ) => Promise<ChatCompletionResponse>;
}

/**
 * 执行收尾轮：在历史末尾追加收尾指令后发起一次无工具的 LLM 调用，返回其文本。
 * 失败或空响应回退到 ROUND_BUDGET_FALLBACK_MESSAGE。
 */
export async function runWrapUpTurn(
  params: RunWrapUpTurnParams
): Promise<string> {
  const wrapUpMessages: ChatMessage[] = [
    ...params.messages,
    buildWrapUpInstructionMessage(),
  ];
  try {
    // 显式不传 tools：收尾轮只许文本输出。
    const response = await params.chat(wrapUpMessages, undefined);
    const content =
      typeof response.content === "string" ? response.content.trim() : "";
    if (!content) {
      return ROUND_BUDGET_FALLBACK_MESSAGE;
    }
    return content;
  } catch {
    return ROUND_BUDGET_FALLBACK_MESSAGE;
  }
}
