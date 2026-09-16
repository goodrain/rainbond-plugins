# API 快速参考 - 前端集成指南

**Base URL**: `http://your-domain/api/v1`

---

## 快速索引

| 功能 | 方法 | 路径 | 说明 |
|------|------|------|------|
| [健康检查](#健康检查) | GET | `/health` | 检查服务状态 |
| [创建模板](#1-创建模板) | POST | `/api/v1/workflows/templates` | 创建流水线模板 |
| [模板列表](#2-模板列表) | GET | `/api/v1/workflows/templates` | 查询模板列表 |
| [模板详情](#3-模板详情) | GET | `/api/v1/workflows/templates/:uuid` | 查询模板详情 |
| [更新模板](#4-更新模板) | PUT | `/api/v1/workflows/templates/:uuid` | 更新模板 |
| [删除模板](#5-删除模板) | DELETE | `/api/v1/workflows/templates/:uuid` | 删除模板 |
| [导入 YAML](#6-导入-yaml) | POST | `/api/v1/workflows/templates/import` | 从 YAML 导入 |
| [导出 YAML](#7-导出-yaml) | GET | `/api/v1/workflows/templates/:uuid/export` | 导出为 YAML |
| [触发执行](#8-触发执行) | POST | `/api/v1/workflows/templates/:uuid/execute` | 执行流水线 |
| [执行历史](#9-执行历史) | GET | `/api/v1/workflows/templates/:uuid/executions` | 查询历史 |
| [执行详情](#10-执行详情) | GET | `/api/v1/workflows/executions/:executionId` | 查询详情 |
| [取消执行](#11-取消执行) | POST | `/api/v1/workflows/executions/:executionId/cancel` | 取消执行 |
| [获取日志](#12-获取日志) | GET | `/api/v1/workflows/executions/:executionId/logs` | 获取日志 |

---

## 健康检查

```javascript
GET /health

// 响应
{
  "status": "healthy",
  "timestamp": "2026-01-26T12:00:00Z"
}
```

---

## 1. 创建模板

```javascript
POST /api/v1/workflows/templates
Content-Type: application/json

// 请求体
{
  "name": "流水线名称",
  "description": "描述",
  "stages": [
    {
      "name": "阶段名称",
      "taskLayout": "parallel",  // 或 "serial"
      "tasks": [
        {
          "type": "deploy",
          "name": "任务名称",
          "config": {
            "team": "team-1",
            "templateId": "template-123"
          }
        }
      ]
    }
  ],
  "triggers": [
    {
      "type": "schedule",
      "name": "定时触发",
      "enabled": true,
      "config": {
        "cron": "0 2 * * *"
      }
    }
  ]
}

// 响应
{
  "code": 200,
  "message": "success",
  "data": {
    "uuid": "abc123....",  // 32位无横线UUID
    "id": 1,
    "name": "流水线名称",
    "createdAt": "2026-01-26T10:00:00Z"
  }
}
```

---

## 2. 模板列表

```javascript
GET /api/v1/workflows/templates?page=1&pageSize=20&name=搜索关键词

// 响应
{
  "code": 200,
  "data": {
    "items": [
      {
        "uuid": "abc123....",
        "name": "流水线名称",
        "description": "描述",
        "createdAt": "2026-01-26T10:00:00Z",
        "updatedAt": "2026-01-26T10:00:00Z"
      }
    ],
    "total": 10,
    "page": 1,
    "pageSize": 20
  }
}
```

---

## 3. 模板详情

```javascript
GET /api/v1/workflows/templates/:uuid

// 响应
{
  "code": 200,
  "data": {
    "uuid": "abc123....",
    "name": "流水线名称",
    "description": "描述",
    "stages": [...],      // 完整的阶段配置
    "triggers": [...],    // 触发器配置
    "createdAt": "...",
    "updatedAt": "..."
  }
}
```

---

## 4. 更新模板

```javascript
PUT /api/v1/workflows/templates/:uuid
Content-Type: application/json

// 请求体（同创建，所有字段可选）
{
  "name": "新名称",
  "description": "新描述"
}

// 响应
{
  "code": 200,
  "data": {
    "uuid": "abc123....",
    "name": "新名称",
    "updatedAt": "2026-01-26T12:00:00Z"
  }
}
```

---

## 5. 删除模板

```javascript
DELETE /api/v1/workflows/templates/:uuid

// 响应
{
  "code": 200,
  "message": "success"
}
```

---

## 6. 导入 YAML

```javascript
POST /api/v1/workflows/templates/import
Content-Type: text/yaml

// 请求体（YAML 格式）
name: 流水线名称
description: 描述
stages:
  - name: 阶段名称
    taskLayout: parallel
    tasks:
      - type: deploy
        name: 任务名称
        config:
          team: team-1

// 响应
{
  "code": 200,
  "data": {
    "uuid": "abc123...."
  }
}
```

---

## 7. 导出 YAML

```javascript
GET /api/v1/workflows/templates/:uuid/export

// 响应（YAML 格式）
name: 流水线名称
description: 描述
stages: ...
```

---

## 8. 触发执行

```javascript
POST /api/v1/workflows/templates/:uuid/execute

// 无需请求体

// 响应
{
  "code": 200,
  "data": {
    "executionId": "exec-20260126-143000",
    "workflowCrName": "wf-abc123-20260126-143000",
    "status": "Pending"
  }
}
```

---

## 9. 执行历史

```javascript
GET /api/v1/workflows/templates/:uuid/executions?page=1&pageSize=20

// 响应
{
  "code": 200,
  "data": {
    "items": [
      {
        "executionId": "exec-20260126-143000",
        "workflowCrName": "wf-abc123-20260126-143000",
        "workflowName": "流水线名称",
        "phase": "Succeeded",           // Pending | Running | Succeeded | Failed | Cancelled
        "triggerType": "manual",         // manual | schedule | webhook | template_version
        "triggeredBy": "system",
        "currentStage": 1,               // 当前阶段索引（从0开始）
        "totalStages": 2,                // 总阶段数
        "startedAt": "2026-01-26T14:30:00Z",
        "completedAt": "2026-01-26T14:35:00Z",
        "duration": 300                  // 执行时长（秒）
      }
    ],
    "total": 5,
    "page": 1,
    "pageSize": 20
  }
}
```

---

## 10. 执行详情

```javascript
GET /api/v1/workflows/executions/:executionId

// 响应（包含配置和状态的合并数据）
{
  "code": 200,
  "data": {
    "executionId": "exec-20260126-143000",
    "workflowCrName": "wf-abc123-20260126-143000",
    "triggerType": "manual",
    "triggeredBy": "system",
    "startedAt": "2026-01-26T14:30:00Z",
    "completedAt": "2026-01-26T14:35:00Z",
    "workflow": {
      "uuid": "abc123....",
      "name": "流水线名称",
      "description": "描述",
      "stages": [
        {
          "name": "阶段名称",
          "taskLayout": "parallel",
          "tasks": [
            {
              "type": "deploy",
              "name": "任务名称",
              "config": { ... },
              "status": {                  // 任务状态
                "phase": "Succeeded",
                "startTime": "2026-01-26T14:30:10Z",
                "completionTime": "2026-01-26T14:32:00Z",
                "message": ""
              }
            }
          ],
          "status": {                      // 阶段状态
            "name": "阶段名称",
            "index": 0,
            "phase": "Succeeded",
            "startTime": "2026-01-26T14:30:05Z",
            "completionTime": "2026-01-26T14:32:00Z"
          }
        }
      ],
      "triggers": []
    }
  }
}
```

---

## 11. 取消执行

```javascript
POST /api/v1/workflows/executions/:executionId/cancel

// 无需请求体

// 响应
{
  "code": 200,
  "message": "success"
}

// 注意：只能取消 Pending 或 Running 状态的执行
```

---

## 12. 获取日志

### 历史日志（JSON 格式）

```javascript
GET /api/v1/workflows/executions/:executionId/logs

// 响应
{
  "code": 200,
  "data": {
    "logs": "[2026-01-26 14:30:05] Starting workflow...\n[2026-01-26 14:30:10] Stage 0 started\n..."
  }
}
```

### 实时日志（Server-Sent Events 流式）

```javascript
GET /api/v1/workflows/executions/:executionId/logs?follow=true

// 响应（SSE 流式）
data: [2026-01-26 14:30:05] Starting workflow...

data: [2026-01-26 14:30:10] Stage 0 started

data: [2026-01-26 14:32:00] Stage 0 completed

...
```

**前端示例代码**:
```javascript
const eventSource = new EventSource(
  `http://your-domain/api/v1/workflows/executions/${executionId}/logs?follow=true`
);

eventSource.onmessage = (event) => {
  console.log('日志:', event.data);
  // 将日志添加到界面
};

eventSource.onerror = () => {
  console.error('日志流中断');
  eventSource.close();
};

// 关闭连接
// eventSource.close();
```

---

## TypeScript 类型定义

```typescript
// 流水线模板
interface WorkflowTemplate {
  uuid: string;
  name: string;
  description?: string;
  stages: Stage[];
  triggers?: Trigger[];
  createdAt: string;
  updatedAt: string;
}

// 阶段
interface Stage {
  name: string;
  taskLayout: 'serial' | 'parallel';
  tasks: Task[];
}

// 任务
interface Task {
  type: string;  // deploy, notification, approval, canary 等
  name: string;
  config: Record<string, any>;
}

// 触发器
interface Trigger {
  type: 'schedule' | 'webhook' | 'template_version';
  name: string;
  enabled: boolean;
  config: Record<string, any>;
}

// 执行历史列表项
interface ExecutionListItem {
  executionId: string;
  workflowCrName: string;
  workflowName: string;
  phase: 'Pending' | 'Running' | 'Succeeded' | 'Failed' | 'Cancelled';
  triggerType: 'manual' | 'schedule' | 'webhook' | 'template_version';
  triggeredBy: string;
  currentStage?: number;
  totalStages: number;
  startedAt?: string;
  completedAt?: string;
  duration?: number;
}

// 执行详情
interface ExecutionDetail {
  executionId: string;
  workflowCrName: string;
  triggerType: string;
  triggeredBy: string;
  startedAt?: string;
  completedAt?: string;
  workflow: WorkflowWithStatus;
}

// 带状态的流水线（配置+状态合并）
interface WorkflowWithStatus {
  uuid: string;
  name: string;
  description?: string;
  stages: StageWithStatus[];
  triggers: Trigger[];
}

// 带状态的阶段
interface StageWithStatus {
  name: string;
  taskLayout: 'serial' | 'parallel';
  tasks: TaskWithStatus[];
  status?: StageStatus;
}

// 带状态的任务
interface TaskWithStatus {
  type: string;
  name: string;
  config: Record<string, any>;
  status?: TaskStatus;
}

// 阶段状态
interface StageStatus {
  name: string;
  index: number;
  phase: 'Pending' | 'Running' | 'Succeeded' | 'Failed' | 'Skipped';
  startTime?: string;
  completionTime?: string;
}

// 任务状态
interface TaskStatus {
  phase: 'Pending' | 'Running' | 'Succeeded' | 'Failed' | 'Skipped';
  startTime?: string;
  completionTime?: string;
  message?: string;
}

// API 响应
interface ApiResponse<T = any> {
  code: number;
  message: string;
  data?: T;
}

// 分页响应
interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}
```

---

## 前端集成建议

### 1. 轮询执行状态

当执行流水线后，建议使用轮询方式监听执行状态：

```javascript
async function pollExecutionStatus(executionId) {
  const interval = setInterval(async () => {
    const response = await fetch(
      `http://your-domain/api/v1/workflows/executions/${executionId}`
    );
    const data = await response.json();

    const phase = data.data.workflow.stages
      .find(s => s.status)?.status.phase || 'Pending';

    // 更新 UI 显示状态
    updateUI(data.data);

    // 如果执行完成，停止轮询
    if (['Succeeded', 'Failed', 'Cancelled'].includes(phase)) {
      clearInterval(interval);
    }
  }, 2000);  // 每2秒轮询一次
}
```

### 2. 实时日志显示

使用 Server-Sent Events 实时获取日志：

```javascript
function streamLogs(executionId, onLog, onError) {
  const eventSource = new EventSource(
    `http://your-domain/api/v1/workflows/executions/${executionId}/logs?follow=true`
  );

  eventSource.onmessage = (event) => {
    onLog(event.data);  // 回调函数处理日志行
  };

  eventSource.onerror = (error) => {
    onError(error);
    eventSource.close();
  };

  return eventSource;  // 返回 EventSource 对象，用于后续关闭
}

// 使用示例
const logStream = streamLogs(
  'exec-20260126-143000',
  (log) => console.log('日志:', log),
  (error) => console.error('错误:', error)
);

// 停止监听
// logStream.close();
```

### 3. 错误处理

统一的错误处理函数：

```javascript
async function apiRequest(url, options = {}) {
  try {
    const response = await fetch(url, {
      headers: {
        'Content-Type': 'application/json',
        ...options.headers,
      },
      ...options,
    });

    const data = await response.json();

    if (data.code !== 200) {
      throw new Error(data.message);
    }

    return data.data;
  } catch (error) {
    console.error('API 请求失败:', error);
    throw error;
  }
}

// 使用示例
try {
  const template = await apiRequest(
    'http://your-domain/api/v1/workflows/templates/abc123....'
  );
  console.log('模板:', template);
} catch (error) {
  alert('获取模板失败: ' + error.message);
}
```

### 4. 状态徽章显示

根据执行状态显示不同颜色：

```javascript
function getPhaseColor(phase) {
  const colors = {
    Pending: 'gray',
    Running: 'blue',
    Succeeded: 'green',
    Failed: 'red',
    Cancelled: 'orange',
    Skipped: 'yellow',
  };
  return colors[phase] || 'gray';
}

function getPhaseText(phase) {
  const texts = {
    Pending: '等待中',
    Running: '执行中',
    Succeeded: '成功',
    Failed: '失败',
    Cancelled: '已取消',
    Skipped: '跳过',
  };
  return texts[phase] || phase;
}
```

---

## 常见问题

### Q1: UUID 格式是什么？
A: 32位无横线的字符串，例如：`c94d5555e8ca4dd5977230da5e66ab16`（不是标准的 UUID 格式 `c94d5555-e8ca-4dd5-9772-30da5e66ab16`）

### Q2: 如何判断执行是否完成？
A: 检查 `phase` 字段，如果是 `Succeeded`、`Failed` 或 `Cancelled`，表示已完成

### Q3: 实时日志和历史日志有什么区别？
A:
- 实时日志：使用 `follow=true`，Server-Sent Events 流式输出，适合正在执行的流水线
- 历史日志：使用 `follow=false`（默认），JSON 格式返回完整日志，适合已完成的流水线

### Q4: 执行详情中的状态为什么是 null？
A: 如果任务或阶段还未开始，`status` 字段可能为 `null`

### Q5: 如何获取当前正在执行的阶段？
A: 查看响应中的 `workflow.stages[].status.phase`，值为 `Running` 的即为当前阶段

### Q6: 时间格式是什么？
A: ISO 8601 格式（UTC 时区），例如：`2026-01-26T14:30:00Z`

### Q7: 可以同时执行多个流水线吗？
A: 可以，每次执行都会创建独立的执行实例

### Q8: 模板更新后，历史执行会受影响吗？
A: 不会，每次执行时会保存模板快照，历史执行仍显示当时的配置

---

**文档版本**: v1.0
**最后更新**: 2026-01-26
