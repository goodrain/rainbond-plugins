# Platform Plugin Manager runtime gate

Canonical progressive-loading contract: `rainskills.skill-runtime-contract.v1`.

## Rainbond 传输

这是 **embedded profile**。只使用本次会话由 rainbond-agent 暴露的 `rainbond_*` Rainbond Tool；不运行 shell、Node、curl 或本机 CLI 作为平台调用通道。

- server-side transport、身份委托、审批、审计、超时与轮询保护由 Agent 执行器负责；不得要求用户安装客户端或提供凭据。
- 只要会话 Tool 可用，本工作流在结束前复用该会话能力；认证、网络或业务错误时停止并报告平台事实，不尝试替代传输或重复写操作。
- 写操作超时或结果未知时禁止重放；先使用同一会话的查询 Tool 核实平台事实。


