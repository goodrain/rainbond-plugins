# 7071 聊天与上下文压缩核查

核查日期：2026-09-10。只读检查，未修改线上配置、数据库或实例。

## 范围与证据

- Rainskills runtime status：connected、usable=true，Console 为 `http://14.103.232.255:7071`。
- 服务：`rbd-plugins/rainbond-agent-api`；镜像标签 `20260910142952`。
- 数据源：服务实际使用的 `copilot` 数据库中的 session、run、event，服务日志及容器内编译代码。
- 当前数据库查询返回一个会话：`cs_1789026045851_1l`，5 轮，2026-09-10 北京时间 15:40:45–15:48:59。
- 用户主线：部署大模型 → 文本生成 → Qwen3-4B GPU → 上下文 8192、并发上限 16、受理后先返回 → 查询进度。

## 压缩结论：记录存在，但没有调用压缩模型，收益为零

线上配置：`COPILOT_COMPACT_TRIGGER_CHARS=100000`、`COPILOT_COMPACT_KEEP_RECENT_TURNS=6`、超时 180000ms。

| 时间（北京时间） | 所属轮次 | 输入字符 | 输出字符 | 事件间隔 | 节省 |
|---|---|---:|---:|---:|---:|
| 15:43:28 | 选择 Qwen3-4B | 125062 | 125062 | 27ms | 0% |
| 15:46:48 | 提交部署参数 | 144952 | 144952 | 19ms | 0% |
| 15:48:59 | 查询部署进度 | 161075 | 161075 | 112ms | 0% |

数据库 `compaction_count=3`、`compaction_state=compacted`；`prior_turn_messages` 和 `prior_turn_messages_raw` 完全相等，共 53 条消息。没有新的压缩摘要。

容器代码与本地实现一致：不足 6 个 user 消息时，`splitForCompaction` 返回空 early；`performCompaction` 直接返回 `ok=true, reason=nothing_to_compact`，发生在调用 LLM 之前；服务忽略 reason，发布 completed 并返回 didCompact=true，持久化随后增加次数。

本地无外部副作用的最小复现：5 轮、125100 字符、相同配置，结果 `llmCalls=0, didCompact=true, unchanged=true`，仍发布 started/completed。

因此这次不是模型压缩质量差、超时或摘要落库失败，而是空操作被当成成功。不能从本次数据评估真正摘要的事实保留质量。

## 上下文成本

当前历史 content 字符：system 34437、user 73、assistant 2827、tool 70564；另有 reasoning_content 46218。其余为工具参数和消息开销，总计 161075。思考内容约占总字符 28.7%。

服务日志 19 次流式调用的 promptTokens 从 40229 增至 90312，约 2.24 倍。该值包含提示词、工具定义等，不可与字符统计直接等同，也不能简单归因为 skills 文本。缓存命中不代表上下文已压缩。

## 对话流程与 skills

### 正确行为

- 成功选择 AI skill，并读取部署、参数规划、GPU 容量等模块；不是未加载规则。
- 仅一次 create，经过一次审批；创建得到 `inst-99079fb5`。
- 用户明确 deferred 后，受理即返回；下一轮复用实例 ID 查状态、部署阶段和日志，没有重建或持续轮询。
- 报告 Creating/ready 0/1，没有把 Pod Running 当成服务就绪。
- 精确模型证据缺失时，prepare 工具拒绝了一次；补查模型详情后再提交，证明部分证据校验有效。

### 高优先级：容量规则已有，但未落实为可靠校验

在线实际读取的 `references/instance-deployment.md` 第 4–6、10 条已明确：不能仅按权重大小或物理 GPU 显存宣称可部署；HAMi allocation 未知应记录 missing_evidence。

实际回答仍以“24GiB 显存余量充足”推荐；prepare 参数说明承认创建前 allocation 未知，却提交 `missing_evidence=[]` 并通过。创建后实际 `memory_mib_per_gpu=11520`，即 11.25GiB，并非整卡 24GiB。

本地 `ai-deployment-plan.ts` 校验模块加载、查询成功、模型 ready/verified 等，但没有校验具体 allocation/KV 容量证明。`missing_evidence` schema 只允许空数组，无法验证自然语言是否隐含关键缺证。

建议提供服务端容量预检/分配估算事实，再让 prepare 校验模型 revision、计划参数、allocation 来源和有效期。如果平台只能创建后确定配额，需明确区分“已验证可启动”与“受控尝试、容量待验证”，由产品定义后者是否允许，不能让模型自行把未知转成通过。

计划用单条 8192 上下文的 KV 估算支持容量判断，未证明 16 条满长请求可同时驻留。并发配置上限不等于已验证的满长并发容量。skill 应强制区分配置值、容量估算与实测能力。

### 中优先级：先查精确模型，避免规划失败后补证

用户选择 Qwen3-4B 后先 list 团队模型，没有按已读模块第 1 条 get 精确模型；首次 prepare 返回 `ai_deployment_evidence_required` 后才补查。

建议该阶段用简短必需证据清单约束执行顺序；缺少精确模型直接提示下一工具，不在缺证时生成完整长方案。

### 中优先级：渐进披露与检索收敛

- 长任务偏好连续三轮被提及，但前两次用户确实未回答，不能判定为遗忘已确认偏好。建议在创建前与上下文/并发一次性收集，初次先聚焦用途。
- 模型发现阶段一次 recommendations、三次目录搜索，包含 broad text、Qwen3、Qwen3-8B；仅三次搜索响应约 18KB JSON 字符。建议优先团队 ready 模型和资源匹配候选；已能满足用途时明确停止搜索，只在用户需要更高质量等偏好时扩展。
- “8B-AWQ 质量高于 4B”等说法缺少本会话业务评测证据，应该作为候选预期，并声明需要任务样本验证。
- 当前同时激活 app-assistant 和 ai-assistant，workflow 状态仍保留“尚未确定团队或应用上下文/request_context”，与实际已经创建 AI 实例不一致。应收敛活动技能并更新结构化阶段，避免以后摘要或恢复依赖过期状态。

### 中优先级：状态报告区分证据与推测

进度接口 current_stage 为 volume_mount，但实例/日志表明容器已运行并完成 torch.compile。应明确说明阶段汇总滞后，按日志报告实际观察点。

“KV cache/CUDA graph 尚未开始”“目前一切正常”“与权重+上下文相匹配”的确定性过强。历史日志经过中段裁剪，未观察到后续里程碑并不能证明它们尚未发生，更不能证明后续一定成功。建议措辞为“当前已观察到编译完成；尚未取得健康和注册成功证据；容量仍待启动结果验证”。

## 应修改运行时，而非继续堆叠 skills 的部分

1. **P0：空操作成功计数。** 无 early 时返回 skipped/didCompact=false，记录 reason；只有真实摘要且落库后增加次数。completed 最好区分生成完成与持久化完成。
2. **P1：轮次保留与预算冲突。** 最近轮次是软目标，字数/token 预算为硬约束；大轮次也能归纳工具结果，保留最新完整工具调用链。不能只把 6 改小就认为解决长单轮问题。
3. **P1：历史与请求上下文分离。** 完整日志用于审计；模型只回放必要事实。按 provider 协议处理已完成轮次的 reasoning_content，保留当前工具链必需内容。不要直接删除审计记录，也不要无条件剥离模型协议要求的字段。
4. **P1：固定提示词与对话摘要分离。** 重建当前 system/skill 手册，压缩用户任务状态与历史工具事实，避免把固定规则当普通早期消息一起摘要。
5. **P1：结构化容量证据。** 不能只校验“调用过工具、写了理由”；验证 allocation、模型、参数和缺证状态的一致性。
6. **P2：观测指标。** 增加 skip reason、LLM 调用次数、输入/输出 token 或估算、真实节省率、摘要/持久化状态、耗时、覆盖轮次、失败原因。

日志另见 12 次 get_current_user，但历史显式 LLM tool_calls 中为 0；应单独检查鉴权/作用域解析缓存，不将其归咎为 skill 诱导模型重复查询。

## 建议回归验收

- 5 轮超阈值不能产生零收益的 completed/count；包含真实摘要时验证 LLM 调用与保存内容。
- 单轮大型工具结果也应受预算控制；保证 tool call/result 配对。
- 真正摘要后下一轮仍保留模型、实例 ID、参数、deferred 偏好、未就绪事实、未完成验证；不重复创建或追问已知偏好。
- allocation 未知不能被 `missing_evidence=[]` 绕过；“并发上限 16”不能被报告成“已验证 16×8192 可用”。
- 日志裁剪或阶段冲突时标明证据边界，不将未观察到的阶段写成确定未开始。

本次未改业务代码，也未部署修复；以上为当前会话的只读核查与最小复现结果。

## 修复后验证与固定容量调整

17:12 部署的新镜像验证了第一阶段修复：第一次真实摘要从 35258 降至 30534 个估算 token，节省 4724（13.4%）；下一轮 provider prompt token 从 62842 降至 58737，并成功复用摘要中的 app_id、service_id、team 和 region 完成后续环境变量操作。完成事件带 `llm_calls=1`、`persisted=true`，且事件时间晚于 session 更新时间。

同一会话下一轮又触发摘要，但只把旧摘要从 4189 改写为 3823 字符，节省 176 个估算 token（0.55%）。根因是字符阈值包含较大的固定 system 内容，而最近轮次均在保留预算内，导致可选 early 只有旧摘要。

据此将最终容量策略固定为 256K 有效窗口、120K 历史 token 触发、32K 最近历史保留、至少节省 4K token 且达到 5%。只有旧摘要时不再调用 LLM，遗留字符阈值和保留轮数环境变量退出决策。

## 自动审批恢复竞态

18:15 的 AI Engine 创建会话暴露了一个与压缩无关的生命周期问题。run `run_1789035342906_34` 在 18:16:08.179 被写成 completed，但工具调用在 18:16:08.272 才开始，并在 18:16:10.207 成功返回；事件流没有最终 assistant 消息和 `run.status:done`。创建操作已经受理为实例 `inst-61a262d5`，不能重放。

根因是 `ServerLlmExecutor.execute()` 用 boolean 同时表示“产生最终回复”和“遇到审批中断”。自动审批将 run 改回 running 并异步启动 resumer 后，原始 Controller 把 `true` 误判为最终完成。修复将结果改为 `unavailable | completed | interrupted`：原始执行遇到审批始终返回 interrupted，只有取得 final output 的 executor 才能持久化 completed，审批 resumer 是后续工具调用和最终回复的唯一所有者。
