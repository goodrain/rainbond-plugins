# 模板版本触发器功能实现总结

## 功能概述

实现了通过模板发布触发工作流的功能。当模板发布新版本时，可以通过 API 接口检查该模板是否配置了触发器，如果有则自动触发工作流执行。

## 实现内容

### 1. 服务层改造

**文件**: `rbd-pipeline-api/internal/service/trigger.go`

#### 修改内容：

1. **添加依赖注入**：
   - 在 `TriggerService` 中添加 `executionService` 字段
   - 更新 `NewTriggerService` 构造函数，接收 `WorkflowExecutionService` 参数

2. **新增响应结构体**：
   ```go
   type TriggerByTemplateVersionResponse struct {
       Triggered      bool   `json:"triggered"`      // 是否触发了执行
       Message        string `json:"message"`        // 说明信息
       ExecutionID    string `json:"executionId,omitempty"`
       WorkflowCRName string `json:"workflowCrName,omitempty"`
   }
   ```

3. **新增业务方法**：
   ```go
   func (s *TriggerService) TriggerByTemplateVersion(
       ctx context.Context,
       templateUUID string
   ) (*TriggerByTemplateVersionResponse, error)
   ```

   **核心逻辑**：
   - 根据 UUID 查询模板
   - 遍历模板的 `triggers` 数组
   - 检查是否存在 `type="template_version"` 且 `enabled=true` 的触发器
   - 如果存在，调用 `executionService.ExecuteWorkflow()` 触发执行
   - 返回触发结果

### 2. Handler 层改造

**文件**: `rbd-pipeline-api/internal/api/handler/handler.go`

#### 修改内容：

1. **添加服务字段**：
   - 在 `Handler` 结构体中添加 `TriggerService` 字段

2. **创建服务实例**：
   - 在 `NewHandler` 中创建 `TriggerRepository`
   - 实例化 `TriggerService`（注意依赖顺序：必须在 `executionService` 之后创建）

**文件**: `rbd-pipeline-api/internal/api/handler/health.go`

#### 添加 HTTP 处理函数：

```go
func TriggerByTemplateVersion(c echo.Context) error {
    uuid := c.Param("uuid")

    result, err := GlobalHandler.TriggerService.TriggerByTemplateVersion(
        c.Request().Context(),
        uuid
    )
    if err != nil {
        return utils.ErrorResponse(c, http.StatusInternalServerError, err.Error())
    }

    return utils.SuccessResponse(c, result)
}
```

### 3. 路由配置

**文件**: `rbd-pipeline-api/internal/api/router.go`

#### 添加新路由：

```go
templates.POST("/:uuid/trigger-by-template-version", handler.TriggerByTemplateVersion)
```

路径：`POST /api/v1/workflows/templates/{uuid}/trigger-by-template-version`

### 4. 文档和示例

创建了以下文件：

1. **API 文档**: `rbd-pipeline-api/TRIGGER_API.md`
   - 详细的接口说明
   - 请求/响应示例
   - 使用场景说明
   - 触发器配置方法

2. **测试脚本**: `rbd-pipeline-api/examples/trigger-by-template-version.sh`
   - 完整的功能测试流程
   - 7 个测试场景覆盖所有情况
   - 包含清理命令

## 技术细节

### 触发器检查逻辑

```go
hasEnabledTrigger := false
for _, trigger := range template.Triggers {
    if trigger.Type == "template_version" && trigger.Enabled {
        hasEnabledTrigger = true
        break
    }
}
```

### 触发器配置示例

```json
{
  "triggers": [
    {
      "type": "template_version",
      "name": "模板版本变化触发",
      "enabled": true,
      "config": {
        "templateId": "tpl-001",
        "autoTrigger": true
      }
    }
  ]
}
```

## API 使用示例

### 基本调用

```bash
curl -X POST http://localhost:8080/api/v1/workflows/templates/{uuid}/trigger-by-template-version
```

### 成功触发响应

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "triggered": true,
    "message": "Workflow triggered successfully by template version",
    "executionId": "workflow-550e8400-1706350800",
    "workflowCrName": "workflow-550e8400-1706350800"
  }
}
```

### 未触发响应

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "triggered": false,
    "message": "No enabled template_version trigger found for this template"
  }
}
```

## 测试方法

### 前置条件

1. 启动 API 服务
2. 确保数据库连接正常
3. 确保 Kubernetes 集群可访问

### 运行测试

```bash
cd rbd-pipeline-api/examples
./trigger-by-template-version.sh
```

测试脚本会：
1. ✓ 创建带启用触发器的模板并测试触发
2. ✓ 创建无触发器的模板并验证不触发
3. ✓ 创建带禁用触发器的模板并验证不触发
4. ✓ 测试不存在的模板返回错误

## 工作流程图

```
HTTP POST 请求
    ↓
TriggerByTemplateVersion Handler
    ↓
TriggerService.TriggerByTemplateVersion()
    ↓
查询模板（templateRepo.GetByUUID）
    ↓
检查 triggers 数组
    ├─ 有启用的 template_version 触发器？
    │   ├─ 是 → ExecutionService.ExecuteWorkflow()
    │   │        ↓
    │   │     创建 Kubernetes Workflow CR
    │   │        ↓
    │   │     返回执行信息 (triggered=true)
    │   │
    │   └─ 否 → 返回未触发 (triggered=false)
    ↓
返回 JSON 响应
```

## 代码变更文件清单

### 修改的文件
1. `rbd-pipeline-api/internal/service/trigger.go`
   - 添加 `executionService` 依赖
   - 新增 `TriggerByTemplateVersion` 方法
   - 新增响应结构体

2. `rbd-pipeline-api/internal/api/handler/handler.go`
   - 添加 `TriggerService` 字段
   - 更新 `NewHandler` 函数

3. `rbd-pipeline-api/internal/api/handler/health.go`
   - 添加 `TriggerByTemplateVersion` 处理函数

4. `rbd-pipeline-api/internal/api/router.go`
   - 注册新路由

### 新增的文件
1. `rbd-pipeline-api/TRIGGER_API.md` - API 文档
2. `rbd-pipeline-api/examples/trigger-by-template-version.sh` - 测试脚本
3. `TEMPLATE_VERSION_TRIGGER_FEATURE.md` - 功能总结（本文档）

## 编译验证

```bash
cd rbd-pipeline-api
go vet ./...      # ✓ 无错误
go build -o bin/rbd-pipeline-api cmd/api/main.go  # ✓ 编译成功
```

## 后续优化建议

1. **添加触发历史记录**
   - 在数据库中记录每次触发的时间、结果
   - 提供触发历史查询接口

2. **支持触发条件**
   - 在 trigger.config 中添加条件表达式
   - 只在满足条件时才触发

3. **批量触发支持**
   - 支持一次触发多个相关模板
   - 提供批量触发接口

4. **权限控制**
   - 添加 API 认证中间件
   - 基于角色的权限控制

5. **触发限流**
   - 防止短时间内重复触发
   - 添加触发频率限制

6. **事件通知**
   - 触发成功/失败时发送通知
   - 支持 Webhook、邮件等通知方式

## 使用说明

### 1. 配置触发器

在创建或更新模板时，添加 trigger 配置：

```bash
curl -X POST http://localhost:8080/api/v1/workflows/templates \
  -H "Content-Type: application/json" \
  -d '{
    "name": "我的模板",
    "triggers": [
      {
        "type": "template_version",
        "name": "版本触发",
        "enabled": true,
        "config": {
          "templateId": "tpl-001",
          "autoTrigger": true
        }
      }
    ],
    "stages": [...]
  }'
```

### 2. 触发执行

```bash
# 获取模板 UUID
TEMPLATE_UUID="550e8400-e29b-41d4-a716-446655440000"

# 调用触发接口
curl -X POST http://localhost:8080/api/v1/workflows/templates/$TEMPLATE_UUID/trigger-by-template-version
```

### 3. 检查执行结果

```bash
# 如果触发成功，会返回 executionId
# 使用 executionId 查询执行详情
curl http://localhost:8080/api/v1/workflows/executions/{executionId}
```

## 总结

该功能实现了完整的模板版本触发机制，具有以下特点：

✓ **简单易用**：一个 API 调用即可完成触发检查和执行
✓ **灵活配置**：通过 enabled 字段控制是否启用
✓ **明确反馈**：清晰的响应信息，区分触发和未触发
✓ **安全可靠**：错误处理完善，异常情况有明确提示
✓ **文档完整**：提供详细文档和测试示例

该功能可以无缝集成到现有的模板发布流程中，实现自动化的工作流触发。
