# 数据库配置指南

rbd-pipeline 支持三种数据库：**SQLite**（默认）、**MySQL** 和 **PostgreSQL**。

## 快速开始

### 使用 SQLite（默认，推荐用于开发和测试）

无需任何配置，直接运行即可：

```bash
./rbd-pipeline-api
```

数据库文件将自动创建在 `./data/rbd_pipeline.db`。

### 切换到 MySQL

```bash
# 方式 1：命令行参数
./rbd-pipeline-api \
  --database-driver=mysql \
  --database-host=localhost \
  --database-port=3306 \
  --database-username=root \
  --database-password=your_password \
  --database-database=rbd_pipeline

# 方式 2：环境变量
export RBD_PIPELINE_DATABASE_DRIVER=mysql
export RBD_PIPELINE_DATABASE_HOST=localhost
export RBD_PIPELINE_DATABASE_PORT=3306
export RBD_PIPELINE_DATABASE_USERNAME=root
export RBD_PIPELINE_DATABASE_PASSWORD=your_password
export RBD_PIPELINE_DATABASE_DATABASE=rbd_pipeline
./rbd-pipeline-api
```

### 切换到 PostgreSQL

```bash
export RBD_PIPELINE_DATABASE_DRIVER=postgres
export RBD_PIPELINE_DATABASE_HOST=localhost
export RBD_PIPELINE_DATABASE_PORT=5432
export RBD_PIPELINE_DATABASE_USERNAME=postgres
export RBD_PIPELINE_DATABASE_PASSWORD=your_password
export RBD_PIPELINE_DATABASE_DATABASE=rbd_pipeline
./rbd-pipeline-api
```

## 数据库初始化

### SQLite

SQLite 数据库文件和目录会自动创建，无需手动初始化。首次运行时需要执行迁移：

```bash
# 运行 API 服务，会自动创建表结构
./rbd-pipeline-api
```

或者使用迁移工具：

```bash
# 假设有迁移工具
./migrate -database sqlite://./data/rbd_pipeline.db -path migrations up
```

### MySQL

1. 创建数据库：

```sql
CREATE DATABASE rbd_pipeline CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

2. 运行迁移脚本：

```bash
# 使用 MySQL 客户端
mysql -h localhost -u root -p rbd_pipeline < migrations/001_create_workflow_templates.sql
mysql -h localhost -u root -p rbd_pipeline < migrations/002_create_triggers.sql
mysql -h localhost -u root -p rbd_pipeline < migrations/003_create_workflow_executions.sql
```

或使用迁移工具（如果项目集成了）：

```bash
./migrate -database "mysql://root:password@tcp(localhost:3306)/rbd_pipeline" -path migrations up
```

### PostgreSQL

1. 创建数据库：

```sql
CREATE DATABASE rbd_pipeline ENCODING 'UTF8';
```

2. 运行迁移脚本：

```bash
psql -h localhost -U postgres -d rbd_pipeline -f migrations/001_create_workflow_templates.sql
psql -h localhost -U postgres -d rbd_pipeline -f migrations/002_create_triggers.sql
psql -h localhost -U postgres -d rbd_pipeline -f migrations/003_create_workflow_executions.sql
```

## Kubernetes 部署

### 使用 SQLite

**优点**：
- 无需额外部署数据库服务
- 配置简单
- 资源消耗低

**限制**：
- 只能单副本部署（`replicas: 1`）
- 需要 PVC 持久化存储

配置示例（`rbd-pipeline-api/deploy/deployment.yaml`）：

```yaml
spec:
  replicas: 1  # SQLite 只能单副本
  template:
    spec:
      containers:
      - name: api
        env:
        - name: RBD_PIPELINE_DATABASE_DRIVER
          value: "sqlite"
        - name: RBD_PIPELINE_DATABASE_DATABASE
          value: "/app/data/rbd_pipeline.db"
        volumeMounts:
        - name: data
          mountPath: /app/data
      volumes:
      - name: data
        persistentVolumeClaim:
          claimName: rbd-pipeline-api-data
```

部署 PVC：

```bash
kubectl apply -f rbd-pipeline-api/deploy/pvc.yaml
```

### 使用 MySQL

**优点**：
- 支持多副本部署（高可用）
- 更好的并发性能
- 独立的备份和恢复

**要求**：
- 需要部署 MySQL 服务
- 需要创建数据库和用户

配置示例：

```yaml
spec:
  replicas: 2  # 可多副本
  template:
    spec:
      containers:
      - name: api
        env:
        - name: RBD_PIPELINE_DATABASE_DRIVER
          value: "mysql"
        - name: RBD_PIPELINE_DATABASE_HOST
          value: "rbd-pipeline-mysql"  # MySQL 服务名
        - name: RBD_PIPELINE_DATABASE_PORT
          value: "3306"
        - name: RBD_PIPELINE_DATABASE_USERNAME
          value: "root"
        - name: RBD_PIPELINE_DATABASE_PASSWORD
          valueFrom:
            secretKeyRef:
              name: rbd-pipeline-api-secret
              key: database-password
        - name: RBD_PIPELINE_DATABASE_DATABASE
          value: "rbd_pipeline"
```

部署 MySQL（可选，如果使用测试 MySQL）：

```bash
kubectl apply -f deploy/mysql.yaml
```

## 生产环境建议

### 小规模部署（< 100 workflows/day）

推荐使用 **SQLite**：
- 简单可靠
- 无需额外维护数据库
- 性能足够
- 注意：需要定期备份 SQLite 文件

### 中大规模部署（> 100 workflows/day 或需要高可用）

推荐使用 **MySQL** 或 **PostgreSQL**：
- 支持 API 多副本部署
- 更好的并发性能
- 完善的备份机制
- 支持读写分离、主从复制

### 性能对比

| 数据库 | 读取性能 | 写入性能 | 并发能力 | 运维复杂度 |
|--------|---------|---------|---------|-----------|
| SQLite | ⭐⭐⭐⭐⭐ | ⭐⭐⭐ | ⭐⭐ | ⭐⭐⭐⭐⭐ |
| MySQL  | ⭐⭐⭐⭐ | ⭐⭐⭐⭐ | ⭐⭐⭐⭐⭐ | ⭐⭐⭐ |
| PostgreSQL | ⭐⭐⭐⭐ | ⭐⭐⭐⭐⭐ | ⭐⭐⭐⭐⭐ | ⭐⭐⭐ |

## 数据迁移

### 从 SQLite 迁移到 MySQL

1. 导出 SQLite 数据：

```bash
# 使用工具如 sqlite3mysql 或手动导出
sqlite3 ./data/rbd_pipeline.db .dump > data.sql
```

2. 转换 SQL 语法（SQLite 和 MySQL 语法略有不同）

3. 导入到 MySQL：

```bash
mysql -h localhost -u root -p rbd_pipeline < data.sql
```

4. 更新配置，重启服务：

```bash
export RBD_PIPELINE_DATABASE_DRIVER=mysql
export RBD_PIPELINE_DATABASE_HOST=localhost
# ... 其他配置
./rbd-pipeline-api
```

## 备份和恢复

### SQLite 备份

```bash
# 简单备份（停止服务后）
cp ./data/rbd_pipeline.db ./backups/rbd_pipeline_$(date +%Y%m%d).db

# 在线备份
sqlite3 ./data/rbd_pipeline.db ".backup ./backups/rbd_pipeline_$(date +%Y%m%d).db"
```

### SQLite 恢复

```bash
# 恢复备份
cp ./backups/rbd_pipeline_20240115.db ./data/rbd_pipeline.db
```

### MySQL 备份

```bash
mysqldump -h localhost -u root -p rbd_pipeline > backup_$(date +%Y%m%d).sql
```

### MySQL 恢复

```bash
mysql -h localhost -u root -p rbd_pipeline < backup_20240115.sql
```

## 故障排查

### SQLite 常见问题

1. **错误：database is locked**
   - 原因：多个进程同时写入
   - 解决：确保只有一个 API 实例运行

2. **错误：unable to open database file**
   - 原因：权限问题或目录不存在
   - 解决：检查文件权限，确保目录存在且可写

3. **性能下降**
   - 原因：数据库文件过大或表缺少索引
   - 解决：定期清理旧数据，检查索引

### MySQL 常见问题

1. **连接超时**
   - 检查网络连接
   - 检查 MySQL 服务状态
   - 检查防火墙规则

2. **字符集问题**
   - 确保数据库使用 `utf8mb4` 字符集
   - 检查连接字符串中的 `charset` 参数

## 更多信息

详细配置说明请参考：[CONFIGURATION.md](./CONFIGURATION.md)
