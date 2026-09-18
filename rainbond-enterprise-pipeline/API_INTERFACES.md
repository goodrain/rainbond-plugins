# API 接口说明文档

## 接口分组

### 1. 健康检查

#### 健康检查
```
GET /health
```
**功能：** 检查 API 服务的健康状态
**返回：** `{"status": "healthy", "service": "rbd-pipeline-api", "version": "1.0.0"}`

---

## 2. 流水线模板管理

### 2.1 创建流水线模板（画板配置）
```
POST /api/v1/workflows/templates
```
**功能：**
- 接收前端画板配置，包含流水线主体（stages）和触发器配置（triggers）
- 流水线主体存储到 `workflow_templates` 表
- 触发器配置解析后单独存储到 `triggers` 表

**请求体：**
```json
{
  "name": "生产环境部署",
  "description": "自动化部署微服务应用到生产环境",
  "stages": [
    {
      "name": "开发环境部署",
      "taskLayout": "parallel",
      "tasks": [...]
    }
  ],
  "triggers": [
    {
      "type": "schedule",
      "name": "每日定时",
      "enabled": true,
      "config": {
        "cron": "0 2 * * *",
        "timezone": "Asia/Shanghai"
      }
    }
  ]
}
```

**返回：** 模板信息（不包含 triggers，需要单独查询）

---

### 2.2 查询流水线模板列表
```
GET /api/v1/workflows/templates?page=1&pageSize=20&name=关键字
```
**功能：**
- 支持分页查询
- 支持按名称筛选
- 返回模板列表，不包含 triggers（需要单独查询）

**查询参数：**
- `page` - 页码（默认：1）
- `pageSize` - 每页数量（默认：20）
- `name` - 按名称筛选（可选）

---

### 2.3 查询流水线模板详情
```
GET /api/v1/workflows/templates/{uuid}
```
**功能：**
- 根据模板 UUID 查询详细信息
- 返回模板配置（stages），不包含 triggers（需要单独查询）

**路径参数：**
- `uuid` - 模板 UUID

---

### 2.4 更新流水线模板（画板配置）
```
PUT /api/v1/workflows/templates/{uuid}
```
**功能：**
- 更新模板主体（stages）和触发器配置（triggers）
- 会删除旧的触发器配置，重新创建新的触发器

**路径参数：**
- `uuid` - 模板 UUID

**请求体：** 同创建接口

---

### 2.5 删除流水线模板
```
DELETE /api/v1/workflows/templates/{uuid}
```
**功能：**
- 软删除模板
- 关联的触发器会自动级联删除

**路径参数：**
- `uuid` - 模板 UUID

---

### 2.6 从 YAML 导入流水线模板
```
POST /api/v1/workflows/templates/import
Content-Type: text/yaml
```
**功能：**
- 从 YAML 格式导入模板配置
- 支持包含 stages 和 triggers 的完整配置

**请求体：** YAML 格式的模板配置

---

### 2.7 导出流水线模板为 YAML
```
GET /api/v1/workflows/templates/{uuid}/export
```
**功能：**
- 导出模板配置为 YAML 格式
- 包含 stages 和 triggers 的完整配置

**路径参数：**
- `uuid` - 模板 UUID

**返回：** YAML 格式的模板配置

---

## 3. 流水线执行管理

### 3.1 触发流水线执行（核心改造：不需要任何参数）
```
POST /api/v1/workflows/templates/{uuid}/execute
```
**功能：**
- 直接从模板读取配置，创建 Kubernetes Workflow CR 资源
- **不需要传入任何请求体参数**
- 返回执行 ID（与 CR 名称相同）

**执行流程：**
1. 从 `workflow_templates` 表读取模板配置
2. 转换为 Kubernetes Workflow CR Spec 格式
3. 调用 K8s API 创建 Workflow CR
4. 记录执行历史到 `workflow_executions` 表
5. Operator 监听 CR 并创建 Executor Job 执行流水线

**路径参数：**
- `uuid` - 模板 UUID

**返回：**
```json
{
  "code": 200,
  "data": {
    "executionId": "workflow-exec-wf-tpl-1a2b3c4d-20240115-143000",
    "workflowCrName": "workflow-exec-wf-tpl-1a2b3c4d-20240115-143000",
    "status": "Pending"
  }
}
```

---

### 3.2 查询流水线执行历史
```
GET /api/v1/workflows/templates/{uuid}/executions?page=1&pageSize=20
```
**功能：**
- 查询指定模板的执行历史记录
- 支持分页查询

**路径参数：**
- `uuid` - 模板 UUID

**查询参数：**
- `page` - 页码（默认：1）
- `pageSize` - 每页数量（默认：20）

---

### 3.3 查询流水线执行详情
```
GET /api/v1/workflows/executions/{executionId}
```
**功能：**
- 根据执行 ID（即 Workflow CR 名称）查询执行详情
- 可用于实时监控执行状态

**路径参数：**
- `executionId` - 执行 ID（Workflow CR 名称）

---

### 3.4 取消流水线执行
```
POST /api/v1/workflows/executions/{executionId}/cancel
```
**功能：**
- 更新 Kubernetes Workflow CR 的 `cancelled` 字段为 `true`
- Operator 监听到变化后会停止执行

**路径参数：**
- `executionId` - 执行 ID（Workflow CR 名称）

---

### 3.5 获取流水线执行日志
```
GET /api/v1/workflows/executions/{executionId}/logs?follow=true
```
**功能：**
- 获取流水线执行日志（实时或历史）
- `follow=true`: 实时流式日志（Server-Sent Events）
- `follow=false`: 历史日志

**路径参数：**
- `executionId` - 执行 ID（Workflow CR 名称）

**查询参数：**
- `follow` - 是否实时流式输出（默认：false）

**状态：** TODO: Sprint 4 实现

---

## 4. 触发器管理

### 4.1 查询模板的触发器列表
```
GET /api/v1/workflows/templates/{uuid}/triggers
```
**功能：**
- 查询指定模板的所有触发器配置
- 返回触发器列表（包含定时器、webhook等配置）

**路径参数：**
- `uuid` - 模板 UUID

**说明：**
- 触发器的创建、更新、删除都通过流水线模板接口完成
- 创建模板时在 `triggers` 字段中定义触发器配置
- 更新模板时会删除旧触发器并重新创建
- 删除模板时触发器会自动级联删除

---

## 数据流向

### 创建模板流程
```
前端画板
   ↓
POST /api/v1/workflows/templates
   ↓
解析参数：
   - stages → workflow_templates 表
   - triggers → triggers 表
   ↓
返回模板 UUID
```

### 执行流水线流程
```
前端触发
   ↓
POST /api/v1/workflows/templates/{uuid}/execute
   ↓
1. 读取 workflow_templates 表
2. 转换为 K8s Workflow CR
3. 创建 CR 到 K8s
4. 记录到 workflow_executions 表
   ↓
Operator 监听 CR
   ↓
创建 Executor Job
   ↓
执行流水线
```

## 核心特性

### 1. 画板即配置
- 前端画板的配置直接对应后端存储
- 定时器作为画板的一部分统一管理
- 前后端数据模型完全一致

### 2. 执行无参数化
- 执行时不需要传入额外参数
- 完全根据模板配置执行
- 简化前端调用逻辑

### 3. 职责分离
- `workflow_templates`：存储流水线主体流程
- `triggers`：单独维护触发器配置
- `workflow_executions`：记录执行历史

### 4. K8s 原生
- 直接创建 Workflow CR 资源
- 充分利用 K8s 调度和资源管理
- Operator 负责执行逻辑

## 统一响应格式

### 成功响应
```json
{
  "code": 200,
  "data": {
    // 返回数据
  }
}
```

### 错误响应
```json
{
  "code": 400,
  "message": "错误信息"
}
```

## 常见状态码

- `200` - 成功
- `400` - 请求参数错误
- `404` - 资源不存在
- `500` - 服务器内部错误
- `501` - 功能未实现
