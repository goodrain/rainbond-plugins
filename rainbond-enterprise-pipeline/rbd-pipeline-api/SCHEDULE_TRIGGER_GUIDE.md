# 定时触发器使用指南

## 概述

定时触发器（Schedule Trigger）允许你按照 Cron 表达式定时自动执行工作流，无需手动触发。

## 功能特性

- ✅ 支持标准 Cron 表达式（支持秒级精度）
- ✅ 自动启动和管理定时任务
- ✅ 支持动态加载和更新触发器
- ✅ 详细的日志记录
- ✅ 调度器状态查询

## 配置定时触发器

### 在创建画板时配置

```json
{
  "name": "每日构建任务",
  "description": "每天凌晨2点自动构建",
  "stages": [
    {
      "name": "构建阶段",
      "taskLayout": "sequential",
      "tasks": [
        {
          "type": "shell",
          "name": "执行构建",
          "config": {
            "command": "echo Building..."
          }
        }
      ]
    }
  ],
  "triggers": [
    {
      "type": "schedule",
      "name": "每日凌晨构建",
      "enabled": true,
      "config": {
        "cron": "0 0 2 * * *",
        "timezone": "Asia/Shanghai"
      }
    }
  ]
}
```

### 触发器配置字段说明

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `type` | string | 是 | 固定为 `"schedule"` |
| `name` | string | 是 | 触发器名称，便于识别 |
| `enabled` | boolean | 是 | 是否启用（只有 `true` 时才会生效） |
| `config.cron` | string | 是 | Cron 表达式 |
| `config.timezone` | string | 否 | 时区（暂未实现，使用系统时区） |

## Cron 表达式格式

本系统使用支持秒级精度的 Cron 表达式，格式为：

```
秒 分 时 日 月 周
```

### 字段说明

| 字段 | 允许值 | 允许的特殊字符 |
|------|--------|---------------|
| 秒 | 0-59 | * / , - |
| 分 | 0-59 | * / , - |
| 时 | 0-23 | * / , - |
| 日 | 1-31 | * / , - ? |
| 月 | 1-12 或 JAN-DEC | * / , - |
| 周 | 0-6 或 SUN-SAT | * / , - ? |

### 特殊字符说明

- `*` : 匹配所有值
- `/` : 步长（例如 `*/5` 表示每5个单位）
- `,` : 列举多个值（例如 `1,3,5`）
- `-` : 范围（例如 `1-5`）
- `?` : 不指定（日和周字段可用）

### 常用 Cron 表达式示例

```bash
# 每分钟执行
0 * * * * *

# 每小时执行（整点）
0 0 * * * *

# 每天凌晨2点执行
0 0 2 * * *

# 每天凌晨2点30分执行
0 30 2 * * *

# 每周一凌晨2点执行
0 0 2 * * 1

# 每月1号凌晨2点执行
0 0 2 1 * *

# 工作日（周一到周五）每天上午9点执行
0 0 9 * * 1-5

# 每5分钟执行
0 */5 * * * *

# 每30秒执行
*/30 * * * * *

# 每小时的第15和45分钟执行
0 15,45 * * * *
```

## API 接口

### 创建带定时触发器的画板

```bash
curl -X POST http://localhost:8080/api/v1/workflows/templates \
  -H "Content-Type: application/json" \
  -d '{
    "name": "定时构建任务",
    "description": "每天凌晨自动构建",
    "stages": [...],
    "triggers": [
      {
        "type": "schedule",
        "name": "每日凌晨2点",
        "enabled": true,
        "config": {
          "cron": "0 0 2 * * *"
        }
      }
    ]
  }'
```

### 查询调度器状态

```bash
curl http://localhost:8080/api/v1/scheduler/status
```

**响应示例**：
```json
{
  "code": 0,
  "message": "success",
  "data": {
    "running": true,
    "schedule_count": 3,
    "schedules": [
      {
        "id": 1,
        "next_run": "2024-01-28T02:00:00Z",
        "prev_run": "2024-01-27T02:00:00Z"
      },
      {
        "id": 2,
        "next_run": "2024-01-28T09:00:00Z",
        "prev_run": "2024-01-27T09:00:00Z"
      }
    ]
  }
}
```

### 启用/禁用定时触发器

通过更新画板来修改触发器的 `enabled` 字段：

```bash
curl -X PUT http://localhost:8080/api/v1/workflows/templates/{uuid} \
  -H "Content-Type: application/json" \
  -d '{
    "name": "定时构建任务",
    "stages": [...],
    "triggers": [
      {
        "type": "schedule",
        "name": "每日凌晨2点",
        "enabled": false,  // 禁用触发器
        "config": {
          "cron": "0 0 2 * * *"
        }
      }
    ]
  }'
```

## 执行记录

定时触发的执行会自动保存到数据库，并标记触发来源：

```json
{
  "id": 123,
  "workflowCrName": "workflow-abc123-1706350800",
  "templateId": 5,
  "triggerType": "schedule",           // 触发类型
  "triggeredBy": "cron:0 0 2 * * *",  // 触发来源（Cron表达式）
  "phase": "Running",
  "createdAt": "2024-01-28T02:00:05Z"
}
```

### 查询定时触发的执行记录

```bash
# 查询画板的所有执行记录
curl http://localhost:8080/api/v1/workflows/templates/{uuid}/executions

# 查询单个执行详情
curl http://localhost:8080/api/v1/workflows/executions/{executionId}
```

## 工作原理

### 启动流程

```
API 服务启动
  ↓
初始化 SchedulerService
  ↓
扫描所有画板的 triggers
  ↓
找到 type="schedule" && enabled=true 的触发器
  ↓
解析 cron 表达式
  ↓
注册到 Cron 调度器
  ↓
Cron 调度器启动
  ↓
每10分钟重新加载一次（检测触发器变更）
```

### 触发流程

```
Cron 时间到达
  ↓
执行对应的任务函数
  ↓
调用 ExecuteWorkflowWithOptions
  ↓
创建 Workflow CR（Kubernetes资源）
  ↓
保存执行记录到数据库
  - triggerType: "schedule"
  - triggeredBy: "cron:{表达式}"
  ↓
Operator 监听 CR 并创建 Executor Job
  ↓
执行工作流
```

## 日志查看

启动 API 服务后，可以在日志中看到调度器的运行情况：

```log
INFO  Starting scheduler service...
INFO  Scheduled: 定时构建任务 - 每日凌晨2点 (cron: 0 0 2 * * *)
INFO  Loaded 1 schedule triggers
INFO  Scheduler service started with 1 schedules
```

当定时任务触发时：

```log
INFO  Triggered scheduled workflow: 定时构建任务 (trigger: 每日凌晨2点)
INFO  Successfully triggered workflow: 定时构建任务
```

## 注意事项

### 1. 时区问题

- 当前使用系统时区（未实现 `timezone` 配置）
- 建议在 Cron 表达式中明确时间

### 2. 调度器重启

- API 服务重启时，调度器会自动重新加载所有定时触发器
- 不会丢失任何配置

### 3. 触发器更新

- ✅ **立即生效**：创建、更新、删除、导入画板时会自动重新加载调度器
- 无需等待或重启服务
- 调度器还会每10分钟自动扫描一次（兜底机制）

### 4. 执行幂等性

- 定时触发器不会检查上次执行是否完成
- 每次到时间都会创建新的执行
- 建议设置合理的时间间隔，避免执行堆积

### 5. Cron 表达式验证

- 创建画板时会验证 Cron 表达式的语法
- 无效的表达式会在日志中警告，但不会阻止画板创建
- 建议使用在线工具验证表达式：[crontab.guru](https://crontab.guru/)

## 故障排查

### 定时任务没有触发

1. **检查触发器是否启用**
   ```bash
   curl http://localhost:8080/api/v1/workflows/templates/{uuid}
   # 查看 triggers[].enabled 是否为 true
   ```

2. **检查 Cron 表达式是否正确**
   - 查看日志是否有警告信息
   - 使用在线工具验证表达式

3. **检查调度器状态**
   ```bash
   curl http://localhost:8080/api/v1/scheduler/status
   # 查看 running 是否为 true
   # 查看 schedule_count 是否包含你的任务
   ```

4. **查看日志**
   ```bash
   # 查看 API 服务日志
   # 搜索 "Scheduled" 关键字
   # 搜索 "Triggered scheduled workflow" 关键字
   ```

### 定时任务触发了但执行失败

1. **查看执行记录**
   ```bash
   curl http://localhost:8080/api/v1/workflows/templates/{uuid}/executions
   ```

2. **查看执行日志**
   ```bash
   curl http://localhost:8080/api/v1/workflows/executions/{executionId}/logs
   ```

3. **检查 Kubernetes 资源**
   ```bash
   kubectl get workflows -n rbd-pipeline
   kubectl describe workflow {workflowCrName} -n rbd-pipeline
   ```

## 最佳实践

### 1. 合理设置执行频率

```json
// ✓ 好的做法：每天一次
"cron": "0 0 2 * * *"

// ✗ 不推荐：每秒一次（可能导致资源耗尽）
"cron": "* * * * * *"
```

### 2. 使用描述性的触发器名称

```json
// ✓ 好的做法
"name": "每日凌晨2点备份数据库"

// ✗ 不推荐
"name": "trigger1"
```

### 3. 避免在高峰期执行

```json
// ✓ 好的做法：在夜间低峰期执行
"cron": "0 0 2 * * *"

// ✗ 不推荐：在白天高峰期执行
"cron": "0 0 14 * * *"
```

### 4. 一个画板配置一个定时触发器

```json
// ✓ 好的做法：一个触发器
"triggers": [
  {
    "type": "schedule",
    "name": "每日构建",
    "enabled": true,
    "config": {"cron": "0 0 2 * * *"}
  }
]

// ✗ 不推荐：多个定时触发器（会多次触发）
"triggers": [
  {"type": "schedule", ...},
  {"type": "schedule", ...}
]
```

## 示例：常见场景

### 场景1：每日构建

```json
{
  "name": "每日自动构建",
  "triggers": [{
    "type": "schedule",
    "name": "凌晨2点构建",
    "enabled": true,
    "config": {
      "cron": "0 0 2 * * *"
    }
  }]
}
```

### 场景2：工作日定时部署

```json
{
  "name": "工作日部署",
  "triggers": [{
    "type": "schedule",
    "name": "周一到周五上午9点",
    "enabled": true,
    "config": {
      "cron": "0 0 9 * * 1-5"
    }
  }]
}
```

### 场景3：每小时健康检查

```json
{
  "name": "健康检查",
  "triggers": [{
    "type": "schedule",
    "name": "每小时检查",
    "enabled": true,
    "config": {
      "cron": "0 0 * * * *"
    }
  }]
}
```

## 总结

定时触发器提供了强大的自动化能力，可以：
- ✅ 自动化日常任务
- ✅ 定期健康检查
- ✅ 定时备份和清理
- ✅ 批量数据处理

通过合理配置 Cron 表达式，可以实现灵活的定时执行策略。
