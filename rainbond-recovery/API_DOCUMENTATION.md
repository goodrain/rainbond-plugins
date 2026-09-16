# Rainbond 容灾备份系统 API 文档

## 目录
- [概述](#概述)
- [通用说明](#通用说明)
- [存储管理 API](#存储管理-api)
- [备份管理 API](#备份管理-api)
- [恢复管理 API](#恢复管理-api)
- [定时备份 API](#定时备份-api)
- [错误码说明](#错误码说明)

---

## 概述

Rainbond 容灾备份系统提供了完整的备份和恢复功能，支持：
- S3 存储管理（支持 MinIO、AWS S3、阿里云 OSS 等）
- 全量备份（包括元数据、K8s 资源）
- 备份文件上传
- 定时自动备份
- 全量恢复
- 多集群支持（通过 region_id 识别不同集群）

**基础 URL**: `http://<host>:<port>/api`

**默认端口**: 8080

---

## 通用说明

### 响应格式

所有接口返回统一的 JSON 格式：

```json
{
  "code": 200,
  "message": "Success",
  "data": {}
}
```

### 字段说明
- `code`: 状态码（200 表示成功）
- `message`: 响应消息
- `data`: 返回的数据（可选）

### 时间格式
所有时间字段使用 RFC3339 格式：`2006-01-02T15:04:05Z07:00`

---

## 存储管理 API

### 1. 创建 S3 存储配置

**接口**: `POST /api/storages`

**描述**: 创建新的 S3 存储配置。SecretKey 会被 AES-256-GCM 加密存储。

**请求体**:
```json
{
  "storage_name": "生产环境S3",
  "endpoint": "s3.amazonaws.com",
  "bucket": "rainbond-backups",
  "access_key": "AKIAIOSFODNN7EXAMPLE",
  "secret_key": "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  "region": "us-east-1",
  "is_default": false
}
```

**参数说明**:
| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| storage_name | string | 是 | 存储名称 |
| endpoint | string | 是 | S3 端点地址 |
| bucket | string | 是 | 存储桶名称 |
| access_key | string | 是 | 访问密钥 |
| secret_key | string | 是 | 密钥（会被加密存储）|
| region | string | 否 | 区域，默认 us-east-1 |
| is_default | bool | 否 | 是否设为默认存储 |

**响应示例**:
```json
{
  "code": 200,
  "message": "Storage created successfully",
  "data": {
    "id": 1,
    "storage_id": "abc123-storage-uuid",
    "storage_name": "生产环境S3",
    "endpoint": "s3.amazonaws.com",
    "bucket": "rainbond-backups",
    "access_key": "AKIAIOSFODNN7EXAMPLE",
    "secret_key": "wJal****EKEY",
    "region": "us-east-1",
    "is_default": false,
    "enabled": true,
    "created_at": "2026-01-09T10:00:00Z",
    "updated_at": "2026-01-09T10:00:00Z"
  }
}
```

---

### 2. 列表查询存储配置

**接口**: `GET /api/storages`

**描述**: 获取所有 S3 存储配置列表。SecretKey 会被掩码处理。

**响应示例**:
```json
{
  "code": 200,
  "message": "Success",
  "data": [
    {
      "id": 1,
      "storage_id": "abc123-storage-uuid",
      "storage_name": "生产环境S3",
      "endpoint": "s3.amazonaws.com",
      "bucket": "rainbond-backups",
      "access_key": "AKIAIOSFODNN7EXAMPLE",
      "secret_key": "wJal****EKEY",
      "region": "us-east-1",
      "is_default": true,
      "enabled": true,
      "created_at": "2026-01-09T10:00:00Z",
      "updated_at": "2026-01-09T10:00:00Z"
    }
  ]
}
```

---

### 3. 获取单个存储配置

**接口**: `GET /api/storages/:id`

**描述**: 根据存储 ID 获取详细信息。

**路径参数**:
| 参数 | 类型 | 说明 |
|------|------|------|
| id | int | 存储配置 ID |

**响应示例**: 同上

---

### 4. 更新存储配置

**接口**: `PUT /api/storages/:id`

**描述**: 更新 S3 存储配置。所有字段可选，只更新提供的字段。

**路径参数**:
| 参数 | 类型 | 说明 |
|------|------|------|
| id | int | 存储配置 ID |

**请求体**:
```json
{
  "storage_name": "新的存储名称",
  "endpoint": "new-endpoint.com",
  "bucket": "new-bucket",
  "access_key": "NEW_ACCESS_KEY",
  "secret_key": "NEW_SECRET_KEY",
  "region": "us-west-2",
  "is_default": true,
  "enabled": true
}
```

**响应示例**: 同创建接口

---

### 5. 删除存储配置

**接口**: `DELETE /api/storages/:id`

**描述**: 删除 S3 存储配置。注意：系统默认的"本地存储"不可删除。

**路径参数**:
| 参数 | 类型 | 说明 |
|------|------|------|
| id | int | 存储配置 ID |

**响应示例**:
```json
{
  "code": 200,
  "message": "Storage deleted successfully"
}
```

---

### 6. 测试 S3 连接

**接口**: `POST /api/storages/:id/test`

**描述**: 测试 S3 存储连接是否正常。会尝试列出 bucket 对象，如果 bucket 不存在会自动创建。

**路径参数**:
| 参数 | 类型 | 说明 |
|------|------|------|
| id | int | 存储配置 ID |

**响应示例**:
```json
{
  "code": 200,
  "message": "Success",
  "data": {
    "success": true,
    "message": "Connection successful. Bucket is accessible."
  }
}
```

**失败示例**:
```json
{
  "code": 200,
  "message": "Success",
  "data": {
    "success": false,
    "message": "Connection test failed: authentication failed"
  }
}
```

---

### 7. 重建 S3 索引文件

**接口**: `POST /api/storages/:id/rebuild-index`

**描述**: 扫描 S3 中所有备份文件并重建 backup-index.json 索引文件。用于索引损坏或丢失时的修复。

**路径参数**:
| 参数 | 类型 | 说明 |
|------|------|------|
| id | int | 存储配置 ID |

**响应示例**:
```json
{
  "code": 200,
  "message": "Index rebuilt successfully",
  "data": {
    "storage_id": "abc123-storage-uuid",
    "storage_name": "生产环境S3"
  }
}
```

---

## 备份管理 API

### 1. 创建备份任务

**接口**: `POST /api/backups`

**描述**: 创建全量备份任务（异步执行）。备份包括 Region 数据库、Console 数据库和 K8s 资源。

**请求体**:
```json
{
  "backup_name": "生产环境全量备份",
  "storage_id": "abc123-storage-uuid",
  "region_id": "xyz789-region-uuid"
}
```

**参数说明**:
| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| backup_name | string | 是 | 备份名称 |
| storage_id | string | 是 | 存储配置 ID |
| region_id | string | 是 | 集群 ID（Region UUID），标识要备份的集群 |

**响应示例**:
```json
{
  "code": 200,
  "message": "Backup task created and started successfully",
  "data": {
    "backup_id": "backup-a1b2c3d4",
    "status": "pending",
    "message": "Backup task created and started in background"
  }
}
```

---

### 2. 上传备份文件

**接口**: `POST /api/backups/upload`

**描述**: 上传外部备份文件（支持 .tar、.gz、.tgz 格式）。

**请求类型**: `multipart/form-data`

**参数说明**:
| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| file | file | 是 | 备份文件 |

**示例**:
```bash
curl -X POST http://localhost:8080/api/backups/upload \
  -F "file=@/path/to/backup.tar.gz"
```

**响应示例**:
```json
{
  "code": 200,
  "message": "File uploaded successfully",
  "data": {
    "id": 1,
    "backup_id": "backup-upload-001",
    "backup_name": "backup.tar.gz",
    "backup_type": "upload",
    "source_type": "upload",
    "status": "success",
    "local_path": "/data/backups/uploaded/backup-upload-001.tar.gz",
    "backup_size": 1048576,
    "tenant_count": 5,
    "user_count": 8,
    "app_count": 20,
    "component_count": 50,
    "plugin_count": 3,
    "config_group_count": 12,
    "gateway_rule_count": 15,
    "pv_count": 10,
    "pvc_count": 15,
    "created_at": "2026-01-09T10:00:00Z",
    "updated_at": "2026-01-09T10:00:00Z"
  }
}
```

---

### 3. 列表查询备份

**接口**: `GET /api/backups`

**描述**: 获取备份列表，支持分页和按来源类型过滤。

**查询参数**:
| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| source_type | string | 否 | 过滤来源类型：s3/upload |
| offset | int | 否 | 偏移量，默认 0 |
| limit | int | 否 | 每页数量，默认 20 |

**示例**:
```
GET /api/backups?source_type=s3&offset=0&limit=10
```

**响应示例**:
```json
{
  "code": 200,
  "message": "Success",
  "data": [
    {
      "id": 1,
      "backup_id": "backup-a1b2c3d4",
      "backup_name": "生产环境全量备份",
      "backup_type": "manual",
      "source_type": "s3",
      "status": "success",
      "storage_id": "abc123-storage-uuid",
      "region_id": "xyz789-region-uuid",
      "s3_path": "backups/2026/01/backup-a1b2c3d4.tar.gz",
      "backup_size": 10485760,
      "tenant_count": 5,
      "user_count": 8,
      "app_count": 20,
      "component_count": 50,
      "plugin_count": 3,
      "config_group_count": 12,
      "gateway_rule_count": 15,
      "pv_count": 10,
      "pvc_count": 15,
      "event_id": "event-001",
      "start_time": "2026-01-09T10:00:00Z",
      "end_time": "2026-01-09T10:05:00Z",
      "created_at": "2026-01-09T10:00:00Z",
      "updated_at": "2026-01-09T10:05:00Z"
    }
  ]
}
```

---

### 4. 获取备份详情

**接口**: `GET /api/backups/:id`

**描述**: 根据备份 ID 获取详细信息。

**路径参数**:
| 参数 | 类型 | 说明 |
|------|------|------|
| id | int | 备份记录 ID |

**响应示例**: 同列表查询单条数据

---

### 5. 获取备份日志

**接口**: `GET /api/backups/:id/logs`

**描述**: 获取备份任务执行日志。upload 类型的备份无日志。

**路径参数**:
| 参数 | 类型 | 说明 |
|------|------|------|
| id | int | 备份记录 ID |

**响应示例**:
```json
{
  "code": 200,
  "message": "Success",
  "data": [
    {
      "time": "2026-01-09T10:00:01Z",
      "level": "info",
      "step": "init",
      "message": "Starting backup process",
      "metadata": null
    },
    {
      "time": "2026-01-09T10:00:05Z",
      "level": "info",
      "step": "metadata",
      "message": "Exported 5 tenants, 8 users, 20 apps, 50 components, 3 plugins, 12 config groups, 15 gateway rules",
      "metadata": {
        "tenant_count": 5,
        "user_count": 8,
        "app_count": 20,
        "component_count": 50,
        "plugin_count": 3,
        "config_group_count": 12,
        "gateway_rule_count": 15
      }
    },
    {
      "time": "2026-01-09T10:05:00Z",
      "level": "success",
      "step": "complete",
      "message": "Backup completed successfully",
      "metadata": {
        "backup_size": 10485760
      }
    }
  ]
}
```

---

### 6. 下载备份文件

**接口**: `GET /api/backups/:id/download`

**描述**: 下载备份文件。支持从本地路径和 S3 下载，自动处理流式传输。

**路径参数**:
| 参数 | 类型 | 说明 |
|------|------|------|
| id | int | 备份记录 ID |

**响应**: 文件流（application/gzip）

**示例**:
```bash
curl -o backup.tar.gz http://localhost:8080/api/backups/1/download
```

---

### 7. 删除备份

**接口**: `DELETE /api/backups/:id`

**描述**: 删除备份记录和相关文件。对于 S3 备份，会更新索引文件。

**路径参数**:
| 参数 | 类型 | 说明 |
|------|------|------|
| id | int | 备份记录 ID |

**响应示例**:
```json
{
  "code": 200,
  "message": "Backup deleted successfully"
}
```

---

## 恢复管理 API

### 1. 创建恢复任务

**接口**: `POST /api/restores`

**描述**: 创建全量恢复任务（异步执行）。将备份恢复到指定的目标集群。

**请求体**:
```json
{
  "backup_id": "backup-a1b2c3d4",
  "target_region_id": "target-region-uuid",
  "target_cluster_info": "生产集群2"
}
```

**参数说明**:
| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| backup_id | string | 是 | 备份 ID |
| target_region_id | string | 是 | 目标集群 ID（Region UUID） |
| target_cluster_info | string | 否 | 目标集群描述信息 |

**响应示例**:
```json
{
  "code": 200,
  "message": "Restore task created successfully (pending execution)",
  "data": {
    "id": 1,
    "restore_id": "restore-x1y2z3w4",
    "backup_id": "backup-a1b2c3d4",
    "status": "pending",
    "target_region_id": "target-region-uuid",
    "target_cluster_info": "生产集群2",
    "event_id": "event-002",
    "start_time": "2026-01-09T11:00:00Z",
    "created_at": "2026-01-09T11:00:00Z",
    "updated_at": "2026-01-09T11:00:00Z"
  }
}
```

---

### 2. 获取恢复任务列表

**接口**: `GET /api/restores`

**描述**: 获取恢复任务列表，支持分页。

**查询参数**:
| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| offset | int | 否 | 偏移量，默认 0 |
| limit | int | 否 | 每页数量，默认 20 |

**示例**:
```
GET /api/restores?offset=0&limit=10
```

**响应示例**:
```json
{
  "code": 200,
  "message": "Success",
  "data": [
    {
      "id": 1,
      "restore_id": "restore-x1y2z3w4",
      "backup_id": "backup-a1b2c3d4",
      "status": "success",
      "target_region_id": "target-region-uuid",
      "target_cluster_info": "生产集群2",
      "event_id": "event-002",
      "start_time": "2026-01-09T11:00:00Z",
      "end_time": "2026-01-09T11:10:00Z",
      "created_at": "2026-01-09T11:00:00Z",
      "updated_at": "2026-01-09T11:10:00Z"
    }
  ]
}
```

---

### 3. 获取 S3 存储中的备份列表

**接口**: `GET /api/restores/backups`

**描述**: 查询指定 S3 存储中的所有备份（从 backup-index.json 读取）。

**查询参数**:
| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| storage_id | string | 是 | 存储配置 ID |

**示例**:
```
GET /api/restores/backups?storage_id=abc123-storage-uuid
```

**响应示例**:
```json
{
  "code": 200,
  "message": "Success",
  "data": {
    "storage_id": "abc123-storage-uuid",
    "storage_name": "生产环境S3",
    "total": 10,
    "backups": [
      {
        "backup_id": "backup-a1b2c3d4",
        "backup_name": "生产环境全量备份",
        "backup_type": "manual",
        "s3_path": "backups/2026/01/backup-a1b2c3d4.tar.gz",
        "backup_size": 10485760,
        "checksum": "sha256:abcd1234...",
        "tenant_count": 5,
        "user_count": 8,
        "app_count": 20,
        "component_count": 50,
        "plugin_count": 3,
        "config_group_count": 12,
        "gateway_rule_count": 15,
        "pvc_count": 15,
        "pv_count": 10,
        "created_at": "2026-01-09T10:00:00Z"
      }
    ]
  }
}
```

---

### 4. 获取恢复任务详情

**接口**: `GET /api/restores/:id`

**描述**: 根据恢复任务 ID 获取详细信息和进度。

**路径参数**:
| 参数 | 类型 | 说明 |
|------|------|------|
| id | int | 恢复任务 ID |

**响应示例**: 同列表查询单条数据

---

### 5. 获取恢复任务日志

**接口**: `GET /api/restores/:id/logs`

**描述**: 获取恢复任务执行日志。

**路径参数**:
| 参数 | 类型 | 说明 |
|------|------|------|
| id | int | 恢复任务 ID |

**响应示例**:
```json
{
  "code": 200,
  "message": "Success",
  "data": [
    {
      "time": "2026-01-09T11:00:01Z",
      "level": "info",
      "step": "init",
      "message": "Starting restore process",
      "metadata": null
    },
    {
      "time": "2026-01-09T11:00:05Z",
      "level": "info",
      "step": "download",
      "message": "Downloading backup from S3",
      "metadata": {
        "s3_path": "backups/2026/01/backup-a1b2c3d4.tar.gz"
      }
    },
    {
      "time": "2026-01-09T11:10:00Z",
      "level": "success",
      "step": "complete",
      "message": "Restore completed successfully",
      "metadata": null
    }
  ]
}
```

---

## 定时备份 API

### 1. 创建定时备份配置

**接口**: `POST /api/schedule`

**描述**: 创建定时备份配置并启动定时任务。系统只支持一个定时策略。

**请求体**:
```json
{
  "storage_id": "abc123-storage-uuid",
  "cron_expr": "0 0 2 * * *"
}
```

**参数说明**:
| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| storage_id | string | 是 | 存储配置 ID |
| cron_expr | string | 是 | Cron 表达式（6位格式：秒 分 时 日 月 周）|

**Cron 表达式示例**:
- `0 0 2 * * *` - 每天凌晨 2 点
- `0 0 */6 * * *` - 每 6 小时
- `0 30 1 * * 0` - 每周日凌晨 1:30
- `0 0 3 1 * *` - 每月 1 号凌晨 3 点

**响应示例**:
```json
{
  "code": 200,
  "message": "Schedule created and started successfully",
  "data": {
    "id": 1,
    "storage_id": "abc123-storage-uuid",
    "cron_expr": "0 0 2 * * *",
    "enabled": true,
    "created_at": "2026-01-09T10:00:00Z",
    "updated_at": "2026-01-09T10:00:00Z"
  }
}
```

---

### 2. 获取定时备份配置

**接口**: `GET /api/schedule`

**描述**: 获取当前定时备份配置。

**响应示例**:
```json
{
  "code": 200,
  "message": "Success",
  "data": {
    "id": 1,
    "storage_id": "abc123-storage-uuid",
    "cron_expr": "0 0 2 * * *",
    "enabled": true,
    "created_at": "2026-01-09T10:00:00Z",
    "updated_at": "2026-01-09T10:00:00Z"
  }
}
```

---

### 3. 更新定时备份配置

**接口**: `PUT /api/schedule`

**描述**: 更新定时备份配置。会自动重启定时任务。

**请求体**:
```json
{
  "storage_id": "abc123-storage-uuid",
  "cron_expr": "0 0 3 * * *",
  "enabled": true
}
```

**参数说明**:
| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| storage_id | string | 是 | 存储配置 ID |
| cron_expr | string | 是 | Cron 表达式 |
| enabled | bool | 否 | 是否启用，默认 true |

**响应示例**: 同创建接口

---

### 4. 删除定时备份配置

**接口**: `DELETE /api/schedule`

**描述**: 删除定时备份配置并停止定时任务。

**响应示例**:
```json
{
  "code": 200,
  "message": "Schedule config deleted successfully"
}
```

---

## 错误码说明

### HTTP 状态码

| 状态码 | 说明 |
|--------|------|
| 200 | 成功 |
| 400 | 请求参数错误 |
| 404 | 资源不存在 |
| 409 | 资源冲突（如定时策略已存在）|
| 500 | 服务器内部错误 |

### 业务状态码

返回 JSON 中的 `code` 字段：

| Code | 说明 |
|------|------|
| 200 | 成功 |
| 400 | 请求参数错误 |
| 403 | 禁止操作 |
| 404 | 资源不存在 |
| 409 | 资源冲突 |
| 500 | 服务器错误 |

### 常见错误示例

**1. 参数验证失败**
```json
{
  "code": 400,
  "message": "Invalid request: region_id is required"
}
```

**2. 资源不存在**
```json
{
  "code": 404,
  "message": "Storage not found"
}
```

**3. 定时策略冲突**
```json
{
  "code": 409,
  "message": "Schedule already exists, please use PUT to update or DELETE first"
}
```

**4. S3 连接失败**
```json
{
  "code": 200,
  "message": "Success",
  "data": {
    "success": false,
    "message": "Connection test failed: authentication failed"
  }
}
```

---

## 备份状态说明

| 状态 | 说明 |
|------|------|
| pending | 等待执行 |
| running | 执行中 |
| success | 成功完成 |
| failed | 执行失败 |
| cancelled | 已取消 |

---

## 使用示例

### 完整备份恢复流程

```bash
# 1. 创建 S3 存储配置
curl -X POST http://localhost:8080/api/storages \
  -H "Content-Type: application/json" \
  -d '{
    "storage_name": "生产环境S3",
    "endpoint": "s3.amazonaws.com",
    "bucket": "rainbond-backups",
    "access_key": "YOUR_ACCESS_KEY",
    "secret_key": "YOUR_SECRET_KEY",
    "region": "us-east-1",
    "is_default": true
  }'

# 2. 测试 S3 连接
curl -X POST http://localhost:8080/api/storages/1/test

# 3. 创建备份任务
curl -X POST http://localhost:8080/api/backups \
  -H "Content-Type: application/json" \
  -d '{
    "backup_name": "生产环境全量备份",
    "storage_id": "abc123-storage-uuid",
    "region_id": "xyz789-region-uuid"
  }'

# 4. 查询备份进度
curl http://localhost:8080/api/backups/1

# 5. 查看备份日志
curl http://localhost:8080/api/backups/1/logs

# 6. 创建恢复任务
curl -X POST http://localhost:8080/api/restores \
  -H "Content-Type: application/json" \
  -d '{
    "backup_id": "backup-a1b2c3d4",
    "target_region_id": "target-region-uuid",
    "target_cluster_info": "生产集群2"
  }'

# 7. 查询恢复进度
curl http://localhost:8080/api/restores/1

# 8. 查看恢复日志
curl http://localhost:8080/api/restores/1/logs
```

---

## 附录

### 环境变量配置

| 变量名 | 说明 | 默认值 |
|--------|------|--------|
| HTTP_PORT | HTTP 服务端口 | 8080 |
| UPLOAD_DIR | 上传文件目录 | /data/backups/uploaded |
| ENCRYPTION_KEY | AES-256 加密密钥（32字节）| rainbond-disaster-backup-key-32b |
| KUBECONFIG | Kubernetes 配置文件路径 | - |
| MYSQL_HOST | Plugin 数据库主机 | - |
| MYSQL_PORT | Plugin 数据库端口 | 3306 |
| MYSQL_USER | Plugin 数据库用户名 | - |
| MYSQL_PASSWORD | Plugin 数据库密码 | - |
| MYSQL_NAME | Plugin 数据库名称 | - |
| CONSOLE_DB_HOST | Console 数据库主机 | - |
| CONSOLE_DB_PORT | Console 数据库端口 | 3306 |
| CONSOLE_DB_USER | Console 数据库用户名 | - |
| CONSOLE_DB_PASSWORD | Console 数据库密码 | - |
| CONSOLE_DB_NAME | Console 数据库名称 | - |
| REGION_DB_HOST | Region 数据库主机 | - |
| REGION_DB_PORT | Region 数据库端口 | 3306 |
| REGION_DB_USER | Region 数据库用户名 | - |
| REGION_DB_PASSWORD | Region 数据库密码 | - |
| REGION_DB_NAME | Region 数据库名称 | - |

### 数据库迁移

如果需要添加 region_id 支持，运行以下迁移脚本：

```bash
mysql -u user -p database_name < deploy/migration_add_region_id.sql
```

---

**文档版本**: 1.0
**最后更新**: 2026-01-09
**API 版本**: v1
