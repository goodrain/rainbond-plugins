# Console 数据库按 Region 过滤实现说明

## 概述

实现了按 `region_id` 过滤 Console 数据库查询的功能，确保备份时只导出指定集群的数据，而不是所有集群的数据。

## 问题背景

之前的实现在备份 Console 数据库时查询了所有表的全部数据，没有按照集群进行过滤。这导致：
1. 备份了不属于指定集群的数据
2. 备份文件过大
3. 恢复时可能导致数据混乱

## Rainbond 多集群架构

### 数据库关系

Rainbond 通过以下方式管理多集群：

1. **tenant_region 表** - 租户与集群的关联表
   - `tenant_id`: 租户ID
   - `region_name`: 集群ID/名称
   - 一个租户可以关联多个集群

2. **service_group 表** - 应用组（按集群隔离）
   - `tenant_id`: 租户ID
   - `region_name`: 集群ID/名称

3. **service_group_relation 表** - 组件与应用组关系
   - `tenant_id`: 租户ID
   - `region_name`: 集群ID/名称

### 过滤策略

根据表的特点，采用不同的过滤策略：

#### 1. 全局数据（不过滤）
以下表存储全局配置和用户信息，不按集群过滤：
- `auth_user`, `auth_group`, `auth_permission` 等认证相关表
- `user_info`, `user_role`, `user_administrator` 等用户表
- `role_info`, `perms_info`, `menus` 等权限表
- `oauth_service`, `user_oauth_service` 等 OAuth 表
- `console_config`, `console_sys_config` 等配置表
- `app_market`, `rainbond_center_app_version` 等云市表

#### 2. 按 region_name 过滤
直接包含 `region_name` 字段的表：
- `tenant_region` - 租户与集群关联
- `service_group` - 应用组
- `service_group_relation` - 组件关系
- `region_info` - 集群信息（用 region_id 过滤）

#### 3. 按 tenant_id 过滤
通过 `tenant_region` 表获取属于该集群的所有租户ID，然后过滤：
- `tenant_info` - 租户信息
- `tenant_user_permission` - 租户用户权限
- `tenant_user_role` - 租户用户角色
- `tenant_user_role_permission` - 租户用户角色权限
- `tenant_permission_group` - 租户权限组
- `tenant_perms` - 租户权限
- `team_invitation` - 团队邀请
- `team_gitlab_info` - 团队 GitLab 信息
- `rainbond_center_app` - 云市应用（按 create_team 过滤）

## 代码改动

### 1. metadata_exporter.go

#### 添加 regionID 字段
```go
type MetadataExporter struct {
    regionDB  *gorm.DB
    consoleDB *gorm.DB
    regionID  string // 集群ID，用于过滤Console数据库
}
```

#### 新增构造函数
```go
// NewMetadataExporterWithRegion 创建带Region过滤的元数据导出器
func NewMetadataExporterWithRegion(regionDB, consoleDB *gorm.DB, regionID string) *MetadataExporter
```

#### 修改 exportConsoleMetadata 方法
实现三层过滤逻辑：
1. 查询 `tenant_region` 表获取属于该集群的所有租户ID
2. 对有 `region_name` 字段的表直接按 `region_name` 过滤
3. 对其他租户相关表按 `tenant_id IN (...)` 过滤

#### 新增辅助方法
```go
// queryTableWithFilter 查询表数据（带单个字段过滤）
func (m *MetadataExporter) queryTableWithFilter(db *gorm.DB, tableName, filterField, filterValue string, result *[]map[string]interface{})

// queryTableWithTenantFilter 查询表数据（按租户ID列表过滤）
func (m *MetadataExporter) queryTableWithTenantFilter(db *gorm.DB, tableName, filterField string, tenantIDs []string, result *[]map[string]interface{})
```

### 2. backup_service.go

修改备份执行逻辑，根据 `req.RegionID` 选择使用带过滤的 exporter：

```go
// 使用带Region过滤的exporter（如果提供了RegionID）
var exporter *MetadataExporter
if req.RegionID != "" {
    logrus.Infof("Creating metadata exporter with region filter: %s", req.RegionID)
    exporter = NewMetadataExporterWithRegion(s.dbManager.GetRegionDB(), s.dbManager.GetConsoleDB(), req.RegionID)
} else {
    logrus.Info("Creating metadata exporter without region filter")
    exporter = NewMetadataExporter(s.dbManager.GetRegionDB(), s.dbManager.GetConsoleDB())
}
```

## 使用示例

### 创建集群备份

```bash
curl -X POST http://localhost:8080/api/backups \
  -H "Content-Type: application/json" \
  -d '{
    "backup_name": "集群1全量备份",
    "storage_id": "storage-001",
    "region_id": "region-uuid-123"
  }'
```

### 查看日志

备份日志会显示过滤信息：
```
INFO: Creating metadata exporter with region filter: region-uuid-123
INFO: Filtering Console metadata by region_id: region-uuid-123
INFO: Found 5 tenants for region region-uuid-123
DEBUG: Exported 5 records from table tenant_info with 5 tenants
DEBUG: Exported 10 records from table service_group with filter region_name=region-uuid-123
```

## 验证方法

### 1. 检查备份元数据

解压备份文件查看 `metadata.json`：
```bash
tar -xzf backup-xxx.tar.gz metadata.json
cat metadata.json | jq '.console_metadata.tenant_region'
```

应该只看到指定 region 的租户关联记录。

### 2. 对比租户数量

查询数据库验证：
```sql
-- 查询该 region 的租户数量
SELECT COUNT(DISTINCT tenant_id) FROM tenant_region WHERE region_name = 'region-uuid-123';

-- 查询该 region 的应用组数量
SELECT COUNT(*) FROM service_group WHERE region_name = 'region-uuid-123';
```

对比备份元数据中的数量是否一致。

### 3. 检查应用组数据

验证 `service_group` 表的数据：
```bash
cat metadata.json | jq '.console_metadata.service_group[] | {tenant_id, group_name, region_name}'
```

所有记录的 `region_name` 应该都是指定的 region ID。

## 注意事项

1. **Region ID 格式**
   - `region_id` 参数传递的是集群的 UUID
   - Console 数据库中使用 `region_name` 字段存储，实际上是 region UUID
   - 两者是同一个值，不同的命名

2. **全局数据的处理**
   - 用户、角色、权限等全局数据仍然会全量导出
   - 这是为了保证恢复后用户可以正常登录
   - 恢复时需要去重处理

3. **Region 数据库**
   - Region 数据库的数据本身就是单集群的，不需要额外过滤
   - `exportRegionMetadata()` 方法保持不变

4. **向后兼容**
   - 保留了原有的 `NewMetadataExporter()` 方法
   - 如果不传 `region_id`，行为与之前一致（全量备份）
   - 定时备份等场景可以继续使用全量备份

## 性能影响

1. **查询优化**
   - 使用 `IN` 查询过滤租户相关数据
   - 建议在 `tenant_id` 字段上建立索引
   - `region_name` 字段已有索引（多数表）

2. **备份时间**
   - 单集群备份时间显著减少
   - 数据量减少 50-90%（取决于集群数量）

3. **存储空间**
   - 备份文件大小大幅减小
   - S3 存储成本降低

## 后续优化建议

1. **企业信息过滤**
   - 当前 `tenant_enterprise` 表未严格过滤
   - 可以通过 `tenant_info.enterprise_id` 关联过滤

2. **云市应用过滤**
   - `rainbond_center_app` 按 `create_team` 过滤
   - 考虑是否需要包含企业级共享应用

3. **配置项优化**
   - 考虑添加配置项控制全局数据的导出策略
   - 例如：是否导出所有用户，还是只导出相关租户的用户

## 测试建议

1. **单元测试**
   - 测试 `queryTableWithFilter` 方法
   - 测试 `queryTableWithTenantFilter` 方法
   - 验证过滤逻辑正确性

2. **集成测试**
   - 创建多集群环境
   - 备份指定集群
   - 验证备份内容只包含该集群数据

3. **恢复测试**
   - 恢复备份到新集群
   - 验证租户、应用、组件数据完整性
   - 验证用户可以正常登录和访问

---

**文档版本**: 1.0
**更新日期**: 2026-01-09
**相关文件**:
- `pkg/service/metadata_exporter.go`
- `pkg/service/backup_service.go`
- `API_DOCUMENTATION.md`
