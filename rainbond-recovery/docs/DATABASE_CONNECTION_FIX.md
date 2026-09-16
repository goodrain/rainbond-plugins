# 数据库连接 Nil 指针修复

## 问题描述

在创建定时备份计划时遇到 panic 错误：

```
runtime error: invalid memory address or nil pointer dereference
```

**错误堆栈：**
```
github.com/goodrain/rainbond-recovery/pkg/db.(*Manager).GetPluginDB(...)
    /app/pkg/db/migrate.go:117
github.com/goodrain/rainbond-recovery/pkg/schedule.(*ScheduleManager).AddSchedule(...)
    /app/pkg/schedule/manager.go:179
github.com/goodrain/rainbond-recovery/pkg/api.(*ScheduleHandler).CreateSchedule(...)
    /app/pkg/api/schedule_handler.go:161
```

## 根本原因

当应用启动时如果没有配置 Plugin 数据库连接参数（`PLUGIN_DB_DSN` 或相关环境变量），`pluginDB` 字段会保持 `nil`。后续代码直接调用 `GetPluginDB()` 并使用返回值，没有检查是否为 `nil`，导致访问 nil 指针而 panic。

## 解决方案

### 1. 新增辅助方法

在 `pkg/db/migrate.go` 中添加了三个方法：

```go
// GetPluginDB 获取Plugin数据库连接（原有方法，保持兼容性）
func (m *Manager) GetPluginDB() *gorm.DB {
    return m.pluginDB
}

// GetPluginDBOrError 获取Plugin数据库连接，如果未配置则返回错误
func (m *Manager) GetPluginDBOrError() (*gorm.DB, error) {
    if m.pluginDB == nil {
        return nil, fmt.Errorf("plugin database not configured, please set PLUGIN_DB_DSN or database connection parameters")
    }
    return m.pluginDB, nil
}

// MustGetPluginDB 获取Plugin数据库连接，如果未配置则panic（仅用于初始化阶段）
func (m *Manager) MustGetPluginDB() *gorm.DB {
    if m.pluginDB == nil {
        panic("plugin database not configured, please set PLUGIN_DB_DSN or database connection parameters")
    }
    return m.pluginDB
}
```

### 2. 在关键入口点添加检查

在以下关键方法的开始处添加了数据库连接检查：

**`pkg/schedule/manager.go:AddSchedule()`**
```go
func (m *ScheduleManager) AddSchedule(storageID, cronExpr string, enabled bool) error {
    // 验证cron表达式...

    // 获取数据库连接（带错误检查）
    pluginDB, err := m.dbManager.GetPluginDBOrError()
    if err != nil {
        return err
    }

    // 使用 pluginDB...
}
```

**`pkg/service/backup_service.go:CreateBackup()`**
```go
func (s *BackupService) CreateBackup(req *CreateBackupRequest) (*CreateBackupResponse, error) {
    // 检查数据库连接
    if _, err := s.dbManager.GetPluginDBOrError(); err != nil {
        return nil, err
    }

    // 继续处理...
}
```

**`pkg/service/restore_service.go:StartRestoreExecution()`**
```go
func (s *RestoreService) StartRestoreExecution(restoreID string, req *CreateRestoreRequest) error {
    // 检查数据库连接
    if _, err := s.dbManager.GetPluginDBOrError(); err != nil {
        return err
    }

    // 继续处理...
}
```

## 效果

### 修复前

```
time="2026-01-09T16:30:30+08:00" level=error
  msg="Panic recovered: runtime error: invalid memory address or nil pointer dereference"
  error="runtime error: invalid memory address or nil pointer dereference"
  method=POST
  path=/api/schedule
  status=500
```

返回给前端：
```json
{
  "code": 500,
  "message": "Internal server error",
  "error": "runtime error: invalid memory address or nil pointer dereference"
}
```

### 修复后

```
time="2026-01-09T16:30:30+08:00" level=error
  msg="Failed to add schedule task: plugin database not configured, please set PLUGIN_DB_DSN or database connection parameters"
  method=POST
  path=/api/schedule
  status=500
```

返回给前端：
```json
{
  "code": 500,
  "message": "Config saved but failed to start schedule task",
  "error": "plugin database not configured, please set PLUGIN_DB_DSN or database connection parameters"
}
```

## 如何配置数据库

### 方式 1: 使用 DSN 环境变量

```bash
export PLUGIN_DB_DSN="user:password@tcp(host:port)/dbname?charset=utf8mb4&parseTime=True&loc=Local"
```

### 方式 2: 使用分开的环境变量

```bash
export PLUGIN_DB_HOST="127.0.0.1"
export PLUGIN_DB_PORT="3306"
export PLUGIN_DB_USER="root"
export PLUGIN_DB_PASSWORD="password"
export PLUGIN_DB_NAME="rainbond_recovery"
```

### 方式 3: 使用命令行参数

```bash
./rainbond-recovery \
  --plugin-db-host=127.0.0.1 \
  --plugin-db-port=3306 \
  --plugin-db-user=root \
  --plugin-db-password=password \
  --plugin-db-name=rainbond_recovery
```

或使用 DSN：
```bash
./rainbond-recovery --plugin-db-dsn="user:password@tcp(host:port)/dbname"
```

## 检查清单

在部署时，确保：

- [ ] 设置了 `PLUGIN_DB_DSN` 或相关数据库连接参数
- [ ] 数据库已创建并可访问
- [ ] 数据库用户有足够的权限（CREATE, INSERT, UPDATE, DELETE, SELECT）
- [ ] 应用启动日志中没有数据库连接错误

## 验证数据库连接

启动应用后，检查日志：

**成功连接：**
```
time="..." level=info msg="Database connected"
time="..." level=info msg="Database migration completed"
```

**未配置数据库：**
```
time="..." level=warning msg="Database not configured, will use default database"
```

**连接失败：**
```
time="..." level=fatal msg="Failed to connect to plugin database: dial tcp ...: connect: connection refused"
```

## 相关文件

修改的文件：
- `pkg/db/migrate.go` - 添加 `GetPluginDBOrError()` 和 `MustGetPluginDB()` 方法
- `pkg/schedule/manager.go` - 在 `AddSchedule()` 中添加数据库检查
- `pkg/service/backup_service.go` - 在 `CreateBackup()` 中添加数据库检查
- `pkg/service/restore_service.go` - 在 `StartRestoreExecution()` 中添加数据库检查

## 最佳实践

### 1. 使用 `GetPluginDBOrError()` 代替 `GetPluginDB()`

在 Service 层和关键业务逻辑中，优先使用 `GetPluginDBOrError()`：

```go
// ❌ 可能导致 panic
db := s.dbManager.GetPluginDB()
err := db.Create(&record).Error

// ✅ 推荐：返回清晰的错误
db, err := s.dbManager.GetPluginDBOrError()
if err != nil {
    return err
}
err = db.Create(&record).Error
```

### 2. 在初始化阶段使用 `MustGetPluginDB()`

如果在应用初始化阶段，数据库连接是必须的，使用 `MustGetPluginDB()`：

```go
func init() {
    db := dbManager.MustGetPluginDB()
    // 必须有数据库连接才能继续
    if err := db.AutoMigrate(&models.SomeModel{}); err != nil {
        panic(err)
    }
}
```

### 3. 保持 `GetPluginDB()` 用于兼容性

原有的 `GetPluginDB()` 方法保持不变，用于：
- 已经做过 nil 检查的代码
- 确定数据库一定已初始化的场景
- 保持现有代码的兼容性

## 未来改进

可以考虑的进一步改进：

1. **统一检查所有调用点** - 审查所有 `GetPluginDB()` 的调用，逐步迁移到 `GetPluginDBOrError()`
2. **添加健康检查端点** - 在 `/health` 端点中包含数据库连接状态
3. **启动时验证** - 在应用启动时强制验证数据库连接（可选）
4. **数据库连接池监控** - 监控数据库连接池状态，及时发现问题
