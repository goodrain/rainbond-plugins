# 错误处理快速参考

## 快速开始

### 1. 在 Handler 中处理错误

```go
import "github.com/goodrain/rainbond-recovery/pkg/api"

// 返回详细错误（推荐用于大多数场景）
if err != nil {
    api.HandleError(c, http.StatusInternalServerError, "操作失败", err)
    return
}

// 隐藏敏感错误信息（用于数据库连接、密钥等敏感错误）
if err != nil {
    api.HandleErrorWithoutDetail(c, http.StatusInternalServerError, "系统错误", err)
    return
}

// 包装错误，添加上下文信息
err = api.WrapError(err, "failed to upload file")
```

### 2. 启用开发模式（显示堆栈信息）

```bash
# 方式 1: 环境变量
export SHOW_ERROR_STACK=true

# 方式 2: Gin 模式
export GIN_MODE=debug
```

### 3. 错误响应格式

```json
{
  "code": 500,
  "message": "用户友好的错误描述",
  "error": "详细的技术错误信息",
  "stack": "堆栈信息（仅开发模式）"
}
```

## 常用模式

### 模式 1: 参数验证错误

```go
var req CreateBackupRequest
if err := c.ShouldBindJSON(&req); err != nil {
    api.HandleError(c, http.StatusBadRequest, "Invalid request parameters", err)
    return
}
```

### 模式 2: 资源不存在

```go
backup, err := h.backupDao.GetByID(id)
if err != nil {
    if errors.Is(err, gorm.ErrRecordNotFound) {
        api.HandleError(c, http.StatusNotFound, "Backup not found", err)
        return
    }
    api.HandleError(c, http.StatusInternalServerError, "Failed to get backup", err)
    return
}
```

### 模式 3: 业务逻辑验证

```go
if !storage.Enabled {
    api.HandleError(c, http.StatusBadRequest, "Storage is disabled", fmt.Errorf("storage_id: %s", storage.StorageID))
    return
}
```

### 模式 4: 外部服务错误（S3, K8s 等）

```go
err := s3Client.UploadFile(localPath, s3Key)
if err != nil {
    api.HandleError(c, http.StatusInternalServerError, "Failed to upload to S3", err)
    return
}
```

### 模式 5: 多层错误传递

```go
// 在 Service 层
func (s *Service) DoSomething() error {
    err := s.step1()
    if err != nil {
        return api.WrapError(err, "step1 failed")
    }

    err = s.step2()
    if err != nil {
        return api.WrapError(err, "step2 failed")
    }

    return nil
}

// 在 Handler 层
err := h.service.DoSomething()
if err != nil {
    api.HandleError(c, http.StatusInternalServerError, "Operation failed", err)
    return
}
```

## HTTP 状态码选择

| 场景 | 状态码 | 示例 |
|------|--------|------|
| 请求参数格式错误 | 400 | JSON 解析失败、必填字段缺失 |
| 资源不存在 | 404 | 备份ID不存在、存储配置未找到 |
| 业务逻辑验证失败 | 400 或 422 | 存储已禁用、备份状态不允许恢复 |
| 外部服务错误 | 500 或 502/503 | S3 连接失败、K8s API 错误 |
| 数据库错误 | 500 | 查询失败、连接超时 |
| 内部错误 | 500 | 未预期的错误、panic 恢复 |

## 迁移指南

### 旧代码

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

### 新代码

```go
if err != nil {
    api.HandleError(c, http.StatusInternalServerError, "Failed to xxx", err)
    return
}
```

**优点：**
- 自动记录日志（包含请求上下文）
- 统一的响应格式
- 代码更简洁
- 自动处理错误格式化

## 调试技巧

### 1. 查看完整错误堆栈

```bash
# 启动服务时启用堆栈显示
export SHOW_ERROR_STACK=true
./rainbond-recovery
```

### 2. 查看日志中的错误

```bash
# 过滤错误日志
docker logs -f rainbond-recovery | grep "level=error"

# 或使用 journalctl
journalctl -u rainbond-recovery -f | grep "error"
```

### 3. 使用 curl 测试错误处理

```bash
# 测试无效参数
curl -X POST http://localhost:8080/api/backups \
  -H "Content-Type: application/json" \
  -d '{}' | jq

# 测试不存在的资源
curl http://localhost:8080/api/backups/99999 | jq

# 测试 S3 错误
curl "http://localhost:8080/api/restores/backups?storage_id=invalid" | jq
```

### 4. 使用 jq 美化 JSON 输出

```bash
# 安装 jq
sudo apt install jq  # Ubuntu/Debian
brew install jq      # macOS

# 使用
curl http://localhost:8080/api/backups/1 | jq '.'
```

## 最佳实践总结

✅ **DO:**
- 总是检查并处理错误
- 使用合适的 HTTP 状态码
- 为错误添加有意义的上下文信息
- 敏感信息使用 `HandleErrorWithoutDetail`
- 在 Service 层使用 `WrapError` 添加调用链信息

❌ **DON'T:**
- 忽略错误
- 在错误消息中暴露敏感信息（密码、密钥、内部路径等）
- 使用 500 错误代替具体的客户端错误（400, 404 等）
- 在多个地方重复记录同一个错误
- 使用空的或无意义的错误消息

## 需要帮助？

- 查看完整文档：`docs/ERROR_HANDLING.md`
- 查看实战示例：`docs/ERROR_HANDLING_EXAMPLES.md`
- 查看代码：`pkg/api/error_middleware.go`

## 相关环境变量

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `SHOW_ERROR_STACK` | `false` | 是否在响应中返回堆栈信息 |
| `GIN_MODE` | `release` | Gin 模式（`debug`/`release`）|
| `LOG_LEVEL` | `info` | 日志级别（`debug`/`info`/`error`）|
