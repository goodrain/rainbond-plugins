# Rainbond 灾难备份恢复插件

Rainbond 平台的独立灾难备份和恢复插件，支持全量备份、定时备份、S3存储、上传备份文件等功能。

## 功能特性

- ✅ 全量平台备份（元数据 + PV/PVC）
- ✅ S3存储支持（多存储配置）
- ✅ 上传备份文件
- ✅ 定时备份（单条规则）
- ✅ 全量恢复
- ✅ 事件日志查询
- ✅ S3备份索引（高性能查询）

## 快速开始

### 1. 编译

```bash
go build -o disaster-backup-plugin ./cmd/main.go
```

### 2. 运行

```bash
./disaster-backup-plugin \
  --port 8080 \
  --plugin-db-dsn "user:password@tcp(host:3306)/disaster_backup" \
  --console-db-dsn "user:password@tcp(host:3306)/console" \
  --region-db-dsn "user:password@tcp(host:3306)/region" \
  --upload-dir /data/backups/uploaded
```

### 3. Docker构建

```bash
docker build -t rainbond/disaster-backup-plugin:latest .
```

### 4. Kubernetes部署

```bash
# 修改 deploy/deployment.yaml 中的数据库连接信息
kubectl apply -f deploy/deployment.yaml
```

## API文档

### 健康检查

```bash
GET /health
```

### S3存储管理

```bash
POST   /api/storages                    # 创建S3配置
GET    /api/storages                    # 获取S3列表
PUT    /api/storages/{id}               # 更新S3配置
DELETE /api/storages/{id}               # 删除S3配置
POST   /api/storages/{id}/test          # 测试S3连接
```

### 备份管理

```bash
POST   /api/backups                     # 创建备份
POST   /api/backups/upload              # 上传备份文件
GET    /api/backups                     # 获取备份列表
GET    /api/backups/{id}                # 获取备份详情
GET    /api/backups/{id}/logs           # 获取执行日志
GET    /api/backups/{id}/download       # 下载备份文件
DELETE /api/backups/{id}                # 删除备份
```

### 恢复管理

```bash
POST   /api/restores                    # 创建恢复任务
GET    /api/restores                    # 获取恢复列表
GET    /api/restores/{id}               # 获取恢复进度
GET    /api/restores/{id}/logs          # 获取恢复日志
```

### 定时策略

```bash
GET    /api/schedule                    # 获取定时配置
PUT    /api/schedule                    # 更新定时配置
DELETE /api/schedule                    # 删除定时配置
```

## 架构设计

详见设计文档：`.claude/plans/greedy-baking-dream.md`

## 开发进度

查看任务规范：`.claude/specs/rainbond-disaster-backup.yaml`

## 许可证

Apache License 2.0
