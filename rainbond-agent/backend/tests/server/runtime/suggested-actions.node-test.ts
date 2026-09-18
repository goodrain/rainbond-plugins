import assert from "assert";
import { extractSuggestedActionsFromText } from "../../../src/server/runtime/suggested-actions.js";

const payload = extractSuggestedActionsFromText(`
Problem Judgment
根因是集群 CPU 容量不足。

Follow-up Advice
方案A：降低组件 CPU 配置
将 nginx 组件的 CPU 从 5 核降低到 3 核或更低（比如 cpu: 2000），使其小于集群剩余容量（~3.8核），即可完成调度。这是一个低风险的配置变更，需要进入审批流程。

方案B：扩容集群节点
联系管理员为集群增加节点，提供更多 CPU 和内存资源。这是更彻底的方案，后续其他组件也不容易遇到类似问题。需要我帮你执行 方案A（降低 CPU 配置）吗？ -- ### Structured Output
\`\`\`yaml
runtime_state:
  label: capacity_blocked
\`\`\`
`);

assert.ok(payload, "expected parser to extract suggested actions");
assert.equal(payload?.actions.length, 2, "expected two suggested actions");
assert.equal(
  payload?.actions[1]?.description,
  "联系管理员为集群增加节点，提供更多 CPU 和内存资源。这是更彻底的方案，后续其他组件也不容易遇到类似问题。",
  "expected parser to stop before execution prompt and structured output"
);
assert.equal(payload?.actions[0]?.actionId, "fallback:A", "expected parser to synthesize a stable fallback action id");
assert.equal(payload?.actions[0]?.source, "llm_fallback", "expected parser to mark fallback origin");

const numericPayload = extractSuggestedActionsFromText(`
后续建议
选项 1：调回合理资源
将组件调整到 250m CPU / 512MB 内存

选项 2：先抓日志
先查看最近 200 行日志再决定是否修复
`);

assert.ok(numericPayload, "expected parser to extract numeric suggested actions");
assert.equal(numericPayload?.actions.length, 2, "expected two numeric suggested actions");
assert.equal(numericPayload?.actions[0]?.optionKey, "1", "expected parser to accept numeric option keys");
assert.equal(numericPayload?.actions[1]?.actionId, "fallback:2", "expected parser to synthesize numeric fallback action ids");

const structuredBlockPayload = extractSuggestedActionsFromText(`
当前建议优先走方案A。

<RB_SUGGESTED_ACTIONS>
{
  "summary": "后续建议",
  "actions": [
    {
      "action_id": "sa_scale_component_memory",
      "option_key": "A",
      "label": "降低组件资源配置",
      "description": "将内存和 CPU 调低到可承载范围",
      "recommended": true
    },
    {
      "option_key": "B",
      "label": "扩充集群节点资源",
      "description": "增加节点容量，处理根因"
    }
  ]
}
</RB_SUGGESTED_ACTIONS>
`);

assert.ok(structuredBlockPayload, "expected parser to extract structured suggested actions block");
assert.equal(structuredBlockPayload?.mainContent, "当前建议优先走方案A。", "expected parser to strip structured suggestion block from visible content");
assert.equal(structuredBlockPayload?.actions[0]?.actionId, "sa_scale_component_memory", "expected parser to preserve provided structured action id");
assert.equal(structuredBlockPayload?.actions[1]?.actionId, "structured:B", "expected parser to synthesize a structured action id when missing");
assert.equal(structuredBlockPayload?.actions[0]?.source, "llm_structured", "expected parser to mark structured suggestion origin");

const trailingQuestionPayload = extractSuggestedActionsFromText(`
后续建议
方案 A：降低组件资源配置（推荐，最快修复）
将内存和 CPU 降低到集群节点可承载的范围，例如恢复到旧 Pod 可正常运行的规格（512MB / 1核以内）。这属于高风险操作（垂直缩容需重启组件），需要进入审批流程 需要你确认目标值

方案 B：扩充集群节点资源
为当前集群增加更多或更强大的节点，以满足 8GB 内存 + 4核 CPU 的需求。需要运维人员配合扩容集群，周期较长
请问你倾向于哪个方案？如果选择方案A，请告诉我你期望的内存和 CPU 配置值（例如恢复到旧 Pod 的 512MB/1核，或其他数值）。
`);

assert.ok(trailingQuestionPayload, "expected parser to extract suggested actions with a trailing question");
assert.equal(trailingQuestionPayload?.actions.length, 2, "expected trailing question sample to keep two suggestions");
assert.equal(
  trailingQuestionPayload?.actions[1]?.description,
  "为当前集群增加更多或更强大的节点，以满足 8GB 内存 + 4核 CPU 的需求。需要运维人员配合扩容集群，周期较长",
  "expected parser to stop before the follow-up question instead of attaching it to the last card"
);

console.log("suggested actions parser tests passed");
