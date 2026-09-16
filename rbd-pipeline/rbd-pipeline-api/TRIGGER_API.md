# 模板版本触发器 API 文档

## 概述

该 API 提供了通过模板版本触发工作流执行的功能。当模板发布新版本时，可以调用此接口检查是否有配置的触发器，并自动执行工作流。

## 接口详情

### 通过模板版本触发工作流

**接口路径**: `POST /api/v1/workflows/templates/{uuid}/trigger-by-template-version`

**功能描述**:
- 接收模板 UUID
- 检查该模板是否配置了启用的 `template_version` 类型触发器
- 如果有，则自动触发工作流执行
- 如果没有或未启用，则忽略请求并返回说明信息

**请求参数**:
- **路径参数**:
  - `uuid` (string, 必填): 模板的 UUID

**请求示例**:
```bash
curl -X POST http://localhost:8080/api/v1/workflows/templates/550e8400-e29b-41d4-a716-446655440000/trigger-by-template-version
```

**响应格式**:

1. **成功触发**（模板有启用的触发器）:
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

2. **未触发**（模板没有启用的触发器）:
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

3. **错误响应**（模板不存在）:
```json
{
  "code": 1,
  "message": "template not found: record not found"
}
```

**响应字段说明**:
- `triggered` (boolean): 是否触发了执行
- `message` (string): 说明信息
- `executionId` (string, 可选): 执行 ID，仅在 triggered=true 时返回
- `workflowCrName` (string, 可选): Kubernetes Workflow CR 名称，仅在 triggered=true 时返回

## 使用场景

### 场景 1: 集成到模板发布流程

当模板发布新版本时，自动触发依赖该模板的工作流：

```bash
# 1. 发布模板新版本
curl -X PUT http://localhost:8080/api/v1/workflows/templates/{uuid} \
  -H "Content-Type: application/json" \
  -d '{...模板配置...}'

# 2. 触发版本更新
curl -X POST http://localhost:8080/api/v1/workflows/templates/{uuid}/trigger-by-template-version
```

### 场景 2: CI/CD 流水线集成

在 CI/CD 流水线中，当某个模板更新后，自动触发下游工作流：

```yaml
# GitHub Actions 示例
- name: Trigger downstream workflow
  run: |
    curl -X POST \
      http://pipeline-api:8080/api/v1/workflows/templates/${{ env.TEMPLATE_UUID }}/trigger-by-template-version
```

### 场景 3: Webhook 集成

从外部系统（如 GitLab、Jenkins）通过 Webhook 触发：

```javascript
// Node.js 示例
const axios = require('axios');

async function triggerByTemplateVersion(templateUuid) {
  try {
    const response = await axios.post(
      `http://pipeline-api:8080/api/v1/workflows/templates/${templateUuid}/trigger-by-template-version`
    );

    if (response.data.data.triggered) {
      console.log(`Workflow triggered: ${response.data.data.executionId}`);
    } else {
      console.log('No trigger configured for this template');
    }
  } catch (error) {
    console.error('Failed to trigger:', error.message);
  }
}
```

## 触发器配置

要使模板支持版本触发，需要在模板配置中添加 `template_version` 类型的触发器：

```json
{
  "name": "我的模板",
  "description": "示例模板",
  "stages": [...],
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

**触发器字段说明**:
- `type`: 必须为 `"template_version"`
- `name`: 触发器名称，用于识别
- `enabled`: 是否启用（只有 enabled=true 时才会触发）
- `config.templateId`: 关联的模板 ID
- `config.autoTrigger`: 是否自动触发

## 工作流程

1. **接收请求** → API 接收模板 UUID
2. **查询模板** → 从数据库获取模板配置
3. **检查触发器** → 遍历模板的 triggers 数组，查找 type="template_version" 且 enabled=true 的触发器
4. **条件判断**:
   - 如果找到启用的触发器 → 调用 ExecuteWorkflow 方法触发执行
   - 如果未找到 → 返回 triggered=false
5. **返回结果** → 返回触发状态和执行信息

## 注意事项

1. **幂等性**: 每次调用都会创建新的执行，不会检查是否已有运行中的实例
2. **权限控制**: 当前版本未实现权限验证，生产环境建议添加认证中间件
3. **触发限制**: 没有速率限制，建议在网关层添加限流保护
4. **错误处理**: 如果执行创建失败，会返回错误信息但不会重试

## 错误码

| HTTP 状态码 | 错误信息 | 说明 |
|------------|---------|------|
| 200 | success | 请求成功（无论是否触发） |
| 404 | template not found | 模板不存在 |
| 500 | failed to execute workflow | 执行创建失败 |

## 后续优化建议

1. **添加触发历史记录**: 记录每次触发的时间和结果
2. **支持触发条件**: 添加条件表达式，只在满足特定条件时触发
3. **支持批量触发**: 一次调用触发多个模板
4. **添加重试机制**: 执行失败时自动重试
5. **触发去重**: 短时间内多次触发时自动去重
