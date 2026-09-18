# 模板发布触发器集成需求（正确版本）

## 需求背景

我需要在模板发布成功后，自动触发所有依赖该模板的画板工作流。已经有一个现成的 API 接口，需要你帮我集成到主项目中。

## 核心概念说明

**重要**：搞清楚参数的含义！

- **模板ID** (`templateId`): 是触发器配置中的一个标识符，可以是任何字符串格式（不一定是UUID）
- **画板UUID**: 是数据库中画板的唯一标识符，是UUID格式

**工作流程**：
1. 用户在画板中配置触发器，指定 `config.templateId = "my-template-001"`
2. 当模板 `my-template-001` 发布时，调用接口传入这个ID
3. 系统找到所有配置了这个 `templateId` 的画板
4. 触发这些画板的工作流执行

## 接口信息

**接口**: `POST /api/v1/workflows/templates/{uuid}/trigger-by-template-version`

**参数说明**:
- `{uuid}`: 这里的参数名虽然叫 `uuid`，但实际传入的是**触发器配置中的 templateId**（可以是任何字符串）
- 无需 Request Body

**示例场景**:
```
画板A配置了触发器：
{
  "triggers": [{
    "type": "template_version",
    "enabled": true,
    "config": {
      "templateId": "base-image-v1"  ← 这是模板标识符
    }
  }]
}

画板B也配置了同样的触发器：
{
  "triggers": [{
    "type": "template_version",
    "enabled": true,
    "config": {
      "templateId": "base-image-v1"  ← 同样的标识符
    }
  }]
}

当 base-image-v1 模板发布时：
POST /api/v1/workflows/templates/base-image-v1/trigger-by-template-version

结果：画板A 和画板B 的工作流都会被触发
```

## 响应示例

成功触发 2 个画板：
```json
{
  "code": 0,
  "data": {
    "triggeredCount": 2,
    "message": "Triggered 2 workflow(s) successfully",
    "workflows": [
      {
        "templateUuid": "def-456",          ← 这是画板A的UUID
        "templateName": "生产环境部署",      ← 画板A的名称
        "executionId": "workflow-def456-1706350800",
        "success": true
      },
      {
        "templateUuid": "ghi-789",          ← 这是画板B的UUID
        "templateName": "测试环境部署",      ← 画板B的名称
        "executionId": "workflow-ghi789-1706350810",
        "success": true
      }
    ]
  }
}
```

没有画板依赖这个模板ID：
```json
{
  "code": 0,
  "data": {
    "triggeredCount": 0,
    "message": "No templates are configured to trigger on this template ID",
    "workflows": []
  }
}
```

## 实现要求

1. **调用时机**: 在模板发布成功后调用
2. **传入参数**: 传入的是模板的标识符（`templateId`），不是画板的UUID
3. **调用方式**: 异步调用（不阻塞主流程）
4. **错误处理**: 调用失败不影响模板发布，仅记录日志
5. **超时控制**: 建议 10-30 秒超时

## 示例代码（Go）

```go
// 在模板发布成功后调用
func (s *TemplateService) PublishTemplate(ctx context.Context, templateID string) error {
    // 1. 模板发布逻辑
    // ...

    // 2. 发布成功后，异步触发依赖该模板的画板工作流
    go s.triggerDependentWorkflows(templateID)

    return nil
}

// 触发依赖工作流
func (s *TemplateService) triggerDependentWorkflows(templateID string) {
    ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
    defer cancel()

    // 注意：这里传入的是 templateID（模板标识符），不是画板UUID
    url := fmt.Sprintf("%s/api/v1/workflows/templates/%s/trigger-by-template-version",
        s.config.PipelineAPIURL, templateID)

    req, _ := http.NewRequestWithContext(ctx, "POST", url, nil)
    req.Header.Set("Content-Type", "application/json")

    resp, err := http.DefaultClient.Do(req)
    if err != nil {
        log.Printf("[WARN] Failed to trigger workflows for template %s: %v", templateID, err)
        return
    }
    defer resp.Body.Close()

    var result struct {
        Code int `json:"code"`
        Data struct {
            TriggeredCount int `json:"triggeredCount"`
            Workflows []struct {
                TemplateUUID string `json:"templateUuid"`  // 这是画板UUID
                TemplateName string `json:"templateName"`  // 画板名称
                ExecutionID  string `json:"executionId"`
                Success      bool   `json:"success"`
                Error        string `json:"error,omitempty"`
            } `json:"workflows"`
        } `json:"data"`
    }

    if json.NewDecoder(resp.Body).Decode(&result) == nil && result.Code == 0 {
        if result.Data.TriggeredCount > 0 {
            log.Printf("[INFO] Template '%s' triggered %d workflow(s)",
                templateID, result.Data.TriggeredCount)
            for _, wf := range result.Data.Workflows {
                if wf.Success {
                    log.Printf("[INFO]   ✓ Canvas '%s' (UUID: %s) -> Execution: %s",
                        wf.TemplateName, wf.TemplateUUID, wf.ExecutionID)
                } else {
                    log.Printf("[WARN]   ✗ Canvas '%s' (UUID: %s) -> Error: %s",
                        wf.TemplateName, wf.TemplateUUID, wf.Error)
                }
            }
        } else {
            log.Printf("[DEBUG] Template '%s' has no dependent canvases", templateID)
        }
    }
}
```

## 关键点说明

### 参数传递

```
你的系统中的模板发布：
  ├─ 模板ID: "base-image-v1"  ← 这个是你要传给接口的
  └─ 模板信息: { name, version, ... }

接口调用：
POST /api/v1/workflows/templates/base-image-v1/trigger-by-template-version
                                   ^^^^^^^^^^^^^^^^
                                   传入模板ID，不是画板UUID

接口内部逻辑：
  ├─ 查询所有画板
  ├─ 找到触发器配置中 config.templateId = "base-image-v1" 的画板
  ├─ 触发这些画板的工作流
  └─ 返回触发结果（包含画板UUID和名称）
```

### 数据流向

```
模板发布
  ↓
主项目 PublishTemplate(templateID="base-image-v1")
  ↓
调用触发接口 POST .../base-image-v1/trigger-by-template-version
  ↓
Pipeline API 查询所有画板
  ↓
找到配置了 config.templateId="base-image-v1" 的画板（可能多个）
  ↓
触发这些画板的工作流执行
  ↓
返回结果：触发了哪些画板、执行ID等
```

## 实现位置

在模板发布成功的地方调用，传入的参数是**模板的标识符**（不是画板UUID）。

可能的位置：
1. 模板创建完成后
2. 模板更新完成后
3. 模板发布接口

## 测试验证

### 准备工作

1. 在画板系统中创建画板A，配置触发器：
   ```json
   {
     "triggers": [{
       "type": "template_version",
       "enabled": true,
       "config": {
         "templateId": "test-template-123"
       }
     }]
   }
   ```

2. 在你的主系统中发布模板，模板ID为 `test-template-123`

### 预期结果

- 日志显示：触发了1个工作流（画板A）
- 画板A的执行历史中出现新的执行记录

### 调试命令

```bash
# 直接测试接口（传入模板ID）
curl -X POST http://localhost:8080/api/v1/workflows/templates/test-template-123/trigger-by-template-version

# 应该返回触发了哪些画板
```

## 配置建议

```yaml
pipeline:
  api_url: "http://rbd-pipeline-api:8080"
  trigger_enabled: true
```

## 常见问题

### Q: 我应该传什么参数？
A: 传入模板的标识符（`templateId`），这个ID在画板配置触发器时会用到。

### Q: 这个ID的格式有要求吗？
A: 没有要求，可以是任何字符串，比如：
- "base-image-v1"
- "template-001"
- "my-awesome-template"
- 甚至可以是UUID格式

### Q: 如果没有画板依赖这个模板ID会怎样？
A: 接口正常返回，`triggeredCount=0`，不会报错。

### Q: 一个模板ID可以被多个画板依赖吗？
A: 可以，接口会触发所有依赖该模板ID的画板。

---

## 总结

**核心要点**：
1. ✅ 传入的参数是**模板ID**（标识符），不是画板UUID
2. ✅ 这个ID在画板配置触发器时设置（`config.templateId`）
3. ✅ 接口会找到所有使用这个ID的画板并触发
4. ✅ 异步调用，不影响主流程
5. ✅ 记录日志即可，失败不报错

请帮我在模板发布成功后集成这个接口调用。
