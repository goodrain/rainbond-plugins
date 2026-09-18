# 单会话 vs 多会话 决策回顾

**日期**: 2026-05-08
**触发场景**: step 6 收尾期间踩到 F10/F11 后回看 v3 §4.1 决策的实证账单
**结论**: 当时的判断不算盲目，但建立在一个**伪二选一**上，遗漏了第三选项；这次会话踩到的多个 follow-up 是这个漏判的具体账单。

## 决策时的逻辑链（v3 §4.1 之前）

需求触发：要做"删除会话"功能。

```
要做 删除会话 功能
  ├── 多会话方案：会话列表 + 单条删除 + 确认弹窗  → "复杂"
  └── 单会话方案：一个清空按钮                    → "简单"
∴ 改成单会话, mysql UNIQUE(tenant_id, user_id), 保留多会话扩展性
```

## 当时漏看的第三选项

```
└── 多会话 + 简化删除 UX:
    "清空当前会话" 按钮 = 删当前 sessionId
    （历史? 侧栏列表, 懒加载, 可选）
```

**关键观察**：删除 UI 简单和 session 模型 singleton 是两件正交的事。当时把它们绑成一件事，是这次回顾的核心错判。

## 单会话 vs 多会话的真实成本对比

### 当时省的（多会话方案的删除成本）

- 会话列表 UI + 单条删除 + 路由
- 估摸前端 ~200-300 LOC

### 之后欠的（singleton 方案的复杂度）

| 项 | 复杂度 | 原因 |
|---|---|---|
| B5 — singleton 强约束 + service 改造 | ~50 LOC + 2 个测试 | mysql UNIQUE 约束 |
| 409 富 UI（前端） | ~300 LOC | 因为 singleton 才会冲突 |
| F5 — 跨 tab SSE 订阅注册表 | ~290 LOC（含测试） | 多 tab 共享 session 才需要 |
| B3 — `run.status` 持久化 | bug 修复 | 在 409 路径下才暴露 |
| B4 — `pending` 加入 409 检查 | bug 修复 | 同上 |
| F10 — `publishTrace` wiring | ~50 LOC + 1 个测试 | singleton 让 compaction 状态长期累积才有意义 |
| F11 — sequence collision | ~30 LOC + 3 个测试 | F10 一旦 wire 就立刻撞 PK |
| F7 — `persistTurnHistory` 乐观锁 | ~40 LOC + 测试 | 只有 singleton 才有"两个 run 抢同一份 history"的可能 |

合计：**~700-800 LOC 跨栈复杂度 + 一条 file/mysql 双写不一致风险（F11 暴露）+ 一条潜在数据丢失风险（F7）**。

### 净账

省 200-300 LOC 前端 UI 工作 → 欠 700-800 LOC 跨栈复杂度，并且**还在累积**：每次新功能（compaction、跨设备、审计）都要再处理一遍并发。

## 架构性 UX 不匹配（"产品定位错配"）

Rainbond Copilot 是**运维工具**，用户工作流天然是：

- tab A 在 team1 region1 看 app X 的故障
- tab B 在 team2 region2 看 app Y 的配置

两个 tab 上下文**应该独立**。但 singleton 强制它们共享 priorTurnMessages，导致：

- LLM 在 tab A 回答时还记得 tab B 刚问过的无关问题
- 跨 team/region 上下文串扰
- compaction 把不同任务的对话压缩成一段"summary"，进一步丢失上下文边界

这是**架构性问题**，不是技术坑——补丁解决不了。

## "保留多会话扩展性"为什么是自我安慰

当时承诺"以后想切回多会话很容易"。今天回看：

要走回多会话，得拆：

- B5 mysql UNIQUE 约束 + 相关 service 测试
- F5 跨 tab SSE 订阅
- F10 `resolveRunId` 反查 `latestRunId` 的逻辑（多会话时 latestRunId 与当前 tab 不一定对应）
- F11 sequence 分配假设
- F7 `persistTurnHistory` 乐观锁假设
- 前端 sessionStorage `conversationId` 的语义（singleton 下"global-default"会被替换为唯一 sessionId；多会话下需要列表选择）

**真正的扩展性应该是当初保留多会话模型**。需要 singleton 行为时，前端默认续杯（不暴露"新会话"按钮）即可，后端不变。从多会话加约束容易，从 singleton 拆约束难。

## 何时 singleton 仍然合适

不是说 singleton 一定错。它在以下场景合理：

- ChatGPT-like 消费级聊天产品：用户心智 = "和那个 AI 的一段持续对话"
- token 预算严格按用户算的场景
- 用户跨设备无缝继续对话是核心卖点

Rainbond Copilot 不是这类。

## 给未来产品决策的几条经验

1. **优化目标的层级要看清**：UI 层的 200 LOC 节省不应驱动状态模型重构。结构性变更要算结构性账单。
2. **"保留扩展性"必须是可执行的回退路径**，不是口头承诺。回退路径有具体步骤、有时间估算、有维护负担，否则是自我安慰。
3. **伪二选一要警惕**：当看到 A/B 两个方案时，问自己"有没有把两个本来正交的决策被绑成一个"。
4. **架构决策要看产品定位**：Rainbond Copilot 是运维工具不是聊天工具，决策时应该把"运维场景多 tab 独立工作流"列为关键约束。

## 现状如何处理

不必现在重构回多会话。建议做：

1. 修 F7（这次会话的最后一笔技术债）→ singleton 在数据层面至少安全
2. 把这份回顾归档（本文档）
3. **未来若运维场景特征强化**（用户反馈多 tab 串扰、跨 team 切换频繁），考虑 hybrid：后端允许多 session，前端默认续杯但提供"开新对话"按钮。改造成本以本文档列出的 LOC 为参考

## 参考

- step 6 实战记录：`2026-05-08-step6-frontend-ux-results.md`
- 触发本回顾的具体 follow-up：F5（cross-tab auto-flush）、F10（publishTrace wiring）、F11（trace sequence collision）
- 决策原文：v3 §4.1 decision 4（mysql `UNIQUE(tenant_id, user_id)`）
