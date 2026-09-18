# Deploy 任务使用指南

## 概述

Deploy 任务用于调用 Rainbond API 执行智能部署，自动判断是安装还是升级应用模板。

## 环境变量配置

**重要**：Rainbond API 的基础地址和认证 Token 通过环境变量传递，不在任务配置中指定。这样可以避免敏感信息在 Workflow CR 中明文存储。

Operator 会在创建 Executor Job 时自动注入以下环境变量：

| 环境变量 | 说明 | 示例 |
|---------|------|------|
| `RAINBOND_API_URL` | Rainbond API 基础地址 | `http://api.rainbond.com` |
| `RAINBOND_API_TOKEN` | OpenAPI Token（企业管理员） | `your-openapi-token` |

## 任务配置

在流水线模板中配置 deploy 任务（不包含 API 配置）：

```json
{
  "type": "deploy",
  "name": "部署应用到生产环境",
  "config": {
    "team_id": "team-123",
    "region_name": "default",
    "app_id": 456,
    "template_id": "app-template-uuid",
    "template_version": "v1.0.0",
    "market_name": "",
    "install_from_cloud": false,
    "is_deploy": true
  }
}
```

## 配置参数说明

### 必填参数

| 参数名 | 类型 | 说明 |
|--------|------|------|
| `team_id` | string | 团队 ID |
| `region_name` | string | 集群名称 |
| `app_id` | int | 应用 ID（目标应用） |
| `template_id` | string | 模板 ID（group_key/app_model_key） |
| `template_version` | string | 模板版本号 |

### 可选参数

| 参数名 | 类型 | 默认值 | 说明 |
|--------|------|--------|------|
| `market_name` | string | `""` | 市场名称（从云端安装时必填） |
| `install_from_cloud` | bool | `false` | 是否从云端市场安装 |
| `is_deploy` | bool | `true` | 是否立即构建部署 |

## 完整示例

### 创建流水线模板

```bash
curl -X POST http://localhost:8080/api/v1/workflows/templates \
  -H "Content-Type: application/json" \
  -d '{
    "name": "生产环境部署流水线",
    "description": "自动部署应用到生产环境",
    "stages": [
      {
        "name": "部署阶段",
        "taskLayout": "serial",
        "tasks": [
          {
            "type": "deploy",
            "name": "部署前端应用",
            "config": {
              "team_id": "team-123",
              "region_name": "default",
              "app_id": 100,
              "template_id": "frontend-template",
              "template_version": "v1.0.0",
              "is_deploy": true
            }
          },
          {
            "type": "deploy",
            "name": "部署后端服务",
            "config": {
              "team_id": "team-123",
              "region_name": "default",
              "app_id": 200,
              "template_id": "backend-template",
              "template_version": "v2.0.0",
              "is_deploy": true
            }
          }
        ]
      }
    ],
    "triggers": []
  }'
```

### 并行部署多个应用

```json
{
  "name": "并行部署多个微服务",
  "stages": [
    {
      "name": "微服务部署",
      "taskLayout": "parallel",
      "tasks": [
        {
          "type": "deploy",
          "name": "部署用户服务",
          "config": {
            "api_base_url": "http://api.rainbond.com",
            "token": "your-token",
            "team_id": "team-123",
            "region_name": "default",
            "app_id": 301,
            "template_id": "user-service",
            "template_version": "v1.2.0"
          }
        },
        {
          "type": "deploy",
          "name": "部署订单服务",
          "config": {
            "api_base_url": "http://api.rainbond.com",
            "token": "your-token",
            "team_id": "team-123",
            "region_name": "default",
            "app_id": 302,
            "template_id": "order-service",
            "template_version": "v1.3.0"
          }
        },
        {
          "type": "deploy",
          "name": "部署支付服务",
          "config": {
            "api_base_url": "http://api.rainbond.com",
            "token": "your-token",
            "team_id": "team-123",
            "region_name": "default",
            "app_id": 303,
            "template_id": "payment-service",
            "template_version": "v1.1.0"
          }
        }
      ]
    }
  ]
}
```

### 从云端市场安装

```json
{
  "type": "deploy",
  "name": "从云端安装 WordPress",
  "config": {
    "api_base_url": "http://api.rainbond.com",
    "token": "your-token",
    "team_id": "team-123",
    "region_name": "default",
    "app_id": 400,
    "template_id": "wordpress",
    "template_version": "latest",
    "market_name": "goodrain-cloud",
    "install_from_cloud": true,
    "is_deploy": true
  }
}
```

## API 响应处理

Deploy 任务会根据 Rainbond API 的响应自动判断执行结果：

### 安装成功

```
✓ Template installed successfully
  Template: app-template-uuid@v1.0.0
Message: 模板安装成功
```

### 升级成功

```
✓ Template upgraded successfully
  Template: app-template-uuid@v2.0.0
  Upgrade Record ID: 456
Message: 模板升级成功
```

### 无需升级

```
✓ Template is already up-to-date, no upgrade needed
  Current Version: v2.0.0
  Template Version: v2.0.0
Message: 当前模板版本已是最新，无需升级
```

### 失败

任务失败时，日志会包含详细的错误信息：

```
API error: code=404, msg=app not found, msg_show=应用不存在
```

## 错误处理

### 配置错误

如果必填参数缺失，任务会立即失败：

```
failed to parse deploy config: invalid deploy config: token is required
```

### API 错误

如果 Rainbond API 返回错误，任务会失败并输出详细信息：

```
deployment failed: API error: code=500, msg=install failed, msg_show=模板安装失败: 网络超时
```

## 调试

### 启用调试日志

Executor 启动时设置日志级别为 DEBUG：

```bash
export LOG_LEVEL=debug
./bin/executor
```

调试日志会包含：
- API 请求 URL
- 请求体内容
- API 响应状态码和响应体

### 常见问题

1. **Token 无效**
   - 检查 OpenAPI Token 是否正确
   - 确认 Token 是企业管理员用户的 Token

2. **应用不存在**
   - 确认 `app_id` 是否正确
   - 确认应用是否在指定的团队和集群中

3. **模板不存在**
   - 确认 `template_id` 和 `template_version` 是否正确
   - 如果从云端安装，确认 `market_name` 是否正确

4. **网络超时**
   - 检查 `api_base_url` 是否可访问
   - 确认网络连接正常
   - 考虑增加超时时间（默认 300 秒）

## 最佳实践

1. **使用环境变量**

   将敏感信息（如 Token）通过环境变量传递：

   ```json
   {
     "config": {
       "token": "${RAINBOND_API_TOKEN}",
       "api_base_url": "${RAINBOND_API_URL}"
     }
   }
   ```

2. **合理设置 is_deploy**

   - 测试环境：设置为 `true` 立即部署
   - 生产环境：设置为 `false` 仅安装/升级，稍后手动部署

3. **使用版本号**

   避免使用 `latest`，明确指定版本号以确保可重复部署：

   ```json
   {
     "template_version": "v1.2.3"
   }
   ```

4. **分阶段部署**

   将部署拆分为多个阶段，便于回滚和调试：

   ```json
   {
     "stages": [
       {
         "name": "部署测试环境",
         "tasks": [...]
       },
       {
         "name": "部署预发布环境",
         "tasks": [...]
       },
       {
         "name": "部署生产环境",
         "tasks": [...]
       }
     ]
   }
   ```

## 技术实现

Deploy 任务的实现位于：
- 接口定义：`internal/executor/tasks/task.go`
- 任务实现：`internal/executor/tasks/deploy.go`
- 任务调用：`internal/executor/stage_executor.go`

任务执行流程：
1. 解析任务配置
2. 验证必填参数
3. 构建 API 请求
4. 调用 Rainbond API
5. 解析响应并输出日志
6. 返回执行结果

## 扩展开发

要添加新的任务类型，参考 deploy 任务的实现：

1. 在 `internal/executor/tasks/` 创建新文件
2. 实现 `TaskExecutor` 接口
3. 在 `stage_executor.go` 中注册任务类型

示例：

```go
// internal/executor/tasks/notification.go
type NotificationExecutor struct {
    config TaskConfig
}

func (e *NotificationExecutor) Execute(ctx context.Context, config map[string]interface{}) error {
    // 实现通知逻辑
    return nil
}

// stage_executor.go
case "notification":
    executor = tasks.NewNotificationExecutor(taskConfig)
```
