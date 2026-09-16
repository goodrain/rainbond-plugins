# 灰度发布功能实现总结

## 实现内容

### 1. 灰度发布任务（gray-release）

**文件**：`rbd-pipeline-executor/internal/executor/tasks/gray_release.go`

**功能**：
- 调用 Rainbond API 创建灰度发布
- 支持自定义灰度比例（0-100%）
- 自动创建灰度应用
- 记录灰度信息

**API 接口**：
```
POST /openapi/v1/teams/{team_id}/regions/{region_name}/apps/{app_id}/gray-release
```

**配置示���**：
```json
{
  "type": "gray-release",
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

### 2. 继续灰度任务（continue-gray-release）

**文件**：`rbd-pipeline-executor/internal/executor/tasks/continue_gray_release.go`

**功能**：
- 调用 Rainbond API 调整灰度比例
- 调用 Pipeline API 更新灰度记录
- 支持逐步扩大或缩小灰度范围

**API 接口**：
```
PUT /openapi/v1/teams/{team_id}/regions/{region_name}/apps/{app_id}/gray-ratio
```

**配置示例**：
```json
{
  "type": "continue-gray-release",
  "config": {
    "team_id": "team-abc",
    "region_name": "rainbond",
    "app_id": 123,
    "domain_name": "www.example.com",
    "new_gray_ratio": 50
  }
}
```

### 3. 灰度记录管理 API

**数据库表**：`gray_releases`

**API 接口**（共 9 个）：

#### 执行器调用的接口（5个）
1. `POST /api/v1/gray-releases` - 创建灰度发布记录
2. `PUT /api/v1/gray-releases/:id/ratio` - 更新灰度比例
3. `POST /api/v1/gray-releases/:id/complete` - 完成灰度发布
4. `POST /api/v1/gray-releases/:id/rollback` - 回滚灰度发布
5. `POST /api/v1/gray-releases/:id/fail` - 标记为失败

#### 用户查询接口（4个）
6. `GET /api/v1/gray-releases` - 查询灰度发布记录列表
7. `GET /api/v1/gray-releases/active?app_id=xxx&domain_name=xxx` - 获取活跃的灰度发布
8. `GET /api/v1/gray-releases/active/app/:app_id` - 获取应用的所有活跃灰度
9. `GET /api/v1/gray-releases/:id` - 获取灰度发布记录详情

### 4. 数据库设计

**表名**：`gray_releases`

**关键字段**：
- 流水线信息：`workflow_execution_id`, `workflow_name`, `task_name`
- 应用信息：`app_id`, `app_name`, `team_id`, `region_name`
- 灰度信息：`gray_app_id`, `domain_name`, `gray_ratio`
- 状态追踪：`status` (active/completed/rolled_back/failed)

**唯一约束**：
- 同一应用同一域名只能有一个活跃的灰度发布 `(app_id, domain_name, status)`

## 环境变量配置

### Rainbond API 配置
| 环境变量 | 说明 | 示例 |
|---------|------|------|
| `RAINBOND_API_URL` | Rainbond API 地址 | `http://rainbond-console:8080` |
| `RAINBOND_API_TOKEN` | Rainbond API 认证 Token | `your-rainbond-token` |

### Pipeline API 配置（继续灰度任务需要）
| 环境变量 | 说明 | 示例 |
|---------|------|------|
| `PIPELINE_API_URL` | Pipeline API 地址 | `http://rbd-pipeline-api:8080` |
| `PIPELINE_API_TOKEN` | Pipeline API 认证 Token | `your-pipeline-token` |

## 使用流程

### 场景1：初次灰度发布

1. 创建流水线模板，包含灰度发布任务
2. 执行流水线，灰度任务调用 Rainbond API 创建灰度应用
3. 灰度记录自动保存到数据库

### 场景2：继续灰度（调整比例）

1. 继续灰度任务调用 Rainbond API 调整灰度比例
2. 同时调用 Pipeline API 更新灰度记录
3. 实现逐步扩大或缩小灰度范围

### 场景3：查询灰度状态

用户通过查询接口获取：
- 当前活跃的灰度发布
- 特定应用的灰度记录
- 灰度比例和历史信息

## 任务类型支持

### 灰度发布任务
- `gray-release`：推荐使用
- `canary`：别名

### 继续灰度任务
- `continue-gray-release`：推荐使用
- `continue-canary`：别名

## 文件清单

### Executor（执行器）
- `internal/executor/tasks/gray_release.go` - 灰度发布任务
- `internal/executor/tasks/continue_gray_release.go` - 继续灰度任务
- `internal/executor/stage_executor.go` - 任务注册（已更新）

### API（后端）
- `migrations/004_create_gray_releases.sql` - 数据库迁移
- `internal/model/gray_release.go` - 数据模型
- `internal/repository/gray_release.go` - 数据访问层
- `internal/service/gray_release.go` - 业务逻辑层
- `internal/api/handler/gray_release.go` - API 处理器
- `internal/api/router.go` - 路由配置（已更新）
- `cmd/api/main.go` - 数据库迁移（已更新）

### 文档
- `GRAY_RELEASE_TASK_USAGE.md` - 任务使用指南
- `GRAY_RELEASE_API.md` - API 接口文档

## 后续集成建议

1. **Operator 配置**：在 Operator 中添加 Pipeline API Token 的环境变量注入
2. **回滚任务**：实现灰度回滚任务，调用回滚接口并更新记录状态
3. **监控告警**：集成监控和告警，灰度失败时及时通知
4. **自动完成**：100% 灰度时自动调用完成接口

## 验证结果

- ✅ 编译通过：`go build ./...`
- ✅ 代码结构清晰，职责分离
- ✅ API 接口完整，支持创建、查询、更新
- ✅ 文档完善，包含使用说明和示例
