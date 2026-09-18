# 模板版本触发器 API 文档（修订版）

## 概述

该 API 用于在模板发布时，自动触发所有依赖该模板的工作流。

**核心逻辑**：
- 当模板 A 发布时，调用此接口传入模板 A 的 UUID
- 系统会查找所有配置了"依赖模板 A"的其他模板（模板 B、C、D...）
- 自动触发这些依赖模板的工作流执行

## 接口详情

### 通过模板版本触发依赖工作流

**接口路径**: `POST /api/v1/workflows/templates/{uuid}/trigger-by-template-version`

**功能描述**:
- 接收刚发布的模板 UUID
- 查找所有触发器中配置了 `config.templateId = 该UUID` 的模板
- 触发这些依赖模板的工作流执行
- 返回所有触发的工作流列表

**请求参数**:
- **路径参数**:
  - `uuid` (string, 必填): 刚发布的模板 UUID

**请求示例**:
```bash
# 模板 A (uuid=abc-123) 刚发布，触发所有依赖模板 A 的工作流
curl -X POST http://localhost:8080/api/v1/workflows/templates/abc-123/trigger-by-template-version
```

**响应格式**:

1. **成功触发多个工作流**:
```json
{
  "code": 0,
  "message": "success",
  "data": {
    "triggeredCount": 2,
    "message": "Triggered 2 workflow(s) successfully",
    "workflows": [
      {
        "templateUuid": "def-456",
        "templateName": "生产环境部署",
        "executionId": "workflow-def456-1706350800",
        "workflowCrName": "workflow-def456-1706350800",
        "success": true
      },
      {
        "templateUuid": "ghi-789",
        "templateName": "测试环境部署",
        "executionId": "workflow-ghi789-1706350810",
        "workflowCrName": "workflow-ghi789-1706350810",
        "success": true
      }
    ]
  }
}
```

2. **没有依赖模板**:
```json
{
  "code": 0,
  "message": "success",
  "data": {
    "triggeredCount": 0,
    "message": "No templates are configured to trigger on this template version",
    "workflows": []
  }
}
```

3. **部分触发成功**:
```json
{
  "code": 0,
  "message": "success",
  "data": {
    "triggeredCount": 2,
    "message": "Triggered 2 workflow(s) successfully",
    "workflows": [
      {
        "templateUuid": "def-456",
        "templateName": "生产环境部署",
        "executionId": "workflow-def456-1706350800",
        "workflowCrName": "workflow-def456-1706350800",
        "success": true
      },
      {
        "templateUuid": "ghi-789",
        "templateName": "测试环境部署",
        "success": false,
        "error": "failed to create workflow CR: namespace not found"
      }
    ]
  }
}
```

4. **错误响应**（模板不存在）:
```json
{
  "code": 1,
  "message": "template not found: record not found"
}
```

**响应字段说明**:
- `triggeredCount` (int): 成功或尝试触发的工作流数量
- `message` (string): 总体说明信息
- `workflows` (array): 触发的工作流列表
  - `templateUuid` (string): 被触发的模板 UUID
  - `templateName` (string): 被触发的模板名称
  - `executionId` (string): 执行 ID（成功时存在）
  - `workflowCrName` (string): Kubernetes CR 名称（成功时存在）
  - `success` (boolean): 是否触发成功
  - `error` (string): 错误信息（失败时存在）

## 使用场景示例

### 场景：模板依赖链

**模板关系**:
```
模板 A (基础镜像构建)
    ↓ 依赖
模板 B (应用构建) ← config.templateId = "A的UUID"
    ↓ 依赖
模板 C (生产部署) ← config.templateId = "B的UUID"
```

**工作流程**:
```bash
# 1. 模板 A 发布新版本
curl -X PUT http://api:8080/api/v1/workflows/templates/template-a-uuid \
  -d '{...更新内容...}'

# 2. 触发依赖模板 A 的工作流（会触发模板 B）
curl -X POST http://api:8080/api/v1/workflows/templates/template-a-uuid/trigger-by-template-version

# 3. 当模板 B 执行完成并发布后，触发依赖模板 B 的工作流（会触发模板 C）
curl -X POST http://api:8080/api/v1/workflows/templates/template-b-uuid/trigger-by-template-version
```

## 触发器配置详解

### 依赖模板的配置

如果模板 B 依赖模板 A，需要在模板 B 中配置触发器：

```json
{
  "name": "模板 B - 应用构建",
  "description": "依赖模板 A 的基础镜像",
  "stages": [...],
  "triggers": [
    {
      "type": "template_version",
      "name": "基础镜像更新触发",
      "enabled": true,
      "config": {
        "templateId": "template-a-uuid",  // 模板 A 的 UUID
        "autoTrigger": true
      }
    }
  ]
}
```

**关键点**:
- `type`: 必须为 `"template_version"`
- `enabled`: 必须为 `true`（只有启用的触发器才会生效）
- `config.templateId`: 填写被依赖模板的 UUID

### 多依赖配置

一个模板可以依赖多个模板：

```json
{
  "triggers": [
    {
      "type": "template_version",
      "name": "基础镜像更新触发",
      "enabled": true,
      "config": {
        "templateId": "base-image-uuid"
      }
    },
    {
      "type": "template_version",
      "name": "配置模板更新触发",
      "enabled": true,
      "config": {
        "templateId": "config-template-uuid"
      }
    }
  ]
}
```

当 `base-image-uuid` 或 `config-template-uuid` 任一模板发布时，都会触发当前模板。

## 工作流程图

```
模板 A 发布
    ↓
调用 POST /api/v1/workflows/templates/{A的UUID}/trigger-by-template-version
    ↓
查询所有模板
    ↓
遍历每个模板的 triggers 数组
    ↓
找到 type="template_version" && enabled=true && config.templateId="A的UUID"
    ↓
找到模板 B 和模板 C
    ↓
触发模板 B 的工作流 ───→ 创建执行记录 1
    ↓
触发模板 C 的工作流 ───→ 创建执行记录 2
    ↓
返回触发结果列表
```

## 集成示例

### Go 语言集成

```go
package main

import (
    "bytes"
    "encoding/json"
    "fmt"
    "net/http"
)

type TriggerResponse struct {
    Code    int    `json:"code"`
    Message string `json:"message"`
    Data    struct {
        TriggeredCount int `json:"triggeredCount"`
        Message        string `json:"message"`
        Workflows      []struct {
            TemplateUUID   string `json:"templateUuid"`
            TemplateName   string `json:"templateName"`
            ExecutionID    string `json:"executionId"`
            WorkflowCRName string `json:"workflowCrName"`
            Success        bool   `json:"success"`
            Error          string `json:"error,omitempty"`
        } `json:"workflows"`
    } `json:"data"`
}

func triggerDependentWorkflows(templateUUID string) error {
    url := fmt.Sprintf("http://localhost:8080/api/v1/workflows/templates/%s/trigger-by-template-version",
        templateUUID)

    resp, err := http.Post(url, "application/json", nil)
    if err != nil {
        return fmt.Errorf("failed to trigger: %w", err)
    }
    defer resp.Body.Close()

    var result TriggerResponse
    if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
        return fmt.Errorf("failed to decode response: %w", err)
    }

    if result.Code != 0 {
        return fmt.Errorf("API error: %s", result.Message)
    }

    // 记录触发结果
    fmt.Printf("Triggered %d workflow(s)\n", result.Data.TriggeredCount)
    for _, wf := range result.Data.Workflows {
        if wf.Success {
            fmt.Printf("  ✓ %s: %s\n", wf.TemplateName, wf.ExecutionID)
        } else {
            fmt.Printf("  ✗ %s: %s\n", wf.TemplateName, wf.Error)
        }
    }

    return nil
}

// 在模板发布成功后调用
func onTemplatePublished(templateUUID string) {
    // ... 模板发布逻辑 ...

    // 触发依赖工作流（异步，不阻塞主流程）
    go func() {
        if err := triggerDependentWorkflows(templateUUID); err != nil {
            log.Printf("Failed to trigger dependent workflows: %v", err)
        }
    }()
}
```

### Shell 脚本集成

```bash
#!/bin/bash

# 模板发布脚本
TEMPLATE_UUID=$1
API_URL="http://localhost:8080"

# 1. 发布模板
echo "Publishing template $TEMPLATE_UUID..."
# ... 发布逻辑 ...

# 2. 触发依赖工作流
echo "Triggering dependent workflows..."
RESPONSE=$(curl -s -X POST "$API_URL/api/v1/workflows/templates/$TEMPLATE_UUID/trigger-by-template-version")

TRIGGERED_COUNT=$(echo "$RESPONSE" | jq -r '.data.triggeredCount')

if [ "$TRIGGERED_COUNT" -gt 0 ]; then
    echo "✓ Triggered $TRIGGERED_COUNT workflow(s)"
    echo "$RESPONSE" | jq -r '.data.workflows[] | "  - \(.templateName): \(.executionId // .error)"'
else
    echo "○ No dependent workflows to trigger"
fi
```

## 注意事项

1. **触发失败不影响其他模板**: 即使某个依赖模板触发失败，其他模板仍会继续触发
2. **返回详细状态**: 响应中包含每个模板的触发状态，便于排查问题
3. **性能考虑**: 会查询所有模板并遍历，如果模板数量很大可能影响性能
4. **幂等性**: 每次调用都会创建新的执行，不会检查是否已有运行中的实例
5. **权限控制**: 当前未实现权限验证，建议在网关层添加认证

## 常见问题

### Q1: 为什么没有触发任何工作流？

**可能原因**:
1. 没有模板配置依赖当前模板（`config.templateId` 不匹配）
2. 触发器被禁用（`enabled: false`）
3. 触发器类型不是 `template_version`
4. `config.templateId` 配置错误

**排查方法**:
```bash
# 查询所有模板，检查触发器配置
curl http://localhost:8080/api/v1/workflows/templates | jq '.data[] | select(.triggers != null)'
```

### Q2: 如何查看触发的执行状态？

```bash
# 从响应中获取 executionId，然后查询执行详情
EXECUTION_ID="workflow-xxx-123456"
curl http://localhost:8080/api/v1/workflows/executions/$EXECUTION_ID
```

### Q3: 可以触发自己吗？

可以。如果模板 A 的触发器配置了 `config.templateId = "A的UUID"`，则模板 A 发布时会触发自己。但通常不建议这样做。

### Q4: 触发器的 templateId 填什么？

填写**被依赖模板**的 UUID。例如：
- 模板 B 依赖模板 A
- 在模板 B 的触发器中填写：`"templateId": "模板A的UUID"`
- 当模板 A 发布时，会触发模板 B

## 后续优化建议

1. **添加批量查询优化**: 使用数据库 JSON 查询功能，减少遍历
2. **添加触发历史**: 记录每次触发的时间和结果
3. **支持条件触发**: 只在满足特定条件时才触发
4. **支持触发优先级**: 按优先级顺序触发依赖模板
5. **添加触发限流**: 防止短时间内重复触发
6. **支持异步通知**: 触发结果通过 Webhook 通知
