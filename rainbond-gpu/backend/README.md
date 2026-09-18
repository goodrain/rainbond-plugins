# Rainbond GPU Management Tool

基于 Kubernetes 和 HAMI (HAMi - Heterogeneous AI Computing Virtualization Middleware) 的 GPU 管理工具。

## 功能特性

- Kubernetes 集群资源管理
  - 节点信息查询
  - 命名空间信息查询
- GPU 资源管理（支持 HAMi）
  - 动态检测多厂商 GPU（NVIDIA、AMD、天数智芯、寒武纪等）
  - 自动检测集群中已安装 GPU 驱动的节点
  - GPU 总览：节点数、GPU 卡总数和使用数、显存统计、使用率
  - GPU 节点详情：每个节点的卡数、使用率、每张卡的型号和显存
  - Pod GPU 使用情况追踪
- GPU 配额管理
  - 为每个命名空间设置 GPU 卡数限制
  - 为每个命名空间设置 GPU 显存限制
  - 自动同步到 Kubernetes ResourceQuota 实现强制执行
  - 实时统计配额使用情况
  - 配额超限自动拒绝 Pod 创建
- Admission Webhook
  - 在 Deployment/StatefulSet 首次持久化前注入 GPU 资源，避免持久化后二次更新造成重复 rollout
  - Admission 热路径只读内存缓存，不同步查询数据库
  - Pod 和 Service 均使用 HTTPS `443`
  - 保留 HTTP API `8080`，并提供 `/health` 和 `/ready`
- 数据库支持
  - SQLite（默认）
  - MySQL
- RESTful API 接口

## 项目结构

```
rainbond-gpu/
├── cmd/
│   └── server/          # 主程序入口
├── internal/
│   ├── config/          # 配置管理
│   ├── admission/       # GPU Admission mutation 和 HTTPS 服务
│   ├── database/        # 数据库初始化
│   ├── k8s/             # Kubernetes client
│   ├── router/          # 路由管理
│   └── handler/         # 处理器
├── pkg/                 # 公共包
├── config/              # 配置文件
│   └── config.yaml
└── go.mod
```

## 快速开始

### 前置要求

- Go 1.24+
- Kubernetes 集群访问权限
- SQLite（默认）或 MySQL 数据库

### 安装依赖

```bash
go mod tidy
```

### 配置

编辑 `config/config.yaml` 文件：

```yaml
server:
  host: "0.0.0.0"
  port: 8080

database:
  type: "sqlite"  # sqlite 或 mysql
  sqlite:
    path: "./data/rainbond-gpu.db"
  mysql:
    host: "localhost"
    port: 3306
    user: "root"
    password: ""
    dbname: "rainbond_gpu"

kubernetes:
  kubeconfig: ""  # 留空使用默认 kubeconfig
```

### 运行

```bash
go run cmd/server/main.go

# 或指定配置文件
go run cmd/server/main.go -config ./config/config.yaml
```

服务固定使用 Admission Webhook，所有启动方式都必须提供有效的 TLS 证书和私钥。证书 DNS SAN 必须匹配 `WEBHOOK_SERVER_NAME`；默认值为 `rainbond-gpu.rbd-plugins.svc`。Kubernetes 部署时需要预先挂载 TLS Secret，完整的证书、`CA_BUNDLE` 注入、Service、Webhook 注册和卸载步骤见 [deploy/README.md](deploy/README.md)。

本地运行时通过环境变量指定受控位置中的证书和私钥，不要将它们提交到仓库：

```bash
export WEBHOOK_CERT_FILE=/secure/path/tls.crt
export WEBHOOK_KEY_FILE=/secure/path/tls.key
export WEBHOOK_SERVER_NAME=rainbond-gpu.rbd-plugins.svc
go run cmd/server/main.go
```

使用 Docker Compose 时，将包含 `tls.crt` 和 `tls.key` 的目录传给 `WEBHOOK_TLS_DIR`。

Webhook 部署使用以下固定端口：

```text
HTTP API/健康检查: Pod 8080 -> Service 8080
Admission HTTPS:    Pod 443 <- Service 443
```

GPU 配置仍存储在现有数据库中，启动时预热到进程内缓存，Admission 请求不会同步查库。本方案不新增 CRD。当前缓存为单进程 write-through 模型，部署必须保持单副本，禁止直接扩为 3 副本。

### 构建

```bash
go build -o rainbond-gpu cmd/server/main.go
./rainbond-gpu -config ./config/config.yaml
```

## API 接口

### 健康检查

```bash
GET /health
```

### 节点管理

获取所有节点信息：
```bash
GET /api/v1/nodes
```

获取指定节点信息：
```bash
GET /api/v1/nodes/:name
```

### 命名空间管理

获取所有命名空间：
```bash
GET /api/v1/namespaces
```

获取指定命名空间：
```bash
GET /api/v1/namespaces/:name
```

### GPU 资源管理

获取 GPU 资源总览：
```bash
GET /api/v1/gpu/overview
```

返回示例：
```json
{
  "total_nodes": 2,
  "total_gpus": 8,
  "allocated_gpus": 3,
  "free_gpus": 5,
  "total_memory": 65536,
  "allocated_memory": 24576,
  "free_memory": 40960,
  "average_utilization": 37.5,
  "memory_utilization": 37.5,
  "nodes": [...]
}
```

获取指定节点的 GPU 详情：
```bash
GET /api/v1/gpu/nodes/:name
```

返回示例：
```json
{
  "node_name": "gpu-node-1",
  "node_status": "Ready",
  "total_gpus": 4,
  "allocatable_gpus": 4,
  "allocated_gpus": 2,
  "gpu_model": "Tesla V100",
  "total_memory": 32768,
  "allocated_memory": 16384,
  "free_memory": 16384,
  "average_util": 50.0,
  "gpu_cards": [
    {
      "index": 0,
      "model": "Tesla V100",
      "memory": 8192,
      "memory_used": 4096,
      "memory_free": 4096,
      "utilization": 50.0,
      "memory_util": 50.0
    }
  ]
}
```

获取 Pod GPU 使用情况：
```bash
GET /api/v1/gpu/pods
```

获取集群中可用的GPU类型：
```bash
GET /api/v1/gpu/types
```

返回示例：
```json
{
  "gpu_types": [
    {
      "resource_name": "nvidia.com/gpu",
      "vendor_name": "NVIDIA",
      "total_capacity": 8,
      "description": "NVIDIA GPU"
    }
  ],
  "count": 1
}
```

## 使用示例

### 基础 API

```bash
# 获取所有节点
curl http://localhost:8080/api/v1/nodes

# 获取指定节点
curl http://localhost:8080/api/v1/nodes/node-1

# 获取所有命名空间
curl http://localhost:8080/api/v1/namespaces

# 获取指定命名空间
curl http://localhost:8080/api/v1/namespaces/default
```

### GPU 管理 API

```bash
# 获取 GPU 资源总览
curl http://localhost:8080/api/v1/gpu/overview

# 获取指定 GPU 节点详情
curl http://localhost:8080/api/v1/gpu/nodes/gpu-node-1

# 获取所有使用 GPU 的 Pod
curl http://localhost:8080/api/v1/gpu/pods
```

### GPU 配额管理 API

```bash
# 1. 获取集群中可用的GPU类型
curl http://localhost:8080/api/v1/gpu/types

# 2. 创建命名空间 GPU 配额（按GPU类型设置）
curl -X POST http://localhost:8080/api/v1/quotas \
  -H "Content-Type: application/json" \
  -d '{
    "namespace": "production",
    "quotas": {
      "nvidia.com/gpu": {
        "gpu_count": 4,
        "memory_limit": 32768
      },
      "huawei.com/npu": {
        "gpu_count": 2,
        "memory_limit": 16384
      }
    },
    "description": "生产环境配额",
    "created_by": "admin"
  }'

# 3. 获取配额使用情况（按GPU类型显示）
curl http://localhost:8080/api/v1/quotas/production/usage

# 4. 列出所有配额
curl http://localhost:8080/api/v1/quotas

# 5. 更新配额
curl -X PUT http://localhost:8080/api/v1/quotas/production \
  -H "Content-Type: application/json" \
  -d '{
    "quotas": {
      "nvidia.com/gpu": {"gpu_count": 8, "memory_limit": 65536}
    }
  }'

# 6. 删除配额
curl -X DELETE http://localhost:8080/api/v1/quotas/production
```

详细的 API 文档请参考：
- [docs/gpu-quota-per-type.md](docs/gpu-quota-per-type.md) - 按GPU类型设置配额（推荐）
- [docs/quota-management.md](docs/quota-management.md) - 配额管理详细文档

### GPU Admission

服务仅通过 Admission Webhook 在持久化前注入 GPU 资源。Webhook 只处理带 `service_alias` 标签的 `apps/v1` Deployment/StatefulSet CREATE/UPDATE，请求路径为 `/admission/v1/mutate-workloads`。单容器自动选择，多容器必须通过 PodTemplate 注解 `gpu.rainbond.io/container` 指定目标。应用 ServiceAccount 不需要也不拥有 `MutatingWebhookConfiguration` 写权限，注册由安装清单完成。

## 支持的 GPU 厂商

本工具支持自动检测以下 GPU 厂商的资源：

- **NVIDIA** - `nvidia.com/gpu`, `nvidia.com/vgpu` (HAMi)
- **AMD** - `amd.com/gpu`
- **寒武纪 (Cambricon)** - `cambricon.com/vmlu`, `cambricon.com/mlu.smlu.vmemory`
- **海光 (Hygon)** - `hygon.com/dcunum`, `hygon.com/dcumem`, `hygon.com/dcucores`
- **华为昇腾 (Huawei Ascend)** - `huawei.com/npu`
- **天数智芯 (Iluvatar)** - `iluvatar.ai/vgpu`

详细的资源格式说明请参考 [docs/supported-gpu-resources.md](docs/supported-gpu-resources.md)

## 技术栈

- [Gin](https://github.com/gin-gonic/gin) - Web 框架
- [GORM](https://gorm.io/) - ORM 框架
- [Kubernetes Client-Go](https://github.com/kubernetes/client-go) - Kubernetes 客户端
- SQLite/MySQL - 数据库

## License

MIT
