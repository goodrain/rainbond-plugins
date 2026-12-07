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
| `GET /api/v1/database-status` | 当前 Trivy Server 实际在用漏洞库的更新时间、本地下载时间及读取状态 |
| `GET /api/v1/security-reports/teams` | 团队安全汇总 |
| `GET /api/v1/security-reports/component` | 组件安全报告 |
| `GET /api/v1/security-issues` | 安全问题清单，支持团队和组件过滤 |
| `GET /api/v1/security-reports/export` | 导出 Markdown 报告 |
| `GET /api/v1/scans` | 历史扫描概要 |
| `POST /api/v1/scans` | 触发扫描；`scope=global` 删除全量 Trivy 报告，`scope=component` 仅删除指定组件的命名空间级报告 |
| `GET /api/v1/config` | 获取基础配置 |
| `PUT /api/v1/config` | 保存基础配置 |

## 数据和权限

漏洞库状态通过 Trivy Server 的只读 `/version` 接口读取，不需要额外 Kubernetes 权限。
默认连接 `http://trivy-service.<插件运行命名空间>:4954`；使用其他扫描服务时，通过插件后端的
`TRIVY_SERVER_URL` 环境变量覆盖该地址。该地址只接受部署配置，不接受浏览器请求传入。
读取超时或元信息缺失时显示未知/读取失败，不使用报告时间或当前时间代替。
`updated_at` 是当前库版本的数据更新时间，`downloaded_at` 是扫描服务的本地同步时间；
所有界面时间按北京时间显示。`update_due` 仅表示已经到达 Trivy 元信息的 `NextUpdate`，
不能据此认定下载失败，也不能证明已经与上游最新数据库完成比对。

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

## 客户自主漏洞库更新

产品入口为平台安全中心的“漏洞库更新”。客户可在线获取/下载 `.tar` 包、分块上传，校验后单独启用；重复上传并启用同一包为无副作用操作。客户说明见 `../docs/customer/security-center-database-update.md`。

### 一次性交付与可迁移配置

后端保持单实例，使用单副本 StatefulSet（Rainbond `state_singleton`，或 `state_multiple` 且固定 1 副本、关闭自动扩容）或已确认采用 Recreate 的 Deployment，确保升级时旧实例完全退出后再启动新实例。挂载组件逻辑持久卷，并设置 `DATABASE_UPDATE_DIR=/data/database-updates`；运行用户/组需可写目录，Rainbond Pod 级属性使用 `podSecurityContext` 设置 `fsGroup: 1000`。后端 namespace 从自身 ServiceAccount 文件读取，不依赖平台 summary.namespace。Server 需使用已持久化的缓存（示例 `../deploy/trivy-operator/30-database-update-storage.yaml` 与 `database-update-server.patch.yaml`）；初次迁移先备份并搬迁旧缓存，确认在用 `/version` 可读后才允许更新。emptyDir、挂载错误、无有效旧库时不进入切换。

企业版默认只取**当前已验签、未过期且本插件授权有效**的许可所属 EnterpriseID，周期更新后实时使用；不读取浏览器提供的企业范围，不在模板中固化测试企业 ID。Free 版或许可缺企业范围时，需要安装方显式配置，未配置管理 API 拒绝访问。

内部 OCI host 默认按名称读取本插件 `RBDPlugin.spec.backend_service`，支持 `security.<namespace>.svc.cluster.local:8080` 及 HTTP(S) 根 URL；不把源应用的随机地址写入快照。额外集群权限只有 `get rainbond.io/rbdplugins`、名称 `rainbond-security-center`。地址不完整或无读取权限时停止更新，安装方可显式配置。

可选安装覆盖放在后端 namespace 的 `security-center-installation` ConfigMap（示例 `database-update-installation.example.yaml`），**实际配置不归属 Rainbond 源应用、不随市场快照携带**。同名 env 优先于外部 ConfigMap；其他客户安装时重新提供其配置，不能携带当前测试企业 ID。支持键：

| 配置 | 默认/契约 |
| --- | --- |
| `ENTERPRISE_ID` | 企业版从已验证许可动态读取；Free 版必须显式配置；始终与真实 Console 管理员所属企业匹配 |
| `TRIVY_NAMESPACE` | 默认后端 namespace；实际扫描器在其他 namespace 时单独设置 |
| `TRIVY_SERVER_URL` | 默认 `http://trivy-service.<扫描器namespace>:4954` |
| `RAINBOND_CONSOLE_URL` | 默认 `http://rbd-app-ui.rbd-system.svc.cluster.local:7070`；固定可信 Console 根地址，禁止从请求取值 |
| `DATABASE_REGISTRY_HOST` | 留空自动读本插件注册地址；显式值仅 host[:port]，不包含协议/路径/认证信息 |
| `DATABASE_PACKAGE_DOWNLOAD_URL` | 已实际发布、客户有权访问的 HTTPS 下载页/文件；禁止私有 GitHub 地址冒充匿名客户入口 |

数据面为后端 `/v2/` 集群内只读 OCI 接口，大层传输延长写超时；控制 API 走平台代理且重新校验真实管理员。后端包 PVC、Server 缓存 PVC 各独立；示例分别为 30Gi/15Gi，可按规模调整。

### 权限与更新/恢复契约

三份 RBDPlugin 清单包含按名称限定的 Role：get/update StatefulSet `trivy-server`、Deployment `trivy-operator`、两个同名 ConfigMap；get/delete **仅 Pod `trivy-server-0`**，无泛化 Pod delete。Role 在扫描器 namespace，RoleBinding Subject 指向后端实际 namespace/ServiceAccount；跨 namespace 安装需同时调整。安装配置读取在后端 namespace，插件注册读取为只读命名 ClusterRole。

启用使用独立操作 ID，持久化保存旧库元信息、旧模板、StatefulSet UID 后才修改。初始化容器沿用当前扫描器镜像，在两套持久化槽位轮换并缓存批次标记；Server 跳过后台自动取库，客户显式获取/启用控制更新。Java 索引、规则指向同一包的不可变内部 OCI 引用，检查规则启用包内版本。成功必须等完整 rollout 与真实 `/version` 的程序版本、库格式和构建时间一致，不删除任何扫描报告。

OrderedReady 的坏 init 回退不能只恢复模板：恢复先核对 StatefulSet UID，按控制 OwnerReference 与观察到的 Pod UID 校验后，至多删除一次 `trivy-server-0`（UID precondition、正常终止宽限）；再等旧工作负载、旧 Pod Ready 与旧 `/version` 一致才清 journal。无法确认或恢复超时保留 journal并明确失败，绝不删除陌生 Pod。启动恢复在后台执行，HTTP/OCI 可继续服务；管理操作显示“正在恢复”并被互斥。提交判断必须匹配本次 operation ID 和已持久化成功阶段，不能仅按包 ID 判断。

更新目录使用单写锁，保留在用、待启用、上一成功包及短期下载宽限。4 MiB 分块、最大包 6 GiB；校验摘要、格式、路径与解压上限。SHA-256 检错不能替代可信发布来源。

**两架构上线验收必测**：正常下载/上传/启用、同包重入无副作用、故意坏 init 导致 OrderedReady 卡住后有界恢复旧 Pod/旧库、后台中断恢复、未授权/跨企业拒绝、大文件完整下载、Pod 重建缓存保留。恢复后保持现场原运行/关闭状态。

### 不可变官方包供应

`go run ./cmd/database-package -output /path/to/rainbond-security-database.tar` 制作同格式包，可显式选择获批的三个 OCI 来源；不会执行数据制品。

`security-database-package.yml` 只接受受信仓库 main，绑定构建 SHA，完整验证 Trivy 0.71.1 的两库/规则、断网启动和 Java 样例。形成日期+内容ID+构建SHA的不可变批次，发布先建立 draft，上传 tar/sha256/release.json，再重新下载校验齐全及 tag 的真实 commit 后发布；无固定 latest/clobber，不覆盖旧资产。失败只留下未发布 draft，旧批次不受影响。私有仓库 Release 仅供审计/中转；供应方把三个资产同步到用户批准的实际客户 HTTPS 入口，验证成功后才配置下载地址，不公开私有源码或改变仓库可见性。
