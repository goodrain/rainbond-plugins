# 统一错误处理机制

## 概述

系统实现了统一的错误处理中间件，确保所有错误都能被正确捕获并返回给前端，不会被"吞掉"。

## 特性

1. **自动捕获 Panic** - 所有 panic 都会被捕获并转换为 500 错误响应
2. **统一错误格式** - 所有错误响应使用一致的 JSON 格式
3. **详细错误日志** - 所有错误都会被记录到日志中，包含上下文信息
4. **开发模式支持** - 开发环境可以返回堆栈信息，便于调试
5. **错误辅助函数** - 提供多个辅助函数简化错误处理

## 错误响应格式

所有错误响应都使用以下 JSON 格式：

```json
{
  "code": 500,
  "message": "操作失败的简短描述",
  "error": "详细的错误信息",
  "stack": "堆栈信息（仅开发环境）"
}
```

### 字段说明

- `code`: HTTP 状态码
- `message`: 用户友好的错误描述
- `error`: 详细的技术错误信息（可选）
- `stack`: 堆栈跟踪信息（仅在开发环境显示）

## 环境变量配置

### SHOW_ERROR_STACK

控制是否在错误响应中返回堆栈信息。

```bash
# 开发环境 - 显示堆栈信息
export SHOW_ERROR_STACK=true

# 生产环境 - 不显示堆栈信息（默认）
export SHOW_ERROR_STACK=false
```

或者使用 GIN_MODE：

```bash
# 开发模式（自动显示堆栈）
export GIN_MODE=debug

# 生产模式（不显示堆栈）
export GIN_MODE=release
```

## 在 Handler 中使用

### 1. 使用 HandleError 函数

适用于需要返回详细错误信息的场景：

```go
func (h *Handler) SomeEndpoint(c *gin.Context) {
    result, err := someOperation()
    if err != nil {
        // 统一错误处理：记录日志并返回错误响应
        api.HandleError(c, http.StatusInternalServerError, "操作失败", err)
        return
    }

    c.JSON(http.StatusOK, result)
}
```

### 2. 使用 HandleErrorWithoutDetail 函数

适用于不应暴露详细错误信息的敏感场景（如数据库连接、密钥错误等）：

```go
func (h *Handler) SecureEndpoint(c *gin.Context) {
    err := connectDatabase()
    if err != nil {
        // 记录详细日志，但只返回简单错误信息
        api.HandleErrorWithoutDetail(c, http.StatusInternalServerError, "系统内部错误", err)
        return
    }

    c.JSON(http.StatusOK, gin.H{"status": "ok"})
}
```

### 3. 使用 WrapError 添加上下文

为错误添加上下文信息，便于追踪：

```go
func (h *Handler) ComplexEndpoint(c *gin.Context) {
    data, err := fetchData()
    if err != nil {
        err = api.WrapError(err, "failed to fetch data")
        api.HandleError(c, http.StatusInternalServerError, "获取数据失败", err)
        return
    }

    err = processData(data)
    if err != nil {
        err = api.WrapError(err, "failed to process data")
        api.HandleError(c, http.StatusInternalServerError, "处理数据失败", err)
        return
    }

    c.JSON(http.StatusOK, gin.H{"status": "ok"})
}
```

## 错误处理最佳实践

### 1. 始终处理错误

**❌ 错误示例：**

```go
result, err := someOperation()
// 没有检查错误，可能导致 panic 或错误行为
c.JSON(http.StatusOK, result)
```

**✅ 正确示例：**

```go
result, err := someOperation()
if err != nil {
    api.HandleError(c, http.StatusInternalServerError, "操作失败", err)
    return
}
c.JSON(http.StatusOK, result)
```

### 2. 区分客户端错误和服务器错误

```go
// 客户端错误 (4xx)
if invalidInput {
    api.HandleError(c, http.StatusBadRequest, "无效的输入参数", err)
    return
}

// 资源不存在 (404)
if notFound {
    api.HandleError(c, http.StatusNotFound, "资源不存在", err)
    return
}

// 服务器错误 (5xx)
if err != nil {
    api.HandleError(c, http.StatusInternalServerError, "服务器内部错误", err)
    return
}
```

### 3. 使用有意义的错误消息

```go
// ❌ 不好的错误消息
api.HandleError(c, 500, "Error", err)

// ✅ 好的错误消息
api.HandleError(c, http.StatusInternalServerError, "Failed to create backup: S3 connection timeout", err)
```

### 4. 敏感信息不应暴露给客户端

```go
// ❌ 可能暴露敏感信息
if err != nil {
    c.JSON(500, gin.H{"error": fmt.Sprintf("DB password: %s", dbPassword)})
}

// ✅ 使用 HandleErrorWithoutDetail
if err != nil {
    api.HandleErrorWithoutDetail(c, http.StatusInternalServerError, "数据库连接失败", err)
}
```

## 自动捕获的错误类型

错误处理中间件会自动捕获：

1. **Panic** - 所有未捕获的 panic
2. **通过 c.Error() 添加的错误** - Gin 上下文中的错误
3. **4xx/5xx 状态码但没有响应体** - 自动补充错误响应

## 示例：完整的 Handler

```go
func (h *BackupHandler) CreateBackup(c *gin.Context) {
    var req CreateBackupRequest

    // 1. 参数验证
    if err := c.ShouldBindJSON(&req); err != nil {
        api.HandleError(c, http.StatusBadRequest, "Invalid request parameters", err)
        return
    }

    // 2. 业务逻辑验证
    storage, err := h.storageDao.GetByStorageID(req.StorageID)
    if err != nil {
        if errors.Is(err, gorm.ErrRecordNotFound) {
            api.HandleError(c, http.StatusNotFound, "Storage not found", err)
            return
        }
        api.HandleError(c, http.StatusInternalServerError, "Failed to get storage", err)
        return
    }

    // 3. 执行操作
    backup, err := h.backupService.CreateBackup(req)
    if err != nil {
        // 包装错误，添加上下文
        err = api.WrapError(err, "backup service failed")
        api.HandleError(c, http.StatusInternalServerError, "Failed to create backup", err)
        return
    }

    // 4. 成功响应
    c.JSON(http.StatusOK, Response{
        Code:    200,
        Message: "Success",
        Data:    backup,
    })
}
```

## 日志输出

所有错误都会自动记录到日志中，包含以下信息：

```
level=error msg="Failed to get backups from S3: Forbidden: Forbidden"
    error="Forbidden: Forbidden
    status code: 403, request id: xxx, host id: xxx"
    method=GET
    path=/api/restores/backups
    ip=10.42.0.166
```

## 测试错误处理

### 测试 Panic 恢复

```bash
# 故意触发 panic（用于测试）
curl http://localhost:8080/api/test/panic

# 响应：
{
  "code": 500,
  "message": "Internal server error",
  "error": "test panic",
  "stack": "goroutine 1 [running]:\n..."  // 仅开发环境
}
```

### 测试正常错误

```bash
# 访问不存在的资源
curl http://localhost:8080/api/backups/99999

# 响应：
{
  "code": 404,
  "message": "Backup not found",
  "error": "record not found"
}
```

## 迁移现有代码

### 旧的错误处理方式：

```go
if err != nil {
    logrus.Errorf("Failed to xxx: %v", err)
    c.JSON(http.StatusInternalServerError, Response{
        Code:    500,
        Message: "Failed to xxx: " + err.Error(),
    })
    return
}
```

### 新的错误处理方式：

```go
if err != nil {
    api.HandleError(c, http.StatusInternalServerError, "Failed to xxx", err)
    return
}
```

## 常见问题

### Q: 为什么有些错误没有返回 `error` 字段？

A: 使用了 `HandleErrorWithoutDetail` 函数，这是为了安全考虑，不暴露敏感的错误信息。

### Q: 如何在生产环境查看详细错误？

A: 详细错误信息会记录在日志中，但不会返回给客户端。通过日志系统查看完整的错误信息和堆栈。

### Q: 能否自定义错误响应格式？

A: 可以修改 `pkg/api/error_middleware.go` 中的 `ErrorResponse` 结构体。

### Q: 如何处理已有的错误处理代码？

A: 可以逐步迁移，新的错误处理中间件不会影响现有的错误处理代码，可以共存。建议逐步替换为新的 `HandleError` 函数。
