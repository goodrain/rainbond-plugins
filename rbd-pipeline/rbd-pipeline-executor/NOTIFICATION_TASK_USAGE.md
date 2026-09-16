# Notification 任务使用指南

## 概述

Notification 任务用于在流水线执行过程中发送通知消息，支持多种通知渠道：
- ✅ **飞书/Lark**：已实现
- ⚠️ **钉钉（DingTalk）**：待实现
- ⚠️ **企业微信（WeCom）**：待实现
- ⚠️ **Slack**：待实现
- ⚠️ **邮件（Email）**：待实现

## 环境变量配置

### 飞书/Lark 配置

飞书应用凭证通过环境变量传递（由 Operator 注入）：

| 环境变量 | 说明 | 示例 |
|---------|------|------|
| `LARK_APP_ID` | 飞书应用 App ID | `cli_a1234567890abcde` |
| `LARK_APP_SECRET` | 飞书应用 App Secret | `xxxxxxxxxxxxx` |

## 飞书通知配置

### 基本配置示例

```json
{
  "type": "notification",
  "name": "发送飞书通知",
  "config": {
    "channel": "lark",
    "lark": {
      "receive_id_type": "open_id",
      "receive_id": "ou_620e37f65401f954afff4450b521f469",
      "msg_type": "text",
      "content": "{\"text\":\"部署成功！版本：v1.0.0\"}"
    }
  }
}
```

### 配置参数说明

#### 通用参数

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| `channel` | string | 是 | 通知渠道：`lark`, `dingtalk`, `wecom`, `slack`, `email` |

#### 飞书通知参数 (lark)

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| `receive_id_type` | string | 是 | 接收者 ID 类型：`open_id`, `user_id`, `union_id`, `email`, `chat_id` |
| `receive_id` | string | 二选一 | 单个接收者 ID（用户或群聊） |
| `receive_ids` | array | 二选一 | 多个接收者 ID 列表，支持批量发送 |
| `msg_type` | string | 是 | 消息类型：`text`, `post`, `image`, `interactive`, `share_chat`, `share_user` |
| `content` | string | 是 | 消息内容（JSON 字符串） |
| `uuid` | string | 否 | 消息 UUID（用于防重，可选） |

**注意**：
- `receive_id` 和 `receive_ids` 二选一，优先使用 `receive_ids`
- 使用 `receive_ids` 时，消息会逐个发送给所有接收者
- 如果某个接收者发送失败，不影响其他接收者，最后返回失败列表

### 接收者 ID 类型说明

#### 1. open_id（推荐）
飞书用户的 open_id，应用维度唯一。

```json
{
  "receive_id_type": "open_id",
  "receive_id": "ou_620e37f65401f954afff4450b521f469"
}
```

#### 2. user_id
飞书用户的 user_id，租户内唯一。

```json
{
  "receive_id_type": "user_id",
  "receive_id": "f7cb4e12"
}
```

#### 3. union_id
飞书用户的 union_id，企业维度唯一。

```json
{
  "receive_id_type": "union_id",
  "receive_id": "on_8ed6aa67826108097d9ee143816345"
}
```

#### 4. email
通过邮箱发送（需要用户绑定邮箱）。

```json
{
  "receive_id_type": "email",
  "receive_id": "user@example.com"
}
```

#### 5. chat_id
群聊 ID（发送到群聊）。

```json
{
  "receive_id_type": "chat_id",
  "receive_id": "oc_f5b1a7eb27ae2c7b6adc2a74faf339ff"
}
```

### 多接收者配置

支持一次任务发送给多个用户，使用 `receive_ids` 数组配置：

#### 单个接收者（旧配置，仍然支持）

```json
{
  "channel": "lark",
  "lark": {
    "receive_id_type": "open_id",
    "receive_id": "ou_620e37f65401f954afff4450b521f469",
    "msg_type": "text",
    "content": "{\"text\":\"部署成功！\"}"
  }
}
```

#### 多个接收者（推荐）

```json
{
  "channel": "lark",
  "lark": {
    "receive_id_type": "open_id",
    "receive_ids": [
      "ou_620e37f65401f954afff4450b521f469",
      "ou_7dab8a3d3cdcc9da365777c7ad535d62",
      "ou_8e9f1b4c5def0ab456888d8be6426e73"
    ],
    "msg_type": "text",
    "content": "{\"text\":\"部署成功！\"}"
  }
}
```

#### 发送到多个群聊

```json
{
  "channel": "lark",
  "lark": {
    "receive_id_type": "chat_id",
    "receive_ids": [
      "oc_f5b1a7eb27ae2c7b6adc2a74faf339ff",
      "oc_a2b3c4d5e6f7890abcdef1234567890a"
    ],
    "msg_type": "text",
    "content": "{\"text\":\"生产环境部署成功！\"}"
  }
}
```

#### 混合使用（通过邮箱发送给多人）

```json
{
  "channel": "lark",
  "lark": {
    "receive_id_type": "email",
    "receive_ids": [
      "alice@example.com",
      "bob@example.com",
      "charlie@example.com"
    ],
    "msg_type": "text",
    "content": "{\"text\":\"部署完成通知\"}"
  }
}
```

**工作机制**：
- 消息会逐个发送给列表中的每个接收者
- 每个接收者独立发送，互不影响
- 如果某个接收者发送失败，会记录日志并继续发送给其他接收者
- 最后统计成功和失败的数量
- 如果有任何失败，任务会返回错误并列出失败的接收者

## 消息类型示例

### 1. 文本消息 (text)

最简单的消息类型，纯文本内容。

```json
{
  "type": "notification",
  "name": "部署成功通知",
  "config": {
    "channel": "lark",
    "lark": {
      "receive_id_type": "open_id",
      "receive_id": "ou_620e37f65401f954afff4450b521f469",
      "msg_type": "text",
      "content": "{\"text\":\"✅ 生产环境部署成功！\\n版本：v1.2.3\\n时间：2026-01-28 16:00:00\"}"
    }
  }
}
```

### 2. 富文本消息 (post)

支持格式化的富文本内容。

```json
{
  "type": "notification",
  "name": "详细部署报告",
  "config": {
    "channel": "lark",
    "lark": {
      "receive_id_type": "chat_id",
      "receive_id": "oc_f5b1a7eb27ae2c7b6adc2a74faf339ff",
      "msg_type": "post",
      "content": "{\"zh_cn\":{\"title\":\"生产环境部署报告\",\"content\":[[{\"tag\":\"text\",\"text\":\"✅ 部署成功\\n\"},{\"tag\":\"text\",\"text\":\"应用：前端服务\\n\",\"style\":[\"bold\"]},{\"tag\":\"text\",\"text\":\"版本：v1.2.3\\n\"},{\"tag\":\"a\",\"text\":\"查看详情\",\"href\":\"https://console.rainbond.com/apps/123\"}]]}}"
    }
  }
}
```

### 3. 交互式卡片消息 (interactive)

带按钮的交互式消息。

```json
{
  "type": "notification",
  "name": "审批通知",
  "config": {
    "channel": "lark",
    "lark": {
      "receive_id_type": "open_id",
      "receive_id": "ou_620e37f65401f954afff4450b521f469",
      "msg_type": "interactive",
      "content": "{\"config\":{\"wide_screen_mode\":true},\"elements\":[{\"tag\":\"div\",\"text\":{\"tag\":\"lark_md\",\"content\":\"**生产环境部署申请**\\n\\n申请人：张三\\n版本：v1.2.3\\n时间：2026-01-28 16:00:00\"}},{\"tag\":\"action\",\"actions\":[{\"tag\":\"button\",\"text\":{\"tag\":\"plain_text\",\"content\":\"批准\"},\"type\":\"primary\",\"value\":{\"key\":\"approve\"}},{\"tag\":\"button\",\"text\":{\"tag\":\"plain_text\",\"content\":\"拒绝\"},\"type\":\"danger\",\"value\":{\"key\":\"reject\"}}]}]}"
    }
  }
}
```

## 完整流水线示例

### 部署通知流水线

```json
{
  "name": "生产环境部署流水线（带通知）",
  "description": "部署并发送飞书通知",
  "stages": [
    {
      "name": "部署阶段",
      "taskLayout": "serial",
      "tasks": [
        {
          "type": "notification",
          "name": "开始部署通知",
          "config": {
            "channel": "lark",
            "lark": {
              "receive_id_type": "chat_id",
              "receive_id": "oc_xxxxx",
              "msg_type": "text",
              "content": "{\"text\":\"🚀 开始部署生产环境...\"}"
            }
          }
        },
        {
          "type": "deploy",
          "name": "部署应用",
          "config": {
            "team_id": "team-123",
            "region_name": "default",
            "app_id": 456,
            "template_id": "app-template-uuid",
            "template_version": "v1.0.0",
            "is_deploy": true
          }
        },
        {
          "type": "notification",
          "name": "部署成功通知",
          "config": {
            "channel": "lark",
            "lark": {
              "receive_id_type": "chat_id",
              "receive_id": "oc_xxxxx",
              "msg_type": "post",
              "content": "{\"zh_cn\":{\"title\":\"✅ 部署成功\",\"content\":[[{\"tag\":\"text\",\"text\":\"应用：生产应用\\n版本：v1.0.0\\n\"},{\"tag\":\"a\",\"text\":\"查看控制台\",\"href\":\"https://console.rainbond.com\"}]]}}"
            }
          }
        }
      ]
    }
  ]
}
```

### 并行通知多个渠道

```json
{
  "name": "多渠道通知",
  "stages": [
    {
      "name": "通知阶段",
      "taskLayout": "parallel",
      "tasks": [
        {
          "type": "notification",
          "name": "飞书通知",
          "config": {
            "channel": "lark",
            "lark": {
              "receive_id_type": "chat_id",
              "receive_id": "oc_xxxxx",
              "msg_type": "text",
              "content": "{\"text\":\"部署完成\"}"
            }
          }
        },
        {
          "type": "notification",
          "name": "钉钉通知（待实现）",
          "config": {
            "channel": "dingtalk",
            "dingtalk": {
              "webhook_url": "https://oapi.dingtalk.com/robot/send?access_token=xxx",
              "msg_type": "text",
              "content": "{\"content\":\"部署完成\"}"
            }
          }
        }
      ]
    }
  ]
}
```

## 获取飞书接收者 ID

### 获取用户 open_id

1. 使用飞书 API 获取用户信息
2. 或在飞书机器人对话中，让用户发送消息，从事件中获取 open_id

### 获取群聊 chat_id

1. 将机器人拉入群聊
2. 在飞书开放平台控制台查看群聊列表
3. 或使用 API 获取群聊列表

## 消息内容格式化技巧

### 文本消息换行

使用 `\n` 换行：

```json
{
  "content": "{\"text\":\"第一行\\n第二行\\n第三行\"}"
}
```

### 使用变量替换

支持在消息内容中使用上下文变量：

**支持的变量**：
- `${WORKFLOW_NAME}`: 流水线名称
- `${STAGE_NAME}`: 阶段名称
- `${TASK_NAME}`: 任务名称

**文本消息示例**：

```json
{
  "content": "{\"text\":\"✅ ${WORKFLOW_NAME} 执行成功！\\n阶段：${STAGE_NAME}\\n任务：${TASK_NAME}\"}"
}
```

**富文本消息示例**：

```json
{
  "content": "{\"zh_cn\":{\"title\":\"流水线执行通知\",\"content\":[[{\"tag\":\"text\",\"text\":\"流水线：${WORKFLOW_NAME}\\n\"},{\"tag\":\"text\",\"text\":\"阶段：${STAGE_NAME}\\n\"},{\"tag\":\"text\",\"text\":\"任务：${TASK_NAME}\\n\"},{\"tag\":\"text\",\"text\":\"状态：成功\",\"style\":[\"bold\"]}]]}}"
}
```

**完整示例**：

```yaml
- name: 部署成功通知
  type: notification
  config:
    channel: lark
    receive_id_type: chat_id
    receive_id: oc_xxxxx
    msg_type: text
    content: '{"text":"✅ 部署完成\n流水线：${WORKFLOW_NAME}\n阶段：${STAGE_NAME}\n任务：${TASK_NAME}"}'
```

**实际发送的消息**：
```
✅ 部署完成
流水线：生产环境部署流水线
阶段：部署阶段
任务：部署应用
```

### 添加链接

在富文本消息中添加链接：

```json
{
  "content": "{\"zh_cn\":{\"content\":[[{\"tag\":\"a\",\"text\":\"点击查看\",\"href\":\"https://example.com\"}]]}}"
}
```

## 错误处理

### 常见错误

#### 1. 飞书 API 凭证错误

**错误信息**：
```
LARK_APP_ID environment variable is required
```

**解决方案**：
- 确保 Operator 配置了 `LARK_APP_ID` 和 `LARK_APP_SECRET` 环境变量
- 检查飞书应用凭证是否正确

#### 2. 接收者不存在

**错误信息**：
```
lark API error: code=230002, msg=user not found
```

**解决方案**：
- 验证接收者 ID 是否正确
- 确认机器人与用户/群聊有互动权限

#### 3. 消息格式错误

**错误信息**：
```
lark API error: code=1248004, msg=invalid content
```

**解决方案**：
- 检查 content 是否为合法的 JSON 字符串
- 验证消息内容格式是否符合飞书规范

#### 4. 权限不足

**错误信息**：
```
lark API error: code=99991663, msg=no permission
```

**解决方案**：
- 在飞书开放平台为应用开通相关权限
- 确保应用具有 `im:message` 权限

## 使用场景示例

### 通知多个运维人员

当生产环境部署完成时，通知所有运维人员：

```json
{
  "type": "notification",
  "name": "通知运维团队",
  "config": {
    "channel": "lark",
    "lark": {
      "receive_id_type": "open_id",
      "receive_ids": [
        "ou_运维负责人",
        "ou_值班运维",
        "ou_技术经理"
      ],
      "msg_type": "post",
      "content": "{\"zh_cn\":{\"title\":\"✅ 生产环境部署成功\",\"content\":[[{\"tag\":\"text\",\"text\":\"应用：订单服务\\n版本：v2.1.0\\n时间：2026-01-30 10:00:00\\n\"},{\"tag\":\"a\",\"text\":\"查看控制台\",\"href\":\"https://console.rainbond.com/apps/123\"}]]}}"
    }
  }
}
```

### 同时通知多个群聊

部署完成后，同时通知研发群和运维群：

```json
{
  "type": "notification",
  "name": "通知多个群聊",
  "config": {
    "channel": "lark",
    "lark": {
      "receive_id_type": "chat_id",
      "receive_ids": [
        "oc_研发群",
        "oc_运维群",
        "oc_项目管理群"
      ],
      "msg_type": "text",
      "content": "{\"text\":\"🚀 订单服务 v2.1.0 已成功部署到生产环境\"}"
    }
  }
}
```

### 紧急故障通知

发生故障时，通知所有相关人员：

```json
{
  "type": "notification",
  "name": "紧急故障通知",
  "config": {
    "channel": "lark",
    "lark": {
      "receive_id_type": "open_id",
      "receive_ids": [
        "ou_技术负责人",
        "ou_运维负责人",
        "ou_值班运维1",
        "ou_值班运维2",
        "ou_开发负责人"
      ],
      "msg_type": "post",
      "content": "{\"zh_cn\":{\"title\":\"⚠️ 紧急故障通知\",\"content\":[[{\"tag\":\"text\",\"text\":\"服务：订单服务\\n状态：部署失败\\n错误：数据库连接超时\\n\",\"style\":[\"bold\"]},{\"tag\":\"text\",\"text\":\"请立即处理！\"}]]}}"
    }
  }
}
```

## 最佳实践

### 1. 分阶段通知

在流水线的关键节点发送通知：

- **开始通知**：流水线开始执行
- **进度通知**：各阶段完成情况
- **完成通知**：流水线执行结果
- **错误通知**：失败时立即通知

### 2. 消息内容设计

- **简洁明了**：关键信息优先
- **添加链接**：方便查看详情
- **使用表情**：✅ ❌ ⚠️ 🚀 等提高可读性
- **格式化输出**：使用换行、加粗等格式

### 3. 接收者管理

- **群聊通知**：团队协作使用群聊 ID
- **个人通知**：重要通知发送给负责人
- **分级通知**：根据重要程度选择接收者
- **批量通知**：使用 `receive_ids` 同时通知多个用户或群聊

### 4. 防止消息重复

使用 UUID 参数防止消息重复发送：

```json
{
  "uuid": "workflow-exec-20260128-160000"
}
```

## 安全建议

1. **凭证管理**：使用 Kubernetes Secret 管理飞书应用凭证
2. **权限控制**：最小化机器人权限范围
3. **内容审查**：避免在消息中包含敏感信息
4. **速率限制**：注意飞书 API 调用频率限制

## 相关文档

- [飞书消息发送 API 文档](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/create)
- [飞书消息卡片设计器](https://open.feishu.cn/tool/cardbuilder)
- [任务类型实现状态](../../rbd-pipeline-api/TASK_TYPES_STATUS.md)
- [Operator 配置指南](../../rbd-pipeline-operator/RAINBOND_API_CONFIG.md)
