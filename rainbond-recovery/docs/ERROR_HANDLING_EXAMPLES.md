# 错误处理实战示例

## 示例 1: 修复 S3 权限错误 (403)

### 问题

原来的代码在遇到 S3 权限错误时，错误信息不够详细：

```
time="2026-01-09T16:13:15+08:00" level=error msg="Failed to get backups from S3: Forbidden: Forbidden\n\tstatus code: 403"
```

前端收到的响应可能不包含完整的错误信息。

### 解决方案

使用新的 `HandleError` 函数：

```go
// 旧代码
backups, err := s3Client.GetBackupsFromIndex()
if err != nil {
    logrus.Errorf("Failed to get backups from S3: %v", err)
    c.JSON(http.StatusInternalServerError, Response{
        Code:    500,
        Message: "Failed to get backups from S3: " + err.Error(),
    })
    return
}

// 新代码
backups, err := s3Client.GetBackupsFromIndex()
if err != nil {
    api.HandleError(c, http.StatusInternalServerError, "Failed to get backups from S3", err)
    return
}
```

### 效果

**新的错误响应：**

```json
{
  "code": 500,
  "message": "Failed to get backups from S3",
  "error": "Forbidden: Forbidden\n\tstatus code: 403, request id: 188901E137D5FB73, host id: dd9025bab4ad464b049177c95eb6ebf374d3b3fd1af9251148b658df7ac2e3e8"
}
```

**日志输出：**

```
level=error
  msg="Failed to get backups from S3: Forbidden: Forbidden..."
  error="Forbidden: Forbidden\n\tstatus code: 403, request id: xxx"
  method=GET
  path=/api/restores/backups
  ip=10.42.0.166
```

## 示例 2: 数据库错误处理

### 场景：获取不存在的备份

```go
func (h *BackupHandler) GetBackup(c *gin.Context) {
    idStr := c.Param("id")
    id, err := strconv.ParseUint(idStr, 10, 32)
    if err != nil {
        // 客户端错误：无效的 ID 格式
        api.HandleError(c, http.StatusBadRequest, "Invalid backup ID", err)
        return
    }

    backup, err := h.backupDao.GetByID(uint(id))
    if err != nil {
        if errors.Is(err, gorm.ErrRecordNotFound) {
            // 404 错误：资源不存在
            api.HandleError(c, http.StatusNotFound, "Backup not found", err)
            return
        }
        // 500 错误：数据库错误
        api.HandleError(c, http.StatusInternalServerError, "Failed to get backup", err)
        return
    }

    c.JSON(http.StatusOK, Response{
        Code:    200,
        Message: "Success",
        Data:    backup,
    })
}
```

**测试：**

```bash
# 测试无效 ID
curl http://localhost:8080/api/backups/abc
# 响应: {"code":400,"message":"Invalid backup ID","error":"strconv.ParseUint: parsing \"abc\": invalid syntax"}

# 测试不存在的 ID
curl http://localhost:8080/api/backups/99999
# 响应: {"code":404,"message":"Backup not found","error":"record not found"}

# 测试正常情况
curl http://localhost:8080/api/backups/1
# 响应: {"code":200,"message":"Success","data":{...}}
```

## 示例 3: 敏感信息保护

### 场景：数据库连接失败

```go
func (h *BackupHandler) ListBackups(c *gin.Context) {
    // 尝试连接数据库
    err := h.dbManager.PingConsoleDB()
    if err != nil {
        // ❌ 不要这样做 - 可能暴露数据库连接信息
        // api.HandleError(c, 500, "Database connection failed", err)

        // ✅ 正确做法 - 隐藏敏感错误信息
        api.HandleErrorWithoutDetail(c, http.StatusInternalServerError, "Service temporarily unavailable", err)
        return
    }

    // 继续处理...
}
```

**效果：**

前端收到的响应：
```json
{
  "code": 500,
  "message": "Service temporarily unavailable"
}
```

服务器日志（包含完整错误信息）：
```
level=error
  msg="Service temporarily unavailable: dial tcp 127.0.0.1:3306: connect: connection refused"
  error="dial tcp 127.0.0.1:3306: connect: connection refused"
  method=GET
  path=/api/backups
```

## 示例 4: 多层错误包装

### 场景：复杂的备份创建流程

```go
func (s *BackupService) CreateBackup(req CreateBackupRequest) (*Backup, error) {
    // 1. 验证存储配置
    storage, err := s.storageDao.GetByStorageID(req.StorageID)
    if err != nil {
        return nil, api.WrapError(err, "failed to get storage config")
    }

    // 2. 创建 S3 客户端
    s3Client, err := s.createS3Client(storage)
    if err != nil {
        return nil, api.WrapError(err, "failed to create S3 client")
    }

    // 3. 导出数据
    data, err := s.exportData()
    if err != nil {
        return nil, api.WrapError(err, "failed to export data")
    }

    // 4. 上传到 S3
    err = s3Client.UploadFile(data.Path, data.S3Key)
    if err != nil {
        return nil, api.WrapError(err, "failed to upload to S3")
    }

    return backup, nil
}

// Handler 中调用
func (h *BackupHandler) CreateBackup(c *gin.Context) {
    backup, err := h.backupService.CreateBackup(req)
    if err != nil {
        // 错误已经包含完整的调用链信息
        api.HandleError(c, http.StatusInternalServerError, "Failed to create backup", err)
        return
    }

    c.JSON(http.StatusOK, Response{Code: 200, Data: backup})
}
```

**错误响应示例：**

```json
{
  "code": 500,
  "message": "Failed to create backup",
  "error": "failed to upload to S3: failed to create S3 client: failed to get storage config: record not found"
}
```

这样可以清楚地看到错误发生的完整调用链。

## 示例 5: Panic 自动恢复

### 场景：意外的 panic

```go
func (h *BackupHandler) DangerousOperation(c *gin.Context) {
    // 假设这里发生了意外的 panic
    var data *SomeData = nil
    value := data.Field // panic: nil pointer dereference

    c.JSON(http.StatusOK, value)
}
```

**不使用错误处理中间件：**
- 服务器直接崩溃
- 客户端收到连接重置错误
- 没有任何错误日志

**使用错误处理中间件：**

响应：
```json
{
  "code": 500,
  "message": "Internal server error",
  "error": "runtime error: invalid memory address or nil pointer dereference"
}
```

日志：
```
level=error
  msg="Panic recovered: runtime error: invalid memory address or nil pointer dereference"
  error="runtime error: invalid memory address or nil pointer dereference"
  method=GET
  path=/api/backups/dangerous
  stack="goroutine 1 [running]:\n... (完整堆栈)"
```

服务器继续运行，不会崩溃！

## 示例 6: 批量操作错误处理

### 场景：批量删除备份

```go
func (h *BackupHandler) BatchDelete(c *gin.Context) {
    var req BatchDeleteRequest
    if err := c.ShouldBindJSON(&req); err != nil {
        api.HandleError(c, http.StatusBadRequest, "Invalid request", err)
        return
    }

    results := make([]BatchResult, 0, len(req.IDs))
    hasError := false

    for _, id := range req.IDs {
        err := h.backupDao.Delete(id)
        if err != nil {
            hasError = true
            results = append(results, BatchResult{
                ID:      id,
                Success: false,
                Error:   err.Error(),
            })
            // 记录日志但继续处理其他项
            logrus.Errorf("Failed to delete backup %d: %v", id, err)
        } else {
            results = append(results, BatchResult{
                ID:      id,
                Success: true,
            })
        }
    }

    if hasError {
        // 部分失败，返回 207 Multi-Status
        c.JSON(http.StatusMultiStatus, Response{
            Code:    207,
            Message: "Some operations failed",
            Data:    results,
        })
    } else {
        // 全部成功
        c.JSON(http.StatusOK, Response{
            Code:    200,
            Message: "All operations succeeded",
            Data:    results,
        })
    }
}
```

## 测试建议

### 1. 单元测试错误处理

```go
func TestBackupHandler_GetBackup_NotFound(t *testing.T) {
    // 设置测试环境
    gin.SetMode(gin.TestMode)
    router := gin.New()
    router.Use(api.ErrorHandlerMiddleware(true))

    // 模拟 handler
    mockDao := &MockBackupDao{
        GetByIDFunc: func(id uint) (*models.Backup, error) {
            return nil, gorm.ErrRecordNotFound
        },
    }

    handler := api.NewBackupHandler(mockDao)
    router.GET("/backups/:id", handler.GetBackup)

    // 发起请求
    w := httptest.NewRecorder()
    req, _ := http.NewRequest("GET", "/backups/1", nil)
    router.ServeHTTP(w, req)

    // 验证响应
    assert.Equal(t, 404, w.Code)

    var resp api.ErrorResponse
    json.Unmarshal(w.Body.Bytes(), &resp)
    assert.Equal(t, 404, resp.Code)
    assert.Equal(t, "Backup not found", resp.Message)
    assert.Contains(t, resp.Error, "record not found")
}
```

### 2. 集成测试

```bash
# 测试脚本
#!/bin/bash

BASE_URL="http://localhost:8080"

echo "测试 1: 无效参数"
curl -X POST $BASE_URL/api/backups \
  -H "Content-Type: application/json" \
  -d '{"invalid": "data"}'

echo -e "\n\n测试 2: 不存在的资源"
curl $BASE_URL/api/backups/99999

echo -e "\n\n测试 3: S3 权限错误"
curl "$BASE_URL/api/restores/backups?storage_id=invalid"

echo -e "\n\n测试 4: 正常请求"
curl $BASE_URL/api/backups

echo -e "\n\n所有测试完成"
```

## 迁移清单

将现有代码迁移到新的错误处理机制：

- [x] 创建错误处理中间件 (`error_middleware.go`)
- [x] 更新路由配置 (`router.go`)
- [x] 更新一个示例 handler (`restore_handler.go`)
- [ ] 逐步迁移其他 handlers：
  - [ ] `storage_handler.go`
  - [ ] `backup_handler.go`
  - [ ] `schedule_handler.go`
- [ ] 添加单元测试
- [ ] 更新 API 文档

## 常见错误码参考

| 状态码 | 含义 | 使用场景 |
|--------|------|----------|
| 400 | Bad Request | 请求参数无效、格式错误 |
| 401 | Unauthorized | 未认证 |
| 403 | Forbidden | 无权限 |
| 404 | Not Found | 资源不存在 |
| 409 | Conflict | 资源冲突（如重复创建）|
| 422 | Unprocessable Entity | 业务逻辑验证失败 |
| 500 | Internal Server Error | 服务器内部错误 |
| 503 | Service Unavailable | 服务暂时不可用 |
