# Rainbond Security Center Backend

安全中心插件后端。它同时提供插件静态资源、授权网关和安全中心业务 API。

## 功能

- `go:embed` 将前端 JS 打包进 Go 二进制
- 支持 `free` / `enterprise` 双 edition
- `enterprise` 启动时读取 ConfigMap 校验 RSA 授权签名
- `enterprise` 定时重验证授权状态（默认每 60 分钟）
- `free` 直接放行静态资源与 API，不依赖授权
- `enterprise` 未授权时 `/static/main.js` 返回 403，`/healthz` 返回 503
- 读取 Trivy Operator 安全报告 CRD，聚合平台、团队、组件三个视图的数据
- 将扫描历史和基础配置写入插件运行命名空间的 ConfigMap

## 项目结构

```
├── cmd/plugin/
│   ├── main.go          # 入口
│   ├── config.go        # 插件配置（plugin_id、edition、端口等）
│   └── static/
│       └── main.js      # 替换为你的前端构建产物
├── pkg/
│   ├── accessgate/      # 访问控制抽象（free/enterprise）
│   ├── license/         # 授权验证（LicenseToken + RSA 验签 + 定时重验）
│   └── server/          # HTTP 服务（/static/main.js + /healthz）
├── deploy/
│   ├── rbdplugin-free.yaml        # 免费版部署示例
│   ├── rbdplugin-enterprise.yaml  # 企业版部署示例
│   └── rbdplugin.yaml             # 兼容保留的企业版示例
├── Dockerfile
└── Makefile
```

## Edition 说明

### free

- 不校验授权
- 不需要 `rbd-license-info` ConfigMap 读取权限
- `/static/main.js` 和 `/healthz` 始终可用

### enterprise

- 启动时校验授权
- 运行中按周期重验授权
- 未授权时拒绝提供前端资源
- 需要读取 `rbd-system/rbd-license-info`

## 快速开始

### 1. 准备前端构建产物

从项目根目录执行：

```bash
./scripts/build-ui.sh
```

脚本会将前端 AMD 构建产物复制到 `cmd/plugin/static/main.js`。

### 2. 构建

```bash
# 本地构建二进制
make build

# 生产构建（公钥内置到二进制，适用于 enterprise）
make build-with-key
```

### 4. 运行

#### free edition

```bash
./bin/rainbond-security-center \
    -edition=free
```

#### enterprise edition

```bash
# 本地开发（需要 kubeconfig 和公钥文件）
./bin/rainbond-security-center \
    -edition=enterprise \
    -kubeconfig=$HOME/.kube/config \
    -public-key=keys/public.pem

# 集群内运行（使用 in-cluster config，公钥编译内置）
./bin/rainbond-security-center -edition=enterprise
```

### 4. 部署插件注册和 RBAC

```bash
# 免费版
kubectl apply -f deploy/rbdplugin-free.yaml

# 企业版
kubectl apply -f deploy/rbdplugin-enterprise.yaml
```

默认示例假设插件后端 Pod 运行在 `rbd-plugins` 命名空间。如果后端服务部署在 Rainbond 团队命名空间，需要把 YAML 中所有 `rbd-plugins` 替换为实际运行命名空间，并同步调整 `fronted_path`。

## 授权验证流程

仅 `enterprise` edition 使用：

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
| `GET /static/main.js` | 返回嵌入的前端 JS（free 直接返回，enterprise 需授权） |
| `GET /healthz` | 健康检查（free 返回 200；enterprise 授权有效返回 200，否则 503） |
| `GET /api/v1/security-reports/platform` | 平台级安全报告 |
| `GET /api/v1/security-reports/teams` | 团队安全汇总 |
| `GET /api/v1/security-reports/component` | 组件安全报告 |
| `GET /api/v1/security-issues` | 安全问题清单，支持团队和组件过滤 |
| `GET /api/v1/security-reports/export` | 导出 Markdown 报告 |
| `GET /api/v1/scans` | 历史扫描概要 |
| `POST /api/v1/scans` | 触发扫描；`scope=global` 删除全量 Trivy 报告，`scope=component` 仅删除指定组件的命名空间级报告 |
| `GET /api/v1/config` | 获取基础配置 |
| `PUT /api/v1/config` | 保存基础配置 |

## 数据和权限

后端不会写数据库，当前持久化只使用 Kubernetes ConfigMap：

- `rainbond-security-center-history`：扫描历史，默认保留 20 条
- `rainbond-security-center-config`：基础配置开关

真实安全数据来自 Trivy Operator CRD：

- `vulnerabilityreports`
- `configauditreports`
- `exposedsecretreports`
- `rbacassessmentreports`
- `infraassessmentreports`
- `clustervulnerabilityreports`
- `clusterconfigauditreports`
- `clusterrbacassessmentreports`
- `clusterinfraassessmentreports`

如果某些可选 CRD 没有安装，后端会跳过对应报告类型，保留已有报告数据。

## 与 rbd-api 的集成

rbd-api 已有 `platformPluginsRouter` 实现，通过 RBDPlugin CRD 的 `fronted_path` 字段代理请求：

```
浏览器 → Console → rbd-api (PluginStaticProxy)
                       → 读 RBDPlugin CRD 获取 fronted_path
                       → HTTP GET → 本插件服务 /static/main.js
```
