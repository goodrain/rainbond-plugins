# Pipeline Approval Feature

## 概述

Pipeline Approval 功能允许在流水线执行过程中暂停并等待人工审批。审批通过飞书交互式卡片实现。

## 使用方法

### 配置环境变量

```bash
export LARK_APP_ID="your-app-id"
export LARK_APP_SECRET="your-app-secret"
```

### Workflow 配置示例

```yaml
apiVersion: workflow.rainbond.io/v1alpha1
kind: Workflow
metadata:
  name: example-workflow
spec:
  stages:
    - name: approval
      tasks:
        - type: approval
          name: production-approval
          config:
            channel: lark
            lark:
              receive_id_type: user_id
              approvers: ["user_id_1", "user_id_2"]
              approval_strategy: any  # or "all"
              timeout: 3600
              message:
                title: "生产环境部署审批"
                content: "请审批将应用部署到生产环境"
```

## 配置说明

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `channel` | string | 是 | 审批渠道，目前仅支持 `lark` |
| `lark.receive_id_type` | string | 是 | 接收者 ID 类型 |
| `lark.approvers` | []string | 是 | 审批人 ID 列表 |
| `lark.approval_strategy` | string | 否 | 审批策略：`any`（默认）或 `all` |
| `lark.timeout` | int | 是 | 超时时间（秒） |
| `lark.message.title` | string | 是 | 审批卡片标题 |
| `lark.message.content` | string | 是 | 审批卡片内容 |

## 审批策略

- **any**: 任意一人同意即通过，任意一人拒绝即失败
- **all**: 所有人都同意才通过，任意一人拒绝即失败

## API 端点

### POST /api/v1/approval/callback

处理飞书审批回调。

## 测试

```bash
# 测试 Executor
cd rbd-pipeline-executor
go test ./internal/executor/tasks -v -run TestApproval

# 测试 API Service
cd rbd-pipeline-api
go test ./internal/service -v -run TestApproval
```
