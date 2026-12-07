# Rainbond Plugin Template

Rainbond 平台插件开发骨架模板。基于此模板可快速开发 Rainbond 平台插件，只需替换 `main.js` 即可。

## 功能

- 企业基础插件可内置磁盘清理，共用 AMD 前端、Go HTTP 服务和企业基础授权。
- `ENTERPRISE_DISK_CLEANUP=true` 仅对 `rainbond-enterprise-base`（含架构后缀）启用；其他模板行为不变。
- `/api/v1/*` 同时要求有效许可证与原 Console 签名，保留既有引用保护、任务回执和手动 GC。

## 企业基础插件打包与安装

先在 `rainbond-enterprise-base` 运行 `npm run build`，将 `dist/main.js` 放入本仓库
`cmd/plugin/static/main.js`，再执行 `make check`。Go 版本要求 1.25。
镜像包含 `/app/node-inventory`、`/app/node-cleanup` 和 `/app/registry-acceptance`。

使用原企业基础应用的导出模板生成新版安装模板：

```sh
python3 scripts/bundle_enterprise_cleanup.py \
  --template enterprise-base-template.json \
  --namespace "$INSTALL_NAMESPACE" \
  --output enterprise-base-with-cleanup.json
```

安装到对应团队 namespace；生成器会保留其他组件和配置，添加只读采集权限、
许可证读取权限、网关 Secret 的受限初始化权限、独立 1Gi 状态卷及挂载，固定单副本。
输入中已有 volumes/volumeMounts 属性须使用 JSON 数组（JSON 是合法 YAML）。
输入镜像应为本次构建的企业基础镜像；镜像 tag 的选择和发布仍沿用既有发布流程。
该工具不会连接集群或生成、输出签名材料，不会添加独立清理应用。

配套 Console 识别 `platform_plugin.bundled_disk_cleanup=true`，启动 Pod 前注入安装作用域，
并注册与父插件共用应用 ID、namespace、前后端服务的 `rainbond-disk` 别名。
已有独立实例保持原路由和任务数据，不自动迁移。重复安装不重复注册或覆盖其他应用。
宿主通过企业插件 `DiskCleanupPage` 渲染键提供资源管理入口。

默认扫描只读；`-cleanup-scan-only=false` 及各类别写入配置仍须显式配置，安装不会自动删除数据。
状态目录默认 `/data/disk-cleanup/state.json`。Registry、对象存储和日志的非通用连接配置
继续沿用原有环境变量，未配置来源仍显示真实缺口，不代表完整采集验收。

- `go:embed` 将前端 JS 打包进 Go 二进制
- 启动时读取 ConfigMap 校验 RSA 授权签名
- 定时重验证授权状态（默认每 60 分钟）
- 未授权时 `/static/main.js` 返回 403，`/healthz` 返回 503

## 项目结构

```
├── cmd/plugin/
│   ├── main.go          # 入口
│   ├── config.go        # 插件配置（plugin_id、端口等）
│   └── static/
│       └── main.js      # 替换为你的前端构建产物
├── pkg/
│   ├── license/         # 授权验证（LicenseToken + RSA 验签 + 定时重验）
│   └── server/          # HTTP 服务（/static/main.js + /healthz）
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
./bin/rainbond-enterprise-base \
    -kubeconfig=$HOME/.kube/config \
    -public-key=keys/public.pem

# 集群内运行（使用 in-cluster config，公钥编译内置）
./bin/rainbond-enterprise-base
```

### 5. 部署

```bash
# 构建镜像
make docker-build

# 部署 RBDPlugin CRD 和 RBAC
kubectl apply -f deploy/rbdplugin.yaml
```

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

## 与 rbd-api 的集成

rbd-api 已有 `platformPluginsRouter` 实现，通过 RBDPlugin CRD 的 `fronted_path` 字段代理请求：

```
浏览器 → Console → rbd-api (PluginStaticProxy)
                       → 读 RBDPlugin CRD 获取 fronted_path
                       → HTTP GET → 本插件服务 /static/main.js
```
