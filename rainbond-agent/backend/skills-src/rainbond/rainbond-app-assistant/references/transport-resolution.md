# Rainbond embedded transport policy

本文件只适用于 `profile=embedded` 产物。它不改变业务顺序、权限或停止条件。

## 固定规则

- 只调用当前会话提供的 `rainbond_*` Tool；不运行 shell、Node、curl 或本机 CLI。
- 服务端负责授权、审批、审计、幂等保护、超时与轮询限制；用户不提供或粘贴凭据。
- 会话 Tool 不可用、认证失败、网络错误或超时时停止并报告服务端连接状态；不切换到另一条传输。
- 写操作结果未知时不重放，先查询平台事实；审批或服务端拒绝必须如实报告。
- 不把完整 Tool 输出、内部 ID、连接配置或 Secret 原样复述给用户。
