---
mode: embedded
name: rainbond-platform-query
description: Use for a user-requested, read-only Rainbond platform query about the current user, enterprise, team, region, app, or component. Do not use for deployment, changes, publishing, troubleshooting, or installation.
---

## Embedded Runtime Contract（最高优先级）

本 Skill 仅运行在 rainbond-agent 的 embedded profile/runtime 中。本节覆盖本文件及其 modules/references 内与此冲突的客户端假设。

- 平台操作只通过当前会话的 `rainbond_*` Tool 执行；服务端负责身份委托、审批、审计、超时与轮询保护。
- 不读取本机项目目录或 `.rainbond/` 文件，不读取用户主目录、凭据或环境变量，也不运行 shell、Node、curl 或本机 CLI。
- 配置与上下文只可来自：用户明确输入、当前 UI/会话上下文、或同一会话 Tool 返回的平台事实。缺少这些信息时先询问，不得从客户端文件推断。
- 本地目录打包、客户端上传、`source.local_path` 与本地 helper 在 embedded runtime 中均不支持；需要本地工作区能力时停止并明确交由本机 CLI profile 完成。
- Tool 不可用、认证/网络失败，或写操作结果未知时停止并报告；写操作不重放，先用查询 Tool 核实平台事实。

# Rainbond Platform Query

## Rainbond 传输

这是 **embedded profile**。只使用本次会话由 rainbond-agent 暴露的 `rainbond_*` Rainbond Tool；不运行 shell、Node、curl 或本机 CLI 作为平台调用通道。

- server-side transport、身份委托、审批、审计、超时与轮询保护由 Agent 执行器负责；不得要求用户安装客户端或提供凭据。
- 只要会话 Tool 可用，本工作流在结束前复用该会话能力；认证、网络或业务错误时停止并报告平台事实，不尝试替代传输或重复写操作。
- 写操作超时或结果未知时禁止重放；先使用同一会话的查询 Tool 核实平台事实。


## Scope and routing

This lightweight skill handles only explicit, read-only platform questions. Route deployment or project delivery to `rainbond-app-assistant`; creation to `rainbond-project-init` or `rainbond-fullstack-bootstrap`; repair to `rainbond-fullstack-troubleshooter`; final acceptance to `rainbond-delivery-verifier`; publishing to `rainbond-app-version-assistant`.

Do not expand a narrow question into related resource queries. Never change resources, credentials, access control, or configuration.

## Fixed query contract

1. Execute exactly one local `query` command for the requested resource. For enterprise-scoped Tools, omit `enterprise_id` when it is not already known; the CLI resolves it internally from `rainbond_get_current_user` without exposing the identity response.
2. For “current enterprise”, call `rainbond_query_enterprises` with `{}`. Do not then query teams or regions.
3. If enterprise or cluster-management Tools are not visible, state that the user can only view their current permission scope. Do not guess a Tool name or attempt discovery.
4. Pass only user-known context to the one-shot CLI query. The CLI fills the required enterprise context before invoking the Console-backed target Tool:
   - enterprises: `rainbond_query_enterprises({})`
   - teams: `rainbond_query_teams({})`
   - regions/clusters: `rainbond_query_regions({})`
   - all accessible apps: `rainbond_query_apps({})`
   - apps in one team/region: `rainbond_get_team_apps({team_name, region_name})`
   - components: `rainbond_query_components({app_id})`
5. `enterprise_id` is internal context resolved by the CLI and must not be requested from the user. `team_name` and `region_name` come from an earlier query result or explicit user context. `app_id` must be a positive integer; normalize a decimal string before the Tool call and reject values such as `app-123`.
6. Use the one-shot contract `query <tool> --input -` when using the CLI. Keep stdout JSON separate from stderr; do not use `2>&1`, `grep`, or `head` to process its output.
7. Report only fields needed for the question. Avoid email addresses, internal IDs, connection addresses, and configuration unless explicitly requested.

## Examples

- “帮我查询当前企业的信息” → one `rainbond_query_enterprises({})` query; no team or region query.
- “我有哪些团队？” → one `rainbond_query_teams({})` query; the CLI resolves enterprise context internally.
- “这个应用有哪些组件？” → one `rainbond_query_components({app_id})` query; the CLI resolves enterprise context internally.

## Result

State the requested scope, the observed facts, and any permission boundary. When facts are unavailable, say which required context is missing instead of inferring it.
