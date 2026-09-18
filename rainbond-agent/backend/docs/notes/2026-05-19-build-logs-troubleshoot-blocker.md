# build_logs 故障排查阻塞点分析（2026-05-19）

## 触发 case

线上真实 session（`copilot_session.cs_1779149681822_3u`，yudao-cloud Java Maven 项目，
组件 `gr209555`，team `kqvftcar`）。

用户已自己定位根因（`src/main/java` 下的中文命名 `.md` 文件触发 Maven
`Malformed input or input contains unmappable characters`），把诊断 + 解决方案一字不差贴给 AI，请 AI 验证并协助。

AI 表现：

1. 第一次 `rainbond_get_component_build_logs` 传错 `event_id="17740"`（这是 `summary.recent_events` 的 DB 行号，不是 UUID）→ 返回 `items: []`
2. 走对补救：先 `rainbond_get_component_events` 拿到真 UUID `805f6397...`，再调 build_logs
3. 拿回 **3699 行 / 819,300 字符** 的日志，被 copilot 中间截断到 ~20K 字符，**中段（含真实 `[ERROR]`/`BUILD FAILURE` 的部分）被丢弃**
4. AI 看到截断 hint "Call the same tool with narrower arguments to refetch"，可是工具 schema 里**没有任何 narrower 参数**可传 → 同一调用**重复 3 次**拿回相同截断结果，浪费 ~2.4 MB 上下文
5. 最终 AI 无法独立验证用户诊断，输出长 YAML 报告"相信用户的诊断"收场

## 数据链路

```
rainbond-copilot (TS runtime)
  └─ truncateToolMessageContent  ← 字符截断在这里 (src/server/runtime/tool-message-truncate.ts)
  └─ MCP client → /console/mcp/query
rainbond-console (Python)
  └─ mcp_query_service.get_component_build_logs  (services/mcp_query_service.py:773)
      └─ event_service.get_event_log(team, region_name, event_id)  ← 拉完整 list
          └─ region_api.get_event_log  → rainbond Go builder
```

完整日志在 console 进程内存里就是一个完整的 Python list；当前实现**直接整 list 原样返回**，没有任何 tail / offset / grep / level 过滤。

## 现行实现关键代码

**console（`mcp_query_service.py`）**

```python
# line 773-791  实际处理函数
def get_component_build_logs(self, user, arguments):
    ...
    event_id = self._require_string(arguments, "event_id")
    items = event_service.get_event_log(team, app.region_name, event_id) or []
    return {..., "items": items, "total": len(items)}

# line 4888-4903  MCP schema —— 只接受 event_id，没有 tail/grep
```

**copilot（`tool-message-truncate.ts`）**

```ts
// line 15-20
const PER_TOOL_BUDGETS = {
  rainbond_get_component_build_logs: 20_000,   // 字符预算
  ...
};
// line 22-27
const PER_TOOL_HEAD_RATIO = {
  rainbond_get_component_build_logs: 0.3,      // head 30% / tail 70%
};
// 截断 hint: "Call <tool> again with narrower arguments to refetch."
//            ← 误导：tool 根本没有 narrower 参数
```

## 优化项（按 ROI 排序）

| # | 优先级 | 仓库 | 改动 | 验收 |
|---|---|---|---|---|
| 1 | P0 | `rainbond-console` | `_tool_get_component_build_logs` schema 增加 `tail` (int) / `offset` + `limit` (int) / `grep` (string) / `level` ("error" enum) 四类可选参数；`get_component_build_logs` 在内存里按参数 filter / slice，返回 `items` + `total_before_filter` + `truncated` 字段 | 单测：传 `tail=200` 返回末尾 200 条；传 `grep="ERROR"` 只返回含关键字行；总条数 > 1000 时 default `tail=500` |
| 2 | P0 | `rainbond-copilot` | (a) `tool-message-truncate.ts` 截断 hint 文案改为"call with `tail=N` / `grep=...` / `offset=...` parameters"；(b) 对 build_logs 类大 JSON：解析 `items[]`，截断时按尾部 N 个 element 切（而不是按字符），避免把单条 log 切半 | 单测：返回 `items` 是 JSON 时按 entries 切而非 chars；hint 文案出现具体参数名 |
| 3 | P1 | `rainbond-copilot` | tool-call 去重：runtime 检测同一 session 内 5 秒内同 toolName + 同 args 调用，第二次直接返回 cached note `"identical call in cooldown — refine args or wait"`，不二次执行 | 单测：同参数 3 连调，第 2、3 次拿到 cache 提示，没真实命中后端 |
| 4 | P1 | `rainbond-skills` | Iron Law 34（service_id provenance）显式延伸到 `event_id`：必须来自 `rainbond_get_component_events` / 写工具响应，不允许从 `summary.recent_events` 的 DB 行号字段（`ID`）猜 | rainbond-fullstack-troubleshooter 评估 case 覆盖：传 DB 行号作 event_id 时模型应自查并改走 query → uuid |
| 5 | P2 | `rainbond` (Go) | region builder event-log API 加 `tail` / `from` query 参数；console 不再拉全量后内存切片 | 大 case 验证：1 万行日志带 `tail=500` 响应 < 200ms |

## 范围说明

- **不动**：MCP 协议层、`event_service.get_event_log` 签名（保持向后兼容，让旧调用方仍能拿全量；过滤逻辑放在 MCP 工具入口）
- **必须改**：item 1 + item 2。只改 console 不改 copilot，AI 仍可能在不知道新参数时退化到旧行为；只改 copilot 不改 console，AI 没办法主动请求 tail
- **可延后**：item 5。即便 console 每次拉全量再切片，对 < 10 万行日志的实际项目都能接受；先把 MCP 工具签名做对，Go 端优化按需推进

## 验证思路

复现 case：

1. 用 yudao-cloud 仓库（或同等量级 Maven 多模块项目）触发一次源码构建失败
2. 期望旧行为：AI 拿到截断的 20K 字符，看不到尾部 Maven `[ERROR]` 摘要
3. 期望新行为（item 1 + 2 完成后）：
   - AI 第一次 build_logs 拿 default `tail=500` 看到完整尾部错误
   - 看到 `BUILD FAILURE` / `Caused by` 关键行
   - 输出明确的源码层 handoff，引用具体的 ERROR 行号 / 文件名作为证据

## 涉及仓库（用户问题的直接答复）

- **`rainbond-console`** (`~/code/rainbond-console`，Python/Django) — MCP 工具 schema + 入口实现
- **`rainbond-copilot`** (本仓库，TypeScript) — 截断逻辑 + tool-call 去重
- **`rainbond-skills`** (`~/code/rainbond-skills`，私有 source of truth) — Iron Law 措辞延伸；改完后按 CLAUDE.md 同步链路 push 到 `rainskills` 公开镜像 + vendor 到本仓 `skills-src/rainbond/`
- **`rainbond`** (`~/code/rainbond`，Go) — 可选 P2，region builder event-log API 加 tail
