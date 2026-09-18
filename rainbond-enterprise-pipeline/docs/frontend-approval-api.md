# 审批任务前端对接文档

## 概述

本文档说明前端如何配置飞书原生审批任务（approval task）。

## 任务配置数据结构

### TypeScript 接口定义

```typescript
interface ApprovalTaskConfig {
  type: 'approval';
  name: string;  // 任务名称
  config: {
    approval_title: string;        // 必填，审批标题
    approval_description: string;  // 必填，审批说明
    approvers: string[];          // 必填，审批人user_id列表
    timeout?: number;             // 可选，超时时间（秒），默认3600
  };
}
```

### 字段说明

| 字段 | 类型 | 必填 | 说明 | 示例 | 默认值 |
|------|------|------|------|------|--------|
| type | string | 是 | 固定值 "approval" | "approval" | - |
| name | string | 是 | 任务显示名称 | "生产环境审批" | - |
| config.approval_title | string | 是 | 审批标题，显示在飞书审批列表 | "生产环境部署审批" | - |
| config.approval_description | string | 是 | 审批详细说明 | "应用即将部署到生产环境" | - |
| config.approvers | string[] | 是 | 审批人飞书user_id列表 | ["4c871d9g", "5d982e0h"] | - |
| config.timeout | number | 否 | 超时时间（秒） | 7200 | 3600 |

## 完整示例

### 单个审批任务

```json
{
  "type": "approval",
  "name": "生产环境审批",
  "config": {
    "approval_title": "生产环境部署审批",
    "approval_description": "灰度验证通过，请审批部署到生产环境",
    "approvers": ["4c871d9g", "5d982e0h"],
    "timeout": 3600
  }
}
```

### 完整流水线示例

```json
{
  "name": "生产环境部署流水线",
  "description": "灰度 → 审批 → 生产",
  "stages": [
    {
      "name": "部署阶段",
      "taskLayout": "serial",
      "tasks": [
        {
          "type": "deploy",
          "name": "部署到灰度环境",
          "config": {
            "team_id": "xxx",
            "region_name": "xxx",
            "app_name": "frontend-web",
            "template_id": "xxx"
          }
        },
        {
          "type": "approval",
          "name": "生产环境审批",
          "config": {
            "approval_title": "生产环境部署审批",
            "approval_description": "灰度验证通过，请审批部署到生产环境",
            "approvers": ["4c871d9g", "5d982e0h"],
            "timeout": 3600
          }
        },
        {
          "type": "deploy",
          "name": "部署到生产环境",
          "config": {
            "team_id": "xxx",
            "region_name": "xxx",
            "app_name": "frontend-web",
            "template_id": "xxx"
          }
        }
      ]
    }
  ]
}
```

## 审批状态说明

审批任务在执行过程中会经历以下状态：

| 任务状态 | 说明 | 前端展示建议 | 颜色 |
|---------|------|-------------|------|
| Pending | 审批任务等待执行 | "等待中" | 灰色 |
| Running | 审批中（已发起，等待审批人处理） | "审批中" | 蓝色 |
| Succeeded | 审批通过 | "已通过" | 绿色 |
| Failed | 审批拒绝或超时 | "已拒绝/超时" | 红色 |

## 前端验证规则

### 必填字段验证

```typescript
function validateApprovalConfig(config: ApprovalTaskConfig['config']): string[] {
  const errors: string[] = [];

  // 验证审批标题
  if (!config.approval_title || config.approval_title.trim() === '') {
    errors.push('审批标题不能为空');
  }

  // 验证审批说明
  if (!config.approval_description || config.approval_description.trim() === '') {
    errors.push('审批说明不能为空');
  }

  // 验证审批人列表
  if (!config.approvers || config.approvers.length === 0) {
    errors.push('至少需要一个审批人');
  }

  // 验证超时时间（如果提供）
  if (config.timeout !== undefined) {
    if (config.timeout < 60) {
      errors.push('超时时间不能少于60秒');
    }
    if (config.timeout > 86400) {
      errors.push('超时时间不能超过24小时（86400秒）');
    }
  }

  return errors;
}
```

### 使用示例

```typescript
const config = {
  approval_title: "生产环境部署审批",
  approval_description: "应用即将部署到生产环境",
  approvers: ["4c871d9g"],
  timeout: 3600
};

const errors = validateApprovalConfig(config);
if (errors.length > 0) {
  console.error('配置验证失败:', errors);
} else {
  console.log('配置验证通过');
}
```

## UI 设计建议

### 表单字段

1. **审批标题**
   - 类型：单行文本输入框
   - 必填：是
   - 占位符："请输入审批标题"
   - 最大长度：100字符

2. **审批说明**
   - 类型：多行文本输入框
   - 必填：是
   - 占位符："请输入审批说明"
   - 最大长度：500字符
   - 行数：3-5行

3. **审批人**
   - 类型：用户选择器（支持多选）
   - 必填：是
   - 说明：需要提供飞书 user_id 选择器，或让用户手动输入
   - 建议：提供搜索功能，显示用户名称和 user_id

4. **超时时间**
   - 类型：下拉选择框或数字输入框
   - 必填：否
   - 默认值：3600（1小时）
   - 预设选项：
     - 1小时（3600秒）
     - 2小时（7200秒）
     - 4小时（14400秒）
     - 8小时（28800秒）
     - 24小时（86400秒）
   - 自定义：允许输入60-86400之间的任意值

### 状态展示

审批任务执行时的状态展示建议：

```typescript
interface ApprovalTaskStatus {
  status: 'Pending' | 'Running' | 'Succeeded' | 'Failed';
  message?: string;
  startedAt?: string;
  completedAt?: string;
}

function getStatusDisplay(status: ApprovalTaskStatus) {
  switch (status.status) {
    case 'Pending':
      return { text: '等待中', color: 'gray', icon: 'clock' };
    case 'Running':
      return { text: '审批中', color: 'blue', icon: 'loading' };
    case 'Succeeded':
      return { text: '已通过', color: 'green', icon: 'check' };
    case 'Failed':
      return { text: '已拒绝/超时', color: 'red', icon: 'close' };
  }
}
```

## 注意事项

### 1. 审批人 ID 获取

前端需要提供飞书 user_id 选择器。获取方式：
- 调用飞书通讯录 API 获取用户列表
- 或者让用户手动输入 user_id

### 2. 超时时间设置

- 最小值：60秒（1分钟）
- 最大值：86400秒（24小时）
- 默认值：3600秒（1小时）
- 建议提供预设选项，方便用户快速选择

### 3. 审批详情内容

`approval_description` 字段的内容会和以下信息一起显示在飞书审批详情中：
- 触发人：4c871d9g（当前硬编码）
- 审批标题：用户填写的 approval_title
- 审批说明：用户填写的 approval_description
- 超时时间：用户设置的 timeout

### 4. 任务执行时间

审批任务会持续运行直到：
- 审批人通过审批（任务成功）
- 审批人拒绝审批（任务失败）
- 超时（任务失败）

前端需要考虑长时间运行的展示，建议：
- 显示剩余时间倒计时
- 提供"查看审批详情"链接（跳转到飞书审批应用）
- 支持取消流水线执行

### 5. 错误处理

可能的错误情况：
- 审批人 user_id 无效
- 飞书 API 调用失败
- 审批超时
- 审批被拒绝

前端应该清晰展示错误信息，帮助用户理解失败原因。

## API 响应示例

### 创建流水线成功

```json
{
  "code": 200,
  "message": "success",
  "data": {
    "workflow_id": "workflow-xxx",
    "execution_id": "exec-xxx"
  }
}
```

### 查询审批任务状态

```json
{
  "code": 200,
  "message": "success",
  "data": {
    "task_status": "Running",
    "task_message": "Approval pending... (remaining: 3456s)",
    "started_at": "2026-03-10T10:00:00Z"
  }
}
```

## 常见问题

### Q1: 如何获取审批人的 user_id？

A: 需要调用飞书通讯录 API 或让用户手动输入。当前版本暂时使用硬编码的 user_id。

### Q2: 审批超时后会发生什么？

A: 审批任务会失败，流水线终止执行，不会继续执行后续任务。

### Q3: 可以支持多个审批人吗？

A: 可以。`approvers` 字段是数组，支持多个审批人。当前实现中，任意一人通过即可（OR 策略）。

### Q4: 审批人在哪里处理审批？

A: 审批人会在飞书原生审批应用中收到审批通知，并在飞书中处理审批。

### Q5: 如何查看审批详情？

A: 可以在飞书审批应用中查看，或者通过流水线执行日志查看审批实例 ID。

## 更新日志

- 2026-03-10: 初始版本，支持基本审批功能
