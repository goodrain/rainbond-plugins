# Gray Release 任务使用指南

## 概述

Gray Release（灰度发布）任务用于在 Rainbond 平台上执行应用灰度发布，通过按比例分配流量实现平滑升级。

### 功能特性

- 支持自定义灰度比例（0-100%）
- 自动创建并启动灰度应用
- 灵活的域名流量分配
- 支持从云端市场安装模板
- 自动生成灰度应用名称：`{原应用名}-gray`

## 环境变量配置

灰度发布任务需要配置 Rainbond API 访问凭证，通过环境变量传递（由 Operator 注入）：

| 环境变量 | 说明 | 示例 |
|---------|------|------|
| `RAINBOND_API_URL` | Rainbond API 地址 | `http://rainbond-console:8080` |
| `RAINBOND_API_TOKEN` | API 认证 Token | `your-api-token-here` |

## 灰度发布配置

### 基本配置示例

```json
{
  "type": "gray-release",
  "name": "30% 灰度发布",
  "config": {
    "team_id": "team-abc",
    "region_name": "rainbond",
    "app_id": 123,
    "template_id": "app-template-uuid",
    "domain_name": "www.example.com",
    "gray_ratio": 30
  }
}
```

### 配置参数说明

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| `team_id` | string | 是 | 团队 ID |
| `region_name` | string | 是 | 集群名称 |
| `app_id` | int | 是 | 原应用 ID |
| `template_id` | string | 是 | 应用模板 ID |
| `domain_name` | string | 是 | 需要灰度的域名 |
| `gray_ratio` | int | 是 | 灰度比例（0-100） |
| `market_name` | string | 否 | 市场名称（从云端安装时必填） |
| `install_from_cloud` | bool | 否 | 是否从云端市场安装，默认 false |

### 灰度比例说明

- `gray_ratio: 30` 表示 30% 流量到灰度应用，70% 流量到原应用
- `gray_ratio: 0` 不创建灰度，所有流量到原应用
- `gray_ratio: 100` 全量灰度，所有流量到灰度应用
- 灰度应用会自动安装并启动

## 使用场景

### 1. 小规模灰度测试

先对少量用户进行灰度测试：

```json
{
  "type": "gray-release",
  "name": "10% 灰度测试",
  "config": {
    "team_id": "team-abc",
    "region_name": "rainbond",
    "app_id": 123,
    "template_id": "app-v2-template",
    "domain_name": "www.example.com",
    "gray_ratio": 10
  }
}
```

### 2. 逐步扩大灰度范围

先小比例灰度，观察后逐步扩大：

```json
{
  "name": "逐步灰度发布流水线",
  "stages": [
    {
      "name": "灰度阶段1",
      "tasks": [
        {
          "type": "gray-release",
          "name": "10% 灰度",
          "config": {
            "team_id": "team-abc",
            "region_name": "rainbond",
            "app_id": 123,
            "template_id": "app-v2-template",
            "domain_name": "www.example.com",
            "gray_ratio": 10
          }
        }
      ]
    },
    {
      "name": "灰度阶段2",
      "tasks": [
        {
          "type": "gray-release",
          "name": "30% 灰度",
          "config": {
            "team_id": "team-abc",
            "region_name": "rainbond",
            "app_id": 123,
            "template_id": "app-v2-template",
            "domain_name": "www.example.com",
            "gray_ratio": 30
          }
        }
      ]
    },
    {
      "name": "灰度阶段3",
      "tasks": [
        {
          "type": "gray-release",
          "name": "50% 灰度",
          "config": {
            "team_id": "team-abc",
            "region_name": "rainbond",
            "app_id": 123,
            "template_id": "app-v2-template",
            "domain_name": "www.example.com",
            "gray_ratio": 50
          }
        }
      ]
    }
  ]
}
```

### 3. 从云端市场安装灰度

```json
{
  "type": "gray-release",
  "name": "云端模板灰度",
  "config": {
    "team_id": "team-abc",
    "region_name": "rainbond",
    "app_id": 123,
    "template_id": "cloud-app-template",
    "domain_name": "www.example.com",
    "gray_ratio": 20,
    "market_name": "rainbond-cloud-market",
    "install_from_cloud": true
  }
}
```

## 完整流水线示例

### 灰度发布流水线（带通知）

```json
{
  "name": "灰度发布流水线",
  "description": "30% 灰度发布并发送通知",
  "stages": [
    {
      "name": "灰度发布阶段",
      "taskLayout": "serial",
      "tasks": [
        {
          "type": "notification",
          "name": "灰度开始通知",
          "config": {
            "channel": "lark",
            "lark": {
              "receive_id_type": "chat_id",
              "receive_id": "oc_xxxxx",
              "msg_type": "text",
              "content": "{\"text\":\"🚀 开始灰度发布...\\n比例：30%\"}"
            }
          }
        },
        {
          "type": "gray-release",
          "name": "执行灰度发布",
          "config": {
            "team_id": "team-abc",
            "region_name": "rainbond",
            "app_id": 123,
            "template_id": "app-template-v2",
            "domain_name": "www.example.com",
            "gray_ratio": 30
          }
        },
        {
          "type": "notification",
          "name": "灰度成功通知",
          "config": {
            "channel": "lark",
            "lark": {
              "receive_id_type": "chat_id",
              "receive_id": "oc_xxxxx",
              "msg_type": "post",
              "content": "{\"zh_cn\":{\"title\":\"✅ 灰度发布成功\",\"content\":[[{\"tag\":\"text\",\"text\":\"灰度比例：30%\\n原应用权重：70%\\n灰度应用权重：30%\\n\"},{\"tag\":\"a\",\"text\":\"查看控制台\",\"href\":\"https://console.rainbond.com\"}]]}}"
            }
          }
        }
      ]
    }
  ]
}
```

## 返回结果说明

### 成功响应

```json
{
  "code": 200,
  "msg": "success",
  "msg_show": "灰度发布创建成功",
  "bean": {
    "gray_app_id": 456,
    "gray_app_name": "myapp-gray",
    "original_app_weight": 70,
    "gray_app_weight": 30
  }
}
```

### 字段说明

| 字段 | 说明 |
|------|------|
| `gray_app_id` | 灰度应用 ID |
| `gray_app_name` | 灰度应用名称（自动生成） |
| `original_app_weight` | 原应用权重（流量百分比） |
| `gray_app_weight` | 灰度应用权重（流量百分比） |

## 错误处理

### 常见错误

#### 1. 环境变量未配置

**错误信息**：
```
RAINBOND_API_URL environment variable is required
```

**解决方案**：
- 确保 Operator 配置了 `RAINBOND_API_URL` 环境变量
- 检查 Rainbond API 地址是否正确

#### 2. 灰度比例超出范围

**错误信息**：
```
gray_ratio must be between 0 and 100
```

**解决方案**：
- 确保 `gray_ratio` 值在 0-100 之间

#### 3. 域名已绑定其他服务

**错误信息**：
```
API error: code=400, msg=domain already bound, msg_show=该域名已绑定其他服务
```

**解决方案**：
- 一个域名只能绑定一个服务
- 如需灰度多个域名，请分别创建灰度发布任务
- 或先解除原域名绑定

#### 4. 云端安装缺少市场名称

**错误信息**：
```
market_name is required when install_from_cloud is true
```

**解决方案**：
- 从云端市场安装时，必须填写 `market_name` 参数

#### 5. API 认证失败

**错误信息**：
```
API error: code=401, msg=unauthorized
```

**解决方案**：
- 检查 `RAINBOND_API_TOKEN` 是否正确
- 确认 Token 未过期

## 最佳实践

### 1. 灰度策略

- **小步快跑**：先小比例灰度（5-10%），观察后逐步扩大
- **分批灰度**：可以将用户分组，按批次进行灰度
- **监控观察**：灰度期间密切关注应用监控指标
- **快速回滚**：准备好回滚方案，出现问题及时回滚

### 2. 灰度比例建议

| 场景 | 推荐比例 |
|------|---------|
| 首次灰度 | 5-10% |
| 稳定版本小改动 | 20-30% |
| 重要版本升级 | 10-50%（分阶段） |
| 全量发布前验证 | 80-100% |

### 3. 域名管理

- **独立域名**：灰度使用独立域名，避免相互影响
- **权重调整**：根据实际情况调整灰度比例
- **DNS 切换**：确认稳定后，切换 DNS 到新版本

### 4. 监控和日志

- **应用监控**：关注灰度应用的性能指标
- **错误日志**：及时发现并处理错误
- **用户反馈**：收集灰度用户的反馈意见

## 任务别名

## 继续灰度任务

继续灰度任务用于调整已存在灰度应用的灰度比例，实现逐步扩大或缩小灰度范围。

### 任务类型

- `continue-gray-release`：推荐使用，语义明确
- `continue-canary`：金丝雀继续发布别名

### 环境变量配置

继续灰度任务需要额外的 Pipeline API 配置：

| 环境变量 | 说明 | 示例 |
|---------|------|------|
| `RAINBOND_API_URL` | Rainbond API 地址 | `http://rainbond-console:8080` |
| `RAINBOND_API_TOKEN` | Rainbond API 认证 Token | `your-rainbond-token` |
| `PIPELINE_API_URL` | Pipeline API 地址 | `http://rbd-pipeline-api:8080` |
| `PIPELINE_API_TOKEN` | Pipeline API 认证 Token | `your-pipeline-token` |

### 基本配置示例

```json
{
  "type": "continue-gray-release",
  "name": "扩大灰度到50%",
  "config": {
    "team_id": "team-abc",
    "region_name": "rainbond",
    "app_id": 123,
    "domain_name": "www.example.com",
    "new_gray_ratio": 50
  }
}
```

### 配置参数说明

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| `team_id` | string | 是 | 团队 ID |
| `region_name` | string | 是 | 集群名称 |
| `app_id` | int | 是 | 原应用 ID（不是灰度应用 ID） |
| `domain_name` | string | 是 | 域名 |
| `new_gray_ratio` | int | 是 | 新的灰度比例（0-100） |

### 使用场景

#### 1. 逐步扩大灰度

```json
{
  "name": "分阶段灰度发布",
  "stages": [
    {
      "name": "第一阶段",
      "tasks": [
        {
          "type": "gray-release",
          "name": "10% 灰度",
          "config": {
            "team_id": "team-abc",
            "region_name": "rainbond",
            "app_id": 123,
            "template_id": "app-v2-template",
            "domain_name": "www.example.com",
            "gray_ratio": 10
          }
        }
      ]
    },
    {
      "name": "第二阶段",
      "tasks": [
        {
          "type": "continue-gray-release",
          "name": "扩大到30%",
          "config": {
            "team_id": "team-abc",
            "region_name": "rainbond",
            "app_id": 123,
            "domain_name": "www.example.com",
            "new_gray_ratio": 30
          }
        }
      ]
    },
    {
      "name": "第三阶段",
      "tasks": [
        {
          "type": "continue-gray-release",
          "name": "扩大到50%",
          "config": {
            "team_id": "team-abc",
            "region_name": "rainbond",
            "app_id": 123,
            "domain_name": "www.example.com",
            "new_gray_ratio": 50
          }
        }
      ]
    }
  ]
}
```

#### 2. 缩小灰度（回滚）

```json
{
  "type": "continue-gray-release",
  "name": "缩小灰度到10%",
  "config": {
    "team_id": "team-abc",
    "region_name": "rainbond",
    "app_id": 123,
    "domain_name": "www.example.com",
    "new_gray_ratio": 10
  }
}
```

#### 3. 完全回滚（灰度比例设为0）

```json
{
  "type": "continue-gray-release",
  "name": "完全回滚",
  "config": {
    "team_id": "team-abc",
    "region_name": "rainbond",
    "app_id": 123,
    "domain_name": "www.example.com",
    "new_gray_ratio": 0
  }
}
```

#### 4. 全量发布（灰度比例设为100）

```json
{
  "type": "continue-gray-release",
  "name": "全量发布",
  "config": {
    "team_id": "team-abc",
    "region_name": "rainbond",
    "app_id": 123,
    "domain_name": "www.example.com",
    "new_gray_ratio": 100
  }
}
```

### 执行流程

1. 调用 Rainbond API 调整灰度比例
2. 调用 Pipeline API 更新灰度记录（自动）
3. 输出调整结果

### 注意事项

- **必须先有灰度应用**：执行继续灰度任务前，必须已经存在灰度应用
- **使用原应用 ID**：配置中的 `app_id` 是原应用的 ID，不是灰度应用的 ID
- **自动查询记录**：任务会自动查询 Pipeline API 中的灰度记录
- **幂等性**：重复执行相同比例的调整任务不会报错

## 灰度发布任务别名

灰度发布任务支持以下类型标识：

- `gray-release`：推荐使用，语义明确
- `canary`：金丝雀发布别名

两者功能完全相同，使用任一标识均可：

```json
{
  "type": "canary",
  "config": { ... }
}
```

或

```json
{
  "type": "gray-release",
  "config": { ... }
}
```

## 继续灰度任务别名

继续灰度任务也支持别名：

- `continue-gray-release`：推荐使用
- `continue-canary`：金丝雀继续发布别名

## 灰度回滚任务

灰度回滚任务用于将灰度发布回滚到原始版本,取消灰度发布。这是一个独立的任务类型。

### 任务类型

- `gray-rollback`：灰度回滚（推荐）

### 基本配置示例

```json
{
  "type": "gray-rollback",
  "name": "回滚灰度发布",
  "config": {
    "team_id": "team-abc",
    "region_name": "rainbond",
    "app_id": 123,
    "template_id": "gr8cb2e1"
  }
}
```

### 配置参数说明

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| `team_id` | string | 是 | 团队 ID |
| `region_name` | string | 是 | 集群名称 |
| `app_id` | int | 是 | 原应用 ID |
| `template_id` | string | 是 | 应用模板 ID (group_key) |

### 回滚操作说明

执行回滚时系统会：

1. 将流量 100% 切回原始服务
2. 删除所有新版本组件
3. 删除新版本自动创建的路由
4. 将灰度发布记录状态标记为"已取消"

### 使用场景

#### 1. 发现问题立即回滚

```json
{
  "type": "gray-rollback",
  "name": "紧急回滚",
  "config": {
    "team_id": "team-abc",
    "region_name": "rainbond",
    "app_id": 123,
    "template_id": "gr8cb2e1"
  }
}
```

#### 2. 灰度发布流水线中包含回滚任务

```json
{
  "name": "灰度发布流水线（带回滚）",
  "stages": [
    {
      "name": "灰度发布",
      "tasks": [
        {
          "type": "grayscale",
          "name": "10% 灰度",
          "config": {
            "taskType": "first",
            "team_id": "team-abc",
            "region_name": "rainbond",
            "app_id": 123,
            "template_id": "app-v2-template",
            "domain_name": "www.example.com",
            "gray_ratio": 10
          }
        }
      ]
    },
    {
      "name": "观察期",
      "tasks": [
        {
          "type": "approval",
          "name": "人工确认"
        }
      ]
    },
    {
      "name": "回滚或扩大",
      "tasks": [
        {
          "type": "gray-rollback",
          "name": "回滚（如果需要）",
          "config": {
            "team_id": "team-abc",
            "region_name": "rainbond",
            "app_id": 123,
            "template_id": "gr8cb2e1"
          }
        }
      ]
    }
  ]
}
```

### 返回结果说明

#### 成功响应

```json
{
  "code": 200,
  "msg": "success",
  "msg_show": "灰度回滚成功",
  "bean": {
    "app_id": 42,
    "app_name": "测试",
    "domain_name": "gr8cb2e1-5000-default.172.31.16.5.nip.io-ps-s",
    "deleted_service_count": 1
  }
}
```

#### 字段说明

| 字段 | 说明 |
|------|------|
| `app_id` | 应用 ID |
| `app_name` | 应用名称 |
| `domain_name` | 域名 |
| `deleted_service_count` | 删除的服务数量 |

### 错误处理

#### 1. 未找到灰度发布记录

**错误信息**：
```
API error: code=404, msg_show=未找到应用 42 模板 gr8cb2e1 的活跃灰度发布记录
```

**解决方案**：
- 确认 `template_id` 是否正确
- 确认该应用是否有活跃的灰度发布
- 检查灰度发布是否已经被回滚或完成

#### 2. 原始服务不存在

**错误信息**：
```
API error: code=404, msg_show=原始服务不存在
```

**解决方案**：
- 确认原始服务未被删除
- 如果原始服务已删除,需要手动清理灰度资源

#### 3. 数据中心不存在

**错误信息**：
```
API error: code=404, msg_show=数据中心不存在
```

**解决方案**：
- 确认 `region_name` 是否正确
- 检查数据中心是否可用

### 注意事项

- 只能回滚状态为 "active"（灰度中）的灰度发布
- 回滚操作会删除所有新版本组件，且不可恢复
- 如果原始服务已被删除，回滚会失败
- 回滚成功后，灰度发布记录状态变为 "cancelled"，无法再次操作

## 统一的灰度任务类型

从版本 v1.1 开始，推荐使用统一的 `grayscale` 任务类型，通过 `taskType` 参数区分首次灰度和后续灰度：

### 首次灰度发布

```json
{
  "type": "grayscale",
  "name": "首次灰度发布",
  "config": {
    "taskType": "first",
    "team_id": "team-abc",
    "region_name": "rainbond",
    "app_id": 123,
    "template_id": "app-v2-template",
    "domain_name": "www.example.com",
    "gray_ratio": 30
  }
}
```

### 后续灰度（调整比例）

```json
{
  "type": "grayscale",
  "name": "调整灰度比例",
  "config": {
    "taskType": "subsequent",
    "team_id": "team-abc",
    "region_name": "rainbond",
    "app_id": 123,
    "domain_name": "www.example.com",
    "gray_ratio": 50
  }
}
```

**注意**: 灰度回滚使用独立的 `gray-rollback` 任务类型（见上文）。

## 相关文档

- [Rainbond 灰度发布文档](https://www.rainbond.com/docs/user-manual/app-manage/app-gray-release)
- [任务类型实现状态](../../rbd-pipeline-api/TASK_TYPES_STATUS.md)
- [Operator 配置指南](../../rbd-pipeline-operator/RAINBOND_API_CONFIG.md)
- [Notification 任务使用指南](./NOTIFICATION_TASK_USAGE.md)
