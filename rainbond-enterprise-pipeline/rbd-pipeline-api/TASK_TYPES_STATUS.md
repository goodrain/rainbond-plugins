# 流水线任务类型实现状态

## 概述

本文档记录 rbd-pipeline 系统中各种任务类型的实现状态和计划。

## 系统架构

```
┌─────────────────────────────────────────────────────────────┐
│  rbd-pipeline-api                                            │
│  • 管理流水线模板                                            │
│  • 触发执行                                                  │
│  • 查询执行状态和日志                                        │
└────────────────┬────────────────────────────────────────────┘
                 │ 创建 Workflow CR
                 ▼
┌─────────────────────────────────────────────────────────────┐
│  rbd-pipeline-operator                                       │
│  • 监听 Workflow CR                                          │
│  • 创建 Executor Job                                         │
└────────────────┬────────────────────────────────────────────┘
                 │ 创建 Job
                 ▼
┌─────────────────────────────────────────────────────────────┐
│  rbd-pipeline-executor (Job Pod)                             │
│  • 顺序执行各阶段                                            │
│  • 根据 taskLayout 串行/并行执行任务                         │
│  • 调用具体的任务执行器                                      │
│  • 更新 Workflow CR 状态                                     │
└─────────────────────────────────────────────────────────────┘
```

## 任务类型实现状态

### 核心任务类型（5种）

| 序号 | 任务类型 | 说明 | 状态 | 优先级 | 实现位置 |
|------|---------|------|------|--------|----------|
| 1 | **deploy** | 部署应用（调用 Rainbond API） | ✅ **已完成** | P0 | `executor/internal/executor/tasks/deploy.go` |
| 2 | **canary** | 灰度发布/金丝雀部署 | ⚠️ **待实现** | P1 | - |
| 3 | **notification** | 发送通知（邮件、Slack、钉钉等） | ⚠️ **待实现** | P1 | - |
| 4 | **approval** | 人工审批（等待审批通过） | ⚠️ **待实现** | P1 | - |
| 5 | **rollback** | 回滚到上一个版本 | ⚠️ **待实现** | P2 | - |

### 扩展任务类型

| 任务类型 | 说明 | 状态 | 优先级 | 实现位置 |
|---------|------|------|--------|----------|
| **script** | 执行自定义脚本 | ⚠️ **待实现** | P2 | - |
| **http** | 发起 HTTP 请求 | ⚠️ **待实现** | P2 | - |
| **wait** | 等待指定时长 | ⚠️ **待实现** | P3 | - |
| **test** | 运行自动化测试 | ⚠️ **待实现** | P2 | - |
| **database** | 数据库操作（迁移、备份等） | ⚠️ **待实现** | P3 | - |

## 已完成：Deploy 任务

### 功能特性

- ✅ 调用 Rainbond 智能部署 API
- ✅ 自动判断安装或升级
- ✅ 支持从云端市场安装
- ✅ 支持立即构建部署选项
- ✅ 完整的错误处理和日志记录
- ✅ 详细的响应解析（install/upgrade/skip）

### 配置示例

**注意**：API 基础地址和 Token 通过环境变量传递，不在配置中指定。

```json
{
  "type": "deploy",
  "name": "部署应用",
  "config": {
    "team_id": "team-123",
    "region_name": "default",
    "app_id": 456,
    "template_id": "app-template-uuid",
    "template_version": "v1.0.0",
    "is_deploy": true
  }
}
```

**环境变量**（由 Operator 注入到 Executor Job）：
- `RAINBOND_API_URL`: Rainbond API 基础地址
- `RAINBOND_API_TOKEN`: OpenAPI Token

### 文档

- 使用指南：`rbd-pipeline-executor/DEPLOY_TASK_USAGE.md`
- API 文档：已包含在 Rainbond API 文档中

## 待实现任务类型

### 1. Canary 任务（灰度发布）

**功能说明**：
- 执行金丝雀部署
- 控制流量分配比例
- 监控指标并自动决策

**配置示例**：

```json
{
  "type": "canary",
  "name": "灰度发布 10%",
  "config": {
    "api_base_url": "http://api.rainbond.com",
    "token": "your-token",
    "team_id": "team-123",
    "region_name": "default",
    "app_id": 456,
    "canary_percent": 10,
    "duration": 300,
    "metrics": {
      "error_rate_threshold": 0.05,
      "response_time_threshold": 1000
    }
  }
}
```

**实现要点**：
1. 调用 Rainbond 灰度部署 API
2. 监控指标数据
3. 根据阈值自动决策继续或回滚

### 2. Notification 任务（通知）

**功能说明**：
- 发送邮件通知
- 发送 Slack/钉钉/企业微信消息
- 支持多种通知渠道

**配置示例**：

```json
{
  "type": "notification",
  "name": "发送部署通知",
  "config": {
    "channel": "slack",
    "webhook_url": "https://hooks.slack.com/services/xxx",
    "message": "生产环境部署成功！版本：v1.2.3",
    "mention_users": ["@channel"]
  }
}
```

**实现要点**：
1. 支持多种通知渠道（邮件、Slack、钉钉、企业微信、飞书）
2. 模板化消息内容
3. 支持变量替换（如执行时间、版本号等）

### 3. Approval 任务（审批）

**功能说明**：
- 暂停流水线等待人工审批
- 支持多审批人
- 支持审批超时自动拒绝

**配置示例**：

```json
{
  "type": "approval",
  "name": "生产环境部署审批",
  "config": {
    "approvers": ["user1@example.com", "user2@example.com"],
    "require_all": false,
    "timeout": 3600,
    "message": "请审批生产环境部署申请"
  }
}
```

**实现要点**：
1. 创建审批记录到数据库
2. 发送审批通知
3. 轮询检查审批状态
4. 处理超时逻辑

### 4. Rollback 任务（回滚）

**功能说明**：
- 回滚到上一个稳定版本
- 支持指定版本回滚
- 自动保存回滚前状态

**配置示例**：

```json
{
  "type": "rollback",
  "name": "回滚到上一版本",
  "config": {
    "api_base_url": "http://api.rainbond.com",
    "token": "your-token",
    "team_id": "team-123",
    "region_name": "default",
    "app_id": 456,
    "target_version": "previous"
  }
}
```

**实现要点**：
1. 查询当前版本和历史版本
2. 调用 Rainbond 回滚 API
3. 验证回滚结果

### 5. Script 任务（脚本执行）

**功能说明**：
- 执行自定义 Shell 脚本
- 支持多种语言（bash、python、node等）
- 捕获输出和退出码

**配置示例**：

```json
{
  "type": "script",
  "name": "清理缓存",
  "config": {
    "language": "bash",
    "script": "#!/bin/bash\nredis-cli FLUSHALL\necho 'Cache cleared'",
    "timeout": 60
  }
}
```

### 6. HTTP 任务（HTTP 请求）

**功能说明**：
- 发起 HTTP/HTTPS 请求
- 支持各种 HTTP 方法
- 验证响应状态和内容

**配置示例**：

```json
{
  "type": "http",
  "name": "健康检查",
  "config": {
    "method": "GET",
    "url": "https://api.example.com/health",
    "headers": {
      "Authorization": "Bearer token"
    },
    "expected_status": 200,
    "timeout": 30
  }
}
```

### 7. Wait 任务（等待）

**功能说明**：
- 等待指定时长
- 用于等待服务启动、数据同步等

**配置示例**：

```json
{
  "type": "wait",
  "name": "等待服务启动",
  "config": {
    "duration": 60,
    "reason": "等待数据库同步完成"
  }
}
```

## 任务执行器架构

### 接口定义

```go
// internal/executor/tasks/task.go
type TaskExecutor interface {
    Execute(ctx context.Context, config map[string]interface{}) error
}
```

### 实现步骤

1. **创建任务文件**

   在 `rbd-pipeline-executor/internal/executor/tasks/` 创建新文件，如 `notification.go`

2. **实现 TaskExecutor 接口**

   ```go
   type NotificationExecutor struct {
       config TaskConfig
       // 其他字段
   }

   func (e *NotificationExecutor) Execute(ctx context.Context, config map[string]interface{}) error {
       // 实现逻辑
       return nil
   }
   ```

3. **注册任务类型**

   在 `stage_executor.go` 的 `executeTask` 函数中添加：

   ```go
   case "notification":
       executor = tasks.NewNotificationExecutor(taskConfig)
   ```

4. **编写测试**

   创建对应的测试文件 `notification_test.go`

5. **更新文档**

   在使用文档中添加新任务类型的说明

## 开发优先级

### Phase 1（P0 - 核心功能）

- ✅ Deploy 任务

### Phase 2（P1 - 重要功能）

- ⚠️ Notification 任务
- ⚠️ Canary 任务
- ⚠️ Approval 任务

### Phase 3（P2 - 扩展功能）

- ⚠️ Rollback 任务
- ⚠️ Script 任务
- ⚠️ HTTP 任务
- ⚠️ Test 任务

### Phase 4（P3 - 增强功能）

- ⚠️ Wait 任务
- ⚠️ Database 任务
- ⚠️ 其他自定义任务

## 测试策略

### 单元测试

每个任务执行器都应包含单元测试：
- 配置解析测试
- 参数验证测试
- 错误处理测试
- Mock API 测试

### 集成测试

在完整环境中测试：
- 端到端流水线测试
- 多任务串行/并行执行
- 失败重试和回滚测试

### 负载测试

验证系统性能：
- 大量并发执行
- 长时间运行稳定性
- 资源使用监控

## 参考资料

### 已实现

- Deploy 任务实现：`rbd-pipeline-executor/internal/executor/tasks/deploy.go`
- Deploy 任务文档：`rbd-pipeline-executor/DEPLOY_TASK_USAGE.md`
- API 文档：`rbd-pipeline-api/API_DOCUMENTATION.md`

### 相关文档

- Rainbond API 文档：https://www.rainbond.com/docs/
- Kubernetes Job 文档：https://kubernetes.io/docs/concepts/workloads/controllers/job/
- Workflow CRD 定义：`rbd-pipeline-operator/config/crd/`

## 更新记录

| 日期 | 内容 | 负责人 |
|------|------|--------|
| 2026-01-28 | 完成 Deploy 任务实现 | Claude |
| 2026-01-28 | 创建任务类型状态文档 | Claude |

---

**维护者**: rbd-pipeline 开发团队
**最后更新**: 2026-01-28
