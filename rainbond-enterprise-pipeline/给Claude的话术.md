# 模板发布触发器集成需求

## 需求背景

我需要在模板发布成功后，自动触发所有依赖该模板的工作流。已经有一个现成的 API 接口，需要你帮我集成到主项目中。

## 接口信息

**接口**: `POST /api/v1/workflows/templates/{uuid}/trigger-by-template-version`

**参数**:
- `{uuid}`: 刚发布的模板 UUID（路径参数）
- 无需 Request Body

**工作原理**:
- 传入模板 A 的 UUID
- 系统自动找出所有"依赖模板 A"的其他模板（比如模板 B、C）
- 触发这些模板的工作流执行
- 返回触发结果列表

## 响应示例

成功触发 2 个工作流：
```json
{
  "code": 0,
  "data": {
    "triggeredCount": 2,
    "message": "Triggered 2 workflow(s) successfully",
    "workflows": [
      {
        "templateUuid": "def-456",
        "templateName": "生产环境部署",
        "executionId": "workflow-def456-1706350800",
        "success": true
      },
      {
        "templateUuid": "ghi-789",
        "templateName": "测试环境部署",
        "executionId": "workflow-ghi789-1706350810",
        "success": true
      }
    ]
  }
}
```

没有依赖模板：
```json
{
  "code": 0,
  "data": {
    "triggeredCount": 0,
    "message": "No templates are configured to trigger on this template version",
    "workflows": []
  }
}
```

## 实现要求

1. **调用时机**: 在模板发布成功、数据已保存到数据库后调用
2. **调用方式**: 异步调用（不阻塞主流程）
3. **错误处理**: 调用失败不影响模板发布，仅记录日志
4. **超时控制**: 建议 10-30 秒超时
5. **日志记录**:
   - 触发成功: 记录 INFO 日志，包含触发的工作流数量和名称
   - 触发失败: 记录 WARN 日志，包含错误信息
   - 无触发: 记录 DEBUG 日志

## 示例代码（Go）

```go
// 在模板发布成功后调用
func (s *TemplateService) PublishTemplate(ctx context.Context, templateUUID string) error {
    // 1. 模板发布逻辑
    // ...

    // 2. 发布成功后，异步触发依赖工作流
    go s.triggerDependentWorkflows(templateUUID)

    return nil
}

// 触发依赖工作流
func (s *TemplateService) triggerDependentWorkflows(templateUUID string) {
    ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
    defer cancel()

    url := fmt.Sprintf("%s/api/v1/workflows/templates/%s/trigger-by-template-version",
        s.config.PipelineAPIURL, templateUUID)

    req, _ := http.NewRequestWithContext(ctx, "POST", url, nil)
    req.Header.Set("Content-Type", "application/json")

    resp, err := http.DefaultClient.Do(req)
    if err != nil {
        log.Printf("[WARN] Failed to trigger workflows for template %s: %v", templateUUID, err)
        return
    }
    defer resp.Body.Close()

    var result struct {
        Code int `json:"code"`
        Data struct {
            TriggeredCount int `json:"triggeredCount"`
            Workflows []struct {
                TemplateName string `json:"templateName"`
                ExecutionID  string `json:"executionId"`
                Success      bool   `json:"success"`
                Error        string `json:"error,omitempty"`
            } `json:"workflows"`
        } `json:"data"`
    }

    if json.NewDecoder(resp.Body).Decode(&result) == nil && result.Code == 0 {
        if result.Data.TriggeredCount > 0 {
            log.Printf("[INFO] Triggered %d workflow(s) for template %s",
                result.Data.TriggeredCount, templateUUID)
            for _, wf := range result.Data.Workflows {
                if wf.Success {
                    log.Printf("[INFO]   ✓ %s -> %s", wf.TemplateName, wf.ExecutionID)
                } else {
                    log.Printf("[WARN]   ✗ %s -> %s", wf.TemplateName, wf.Error)
                }
            }
        }
    }
}
```

## 配置项

建议添加配置：
```yaml
pipeline:
  api_url: "http://rbd-pipeline-api:8080"
```

## 实现位置

请在以下地方添加调用：
1. 模板创建成功后（如果创建即发布）
2. 模板更新成功后（如果更新即发布）
3. 模板发布接口（如果有独立的发布接口）

**关键点**: 传入的 UUID 必须是刚发布的模板的 UUID，不是其他东西。

## 测试验证

创建两个模板测试：
1. 模板 A（基础模板）
2. 模板 B，配置触发器依赖模板 A：
   ```json
   {
     "triggers": [{
       "type": "template_version",
       "enabled": true,
       "config": {"templateId": "模板A的UUID"}
     }]
   }
   ```
3. 发布模板 A，应该看到日志显示触发了模板 B

---

请帮我实现这个功能，在模板发布成功后自动触发依赖工作流。
