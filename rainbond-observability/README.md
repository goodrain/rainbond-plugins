# Rainbond Plugin Template

Rainbond 平台插件开发骨架模板。基于此模板可快速开发 Rainbond 平台插件，只需替换 `main.js` 即可。

## 功能

- `go:embed` 将前端 JS 打包进 Go 二进制
- 启动时读取 ConfigMap 校验 RSA 授权签名
- 定时重验证授权状态（默认每 60 分钟）
- 未授权时 `/static/main.js` 返回 403，`/healthz` 返回 503
- 网络监控 Collector：接收 APISIX `http-logger` 日志并写入 Redis 热窗口聚合
- APISIX `http-logger` Collector 配置由运维手动创建，插件进程不创建或清理 `ApisixGlobalRule`
- Route 级 `http-logger` 仅作为显式兼容模式，默认不修改用户 `ApisixRoute`
- Redis-only 存储：5 秒 bucket、5m / 10m / 30m 窗口、route_id 映射缓存

## 项目结构

```
├── cmd/plugin/
│   ├── main.go          # 入口
│   ├── config.go        # 插件配置（plugin_id、端口等）
│   └── static/
│       └── main.js      # 替换为你的前端构建产物
├── pkg/
│   ├── license/         # 授权验证（LicenseToken + RSA 验签 + 定时重验）
│   ├── server/          # HTTP 服务（/static/main.js + /healthz + /api/v1/*）
│   ├── model/           # 网络监控数据模型、窗口约束、Collector 日志结构
│   ├── service/         # Collector 聚合、route_group 归类
│   ├── repository/      # Redis-only 热窗口存储
│   └── gateway/         # APISIX http-logger 管理与 route_id 映射
├── deploy/
│   └── rbdplugin.yaml   # RBDPlugin CRD + RBAC 示例
├── Dockerfile
└── Makefile
```

## 快速开始

### 1. 复制项目并修改配置

修改 `cmd/plugin/config.go`：

```go
const (
    PluginID = "your-plugin-id"   // 改为你的插件 ID
)
```

### 2. 替换前端文件

将你的前端构建产物放到 `cmd/plugin/static/main.js`。

### 3. 构建

```bash
# 开发构建（需要 -public-key 参数指定公钥文件）
make build

# 生产构建（公钥内置到二进制）
make build-with-key
```

### 4. 运行

```bash
# 本地开发（需要 kubeconfig 和公钥文件）
./bin/rainbond-plugin-template \
    -kubeconfig=$HOME/.kube/config \
    -public-key=keys/public.pem

# 集群内运行（使用 in-cluster config，公钥编译内置）
./bin/rainbond-plugin-template
```

### 网络监控环境变量

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `NM_REDIS_HOST` | 空 | Redis 主机覆盖项；配置后优先使用 `NM_REDIS_HOST:NM_REDIS_PORT` |
| `NM_REDIS_PORT` | `6379` | Redis 端口；仅在配置 `NM_REDIS_HOST` 时生效 |
| `NM_REDIS_PASSWORD` | 空 | Redis 密码 |
| `NM_REDIS_DB` | `0` | Redis DB |
| `NM_REDIS_TIMEOUT_SECONDS` | `3` | Redis 操作超时 |
| `NM_REDIS_TLS` | `false` | 是否使用 TLS 连接 Redis |
| `NM_REDIS_POOL_SIZE` | `32` | Redis 最大活跃连接数；命令与 Pipeline 共用连接池 |
| `NM_REDIS_MIN_IDLE_CONNS` | `4` | Redis 连接池最小空闲连接数 |
| `NM_PROMETHEUS_URL` | `http://rbd-monitor.rbd-system.svc:9999` | Prometheus API 地址覆盖项；默认从通用 Prometheus 环境变量、Rainbond 连接信息或 Rainbond 平台 `rbd-monitor` 自动解析 |
| `NM_PROMETHEUS_TIMEOUT_SECONDS` | `3` | Prometheus 查询超时 |
| `NM_GRAFANA_BASE_URL` | 空 | Grafana 上游地址覆盖项；默认从 Rainbond 注入的 Grafana 连接信息自动解析，配置后覆盖自动解析结果 |
| `NM_DEFAULT_SLA_TARGET` | `0.999` | 默认应用 SLA 目标值 |
| `NM_HTTP_LOGGER_MODE` | `manual` | `manual` 手动管理 APISIX `http-logger`，插件只做只读 route 映射；`route` 使用旧 Route 级挂载；`off` 关闭采集相关后台任务 |
| `NM_APISIX_NAMESPACES` | 空 | 可选扫描 namespace 覆盖项；`manual` 模式为空时默认全 namespace 只读扫描 Rainbond 管理的 `ApisixRoute` 并保存 route_id 映射 |
| `NM_HTTP_LOGGER_TIMEOUT_SECONDS` | `3` | APISIX `http-logger` 超时 |
| `NM_HTTP_LOGGER_SSL_VERIFY` | `false` | APISIX `http-logger` SSL 校验 |
| `NM_HTTP_LOGGER_SYNC_INTERVAL_SECONDS` | `60` | route 映射扫描 / Route 兼容模式同步周期 |
| `NM_SNAPSHOT_REFRESH_SECONDS` | `5` | 平台、团队 5 分钟 TopN 快照刷新周期 |
| `NM_SNAPSHOT_TIMEOUT_SECONDS` | `15` | 平台、团队 5 分钟快照单轮最长执行时间 |
| `NM_SNAPSHOT_BACKGROUND_REFRESH_SECONDS` | `60` | 其他窗口、应用和组件快照的后台刷新周期 |
| `NM_SNAPSHOT_BACKGROUND_TIMEOUT_SECONDS` | `120` | 后台全量快照单轮最长执行时间 |
| `NM_ROUTE_GROUP_LIMIT` | `100` | 每个应用 route_group 基数上限 |

APISIX `http-logger` 的 Collector 地址不再通过环境变量配置。`route` 兼容模式下，后端启动时会读取当前容器 `eth0` 的 IPv4 地址，并拼接为 `http://{podIP}:8080/api/v1/collector/apisix/logs` 写入 Route 级插件配置；如果无法获取 `eth0`，会回退到第一个非 loopback IPv4，仍无法获取时才使用默认 Service URI。`manual` 模式下请在手动创建的 APISIX 配置中指向插件 Collector。

### 5. 部署

```bash
# 构建镜像
make docker-build

# 部署 RBDPlugin CRD 和 RBAC
kubectl apply -f deploy/rbdplugin.yaml
```

插件建议使用统一名称 `rainbond-observability`。这个名称需要同时体现在：

- Kubernetes Service 名称，例如 `rainbond-observability.rbd-system.svc:8080`
- RBDPlugin `metadata.name`
- 前端代理路径中的 `{pluginName}`

`pluginName` 以 RBDPlugin CR 的 `metadata.name` 为准，不是任意 display name。

## 授权验证流程

```
启动 → 读 ConfigMap rbd-system/rbd-license-info
     → RSA 公钥验签
     → 检查 plugin_mapping 包含本插件
     → 检查有效期
     → 通过：正常提供 main.js
     → 失败：返回 403，等待下次重验
```

## API

| 路径 | 说明 |
|------|------|
| `GET /static/main.js` | 返回嵌入的前端 JS（需授权） |
| `GET /healthz` | 健康检查（授权有效返回 200，否则 503） |
| `POST /api/v1/collector/apisix/logs` | APISIX `http-logger` Collector，接受单条或数组日志 |
| `GET /api/v1/platform/internal-routes/top-errors?window=5m` | 平台内部路由错误 TopN |
| `GET /api/v1/platform/internal-routes/top-latency?window=5m` | 平台内部路由延迟 TopN |
| `GET /api/v1/teams/{team_id}/internal-routes/top-errors?window=5m` | 团队内部路由错误 TopN |
| `GET /api/v1/teams/{team_id}/internal-routes/top-latency?window=5m` | 团队内部路由延迟 TopN |
| `GET /api/v1/apps/{app_id}/internal-routes/summary?window=5m` | 应用内部路由汇总 TopN |
| `GET /api/v1/apps/{app_id}/internal-routes/top-errors?window=5m` | 应用内部路由错误 TopN |
| `GET /api/v1/apps/{app_id}/internal-routes/top-latency?window=5m` | 应用内部路由延迟 TopN |
| `GET /api/v1/apps/{app_id}/sla?window=5m` | 应用 SLA，基于 `apisix_http_status` 入口 5xx 成功率计算 |
| `POST /api/v1/apps/{app_id}/gateway/http-logger/sync` | 刷新当前应用 route_id 映射；仅 `route` 兼容模式下会修改 `ApisixRoute` |
| `GET /api/v1/components/{component_id}/internal-routes?window=5m` | 组件内部路由 TopN |

`window` 只允许 `5m`、`10m`、`30m`，默认 `5m`。Collector 不保存 raw log，只写入 Redis 5 秒 bucket，bucket TTL 为 35 分钟；每次写入会分批清理同一 scope 索引中窗口外的成员，避免已过期 bucket 名称长期滞留。后台任务默认在每轮完成后等待 5 秒，再将 bucket 聚合成 `error-top`、`latency-top`、`request-top` 和 `summary` 快照，快照 TTL 为 120 秒，页面 API 读取快照返回。

## APISIX http-logger 采集策略

默认策略为手动管理 APISIX `http-logger`。插件后端只提供 Collector 和 route_id 映射能力，不会创建、更新或删除 `ApisixGlobalRule`。需要采集网关日志时，请在 APISIX 侧手动创建 `ApisixGlobalRule`，把 `http-logger` 的 `uri` 指向插件 Collector。

默认模式不会修改用户的 `ApisixRoute.spec.http[*].plugins`，因此不会覆盖用户已有的 APISIXRoute 路由配置。插件只读取 `ApisixRoute` 做 route_id 映射，用于把 APISIX 日志归属到团队、应用、组件和内部路由。

`deploy/rbdplugin.yaml` 中的 RBAC 示例默认按手动 GlobalRule 模式设计：

- `apisixroutes get/list/watch`：只读扫描 Rainbond 路由和保存映射。

`manual` 模式下插件会按 `NM_HTTP_LOGGER_SYNC_INTERVAL_SECONDS` 后台只读扫描 Rainbond 管理的 `ApisixRoute`，只保存映射，不更新 Kubernetes 资源。`NM_APISIX_NAMESPACES` 为空时默认全 namespace 扫描；配置后只扫描指定 namespace。

如果需要兼容旧行为，让插件直接在 Route 级挂载 `http-logger`，可以显式配置：

```bash
NM_HTTP_LOGGER_MODE=route
```

Route 兼容模式下，应用页面可使用当前团队上下文调用同步接口：

```http
POST /api/v1/apps/{console_group_id}/gateway/http-logger/sync
Content-Type: application/json

{
  "namespace": "当前团队 currentTeam.namespace",
  "region_app_id": "当前应用 groupDetail.region_app_id"
}
```

后端使用 `namespace` 读取该团队下的 `ApisixRoute`，并优先用 `region_app_id` 匹配 APISIX Route 的 `metadata.labels.app_id`。这是因为 Rainbond Console 的 `group_id` 与 region 侧 `Application.app_id` 不是同一个标识。

Route 兼容模式仍然只处理 Rainbond 管理的 route，判断规则包括：

- `creator=Rainbond` / `creator=rainbond`
- 存在 `app_id` 或 `service_alias` 标签
- 存在值为 `service_alias` 的组件别名标签

Route 兼容模式会追加或修正 `http-logger` 的 `enable`、`uri`、`timeout`、`ssl_verify` 字段，不删除其他插件配置。但如果用户在同一 route 上也配置了 `http-logger`，插件可能需要更新该同名插件配置。因此生产默认推荐手动创建 GlobalRule 并使用 `manual` 模式。

注意：如果用户同时手动配置 Route 级 `http-logger`，又手动创建了 GlobalRule，APISIX 可能对同一次请求发送重复日志。建议不要混用；后续实现可在 collector 按 request id 做短 TTL 去重。

## 与 rbd-api 的集成

rbd-api 已有 `platformPluginsRouter` 实现，通过 RBDPlugin CRD 的 `frontend_service` 和 `backend_service` 字段代理请求。

### 静态资源代理

前端插件 JS 由宿主通过以下路径加载：

```text
/console/regions/{region}/static/plugins/rainbond-observability
```

代理链路：

```text
浏览器
  -> rainbond-console
     /console/regions/{region}/static/plugins/{pluginName}
  -> rainbond
     /v2/platform/static/plugins/{pluginName}
  -> RBDPlugin.spec.frontend_service
     /static/main.js
```

### 后端 API 代理

插件前端调用业务 API 时不要直连插件 Service，统一走 Rainbond 插件代理入口：

```text
/console/regions/{region}/backend/plugins/rainbond-observability/api/v1/...
```

代理链路：

```text
rainbond-ui
  -> rainbond-console
     /console/regions/{region}/backend/plugins/{pluginName}/api/v1/...
  -> rainbond
     /v2/platform/backend/plugins/{pluginName}/api/v1/...
  -> RBDPlugin.spec.backend_service
     /api/v1/...
```

Rainbond 的 `PluginBackendProxy` 会裁掉 `/backend/plugins/{pluginName}/` 前缀，只把后面的路径转发给插件后端。因此：

```text
前端请求:
/console/regions/rainbond/backend/plugins/rainbond-observability/api/v1/apps/12/sla

插件实际收到:
/api/v1/apps/12/sla
```

默认 `manual` 模式下，前端不需要在应用页面触发 Route 级 `http-logger` 挂载。该同步接口会刷新当前应用的 route_id 映射；`NM_HTTP_LOGGER_MODE=route` 兼容模式下才会更新 `ApisixRoute` 挂载 `http-logger`：

```http
POST /console/regions/{region}/backend/plugins/rainbond-observability/api/v1/apps/{console_group_id}/gateway/http-logger/sync
Content-Type: application/json

{
  "namespace": "currentTeam.namespace",
  "region_app_id": "groupDetail.region_app_id"
}
```

`namespace` 来自当前团队，`region_app_id` 用来匹配 APISIX Route 的 `metadata.labels.app_id`。默认后台会全 namespace 刷新映射；如果只希望扫描部分团队 namespace，可以配置 `NM_APISIX_NAMESPACES`。
