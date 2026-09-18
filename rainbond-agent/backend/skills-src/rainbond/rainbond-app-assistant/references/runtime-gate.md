# App Assistant runtime gate

Canonical progressive-loading contract: `rainskills.skill-runtime-contract.v1`.

  ## Rainbond Transport Preflight（最高优先级）

  这是 **embedded profile**。在读取下层 Skill、扫描项目或执行 Rainbond 业务操作前，确认本会话已暴露所需的 `rainbond_*` Rainbond Tool。

  1. 不运行 shell、Node、curl 或本机 CLI，也不读取客户端凭据文件。
  2. 会话 Tool 可用时，选择 `embedded` 并在工作流结束前保持不变；服务端负责身份委托、审批、审计与传输。
  3. Tool 不可用、认证或网络异常时立即停止，报告需由 Agent 管理员恢复服务端 Rainbond 连接；不得要求用户粘贴 Token/JWT 或尝试替代调用通道。
  4. 写操作超时或结果未知时禁止重放，先用同一会话的查询 Tool 核实平台事实。

  ## Agent Runtime Boundary（高优先级）

  本 Skill 运行在 rainbond-agent 的 **embedded profile** 中。平台能力由服务端会话 Tool 提供；不得指导用户安装本机 Skill、配置客户端、粘贴 JWT，或执行 shell/Node/curl 命令来绕过服务端控制。

  若会话中缺少所需 Rainbond Tool，停止并说明需要由 Agent 管理员恢复服务端 Rainbond 连接；本轮不进行客户端安装或凭据恢复流程。

