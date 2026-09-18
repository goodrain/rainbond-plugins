# 数据库迁移指南

## 问题说明

**原设计缺陷：**
- `workflow_executions` 表通过 `template_id` 关联模板
- 模板更新后，无法还原历史执行时的配置
- 模板删除后，历史记录失去关联

**解决方案：**
- 添加 `template_snapshot` 字段保存执行时的完整模板快照
- 即使模板被更新或删除，历史记录仍保留完整现场

## 迁移步骤

### 1. 备份数据库
```bash
# MySQL
mysqldump -u root -p rbd_pipeline > backup_$(date +%Y%m%d_%H%M%S).sql

# SQLite
cp data/rbd-pipeline.db data/rbd-pipeline.db.backup
```

### 2. 执行迁移脚本

**如果使用 MySQL：**
```bash
mysql -u root -p rbd_pipeline < migrations/001_add_template_snapshot.sql
```

**如果使用 SQLite（GORM 会自动迁移）：**
```bash
# 直接重启服务，GORM AutoMigrate 会自动添加新字段
# 或手动执行 SQLite 重建表（见迁移脚本注释）
```

### 3. 重新部署 API 服务

```bash
# 重新构建镜像
cd rbd-pipeline-api
docker build -t rbd-pipeline-api:latest .

# 重启服务
kubectl rollout restart deployment/rbd-pipeline-api -n liushuixian
```

### 4. 验证迁移

**检查表结构：**
```sql
-- MySQL
DESCRIBE workflow_executions;

-- SQLite
.schema workflow_executions
```

应该看到新字段：
```
template_snapshot | json | YES | | NULL | 执行时的模板快照（完整配置）
```

**测试执行新的 workflow：**
```bash
# 创建并执行一个 workflow
curl -X POST http://api-url/api/v1/workflows/templates/{uuid}/execute

# 查询执行记录
curl http://api-url/api/v1/workflows/templates/{uuid}/executions

# 检查返回的 templateSnapshot 字段是否包含完整配置
```

## 数据兼容性

**已存在的执行记录：**
- `template_snapshot` 字段为 `NULL` 或空 JSON `{}`
- 这些历史记录无法追溯原始配置（已丢失）
- 不影响系统功能，只是无法查看旧记录的配置快照

**新的执行记录：**
- 自动保存完整的模板快照
- 包含 uuid, name, description, stages, triggers
- 永久保留执行时的配置现场

## 快照字段结构

```json
{
  "uuid": "b80c997eb40b4182ad17c6f34ef399ec",
  "name": "生产环境部署",
  "description": "自动化部署微服务应用到生产环境",
  "stages": [
    {
      "name": "开发环境部署",
      "taskLayout": "parallel",
      "tasks": [
        {
          "type": "deploy",
          "name": "部署前端",
          "config": {
            "team": "team-1",
            "templateId": "template-2",
            "applicationName": "frontend-web"
          }
        }
      ]
    }
  ],
  "triggers": [
    {
      "type": "schedule",
      "name": "每日定时",
      "enabled": true,
      "config": {
        "cron": "0 2 * * *"
      }
    }
  ]
}
```

## 回滚

如果需要回滚到旧版本：

```sql
-- MySQL
ALTER TABLE workflow_executions DROP COLUMN template_snapshot;

-- SQLite
-- 需要重建表（见原表结构）
```

然后恢复旧版本的 API 服务代码。
