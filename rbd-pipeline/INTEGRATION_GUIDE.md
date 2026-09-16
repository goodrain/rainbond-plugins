# 给另一个 Claude 的集成指南

## 需求：在模板发布时触发依赖工作流

我需要在主项目的模板发布功能中集成一个 API 调用，用于自动触发所有依赖该模板的工作流。

---

## 接口信息

### 基本信息

**接口路径**: `POST /api/v1/workflows/templates/{uuid}/trigger-by-template-version`

**请求方法**: POST

**参数**:
- **路径参数**:
  - `uuid` (string, 必填): 刚发布的模板 UUID

**请求 Body**: 无（直接 POST 即可）

**请求头**:
- `Content-Type: application/json`

---

## 核心逻辑说明

当模板 A 发布时：
1. 调用此接口，传入模板 A 的 UUID
2. 系统会自动查找所有"依赖模板 A"的其他模板（比如模板 B、C、D）
3. 触发这些依赖模板的工作流执行
4. 返回所有触发结果的列表

**依赖关系判断**：
- 模板 B 的触发器中配置了 `config.templateId = "模板A的UUID"`
- 且触发器类型为 `template_version`
- 且触发器启用状态为 `enabled: true`

---

## 响应格式

### 成功触发（触发了 2 个依赖工作流）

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

### 未触发（没有依赖模板）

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

### 部分成功（有的成功，有的失败）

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

### 错误响应（模板不存在）

```json
{
  "code": 1,
  "message": "template not found: record not found"
}
```

---

## 响应字段说明

| 字段路径 | 类型 | 说明 |
|---------|------|------|
| `data.triggeredCount` | int | 成功或尝试触发的工作流数量 |
| `data.message` | string | 总体说明信息 |
| `data.workflows` | array | 触发的工作流列表 |
| `data.workflows[].templateUuid` | string | 被触发的模板 UUID |
| `data.workflows[].templateName` | string | 被触发的模板名称 |
| `data.workflows[].executionId` | string | 执行 ID（成功时存在） |
| `data.workflows[].workflowCrName` | string | Kubernetes CR 名称（成功时存在） |
| `data.workflows[].success` | boolean | 是否触发成功 |
| `data.workflows[].error` | string | 错误信息（失败时存在） |

---

## 实现要求

请在**模板发布成功后**添加此接口调用，具体要求：

### 1. 调用时机
- 在模板发布成功、数据保存完成后调用
- 不应阻塞主流程，建议异步调用

### 2. 错误处理
- 接口调用失败**不应影响**模板发布的成功状态
- 记录日志即可，不需要向用户报错
- 如果 `code != 0`，记录错误日志
- 如果网络请求失败，记录错误日志并忽略

### 3. 日志记录
- `triggeredCount > 0`: 记录信息日志，说明触发了多少个工作流
- `triggeredCount = 0`: 可以记录 Debug 日志，说明没有依赖模板
- 触发失败: 记录警告日志，包含错误信息

### 4. 建议实现方式
- 异步调用（使用 goroutine 或异步任务队列）
- 添加超时控制（建议 10-30 秒）
- 可以重试 1-2 次（如果失败）

---

## 示例代码（Go）

```go
package template

import (
    "bytes"
    "context"
    "encoding/json"
    "fmt"
    "log"
    "net/http"
    "time"
)

// TriggerDependentWorkflowsResponse 触发响应
type TriggerDependentWorkflowsResponse struct {
    Code    int    `json:"code"`
    Message string `json:"message"`
    Data    struct {
        TriggeredCount int `json:"triggeredCount"`
        Message        string `json:"message"`
        Workflows      []struct {
            TemplateUUID   string `json:"templateUuid"`
            TemplateName   string `json:"templateName"`
            ExecutionID    string `json:"executionId,omitempty"`
            WorkflowCRName string `json:"workflowCrName,omitempty"`
            Success        bool   `json:"success"`
            Error          string `json:"error,omitempty"`
        } `json:"workflows"`
    } `json:"data"`
}

// triggerDependentWorkflows 触发依赖工作流（异步调用，不影响主流程）
func triggerDependentWorkflows(templateUUID string, pipelineAPIBaseURL string) {
    ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
    defer cancel()

    url := fmt.Sprintf("%s/api/v1/workflows/templates/%s/trigger-by-template-version",
        pipelineAPIBaseURL, templateUUID)

    req, err := http.NewRequestWithContext(ctx, "POST", url, nil)
    if err != nil {
        log.Printf("[WARN] Failed to create trigger request for template %s: %v", templateUUID, err)
        return
    }

    req.Header.Set("Content-Type", "application/json")

    client := &http.Client{Timeout: 30 * time.Second}
    resp, err := client.Do(req)
    if err != nil {
        log.Printf("[WARN] Failed to trigger dependent workflows for template %s: %v", templateUUID, err)
        return
    }
    defer resp.Body.Close()

    var result TriggerDependentWorkflowsResponse
    if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
        log.Printf("[WARN] Failed to decode trigger response for template %s: %v", templateUUID, err)
        return
    }

    if result.Code != 0 {
        log.Printf("[WARN] Trigger API returned error for template %s: %s", templateUUID, result.Message)
        return
    }

    // 记录触发结果
    if result.Data.TriggeredCount > 0 {
        log.Printf("[INFO] Triggered %d dependent workflow(s) for template %s",
            result.Data.TriggeredCount, templateUUID)

        for _, wf := range result.Data.Workflows {
            if wf.Success {
                log.Printf("[INFO]   ✓ %s (UUID: %s) -> Execution: %s",
                    wf.TemplateName, wf.TemplateUUID, wf.ExecutionID)
            } else {
                log.Printf("[WARN]   ✗ %s (UUID: %s) -> Error: %s",
                    wf.TemplateName, wf.TemplateUUID, wf.Error)
            }
        }
    } else {
        log.Printf("[DEBUG] No dependent workflows to trigger for template %s", templateUUID)
    }
}

// OnTemplatePublished 模板发布成功后的回调
func (s *TemplateService) OnTemplatePublished(templateUUID string) {
    // 异步触发依赖工作流，不阻塞主流程
    go triggerDependentWorkflows(templateUUID, s.pipelineAPIBaseURL)
}

// 在模板发布的地方调用
func (s *TemplateService) PublishTemplate(ctx context.Context, templateUUID string) error {
    // ... 模板发布逻辑 ...

    // 发布成功后触发依赖工作流
    s.OnTemplatePublished(templateUUID)

    return nil
}
```

---

## 调用位置

请在以下位置添加调用：

1. **模板创建成功后**（如果创建即发布）
2. **模板更新成功后**（如果更新即发布）
3. **模板版本发布接口**（如果有独立的发布接口）

**关键点**：
- 只在**确认模板已成功保存到数据库**后调用
- 传入的 `uuid` 必须是刚发布的模板的 UUID

---

## 配置项

建议在配置文件中添加以下配置：

```yaml
pipeline:
  api_base_url: "http://rbd-pipeline-api:8080"  # Pipeline API 地址
  trigger_enabled: true  # 是否启用自动触发
  trigger_timeout: 30s   # 触发超时时间
```

---

## 测试方法

### 前置准备

1. 创建模板 A（基础模板）
2. 创建模板 B，配置触发器：
   ```json
   {
     "triggers": [
       {
         "type": "template_version",
         "name": "依赖模板A",
         "enabled": true,
         "config": {
           "templateId": "模板A的UUID"
         }
       }
     ]
   }
   ```

### 测试步骤

1. 发布模板 A（调用你的发布接口）
2. 检查日志，应该看到类似：
   ```
   [INFO] Triggered 1 dependent workflow(s) for template abc-123
   [INFO]   ✓ 模板B (UUID: def-456) -> Execution: workflow-def456-1706350800
   ```
3. 查询模板 B 的执行历史，应该看到新创建的执行

### 验证命令

```bash
# 直接测试触发接口
curl -X POST http://localhost:8080/api/v1/workflows/templates/{模板A的UUID}/trigger-by-template-version
```

---

## 常见问题

### Q1: 接口调用失败怎么办？
**A**: 记录错误日志即可，不要影响模板发布流程。可以提供重试机制，但不强制。

### Q2: 触发的工作流执行失败了怎么办？
**A**: 这是正常情况（比如 K8s 集群问题），响应中会包含失败信息。记录日志即可，不需要特殊处理。

### Q3: 如果同一个模板短时间内发布多次？
**A**: 每次发布都会触发，这是预期行为。如需避免，可以在调用前添加去重逻辑。

### Q4: Pipeline API 地址从哪里获取？
**A**: 从配置文件读取，建议使用服务名（如 `http://rbd-pipeline-api:8080`）。

---

## 总结

请实现以下功能：

1. ✅ 在模板发布成功后，异步调用触发接口
2. ✅ 传入刚发布的模板 UUID
3. ✅ 记录触发结果日志（成功/失败）
4. ✅ 错误不影响主流程
5. ✅ 添加超时控制
6. ✅ 建议添加重试机制（可选）

**核心原则**: 触发功能是附加功能，失败不应影响模板发布的成功。
