# 配置指南

本项目的所有组件均通过**环境变量**进行配置，遵循 [12-Factor App](https://12factor.net/config) 原则。

## API Service (rbd-pipeline-api)

### 环境变量配置

所有配置通过环境变量设置，变量名使用前缀 `RBD_PIPELINE_`。

#### Server 配置

| 环境变量 | 默认值 | 说明 |
|---------|--------|------|
| `RBD_PIPELINE_SERVER_PORT` | `8080` | 服务端口 |
| `RBD_PIPELINE_SERVER_MODE` | `debug` | 服务模式 (debug, release) |

#### Database 配置

| 环境变量 | 默认值 | 说明 |
|---------|--------|------|
| `RBD_PIPELINE_DATABASE_DRIVER` | `sqlite` | 数据库类型 (sqlite, mysql, postgres) |
| `RBD_PIPELINE_DATABASE_DATABASE` | `./data/rbd_pipeline.db` | SQLite 文件路径或 MySQL/PostgreSQL 数据库名称 |
| `RBD_PIPELINE_DATABASE_HOST` | `localhost` | 数据库主机（仅 MySQL/PostgreSQL） |
| `RBD_PIPELINE_DATABASE_PORT` | `3306` | 数据库端口（仅 MySQL/PostgreSQL） |
| `RBD_PIPELINE_DATABASE_USERNAME` | `root` | 数据库用户名（仅 MySQL/PostgreSQL） |
| `RBD_PIPELINE_DATABASE_PASSWORD` | `` | 数据库密码（仅 MySQL/PostgreSQL） |
| `RBD_PIPELINE_DATABASE_MAX_IDLE_CONNS` | `10` | 最大空闲连接数（仅 MySQL/PostgreSQL） |
| `RBD_PIPELINE_DATABASE_MAX_OPEN_CONNS` | `100` | 最大打开连接数（仅 MySQL/PostgreSQL） |
| `RBD_PIPELINE_DATABASE_CONN_MAX_LIFETIME` | `3600` | 连接最大生命周期（秒，仅 MySQL/PostgreSQL） |

**注意**：
- 默认使用 **SQLite**，无需额外配置，适合开发和小规模部署
- 生产环境建议使用 **MySQL** 或 **PostgreSQL**
- SQLite 文件会自动创建在指定路径，目录不存在时会自动创建

#### Kubernetes 配置

| 环境变量 | 默认值 | 说明 |
|---------|--------|------|
| `RBD_PIPELINE_KUBERNETES_IN_CLUSTER` | `false` | 是否在集群内运行 |
| `RBD_PIPELINE_KUBERNETES_KUBECONFIG` | `~/.kube/config` | Kubeconfig 路径 |
| `RBD_PIPELINE_KUBERNETES_NAMESPACE` | `rbd-pipeline` | 工作命名空间 |

#### Log 配置

| 环境变量 | 默认值 | 说明 |
|---------|--------|------|
| `RBD_PIPELINE_LOG_LEVEL` | `info` | 日志级别 (debug, info, warn, error) |
| `RBD_PIPELINE_LOG_FORMAT` | `json` | 日志格式 (json, text) |
| `RBD_PIPELINE_LOG_OUTPUT` | `stdout` | 日志输出位置 |

#### Storage 配置

| 环境变量 | 默认值 | 说明 |
|---------|--------|------|
| `RBD_PIPELINE_STORAGE_TYPE` | `s3` | 存储类型 (s3, minio, oss) |
| `RBD_PIPELINE_STORAGE_ENDPOINT` | `http://localhost:9000` | 存储端点 |
| `RBD_PIPELINE_STORAGE_ACCESS_KEY` | `minioadmin` | 访问密钥 |
| `RBD_PIPELINE_STORAGE_SECRET_KEY` | `minioadmin` | 密钥 |
| `RBD_PIPELINE_STORAGE_BUCKET` | `rbd-pipeline-logs` | 存储桶名称 |
| `RBD_PIPELINE_STORAGE_REGION` | `us-east-1` | 区域 |
| `RBD_PIPELINE_STORAGE_USE_SSL` | `false` | 是否使用 SSL (true/false) |

### 使用示例

#### 使用 SQLite（默认）

```bash
# 使用所有默认配置
./rbd-pipeline-api

# 指定 SQLite 文件路径
export RBD_PIPELINE_DATABASE_DATABASE=/var/lib/rbd-pipeline/data.db
./rbd-pipeline-api

# 调整日志级别
export RBD_PIPELINE_LOG_LEVEL=debug
./rbd-pipeline-api
```

#### 使用 MySQL

```bash
export RBD_PIPELINE_DATABASE_DRIVER=mysql
export RBD_PIPELINE_DATABASE_HOST=mysql.example.com
export RBD_PIPELINE_DATABASE_PORT=3306
export RBD_PIPELINE_DATABASE_USERNAME=root
export RBD_PIPELINE_DATABASE_PASSWORD=secret123
export RBD_PIPELINE_DATABASE_DATABASE=rbd_pipeline
./rbd-pipeline-api
```

#### 使用 PostgreSQL

```bash
export RBD_PIPELINE_DATABASE_DRIVER=postgres
export RBD_PIPELINE_DATABASE_HOST=postgres.example.com
export RBD_PIPELINE_DATABASE_PORT=5432
export RBD_PIPELINE_DATABASE_USERNAME=postgres
export RBD_PIPELINE_DATABASE_PASSWORD=secret123
export RBD_PIPELINE_DATABASE_DATABASE=rbd_pipeline
./rbd-pipeline-api
```

#### 生产环境完整配置

```bash
# Server
export RBD_PIPELINE_SERVER_PORT=8080
export RBD_PIPELINE_SERVER_MODE=release

# Database (MySQL)
export RBD_PIPELINE_DATABASE_DRIVER=mysql
export RBD_PIPELINE_DATABASE_HOST=mysql-prod.internal
export RBD_PIPELINE_DATABASE_PORT=3306
export RBD_PIPELINE_DATABASE_USERNAME=rbd_pipeline
export RBD_PIPELINE_DATABASE_PASSWORD=your-secure-password
export RBD_PIPELINE_DATABASE_DATABASE=rbd_pipeline

# Kubernetes
export RBD_PIPELINE_KUBERNETES_IN_CLUSTER=true
export RBD_PIPELINE_KUBERNETES_NAMESPACE=rbd-pipeline

# Logging
export RBD_PIPELINE_LOG_LEVEL=info
export RBD_PIPELINE_LOG_FORMAT=json

# Storage
export RBD_PIPELINE_STORAGE_TYPE=s3
export RBD_PIPELINE_STORAGE_ENDPOINT=http://minio.internal:9000
export RBD_PIPELINE_STORAGE_ACCESS_KEY=your-access-key
export RBD_PIPELINE_STORAGE_SECRET_KEY=your-secret-key
export RBD_PIPELINE_STORAGE_BUCKET=rbd-pipeline-logs

./rbd-pipeline-api
```

## Operator (rbd-pipeline-operator)

### 命令行参数

Operator 使用标准 Kubernetes controller-runtime 参数：

| 参数 | 环境变量 | 默认值 | 说明 |
|------|----------|--------|------|
| `--metrics-bind-address` | - | `:8080` | Metrics 绑定地址 |
| `--health-probe-bind-address` | - | `:8081` | 健康检查绑定地址 |
| `--leader-elect` | - | `false` | 是否启用 Leader Election |
| `--executor-image` | `EXECUTOR_IMAGE` | `registry.cn-hangzhou.aliyuncs.com/zhangqihang/rbd-pipeline-executor:1.0.0` | Executor 镜像 |
| `--executor-image-pull-policy` | `EXECUTOR_IMAGE_PULL_POLICY` | `IfNotPresent` | 镜像拉取策略 |
| `--namespace` | `NAMESPACE` | `rbd-pipeline` | 工作命名空间 |

### 使用示例

```bash
# 使用环境变量
export EXECUTOR_IMAGE=myregistry.com/executor:v2.0.0
export EXECUTOR_IMAGE_PULL_POLICY=Always
export NAMESPACE=my-namespace

# 运行 operator
./manager --leader-elect=true
```

## Executor (rbd-pipeline-executor)

Executor 完全通过环境变量配置（由 Operator 自动注入）：

| 环境变量 | 必需 | 说明 |
|----------|------|------|
| `WORKFLOW_CR_NAME` | ✓ | Workflow CR 名称 |
| `WORKFLOW_CR_NAMESPACE` | ✓ | Workflow CR 所在命名空间 |

## Kubernetes 部署配置

### API Service

#### 使用 SQLite（默认）

在 `rbd-pipeline-api/deploy/deployment.yaml` 中：

```yaml
env:
# 使用 SQLite（默认）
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

**注意**：SQLite 需要持久化存储，使用 PVC (PersistentVolumeClaim)。

#### 使用 MySQL

修改 `rbd-pipeline-api/deploy/deployment.yaml`：

```yaml
env:
# 使用 MySQL
- name: RBD_PIPELINE_DATABASE_DRIVER
  value: "mysql"
- name: RBD_PIPELINE_DATABASE_HOST
  value: "rbd-pipeline-mysql"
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

### Operator

在 `rbd-pipeline-operator/config/manager/deployment.yaml` 中配置：

```yaml
args:
- --leader-elect=true
- --executor-image=$(EXECUTOR_IMAGE)
- --namespace=$(NAMESPACE)
env:
- name: EXECUTOR_IMAGE
  value: "registry.cn-hangzhou.aliyuncs.com/zhangqihang/rbd-pipeline-executor:1.0.0"
- name: NAMESPACE
  valueFrom:
    fieldRef:
      fieldPath: metadata.namespace
```

## Docker 容器运行

### API Service

#### 使用 SQLite（默认）

```bash
# 创建数据卷
docker volume create rbd-pipeline-data

# 运行容器
docker run -d \
  -e RBD_PIPELINE_SERVER_PORT=8080 \
  -e RBD_PIPELINE_DATABASE_DRIVER=sqlite \
  -e RBD_PIPELINE_DATABASE_DATABASE=/app/data/rbd_pipeline.db \
  -v rbd-pipeline-data:/app/data \
  -p 8080:8080 \
  rbd-pipeline-api:1.0.0
```

#### 使用 MySQL

```bash
docker run -d \
  -e RBD_PIPELINE_SERVER_PORT=8080 \
  -e RBD_PIPELINE_DATABASE_DRIVER=mysql \
  -e RBD_PIPELINE_DATABASE_HOST=mysql \
  -e RBD_PIPELINE_DATABASE_PORT=3306 \
  -e RBD_PIPELINE_DATABASE_USERNAME=root \
  -e RBD_PIPELINE_DATABASE_PASSWORD=secret \
  -e RBD_PIPELINE_DATABASE_DATABASE=rbd_pipeline \
  -e RBD_PIPELINE_KUBERNETES_IN_CLUSTER=false \
  -p 8080:8080 \
  rbd-pipeline-api:1.0.0
```

### Operator

```bash
docker run -d \
  -e EXECUTOR_IMAGE=rbd-pipeline-executor:1.0.0 \
  -e EXECUTOR_IMAGE_PULL_POLICY=IfNotPresent \
  rbd-pipeline-operator:1.0.0 \
  --leader-elect=false
```

## 数据库选择建议

| 场景 | 推荐数据库 | 理由 |
|------|-----------|------|
| 本地开发 | SQLite | 无需额外服务，开箱即用 |
| 测试环境 | SQLite | 简单快速，易于重置 |
| 单节点小规模生产 | SQLite | 性能足够，运维简单 |
| 多节点/高并发生产 | MySQL/PostgreSQL | 支持并发写入，高可用 |
| 已有数据库基础设施 | MySQL/PostgreSQL | 复用现有资源 |

**SQLite 限制**：
- 不支持多个写入节点（API 只能单副本部署）
- 并发写入性能有限
- 需要文件系统持久化（PVC/Volume）

**MySQL/PostgreSQL 优势**：
- 支持多副本部署（高可用）
- 更好的并发写入性能
- 完善的备份和恢复机制
- 支持主从复制、读写分离

## 安全建议

1. **敏感信息**：数据库密码、存储密钥等敏感信息应通过 Kubernetes Secret 注入环境变量
2. **生产环境**：
   - 设置 `RBD_PIPELINE_SERVER_MODE=release`
   - 设置 `RBD_PIPELINE_LOG_FORMAT=json` 便于日志收集
   - 使用强密码和访问控制
   - **使用 SQLite 时**：API 只能部署单副本（replicas: 1）
   - **使用 MySQL/PostgreSQL 时**：可部署多副本，提高可用性
3. **资源限制**：调整数据库连接池大小以匹配实际负载
4. **最小权限原则**：
   - 数据库用户只授予必要权限
   - Kubernetes ServiceAccount 使用 RBAC 限制权限

## 环境变量优先级

环境变量覆盖默认值，如果环境变量未设置，使用默认值。

## .env 文件支持

虽然程序本身不读取 `.env` 文件，但你可以使用工具如 [dotenv](https://github.com/joho/godotenv) 或 shell 脚本加载：

```bash
# .env 文件
RBD_PIPELINE_DATABASE_DRIVER=mysql
RBD_PIPELINE_DATABASE_HOST=localhost
RBD_PIPELINE_DATABASE_PASSWORD=secret

# 使用
set -a
source .env
set +a
./rbd-pipeline-api
```

## 更多信息

- 数据库详细配置：[DATABASE.md](./DATABASE.md)
- 项目概述：[README.md](./README.md)
- 部署指南：[DEPLOYMENT.md](./DEPLOYMENT.md)
