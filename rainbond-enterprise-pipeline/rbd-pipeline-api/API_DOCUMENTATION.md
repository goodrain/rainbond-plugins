# Rainbond 流水线服务 API 文档

**版本**: v1.0
**Base URL**: `http://your-domain/api/v1`
**文档更新日期**: 2026-01-26

---

## 目录

1. [通用说明](#通用说明)
2. [健康检查](#健康检查)
3. [流水线模板管理](#流水线模板管理)
4. [流水线执行管理](#流水线执行管理)
5. [数据结构定义](#数据结构定义)
6. [错误码说明](#错误码说明)

---

## 通用说明

### 请求格式
- 所有 POST/PUT 请求使用 `Content-Type: application/json`
- GET 请求参数通过 URL Query String 传递

### 响应格式
所有接口统一返回以下格式：

```json
{
  "code": 200,           // 状态码：200 成功，其他值为错误
  "message": "success",  // 响应消息
  "data": {}             // 响应数据（成功时）
}
```

### 分页参数
列表接口支持分页，通过以下参数控制：

| 参数 | 类型 | 必填 | 默认值 | 说明 |
|------|------|------|--------|------|
| page | int | 否 | 1 | 页码，从1开始 |
| pageSize | int | 否 | 20 | 每页数量，最大100 |

---

## 健康检查

### 检查服务健康状态

**接口**: `GET /health`

**描述**: 检查 API 服务是否正常运行

**请求示例**:
```bash
curl http://your-domain/health
```

**响应示例**:
```json
{
  "status": "healthy",
  "timestamp": "2026-01-26T12:00:00Z"
}
```

---

## 流水线模板管理

### 1. 创建流水线模板

**接口**: `POST /api/v1/workflows/templates`

**描述**: 创建一个新的流水线模板，包含阶段（stages）和触发器（triggers）配置

**请求体**:
```json
{
  "name": "生产环境部署流水线",
  "description": "自动化部署微服务应用到生产环境",
  "stages": [
    {
      "name": "开发环境部署",
      "taskLayout": "parallel",
      "tasks": [
        {
          "type": "deploy",
          "name": "部署前端应用",
          "config": {
            "team": "team-1",
            "templateId": "template-123",
            "applicationName": "frontend-web"
          }
        },
        {
          "type": "deploy",
          "name": "部署后端服务",
          "config": {
            "team": "team-1",
            "templateId": "template-456",
            "applicationName": "backend-api"
          }
        }
      ]
    },
    {
      "name": "测试环境部署",
      "taskLayout": "serial",
      "tasks": [
        {
          "type": "deploy",
          "name": "灰度发布 10%",
          "config": {
            "team": "team-2",
            "templateId": "template-789",
            "canaryPercent": 10
          }
        }
      ]
    }
  ],
  "triggers": [
    {
      "type": "schedule",
      "name": "每日定时部署",
      "enabled": true,
      "config": {
        "cron": "0 2 * * *",
        "timezone": "Asia/Shanghai"
      }
    }
  ]
}
```

**字段说明**:

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| name | string | 是 | 流水线模板名称 |
| description | string | 否 | 流水线描述 |
| stages | array | 是 | 阶段列表，至少包含一个阶段 |
| stages[].name | string | 是 | 阶段名称 |
| stages[].taskLayout | string | 否 | 任务执行方式：`serial`（串行）或 `parallel`（并行），默认 `serial` |
| stages[].tasks | array | 是 | 任务列表 |
| stages[].tasks[].type | string | 是 | 任务类型：`deploy`、`notification`、`approval`、`canary` 等 |
| stages[].tasks[].name | string | 是 | 任务名称 |
| stages[].tasks[].config | object | 否 | 任务配置，根据任务类型不同而不同 |
| triggers | array | 否 | 触发器列表 |
| triggers[].type | string | 是 | 触发器类型：`schedule`（定时）、`webhook`（Webhook）、`template_version`（模板版本更新） |
| triggers[].name | string | 是 | 触发器名称 |
| triggers[].enabled | boolean | 是 | 是否启用 |
| triggers[].config | object | 是 | 触发器配置（见下方说明） |

**触发器配置说明**:

- **schedule（定时触发）**:
  ```json
  {
    "cron": "0 2 * * *",        // Cron 表达式
    "timezone": "Asia/Shanghai" // 时区（可选）
  }
  ```

- **webhook（Webhook 触发）**:
  ```json
  {
    "secret": "webhook-secret-token", // Webhook 密钥
    "allowedIPs": ["192.168.1.0/24"]  // 允许的 IP 白名单（可选）
  }
  ```

- **template_version（模板版本更新触发）**:
  ```json
  {
    "templateId": "tpl-001",    // 监听的模板 ID
    "autoTrigger": true         // 是否自动触发
  }
  ```

**响应示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "uuid": "c94d5555e8ca4dd5977230da5e66ab16",
    "id": 1,
    "name": "生产环境部署流水线",
    "description": "自动化部署微服务应用到生产环境",
    "stages": [...],
    "triggers": [...],
    "createdAt": "2026-01-26T10:00:00Z",
    "updatedAt": "2026-01-26T10:00:00Z"
  }
}
```

---

### 2. 查询流水线模板列表

**接口**: `GET /api/v1/workflows/templates`

**描述**: 分页查询流水线模板列表，支持按名称搜索

**请求参数**:

| 参数 | 类型 | 必填 | 默认值 | 说明 |
|------|------|------|--------|------|
| page | int | 否 | 1 | 页码 |
| pageSize | int | 否 | 20 | 每页数量 |
| name | string | 否 | - | 模板名称（模糊搜索） |

**请求示例**:
```bash
curl "http://your-domain/api/v1/workflows/templates?page=1&pageSize=10&name=生产"
```

**响应示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "items": [
      {
        "uuid": "c94d5555e8ca4dd5977230da5e66ab16",
        "name": "生产环境部署流水线",
        "description": "自动化部署微服务应用到生产环境",
        "createdAt": "2026-01-26T10:00:00Z",
        "updatedAt": "2026-01-26T10:00:00Z"
      }
    ],
    "total": 1,
    "page": 1,
    "pageSize": 10
  }
}
```

---

### 3. 查询流水线模板详情

**接口**: `GET /api/v1/workflows/templates/:uuid`

**描述**: 根据 UUID 查询流水线模板完整配置

**路径参数**:

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| uuid | string | 是 | 模板 UUID（32位，无横线） |

**请求示例**:
```bash
curl http://your-domain/api/v1/workflows/templates/c94d5555e8ca4dd5977230da5e66ab16
```

**响应示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "uuid": "c94d5555e8ca4dd5977230da5e66ab16",
    "name": "生产环境部署流水线",
    "description": "自动化部署微服务应用到生产环境",
    "stages": [
      {
        "name": "开发环境部署",
        "taskLayout": "parallel",
        "tasks": [
          {
            "type": "deploy",
            "name": "部署前端应用",
            "config": {
              "team": "team-1",
              "templateId": "template-123",
              "applicationName": "frontend-web"
            }
          }
        ]
      }
    ],
    "triggers": [
      {
        "type": "schedule",
        "name": "每日定时部署",
        "enabled": true,
        "config": {
          "cron": "0 2 * * *"
        }
      }
    ],
    "createdAt": "2026-01-26T10:00:00Z",
    "updatedAt": "2026-01-26T10:00:00Z"
  }
}
```

---

### 4. 更新流水线模板

**接口**: `PUT /api/v1/workflows/templates/:uuid`

**描述**: 更新已有的流水线模板配置

**路径参数**:

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| uuid | string | 是 | 模板 UUID |

**请求体**: 同创建接口，所有字段可选（只更新提供的字段）

**请求示例**:
```bash
curl -X PUT http://your-domain/api/v1/workflows/templates/c94d5555e8ca4dd5977230da5e66ab16 \
  -H "Content-Type: application/json" \
  -d '{
    "name": "生产环境部署流水线（已更新）",
    "description": "更新后的描述"
  }'
```

**响应示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "uuid": "c94d5555e8ca4dd5977230da5e66ab16",
    "name": "生产环境部署流水线（已更新）",
    "description": "更新后的描述",
    "stages": [...],
    "triggers": [...],
    "createdAt": "2026-01-26T10:00:00Z",
    "updatedAt": "2026-01-26T12:00:00Z"
  }
}
```

---

### 5. 删除流水线模板

**接口**: `DELETE /api/v1/workflows/templates/:uuid`

**描述**: 软删除流水线模板（不会删除关联的执行历史）

**路径参数**:

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| uuid | string | 是 | 模板 UUID |

**请求示例**:
```bash
curl -X DELETE http://your-domain/api/v1/workflows/templates/c94d5555e8ca4dd5977230da5e66ab16
```

**响应示例**:
```json
{
  "code": 200,
  "message": "success"
}
```

---

### 6. YAML 导入流水线模板

**接口**: `POST /api/v1/workflows/templates/import`

**描述**: 从 YAML 格式导入流水线模板

**请求头**: `Content-Type: text/yaml` 或 `application/x-yaml`

**请求体**:
```yaml
name: 生产环境部署流水线
description: 自动化部署微服务应用到生产环境
stages:
  - name: 开发环境部署
    taskLayout: parallel
    tasks:
      - type: deploy
        name: 部署前端应用
        config:
          team: team-1
          templateId: template-123
          applicationName: frontend-web
triggers:
  - type: schedule
    name: 每日定时部署
    enabled: true
    config:
      cron: "0 2 * * *"
```

**请求示例**:
```bash
curl -X POST http://your-domain/api/v1/workflows/templates/import \
  -H "Content-Type: text/yaml" \
  --data-binary @workflow.yaml
```

**响应示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "uuid": "a1b2c3d4e5f6789012345678901234ab"
  }
}
```

---

### 7. YAML 导出流水线模板

**接口**: `GET /api/v1/workflows/templates/:uuid/export`

**描述**: 导出流水线模板为 YAML 格式

**路径参数**:

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| uuid | string | 是 | 模板 UUID |

**请求示例**:
```bash
curl http://your-domain/api/v1/workflows/templates/c94d5555e8ca4dd5977230da5e66ab16/export
```

**响应示例**:
```yaml
name: 生产环境部署流水线
description: 自动化部署微服务应用到生产环境
stages:
  - name: 开发环境部署
    taskLayout: parallel
    tasks:
      - type: deploy
        name: 部署前端应用
        config:
          team: team-1
          templateId: template-123
          applicationName: frontend-web
triggers:
  - type: schedule
    name: 每日定时部署
    enabled: true
    config:
      cron: "0 2 * * *"
```

**响应头**: `Content-Type: text/yaml`

---

### 8. 触发流水线执行

**接口**: `POST /api/v1/workflows/templates/:uuid/execute`

**描述**: 手动触发流水线执行（使用当前模板配置创建新的执行实例）

**路径参数**:

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| uuid | string | 是 | 模板 UUID |

**请求体**: 无需请求体

**请求示例**:
```bash
curl -X POST http://your-domain/api/v1/workflows/templates/c94d5555e8ca4dd5977230da5e66ab16/execute
```

**响应示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "executionId": "exec-20260126-143000",
    "workflowCrName": "wf-c94d5555-20260126-143000",
    "status": "Pending"
  }
}
```

**字段说明**:

| 字段 | 类型 | 说明 |
|------|------|------|
| executionId | string | 执行 ID（用于后续查询） |
| workflowCrName | string | Kubernetes CR 名称（内部使用） |
| status | string | 初始状态（通常为 `Pending`） |

---

### 9. 查询流水线执行历史

**接口**: `GET /api/v1/workflows/templates/:uuid/executions`

**描述**: 查询指定模板的所有执行历史（分页）

**路径参数**:

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| uuid | string | 是 | 模板 UUID |

**请求参数**:

| 参数 | 类型 | 必填 | 默认值 | 说明 |
|------|------|------|--------|------|
| page | int | 否 | 1 | 页码 |
| pageSize | int | 否 | 20 | 每页数量 |

**请求示例**:
```bash
curl "http://your-domain/api/v1/workflows/templates/c94d5555e8ca4dd5977230da5e66ab16/executions?page=1&pageSize=10"
```

**响应示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "items": [
      {
        "executionId": "exec-20260126-143000",
        "workflowCrName": "wf-c94d5555-20260126-143000",
        "workflowName": "生产环境部署流水线",
        "phase": "Succeeded",
        "triggerType": "manual",
        "triggeredBy": "system",
        "currentStage": 1,
        "totalStages": 2,
        "startedAt": "2026-01-26T14:30:00Z",
        "completedAt": "2026-01-26T14:35:00Z",
        "duration": 300
      }
    ],
    "total": 5,
    "page": 1,
    "pageSize": 10
  }
}
```

**字段说明**:

| 字段 | 类型 | 说明 |
|------|------|------|
| executionId | string | 执行 ID |
| workflowCrName | string | Kubernetes CR 名称 |
| workflowName | string | 流水线名称（执行时的快照） |
| phase | string | 执行状态：`Pending`、`Running`、`Succeeded`、`Failed`、`Cancelled` |
| triggerType | string | 触发类型：`manual`、`schedule`、`webhook`、`template_version` |
| triggeredBy | string | 触发者 |
| currentStage | int | 当前阶段索引（从0开始，null表示未开始或已完成） |
| totalStages | int | 总阶段数 |
| startedAt | string | 开始时间（ISO 8601 格式） |
| completedAt | string | 完成时间（ISO 8601 格式，未完成时为 null） |
| duration | int | 执行时长（秒，未完成时为 null） |

---

## 流水线执行管理

### 10. 查询执行详情

**接口**: `GET /api/v1/workflows/executions/:executionId`

**描述**: 查询流水线执行的详细信息，包括每个阶段和任务的状态

**路径参数**:

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| executionId | string | 是 | 执行 ID |

**请求示例**:
```bash
curl http://your-domain/api/v1/workflows/executions/exec-20260126-143000
```

**响应示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "executionId": "exec-20260126-143000",
    "workflowCrName": "wf-c94d5555-20260126-143000",
    "triggerType": "manual",
    "triggeredBy": "system",
    "startedAt": "2026-01-26T14:30:00Z",
    "completedAt": "2026-01-26T14:35:00Z",
    "workflow": {
      "uuid": "c94d5555e8ca4dd5977230da5e66ab16",
      "name": "生产环境部署流水线",
      "description": "自动化部署微服务应用到生产环境",
      "stages": [
        {
          "name": "开发环境部署",
          "taskLayout": "parallel",
          "tasks": [
            {
              "type": "deploy",
              "name": "部署前端应用",
              "config": {
                "team": "team-1",
                "templateId": "template-123",
                "applicationName": "frontend-web"
              },
              "status": {
                "phase": "Succeeded",
                "startTime": "2026-01-26T14:30:10Z",
                "completionTime": "2026-01-26T14:32:00Z",
                "message": ""
              }
            },
            {
              "type": "deploy",
              "name": "部署后端服务",
              "config": {
                "team": "team-1",
                "templateId": "template-456",
                "applicationName": "backend-api"
              },
              "status": {
                "phase": "Succeeded",
                "startTime": "2026-01-26T14:30:10Z",
                "completionTime": "2026-01-26T14:31:50Z",
                "message": ""
              }
            }
          ],
          "status": {
            "name": "开发环境部署",
            "index": 0,
            "phase": "Succeeded",
            "startTime": "2026-01-26T14:30:05Z",
            "completionTime": "2026-01-26T14:32:00Z"
          }
        },
        {
          "name": "测试环境部署",
          "taskLayout": "serial",
          "tasks": [
            {
              "type": "deploy",
              "name": "灰度发布 10%",
              "config": {
                "team": "team-2",
                "templateId": "template-789",
                "canaryPercent": 10
              },
              "status": {
                "phase": "Succeeded",
                "startTime": "2026-01-26T14:32:10Z",
                "completionTime": "2026-01-26T14:35:00Z",
                "message": ""
              }
            }
          ],
          "status": {
            "name": "测试环境部署",
            "index": 1,
            "phase": "Succeeded",
            "startTime": "2026-01-26T14:32:05Z",
            "completionTime": "2026-01-26T14:35:00Z"
          }
        }
      ],
      "triggers": []
    }
  }
}
```

**字段说明**:

- **顶层字段**:
  - `executionId`: 执行 ID
  - `workflowCrName`: Kubernetes CR 名称
  - `triggerType`: 触发类型
  - `triggeredBy`: 触发者
  - `startedAt`: 开始时间
  - `completedAt`: 完成时间

- **workflow 字段**: 包含模板快照和实时状态的合并数据
  - `uuid`: 原始模板 UUID
  - `name`: 流水线名称（快照）
  - `description`: 描述（快照）
  - `stages`: 阶段列表（每个阶段包含配置和状态）

- **stages[].status 字段**:
  - `name`: 阶段名称
  - `index`: 阶段索引
  - `phase`: 阶段状态（`Pending`、`Running`、`Succeeded`、`Failed`、`Skipped`）
  - `startTime`: 开始时间
  - `completionTime`: 完成时间

- **tasks[].status 字段**:
  - `phase`: 任务状态
  - `startTime`: 开始时间
  - `completionTime`: 完成时间
  - `message`: 状态消息（失败时包含错误信息）

---

### 11. 取消流水线执行

**接口**: `POST /api/v1/workflows/executions/:executionId/cancel`

**描述**: 取消正在运行的流水线执行

**路径参数**:

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| executionId | string | 是 | 执行 ID |

**请求示例**:
```bash
curl -X POST http://your-domain/api/v1/workflows/executions/exec-20260126-143000/cancel
```

**响应示例**:
```json
{
  "code": 200,
  "message": "success"
}
```

**说明**:
- 只能取消状态为 `Pending` 或 `Running` 的执行
- 取消后，执行状态会变为 `Cancelled`
- 已完成（`Succeeded`/`Failed`）的执行无法取消

---

### 12. 获取执行日志

**接口**: `GET /api/v1/workflows/executions/:executionId/logs`

**描述**: 获取流水线执行日志（实时或历史）

**路径参数**:

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| executionId | string | 是 | 执行 ID |

**请求参数**:

| 参数 | 类型 | 必填 | 默认值 | 说明 |
|------|------|------|--------|------|
| follow | boolean | 否 | false | 是否流式输出（实时日志） |

**请求示例**:

**获取历史日志**:
```bash
curl http://your-domain/api/v1/workflows/executions/exec-20260126-143000/logs
```

**获取实时日志（流式）**:
```bash
curl "http://your-domain/api/v1/workflows/executions/exec-20260126-143000/logs?follow=true"
```

**响应示例**:

**历史日志（JSON 格式）**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "logs": "[2026-01-26 14:30:05] Starting workflow execution: 生产环境部署流水线\n[2026-01-26 14:30:05] Workflow name: 生产环境部署流水线\n[2026-01-26 14:30:05] Number of stages: 2\n[2026-01-26 14:30:05] === Stage 0: 开发环境部署 ===\n[2026-01-26 14:30:05] Stage layout: parallel\n[2026-01-26 14:30:05] Number of tasks: 2\n[2026-01-26 14:30:10]   Task 1/2 (parallel): 部署前端应用 (type: deploy)\n[2026-01-26 14:30:10]   Task 2/2 (parallel): 部署后端服务 (type: deploy)\n[2026-01-26 14:32:00]   Task 1 completed\n[2026-01-26 14:31:50]   Task 2 completed\n[2026-01-26 14:32:00] Stage 0 completed successfully\n[2026-01-26 14:32:05] === Stage 1: 测试环境部署 ===\n[2026-01-26 14:35:00] Stage 1 completed successfully\n[2026-01-26 14:35:00] All stages completed successfully\n[2026-01-26 14:35:00] Workflow execution completed successfully: 生产环境部署流水线\n"
  }
}
```

**实时日志（Server-Sent Events 流式）**:
```
data: [2026-01-26 14:30:05] Starting workflow execution: 生产环境部署流水线

data: [2026-01-26 14:30:05] Workflow name: 生产环境部署流水线

data: [2026-01-26 14:30:05] Number of stages: 2

data: [2026-01-26 14:30:05] === Stage 0: 开发环境部署 ===

data: [2026-01-26 14:30:10]   Task 1/2 (parallel): 部署前端应用 (type: deploy)

...
```

**说明**:
- `follow=false`: 返回完整的历史日志（JSON 格式）
- `follow=true`: 使用 Server-Sent Events（SSE）流式返回日志，适合实时监控
- 实时日志需要保持连接，每行日志以 `data: ` 开头

---

## 数据结构定义

### Stage（阶段）

```typescript
interface Stage {
  name: string;          // 阶段名称
  taskLayout: string;    // 任务执行方式："serial" | "parallel"
  tasks: Task[];         // 任务列表
}
```

### Task（任务）

```typescript
interface Task {
  type: string;          // 任务类型："deploy" | "notification" | "approval" | "canary" 等
  name: string;          // 任务名称
  config: {              // 任务配置（根据类型不同）
    [key: string]: any;
  };
}
```

### Trigger（触发器）

```typescript
interface Trigger {
  type: string;          // 触发器类型："schedule" | "webhook" | "template_version"
  name: string;          // 触发器名称
  enabled: boolean;      // 是否启用
  config: {              // 触发器配置（根据类型不同）
    [key: string]: any;
  };
}
```

### StageStatus（阶段状态）

```typescript
interface StageStatus {
  name: string;          // 阶段名称
  index: number;         // 阶段索引
  phase: string;         // 状态："Pending" | "Running" | "Succeeded" | "Failed" | "Skipped"
  startTime: string;     // 开始时间（ISO 8601）
  completionTime: string;// 完成时间（ISO 8601）
}
```

### TaskStatus（任务状态）

```typescript
interface TaskStatus {
  phase: string;         // 状态："Pending" | "Running" | "Succeeded" | "Failed" | "Skipped"
  startTime: string;     // 开始时间（ISO 8601）
  completionTime: string;// 完成时间（ISO 8601）
  message: string;       // 状态消息
}
```

---

## 错误码说明

### HTTP 状态码

| 状态码 | 说明 |
|--------|------|
| 200 | 请求成功 |
| 400 | 请求参数错误 |
| 404 | 资源不存在 |
| 500 | 服务器内部错误 |

### 业务错误码

响应体中的 `code` 字段表示业务错误码：

| code | message | 说明 |
|------|---------|------|
| 200 | success | 成功 |
| 400 | invalid parameters | 参数验证失败 |
| 404 | workflow template not found | 模板不存在 |
| 404 | workflow execution not found | 执行记录不存在 |
| 500 | internal server error | 服务器内部错误 |
| 500 | failed to create workflow CR | 创建 Kubernetes CR 失败 |
| 500 | failed to update workflow status | 更新 Kubernetes CR 状态失败 |

**错误响应示例**:
```json
{
  "code": 404,
  "message": "workflow template not found"
}
```

---

## 使用示例

### 完整流程示例

#### 1. 创建流水线模板

```bash
curl -X POST http://your-domain/api/v1/workflows/templates \
  -H "Content-Type: application/json" \
  -d '{
    "name": "示例流水线",
    "stages": [
      {
        "name": "部署阶段",
        "taskLayout": "serial",
        "tasks": [
          {
            "type": "deploy",
            "name": "部署应用",
            "config": {
              "team": "team-1",
              "templateId": "template-123"
            }
          }
        ]
      }
    ]
  }'
```

**响应**:
```json
{
  "code": 200,
  "data": {
    "uuid": "abc123def456789012345678901234ab"
  }
}
```

#### 2. 触发执行

```bash
curl -X POST http://your-domain/api/v1/workflows/templates/abc123def456789012345678901234ab/execute
```

**响应**:
```json
{
  "code": 200,
  "data": {
    "executionId": "exec-20260126-150000"
  }
}
```

#### 3. 查询执行状态

```bash
curl http://your-domain/api/v1/workflows/executions/exec-20260126-150000
```

**响应**:
```json
{
  "code": 200,
  "data": {
    "executionId": "exec-20260126-150000",
    "workflow": {
      "name": "示例流水线",
      "stages": [
        {
          "name": "部署阶段",
          "status": {
            "phase": "Running",
            "startTime": "2026-01-26T15:00:05Z"
          }
        }
      ]
    }
  }
}
```

#### 4. 获取实时日志

```bash
curl "http://your-domain/api/v1/workflows/executions/exec-20260126-150000/logs?follow=true"
```

#### 5. 取消执行（如需要）

```bash
curl -X POST http://your-domain/api/v1/workflows/executions/exec-20260126-150000/cancel
```

---

## 注意事项

1. **时间格式**: 所有时间字段使用 ISO 8601 格式（UTC 时区），例如：`2026-01-26T14:30:00Z`

2. **UUID 格式**: 模板 UUID 为32位字符串（无横线），例如：`c94d5555e8ca4dd5977230da5e66ab16`

3. **执行 ID**: 执行 ID 格式为 `exec-{timestamp}`，例如：`exec-20260126-143000`

4. **分页限制**: 单次查询最多返回100条记录（pageSize 最大值）

5. **日志获取**:
   - 正在执行的流水线：建议使用 `follow=true` 获取实时日志
   - 已完成的流水线：使用 `follow=false` 获取完整历史日志

6. **取消执行**:
   - 只能取消 `Pending` 或 `Running` 状态的执行
   - 取消操作是异步的，状态变更可能需要几秒钟

7. **模板快照**:
   - 每次执行时会保存模板快照
   - 即使模板被更新或删除，历史执行仍可查看当时的配置

8. **状态合并**:
   - 查询执行详情时，返回的 `workflow.stages` 包含配置和状态的合并数据
   - 每个 task 和 stage 都有独立的 `status` 字段

---

**文档版本**: v1.0
**最后更新**: 2026-01-26
