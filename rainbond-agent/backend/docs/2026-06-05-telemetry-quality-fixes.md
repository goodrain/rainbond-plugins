# Telemetry 质量修复（rainbond-copilot 侧）— 2026-06-05

来源 kickoff：`rainbond-telemetry-service/docs/kickoff-rainbond-copilot.md`
分支：`fix/telemetry-quality-issues`

---

## TASK C1 — "已修复未部署" 核实结论（纯核实，未触发任何部署）

### 一句话结论

**生产 rainagent 跑的是 `2a24569`（2026-05-29 14:09）之前的构建。** 捕获 + 分类的代码已在 `main` 上，但镜像没更新，所以线上 `error_message` 仍全空、`error_code` 全 `unknown`。**修复=重新构建并部署当前 `main`（或本分支合入后的 `main`），无需再改捕获/分类代码。**

### 证据

| 检查项 | 结果 |
|---|---|
| `2a24569`（capture MCP failure reason）在 `main` 历史 | ✅ 是 HEAD 祖先 |
| `f9bf883`（classify + emit run.completed，2026-05-27）在 `main` 历史 | ✅ 是 HEAD 祖先 |
| Docker 构建方式 | `COPY . .` → `npm run build:server`（tsc → dist-server），**任何从当前 main 构建的镜像都含这两个提交** |
| 镜像是否带 git SHA/version 戳 | ❌ 无（`package.json` 恒为 `0.1.0`，无 COMMIT/SHA env）→ 无法用版本端点读运行构建，只能靠遥测行为判断 |
| 线上 06-03 失败事件 `error_message` | 全 `null`、`error_code` 全 `unknown`（kickoff 已核实） |
| 捕获+分类对真实 console 形状是否有效 | ✅ 已由 C3 单测证明（见下） |

代码在仓库里且被证明有效，而线上仍全空 → 唯一解释是**镜像未含该构建**。

### 部署后验证清单（重新构建 + 部署当前 main 后，按此自检）

1. **error_message 非空率** — 新的 `agent.mcp.failed` 事件 `error_message` 应 > 90% 非空（之前 100% null）。
2. **error_code 出现真实分类** — `by-code` 应出现 `not_found / invalid_input / auth / network / timeout / quota`，而不再只有 `unknown` + `mcp_tool_error`。
   - 具体期望（真实 console 形状，C3 已验证）：
     - 组件不存在（404）→ `error_message="Rainbond MCP request failed with status 404: 组件不存在"`，`error_code=not_found`
     - 参数无效（400）→ `error_code=invalid_input`
     - 登录过期（401/403）→ `error_code=auth`
     - 依赖冲突（412 "请先...解除依赖关系"）→ message 非空；`error_code` 仍是 `unknown`（5xx/412 HTTP 码本身不分类），但 agent 侧 C4b 已能识别并阻止重试
     - console 500（NoneType 等）→ message 非空但 `error_code=unknown`（5xx 故意不归类）
3. **成功率不再恒 0** — `agent.run.completed` 应开始出现 `status:"success"`（C2 修复，见下）；同窗口重算成功率应 > 0。
4. **skill 维度 > 1** — `agent.skill.called` 的 `by-name` 应出现多于 `rainbond-app-assistant` 的 skill（C5 修复）。

> 线上可选复测：`http://log-agent.rainbond.com/v1/admin/analytics/*`，Bearer = telemetry-service 组件的 `ADMIN_API_KEY` 环境变量（用 Rainbond MCP 读组件环境变量获取，**勿硬编码**）。本次未执行线上读，结论基于 git + kickoff 已核实数据。

⚠️ 部署生产是外发动作，**由人类决定并执行**，本会话只给结论与清单。

---

## TASK C2 — 修复 run 完成事件 "成功 0 条"（真 bug）

**根因（时序竞态，已用 systematic-debugging 定位）：** 成功 run 的 `run.status:done` 由 LLM executor 在 `execute()` 内部发出（`server-llm-executor.ts:937`），**早于** controller 把 run 行落库为 `completed`（`copilot-controller.ts` handledByLlm 分支）。SSE 触发的 `emitRunCompleted` 此刻读到的 run 行还是 `running` → 提前 return → 成功 run **从不发完成事件**。失败 run 因为先落库 `failed` 再发 `run.status:error`，所以一直正常上报 → 线上 24 条完成事件全是失败态、成功 0 条。

**修复：** 新增 `PersistedEventPublisher.reportRunCompleted(...)`，由 controller 在落库 `completed` 后用权威 run 行直接上报；与 SSE 路径共享去重 guard，保证 exactly-once。失败路径不动（仍走 SSE）。

**验收：** `persisted-event-publisher.test.ts` 复现竞态 → 成功 run 现在上报 `status:"success"`、`payload.run_status:"completed"`。

提交：`fix(telemetry): report success run completion from authoritative terminal row`

---

## TASK C3 — 核实 error 文本提取与真实 console 形状对得上（防白干）

**结论：** `extractMcpErrorText` 对**所有真实 console 失败形状都有效**，"error_message 全空" 纯属未部署（C1），**不是形状不匹配**，本仓库无需改提取逻辑。

真实形状（已加特征化单测锁定，`mcp-error-classifier.test.ts`）：
- console 把工具错误返回为非 200 HTTP（`general_message(status, msg, msg_show)`）→ copilot client 抛 `"Rainbond MCP request failed with status <NNN>: <msg_show>"` → executor 包成 `{isError:true, error:<message>}`（Shape 1，提取命中 `error` 字段；状态码前缀给分类器可靠锚点）。

**给 console K1 的一个 follow-up（非阻塞）：** 若未来 console 改用结构化信封 `structuredContent:{error_code, details:{reason,...}}` 且**不带** 顶层 message/msg、**不带** content[].text，则提取只能回退到 JSON 串（仍可分类但 reason 不直观）——届时给 `structuredContent.details.reason / error_code` 加一个专门读取分支更干净。

提交：`test(telemetry): pin extractMcpErrorText against real console MCP failure shapes`

---

## TASK C4 — Agent 护栏：destructive 前解析全 service_id + 不可重试不重试

**C4a（缺 id 不发起 destructive 调用）：** 组件级 destructive 工具（schema 声明 service_id/service_ids）若解析后仍无可用 service target，**不调用工具**，返回 isError 让 LLM 先用 `rainbond_query_components` 解析完整 service_id。schema 门控，确保 app 级/无 schema 工具不受影响。alias→id 的映射仍由既有 `resolveServiceIdCandidate` 负责（本护栏只兜"完全缺 id"）。

**C4b（不可重试不重试）：** destructive 调用失败且为不可重试错误（404 / 412 依赖或挂载冲突 / 400 invalid）时，按 `(tool, target)` 记到 run state；同一 run 内对同一目标的重复 destructive 调用被拒绝并给出 reason-specific 引导 → 消除 "同一 delete 1 分钟 4 次" 的重试风暴。

纯函数 `destructive-call-guard.ts` + run-state 的 `failedDestructiveTargets` 跟踪，均有单测；executor 三处接线（dispatch 前两道闸 + 两个错误落点记录）。

提交：`feat(agent): guard destructive MCP calls against missing id and non-retryable retries`

---

## TASK C5 — 核实 skill 上报覆盖（GAP-B）

**结论：是上报漏发，已修。** 只有 legacy 顶层路由发 `workflow.selected`（**硬编码** rainbond-app-assistant），真正路由到的子 workflow 走 `workflow.stage`（未映射到遥测），而现代 executor 的 `select_skill_*` 深入（bootstrap/troubleshooter/delivery-verifier…）**什么都不发** → 4 天只采到 1 个 skill。

**修复：** 新增 `PersistedEventPublisher.reportSkillSelected(...)`（直接 enqueue，不进 SSE 事件流，按 run+skill 去重），在 `handleSkillExpansionToolCall` 激活新 skill 时调用 → `by-name` 现在覆盖真实子 skill 集合。

提交：`fix(telemetry): report agent.skill.called for select_skill_* sub-skill expansions`

---

## 质量门

- `tsc -p tsconfig.server.json --noEmit`：通过
- `vitest run` 全量：**21 failed | 639+ passed**。21 个失败是**改动前 main 上即存在的** pre-existing 失败（全部在 `copilot-workflow-routing.test.ts` 19 + `copilot-events.test.ts` 2，已 stash 比对确认），本次改动**未新增任何回归**；新增 C2/C3/C4/C5 单测全绿。
- 其中 `copilot-events.test.ts` 的 1 个 pre-existing 失败（`resolves component alias to service_id before queuing component env approvals`）正是 C4a 同主题的旧 red 测试，但其失败是更上游的流程未驱动（callTool 0 次），属独立既有问题，未纳入本次范围。

## 未做 / 留给人类

1. **部署当前 main**（C1 的修复动作，外发，人工决定）。
2. pre-existing 的 21 个失败（workflow-routing/alias-resolution）与本次遥测修复无关，建议单独排查。
