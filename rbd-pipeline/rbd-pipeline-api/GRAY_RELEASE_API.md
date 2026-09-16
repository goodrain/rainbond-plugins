# 灰度发布管理 API 文档

## 概述

灰度发布管理 API 用于记录和查询灰度发布信息，支持继续灰度和灰度回滚操作。

## 数据库表

### gray_releases 表

| 字段 | 类型 | 说明 |
|------|------|------|
| id | BIGINT | 主键 |
| workflow_execution_id | BIGINT | 关联的流水线执行记录 ID |
| workflow_name | VARCHAR(255) | 流水线名称 |
| task_name | VARCHAR(255) | 灰度任务名称 |
| app_id | BIGINT | 原应用 ID |
| app_name | VARCHAR(255) | 原应用名称 |
| team_id | VARCHAR(255) | 团队 ID |
| team_name | VARCHAR(255) | 团队名称 |
| region_name | VARCHAR(255) | 集群名称 |
| template_id | VARCHAR(255) | 应用模板 ID |
| template_version | VARCHAR(100) | 模板版本 |
| gray_app_id | BIGINT | 灰度应用 ID |
| gray_app_name | VARCHAR(255) | 灰度应用名称 |
| domain_name | VARCHAR(255) | 域名 |
| gray_ratio | INT | 灰度比例（0-100） |
| original_app_weight | INT | 原应用权重百分比 |
| gray_app_weight | INT | 灰度应用权重百分比 |
| status | VARCHAR(50) | 状态：active, completed, rolled_back, failed |
| last_gray_ratio | INT | 上次灰度比例 |
| market_name | VARCHAR(255) | 市场名称 |
| install_from_cloud | BOOLEAN | 是否从云端市场安装 |
| error_message | TEXT | 错误信息 |
| created_at | TIMESTAMP | 创建时间 |
| updated_at | TIMESTAMP | 更新时间 |
| completed_at | TIMESTAMP | 完成时间 |

**唯一约束**：一个应用的同一域名只能有一个活跃的灰度发布记录
`(app_id, domain_name, status)` 其中 status='active'

## API 接口

### 1. 创建灰度发布记录

**接口**：`POST /api/v1/gray-releases`

**描述**：当执行灰度任务时（非100%全量灰度），记录灰度信息

**请求体**：

```json
{
  "workflowExecutionId": 123,
  "workflowName": "生产环境灰度发布流水线",
  "taskName": "30% 灰度发布",
  "appId": 456,
  "appName": "myapp",
  "teamId": "team-abc",
  "teamName": "研发团队",
  "regionName": "rainbond",
  "templateId": "app-template-uuid",
  "templateVersion": "v2.0.0",
  "grayAppId": 789,
  "grayAppName": "myapp-gray",
  "domainName": "www.example.com",
  "grayRatio": 30,
  "originalAppWeight": 70,
  "grayAppWeight": 30,
  "marketName": "",
  "installFromCloud": false
}
```

**响应**：

```json
{
  "code": 200,
  "message": "success",
  "data": {
    "id": 1,
    "workflowExecutionId": 123,
    "workflowName": "生产环境灰度发布流水线",
    "taskName": "30% 灰度发布",
    "appId": 456,
    "appName": "myapp",
    "teamId": "team-abc",
    "teamName": "研发团队",
    "regionName": "rainbond",
    "templateId": "app-template-uuid",
    "templateVersion": "v2.0.0",
    "grayAppId": 789,
    "grayAppName": "myapp-gray",
    "domainName": "www.example.com",
    "grayRatio": 30,
    "originalAppWeight": 70,
    "grayAppWeight": 30,
    "status": "active",
    "marketName": "",
    "installFromCloud": false,
    "createdAt": "2026-01-29T12:00:00Z",
    "updatedAt": "2026-01-29T12:00:00Z"
  }
}
```

### 2. 获取灰度发布记录详情

**接口**：`GET /api/v1/gray-releases/:id`

**描述**：根据 ID 获取灰度发布记录详情

**路径参数**：

| 参数 | 类型 | 说明 |
|------|------|------|
| id | int | 灰度发布记录 ID |

**响应**：同创建接口的 data 字段

### 3. 获取应用的活跃灰度发布记录

**接口**：`GET /api/v1/gray-releases/active?app_id=456&domain_name=www.example.com`

**描述**：根据应用 ID 和域名获取活跃的灰度发布记录

**查询参数**：

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| app_id | int | 是 | 应用 ID |
| domain_name | string | 是 | 域名 |

**响应**：同创建接口的 data 字段

### 4. 获取应用的所有活跃灰度发布记录

**接口**：`GET /api/v1/gray-releases/active/app/:app_id`

**描述**：根据应用 ID 获取所有活跃的灰度发布记录

**路径参数**：

| 参数 | 类型 | 说明 |
|------|------|------|
| app_id | int | 应用 ID |

**响应**：

```json
{
  "code": 200,
  "message": "success",
  "data": [
    {
      "id": 1,
      "appId": 456,
      "domainName": "www.example.com",
      "grayRatio": 30,
      "status": "active",
      ...
    },
    {
      "id": 2,
      "appId": 456,
      "domainName": "api.example.com",
      "grayRatio": 50,
      "status": "active",
      ...
    }
  ]
}
```

### 5. 查询灰度发布记录列表

**接口**：`GET /api/v1/gray-releases`

**描述**：查询灰度发布记录列表，支持多种过滤条件和分页

**查询参数**：

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| app_id | int | 否 | 应用 ID |
| gray_app_id | int | 否 | 灰度应用 ID |
| team_id | string | 否 | 团队 ID |
| region_name | string | 否 | 集群名称 |
| status | string | 否 | 状态：active, completed, rolled_back, failed |
| domain_name | string | 否 | 域名 |
| workflow_name | string | 否 | 流水线名称（模糊搜索） |
| page | int | 否 | 页码，默认 1 |
| page_size | int | 否 | 每页数量，默认 20，最大 100 |
| order_by | string | 否 | 排序字段：created_at, updated_at, gray_ratio |
| order | string | 否 | 排序方向：asc, desc |

**示例请求**：

```
GET /api/v1/gray-releases?app_id=456&status=active&page=1&page_size=20&order_by=created_at&order=desc
```

**响应**：

```json
{
  "code": 200,
  "message": "success",
  "data": {
    "total": 50,
    "page": 1,
    "pageSize": 20,
    "grayReleases": [
      {
        "id": 1,
        "appId": 456,
        "domainName": "www.example.com",
        "grayRatio": 30,
        "status": "active",
        ...
      }
    ]
  }
}
```

### 6. 更新灰度比例

**接口**：`PUT /api/v1/gray-releases/:id/ratio`

**描述**：更新灰度发布记录的灰度比例，用于继续灰度或回滚

**路径参数**：

| 参数 | 类型 | 说明 |
|------|------|------|
| id | int | 灰度发布记录 ID |

**请求体**：

```json
{
  "grayRatio": 50,
  "originalAppWeight": 50,
  "grayAppWeight": 50
}
```

**响应**：

```json
{
  "code": 200,
  "message": "success",
  "data": {
    "message": "Gray ratio updated successfully"
  }
}
```

**说明**：
- 当 `grayRatio` 更新为 100 时，系统会自动将状态标记为 `completed`
- 当 `grayRatio` 更新为 0 时，表示完全回滚到原应用

### 7. 完成灰度发布

**接口**：`POST /api/v1/gray-releases/:id/complete`

**描述**：将灰度发布标记为已完成（全量发布）

**路径参数**：

| 参数 | 类型 | 说明 |
|------|------|------|
| id | int | 灰度发布记录 ID |

**响应**：

```json
{
  "code": 200,
  "message": "success",
  "data": {
    "message": "Gray release completed successfully"
  }
}
```

**说明**：
- 完成灰度发布后，状态变为 `completed`
- 灰度比例自动设置为 100
- 完成时间自动记录

### 8. 回滚灰度发布

**接口**：`POST /api/v1/gray-releases/:id/rollback`

**描述**：回滚灰度发布，将状态标记为已回滚

**路径参数**：

| 参数 | 类型 | 说明 |
|------|------|------|
| id | int | 灰度发布记录 ID |

**请求体**（可选）：

```json
{
  "reason": "发现严重bug，需要回滚"
}
```

**响应**：

```json
{
  "code": 200,
  "message": "success",
  "data": {
    "message": "Gray release rolled back successfully"
  }
}
```

**说明**：
- 回滚后状态变为 `rolled_back`
- 只有状态为 `active` 的灰度发布可以回滚
- 回滚操作不会修改实际的灰度应用，需要配合 Rainbond API 进行实际回滚

### 9. 删除灰度发布记录

**接口**：`DELETE /api/v1/gray-releases/:id`

**描述**：删除灰度发布记录（软删除）

**路径参数**：

| 参数 | 类型 | 说明 |
|------|------|------|
| id | int | 灰度发布记录 ID |

**响应**：

```json
{
  "code": 200,
  "message": "success",
  "data": {
    "message": "Gray release deleted successfully"
  }
}
```

## 使用场景

### 场景 1：创建灰度发布记录

当流水线执行灰度发布任务时，executor 应该调用此 API 创建记录：

```bash
curl -X POST http://api-service/api/v1/gray-releases \
  -H "Content-Type: application/json" \
  -d '{
    "workflowName": "生产环境灰度发布",
    "taskName": "30% 灰度发布",
    "appId": 456,
    "appName": "myapp",
    "teamId": "team-abc",
    "regionName": "rainbond",
    "templateId": "app-template-uuid",
    "templateVersion": "v2.0.0",
    "grayAppId": 789,
    "grayAppName": "myapp-gray",
    "domainName": "www.example.com",
    "grayRatio": 30,
    "originalAppWeight": 70,
    "grayAppWeight": 30
  }'
```

### 场景 2：查询活跃的灰度发布

在执行继续灰度或回滚任务前，先查询活跃的灰度发布记录：

```bash
# 查询特定应用和域名的活跃灰度
curl http://api-service/api/v1/gray-releases/active?app_id=456&domain_name=www.example.com

# 查询应用的所有活跃灰度
curl http://api-service/api/v1/gray-releases/active/app/456
```

### 场景 3：继续灰度（调整灰度比例）

将灰度比例从 30% 调整到 50%：

```bash
curl -X PUT http://api-service/api/v1/gray-releases/1/ratio \
  -H "Content-Type: application/json" \
  -d '{
    "grayRatio": 50,
    "originalAppWeight": 50,
    "grayAppWeight": 50
  }'
```

### 场景 4：完成灰度发布

确认灰度无误后，完成灰度发布（全量上线）：

```bash
curl -X POST http://api-service/api/v1/gray-releases/1/complete
```

### 场景 5：回滚灰度发布

发现问题时，回滚灰度发布：

```bash
curl -X POST http://api-service/api/v1/gray-releases/1/rollback \
  -H "Content-Type: application/json" \
  -d '{
    "reason": "发现性能问题，需要回滚"
  }'
```

## 状态转换图

```
     创建
      |
      v
   [active] ──────> 更新灰度比例 < 100 ──> [active]
      |
      | 完成灰度 (grayRatio = 100)
      v
   [completed]
      |
      | 回滚
      v
   [rolled_back]

[active] ──> 失败 ──> [failed]
```

## 错误码

| 错误码 | 说明 |
|--------|------|
| 400 | 请求参数错误 |
| 404 | 灰度发布记录不存在 |
| 409 | 活跃的灰度发布记录已存在 |
| 500 | 服务器内部错误 |

## 注意事项

1. **唯一约束**：一个应用的同一域名只能有一个活跃的灰度发布记录
2. **灰度比例限制**：创建灰度发布记录时，灰度比例必须小于 100（等于 100 表示全量发布，不需要记录）
3. **状态限制**：只有状态为 `active` 的灰度发布可以进行回滚操作
4. **软删除**：删除操作是软删除，数据仍在数据库中，只是标记为已删除
5. **关联流水线执行**：`workflow_execution_id` 字段用于关联流水线执行记录，便于追踪

## 与 Executor 集成

在 `gray_release.go` 执行器中，应该在成功执行灰度发布后调用此 API：

```go
// 执行灰度发布成功后
if grayRatio < 100 {
    // 创建灰度发布记录
    createReq := &model.GrayReleaseCreateRequest{
        WorkflowName:    workflowName,
        TaskName:        taskName,
        AppID:           uint(config.AppID),
        AppName:         appName,
        TeamID:          config.TeamID,
        RegionName:      config.RegionName,
        TemplateID:      config.TemplateID,
        TemplateVersion: config.TemplateVersion,
        GrayAppID:       &response.Bean.GrayAppID,
        GrayAppName:     response.Bean.GrayAppName,
        DomainName:      config.DomainName,
        GrayRatio:       config.GrayRatio,
        OriginalAppWeight: &response.Bean.OriginalAppWeight,
        GrayAppWeight:   &response.Bean.GrayAppWeight,
    }

    // 调用 API 创建记录
    grayRelease, err := grayReleaseService.CreateGrayRelease(createReq)
    if err != nil {
        e.config.Logger.Warnf("Failed to create gray release record: %v", err)
        // 不影响主流程，只是记录警告
    }
}
```
