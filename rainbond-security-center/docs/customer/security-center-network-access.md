# 安全中心生产环境联网告知与运维说明

> 开发更新：客户自主下载、上传、启用已在本次开发版本实现，尚未上线。产品操作以[客户自主更新说明](security-center-database-update.md)为准；本文的“当前状态”描述原部署基线和人工方案。
核查日期：2026-12-07（Asia/Shanghai）

适用版本：Trivy 0.71.1；Trivy Operator **0.31.2**；Helm Chart 标识 **0.33.2**。版本以实际镜像及 digest 为准，Chart 版本不等于 Operator 程序版本。

## 1. 客户需要决定的事项

安全中心使用**漏洞库**判断软件包的已知漏洞。漏洞库是通过 OCI 仓库分发的数据制品，不是运行中的容器，也不是传统杀毒病毒库。扫描器程序、漏洞库、Java 索引库和配置检查规则分别更新，升级语言或扫描器不代表漏洞库已更新。

客户可选择：生产集群按本说明受控联网；仅联网中转机访问外部、生产集群使用内网 OCI 仓库；或通过批准的介质更新完全隔离环境。后两种方案见[内网与完全离线漏洞库更新方案](security-center-offline-database-update.md)。

放行前，应在变更单中确定：访问主体（节点、Server、Operator、扫描 Job 或中转机）、允许的仓库路径和认证/CDN 主机、代理与证书、时间窗口、带宽及并发、失败处置、更新负责人。只允许注册表首页或 manifest 路径不足以完成下载；认证服务和 blob 重定向目标也必须纳入评估。

本文完成了仓库清单、固定版本官方源码及官方文档核查，**未变更客户网络或线上配置，未完成线上节点全量下载验收**。清单是交付基线，现场应核对运行镜像、生成的扫描 Job 和实际出口日志后签收。

## 2. 当前部署基线

核查对象为 `deploy/trivy-operator/20-trivy-server.yaml`、`10-trivy-operator.yaml`、合并清单及 `trivy-k3s-wrapper.Dockerfile`。

| 对象 | 当前配置 | 对联网的影响 |
| --- | --- | --- |
| Trivy Server | `docker.m.daocloud.io/aquasec/trivy:0.71.1`；集群内服务 `trivy-service.rbd-plugins:4954` | Server 下载并使用主漏洞库；客户端向它发送镜像分析信息进行匹配 |
| 主漏洞库 | `ghcr.m.daocloud.io/aquasecurity/trivy-db:2` | 使用 OCI schema 2，显式指定此单一来源 |
| Java 索引库 | Server 环境变量写有 `ghcr.m.daocloud.io/aquasecurity/trivy-java-db:1`；扫描 Job 配置为同仓库、不写 tag | schema 1；**Server 模式不使用 Java 索引库**，真正需要它的是分析 JAR 的扫描客户端，不能只配置 Server |
| Operator | `docker.m.daocloud.io/aquasec/trivy-operator:0.31.2` | 管理扫描任务、读取集群资源、生成集群内报告 |
| 扫描器 Job | `goodrain.me/rbd-plugins-trivy-k3s:0.71.1` | wrapper 基于 Trivy 0.71.1，读取节点 containerd；本地镜像不可用时可能尝试其他镜像来源 |
| 节点采集辅助镜像 | `ghcr.m.daocloud.io/aquasecurity/node-collector:0.3.1` | 节点基础设施检查需要；由节点容器运行时拉取 |
| 配置检查规则 | `policies.bundle.oci.ref=mirror.gcr.io/aquasec/trivy-checks:1` | 工作负载审计配置为嵌入规则；节点采集仍会调用外部规则 loader，不能据此认定没有规则联网 |
| 缓存 | Server `/home/scanner/.cache/trivy` 为 `emptyDir`；Operator `/tmp` 为 `emptyDir`；Job `/tmp` 为独立 `emptyDir` | 容器在同一 Pod 内重启通常保留 emptyDir，**Pod 删除、重建或迁移丢失**；Job 间不共享 Java 库缓存 |
| 扫描范围 | 排除 `rbd-plugins`、`rbd-system`、`kube-system`、`kube-public`、`kube-node-lease` | 业务命名空间仍在监管范围；其中同名平台镜像也需要扫描 |

规则版本注意：Trivy 0.71.1 源码的默认 `BundleVersion` 为 **2**，现有 Operator 清单显式指定 **`:1`**。内网搬运应记录当前制品，不能把 `:1` 改名为 `:2`；切换规则主版本需另做节点命令及规则评估兼容性验收。以下“当前地址”只陈述清单，不承诺该旧规则组合已通过现场验证。[依据 N4、N5]

## 3. 出网告知与放行清单

外部默认使用 HTTPS/TCP 443；需要客户认可的 DNS 解析。若经过出口代理，应批准代理地址和端口，并由代理控制目标。节点镜像拉取与 Pod 内 HTTP 请求是两条不同路径，两者均需核查。

“按功能必需”指该功能需要这些数据或镜像，**不代表必须访问公网**：可预装或替换为内网源。

| 外部依赖 / 完整制品引用 | 发起方与触发 | 下载内容及必要性 | 发往对端的信息 |
| --- | --- | --- | --- |
| `ghcr.m.daocloud.io/aquasecurity/trivy-db:2` | Server 冷启动或主库更新到期 | manifest、配置和压缩数据库层；漏洞匹配必需 | 出口 IP、TLS/HTTP 信息、仓库路径/tag/digest、User-Agent，认证时的授权信息；该下载流程不需要上传业务文件、镜像层或扫描结果 |
| `ghcr.m.daocloud.io/aquasecurity/trivy-java-db:1` | 扫描 Job 发现 JAR、需要 Java 索引时 | Java 包及哈希索引，**不是另一套 CVE 判断库**；JAR 识别按需必需 | 同上，下载公开索引的请求不需要上传 JAR；JAR 哈希索引查询在本地进行 |
| `mirror.gcr.io/aquasec/trivy-checks:1` | Operator 节点检查需要规则/命令且缓存未命中或过期 | Kubernetes 检查逻辑、节点采集命令；当前节点检查路径需要 | 仓库、版本、digest、网络及认证元信息；此取规则流程不需要提交 Kubernetes 配置 |
| `docker.m.daocloud.io/aquasec/trivy:0.71.1` | 节点首次启动 Server；构建 wrapper 的联网构建机也拉取此基础镜像 | 扫描器程序镜像；运行必需 | 镜像引用、平台架构、认证及网络元信息；属于拉取，不是上传待扫描镜像 |
| `docker.m.daocloud.io/aquasec/trivy-operator:0.31.2` | 节点首次启动/迁移 Operator | Operator 程序镜像；运行必需 | 同上 |
| `goodrain.me/rbd-plugins-trivy-k3s:0.71.1` | 调度扫描任务到无此缓存的节点 | k3s/containerd 扫描客户端；当前配置必需 | 同上；应核对现场该域名是否已经指向内网仓库 |
| `ghcr.m.daocloud.io/aquasecurity/node-collector:0.3.1` | 新节点或节点报告需生成时 | 节点采集辅助程序；节点检查按功能必需 | 同上；采集结果返回集群内 Job/Operator，不是下载仓库 |
| 客户业务镜像原仓库及其认证、对象存储/CDN | 扫描 Job 或节点，镜像/元数据不在本地缓存时 | 待扫描镜像 manifest、配置、层；按业务镜像清单补齐，无法用固定公共域名表穷尽 | 业务仓库/镜像名、tag/digest、认证 scope、凭据或云认证交换信息可能发送给相应仓库/身份服务 |
| `https://repo.maven.apache.org/maven2` 以及被扫描 POM 声明的远程仓库 | Java 依赖解析，所需 POM/父 POM/依赖信息不在本地时 | 包元信息，非漏洞库；可通过 `offline-scan` 禁止，但可能降低依赖识别完整性 | HTTP 路径会包含 group/artifact/version 等依赖坐标，可能暴露业务依赖信息；不能对这一流程承诺“绝不外发” |
| `https://check.trivy.dev/updates` | 扫描器执行支持通知的扫描命令时 | 版本与公告，可选；不是漏洞库更新地址 | 默认开关下可能发送安装标识、Trivy 版本、OS/架构、命令、经筛选/脱敏的选项；源码为无请求体 GET、通过头传遥测。官方声明不专门收集扫描结果或个人敏感信息；这不替代客户数据评估 |
| 插件自身交付镜像：构建目录配置 `registry.cn-hangzhou.aliyuncs.com/rbd-plugins/rainbond-security-center-backend` 和 `registry.cn-hangzhou.aliyuncs.com/rbd-plugins/rainbond-security-center` | 首次安装/升级插件时的节点 | 安全中心后端/前端镜像；构建目录未确定本次运行 tag，须以最终交付 BOM 的 tag/digest 为准，RBDPlugin 清单本身没有锁定运行镜像 | 镜像拉取元信息；使用该阿里云仓库时还需核查其实际认证与存储/CDN 主机；正式签收前补齐最终交付引用 |

说明：Java 解析、版本检查及遥测应由客户明确选择。现有清单未显式配置 `trivy.offlineScan`，也未同时禁用版本检查和遥测，不能将其视作默认关闭。上表是源码可触发的依赖，不等同于每次扫描都会访问全部目标。[依据 N1—N8]

### 3.1 认证和重定向依赖

OCI 拉取通常经历 `/v2/` → manifest → blob；收到 `401` 后，客户端可按 `WWW-Authenticate` 的 `realm` 向独立认证服务申请拉取授权，再请求原仓库。blob 可返回 `Location`，由对象存储或 CDN 实际提供内容。认证服务、CDN 可能与制品引用不是同一主机。[依据 N9]

| 使用路径 | 需要一并评估的主机 |
| --- | --- |
| 当前 DaoCloud 镜像加速路径 | `ghcr.m.daocloud.io`、`docker.m.daocloud.io`；先前本机两个数据库 manifest 与少量 blob 请求返回 200，blob 曾跳到 `image-mirror.r2.daocloud.vip`。这不是线上节点完整下载证据，也不是未来域名承诺；以现场完整拉取的实际认证 realm 和 Location 主机补齐 |
| 当前 Google 规则路径 | `mirror.gcr.io`，官方列明的内容服务 `googlecode.l.googleusercontent.com`，以及实际响应中的认证/CDN 主机 |
| 若改为 GHCR 官方源 | `ghcr.io`、`pkg-containers.githubusercontent.com`，以及实际认证/重定向目标；主库/Java 库/规则路径分别为 `aquasecurity/trivy-db`、`trivy-java-db`、`trivy-checks` |
| 若改为 Docker Hub 官方源 | `index.docker.io` / `registry-1.docker.io`、`auth.docker.io` 及响应指定的 blob CDN；本项不是当前数据库地址的自动备用，需另批准切换 |
| `goodrain.me`、客户内网或云镜像仓库 | 按各仓库返回的认证主机及内容存储补齐；云仓库身份服务取决于现场认证方式 |

不要仅依据一次探测固定公网 IP，也不建议无范围地放行全部 CDN。客户不接受动态外部主机时，选择联网中转机加内网仓库，把生产出网面收敛到内网服务。当前显式设置的主库和 Java 库源会覆盖 Trivy 默认源列表，不应预期失败后自动转向所有官方源。[依据 N1、N2、N10]

### 3.2 集群内数据流

扫描 Job 在本地分析镜像，向内网 Trivy Server 发送目标标识、包/层分析信息、缓存数据和扫描选项，Server 返回匹配结果；Operator 将漏洞、SBOM、配置审计、敏感信息和基础设施结果写入 Kubernetes 报告。插件读取这些报告并通过平台呈现。内网 HTTP 4954 不是公网漏洞库下载通道。

当前清单未为 Server 配置 TLS 或访问 token。应限制该服务仅允许获准扫描客户端与状态读取方访问；若把 `trivy.serverURL` 指向外部服务，上述镜像分析信息会离开集群，必须重新评估。`OPERATOR_WEBHOOK_BROADCAST_URL` 当前为空；如后续启用报告 webhook，目标将接收报告内容，应另行告知。日志或监控采集的外部转发也应按现场配置核查。

VEX Hub、OCI/透明日志 SBOM 来源、WASM 模块及自定义输出端在当前清单没有显式启用；`trivy.sbomSources` 为空。未来启用时，可能增加 `api.github.com`、`codeload.github.com`、`rekor.sigstore.dev` 或自定义源，需要重新审批依赖和传输内容，不能沿用本清单作无限授权。

## 4. 更新触发、频率和资源消耗

| 情况 | 实际行为 | 运维含义 |
| --- | --- | --- |
| Server 首次部署 / 缓存丢失 | 启动前检查数据库；缺 `trivy.db` 或有效 `metadata.json` 时需下载，不能在缺库时只设 skip | 首次部署要安排完整数据库传输、解压和镜像拉取窗口；更新失败可能使 Server 无法启动 |
| Server 后台运行 | **每 1 小时检查一次本地数据库元信息**；检查本身不等于联网查询或下载。未到 `NextUpdate`，或距 `DownloadedAt` 不满 1 小时，通常跳过下载 | 不是“每小时固定下载整库”，也不是客户指定的墙上时钟 cron；时钟及元信息均影响判断 |
| 主漏洞库到期 | 下载完整 OCI 压缩数据库层到临时目录，然后短暂暂停请求、等待在途请求、替换数据库及元信息、重新打开 | 无增量库下载承诺；有磁盘、解压 CPU、网络和请求等待开销。此代码采用复制文件，不能承诺整套文件切换具有事务原子性 |
| Java 扫描 | 每个扫描进程按需初始化 Java 索引；依据 `NextUpdate` 和最近下载时间判断。源码另有“最近 24 小时已下载则跳过”的门槛 | 不适用 Server 的每小时调度；新 Job 的空缓存可使同一大库重复下载。“cached for 3 days”日志不能替代实际元信息判断 |
| Operator 规则 | loader 的内存缓存有效期 24 小时；有请求且未命中时调用下载，不是固定每日 cron。节点检查会经过此路径 | Operator 重启、缓存到期或失败后后续重试均可能请求规则；工作负载使用嵌入规则不消除节点路径 |
| 扫描触发 | 新建/变更的受管工作负载、报告过期和人工重扫等可调度 Job；当前报告 TTL 24h，扫描并发 2，节点采集并发 1 | 报告 TTL 与数据库更新周期是不同概念；更新数据库不会自动证明现有报告已按新库重新扫描 |
| 镜像缓存 | Server、Operator、scanner 镜像使用 `IfNotPresent`，节点已有适用镜像时可复用 | 新节点、镜像清理、迁移、更新 digest 时仍需拉取；不要以某一节点预热作为整个集群保证 |

后台下载失败时 Server 记录错误并等待后续周期，若故障发生在临时下载阶段，旧库通常继续服务；复制/重新打开阶段故障则需检查服务并按备份恢复。启动阶段主库到期且更新失败不能假定自动用旧库启动。Java 索引准备失败可使相应扫描失败。规则 loader 下载错误可能返回空规则/命令路径并落到嵌入内容，必须核对报告和覆盖范围，不能把无告警当作完整成功。[依据 N3—N6]

HTTP 客户端、容器镜像拉取及 Operator 调谐有各自重试/退避；当前 `OPERATOR_SCAN_JOB_RETRY_AFTER=30s` 是调度重排参数，**不是“所有联网失败每 30 秒重试一次”的保证**。扫描 Job 超时 15 分钟。拒绝访问、证书错误、429/5xx、磁盘满或数据库格式不兼容，应分别定位，不应不断删除缓存或全局重扫。

数据库及 Java 索引大小随版本变化，应在中转/预生产记录实际 manifest 层大小、解压后大小、耗时及峰值内存。临时压缩层、解压新库、在用旧库和回退副本可能同时占盘；容量按实测峰值加余量配置，不能只按压缩包大小申请。扫描 Job 当前申请 CPU 100m / 内存 100M，限制 CPU 500m / 内存 500M；Server 清单未设置资源配额，交付前需结合业务规模压测补齐。Java 库重复下载尤其需要关注出口、临时磁盘和 OOM。

## 5. 时间窗口、代理与配置方式

| 客户要求 | 当前可用的底层方式 | 当前实现边界 |
| --- | --- | --- |
| 替换主库源 | Server 的 `TRIVY_DB_REPOSITORY` | 当前已配置单一镜像加速源；可改为内网 OCI 仓库，不是页面开关 |
| 替换 Java 索引源 | `trivy-operator-trivy-config` 的 `trivy.javaDbRepository`，无 tag 时按 schema 1；可显式写 `:1` | 配置扫描客户端；只改 Server 的 Java 环境变量无效 |
| 替换规则源 | `trivy-operator` 的 `policies.bundle.oci.ref` | 保留已验证版本/digest；Operator 规则路径独立于 Server |
| 扫描器代理 | `trivy.httpProxy`、`trivy.httpsProxy`、`trivy.noProxy` | 作用于生成的扫描容器；不会自动配置节点运行时、Server 或 Operator |
| Server / Operator 代理 | 对相应 Pod 设置标准代理环境变量并配置 CA | 需要交付清单覆盖；`NO_PROXY` 要含集群域名、API、内部仓库、Service/Pod 网段，按现场验证 |
| 节点拉取镜像代理 | 节点容器运行时的代理/仓库镜像配置 | 不受 Pod 的 `HTTPS_PROXY` 控制；由客户节点运维实施 |
| 禁止 Java 远程解析 | `trivy.offlineScan: "true"` | 仍需要本地主库/Java 索引；不保证依赖识别无损 |
| 禁用版本检查及遥测 | 在 `trivy.configFile` 中同时设置 `scan.skip-version-check: true` 和 `scan.disable-telemetry: true`（嵌套 YAML，见离线文档） | 底层 Trivy 支持，现有清单未配置；单个开关不够；不能把这些扫描专属参数直接套到 Server 命令 |
| 限定更新窗口 | 中转机定时同步、内网源分阶段发布；或安排离线维护切换 | Server 每小时检查间隔在此版本源码固定，当前没有客户可配置的 cron/窗口。只在某时段开放公网，窗口外到期/冷启动可能失败 |
| 刷新漏洞库状态 | 待交付功能读取实际内网 Server `/version` | 是只读状态刷新，不触发数据库下载；不得用扫描时间或页面刷新时间替代漏洞库时间 |

认证资料由客户通过 Secret、运行时凭据文件或受控凭据管理系统注入；本文不包含凭据。不要将真实认证值写入文档或公共 ConfigMap。尤其 Operator 规则 loader 的 OCI 认证配置需单独核查安全注入路径，不能假定业务镜像 `imagePullSecrets` 自动适用于所有数据库 HTTP 请求。内网仓库应部署可信证书链，不以关闭 TLS 校验替代证书配置。

## 6. 联网验收与日常维护

1. 在预生产或客户批准的维护窗口，保存运行镜像/digest、非敏感配置、仓库地址、代理、软件版本、节点架构。只读盘点不足以代替完整拉取。
2. 从实际 Server 出口完成主库完整下载及解压；从扫描 Job 出口完成 Java 索引使用；从 Operator 出口验证规则；从各类节点验证所需镜像。确认 manifest、认证和所有 blob 均成功，不能只看 HTTP 200 或 `/healthz`。
3. 代理/防火墙记录实际目的主机、方法、字节数、耗时和状态。只保存脱敏后的 realm 主机与 Location 主机，**不保存授权头、token 或带签名的完整 URL**。需要 HTTP 明文审计时由客户依规实施，避免启用会记录凭据的 trace。
4. 读取 Server `/version` 中 `Version`、`VulnerabilityDB.Version`、`UpdatedAt`、`DownloadedAt`、`NextUpdate`，并核对在用文件。`UpdatedAt` 是制品构建时间；`DownloadedAt` 是 Trivy 写入的本地下载时间；`NextUpdate` 是建议下次更新时间，不是最近检查时间。原样导入的文件可能保留联网制作端的 `DownloadedAt`，客户导入时间需另记。未知时间显示未知，不造值。
5. 验证一个批准的普通业务样本、一个含 JAR 的样本、配置审计和节点采集；记录实际新报告时间、scanner 版本、包识别情况和失败项。原有漏洞数、旧导出和历史快照不能作为当前结论；库更新本身也不保证漏洞数下降。
6. 验证拒绝外网/下载失败、Pod 重建与缓存恢复，不触发全局重扫。平台“全局重扫”会删除并重建报告，应另行安排维护。

建议客户指定平台运维负责同步与恢复、安全负责人批准来源/窗口及老化阈值、应用负责人确认覆盖样本、供应方维护兼容矩阵与交付包。联网模式建议每天核对真实 `UpdatedAt` 与到期情况；失败及时通知并保留最后可用版本。离线老化阈值和更新 SLA 在配套文档说明。

当前插件尚无离线导入、更新任务管理、失败回退、来源/校验审计的完整闭环。仓库中新增的时间显示/刷新状态功能仍需实际交付与线上验收，不能因源码存在而认定客户已经可用。正式生产交付需把持久化、配额、同步/导入职责、告警和最终镜像 BOM 纳入交付项。

## 7. 官方依据与复核入口

- **N1**：[Trivy 0.71.1 网络要求](https://github.com/aquasecurity/trivy/blob/v0.71.1/docs/guide/advanced/air-gap.md)，包含 OCI 额外主机、Java 远程解析及两个独立遥测/版本开关。
- **N2**：[数据库位置与配置](https://github.com/aquasecurity/trivy/blob/v0.71.1/docs/guide/configuration/db.md)，[OCI 自托管](https://github.com/aquasecurity/trivy/blob/v0.71.1/docs/guide/advanced/self-hosting.md)。
- **N3**：[Server 启动](https://github.com/aquasecurity/trivy/blob/v0.71.1/pkg/commands/server/run.go)、[每小时后台检查与热更新](https://github.com/aquasecurity/trivy/blob/v0.71.1/pkg/rpc/server/listen.go)、[主库元信息判断](https://github.com/aquasecurity/trivy/blob/v0.71.1/pkg/db/db.go)。
- **N4**：[Operator 0.31.2 规则 loader](https://github.com/aquasecurity/trivy-operator/blob/v0.31.2/pkg/policy/loader.go)、[节点检查调用](https://github.com/aquasecurity/trivy-operator/blob/v0.31.2/pkg/configauditreport/controller/node.go)、[嵌入规则选择](https://github.com/aquasecurity/trivy-operator/blob/v0.31.2/pkg/policy/policy.go)。
- **N5**：[Trivy 0.71.1 规则主版本与更新判断](https://github.com/aquasecurity/trivy/blob/v0.71.1/pkg/policy/policy.go)。
- **N6**：[Java 索引缓存判断](https://github.com/aquasecurity/trivy/blob/v0.71.1/pkg/javadb/client.go)、[Server 禁用 Java DB 参数](https://github.com/aquasecurity/trivy/blob/v0.71.1/pkg/commands/app.go)、[客户端数据库初始化](https://github.com/aquasecurity/trivy/blob/v0.71.1/pkg/commands/artifact/run.go)。
- **N7**：[Java 识别与远程仓库覆盖限制](https://github.com/aquasecurity/trivy/blob/v0.71.1/docs/guide/coverage/language/java.md)、[遥测说明](https://github.com/aquasecurity/trivy/blob/v0.71.1/docs/guide/advanced/telemetry.md)、[实际请求代码](https://github.com/aquasecurity/trivy/blob/v0.71.1/pkg/notification/notice.go)。
- **N8**：[Operator 扫描 Job 生成](https://github.com/aquasecurity/trivy-operator/blob/v0.31.2/pkg/plugins/trivy/image.go)、[配置键](https://github.com/aquasecurity/trivy-operator/blob/v0.31.2/pkg/plugins/trivy/config.go)。
- **N9**：[OCI Distribution 1.1.1](https://github.com/opencontainers/distribution-spec/blob/v1.1.1/spec.md)、[仓库 Token 认证流程](https://distribution.github.io/distribution/spec/auth/token/)。
- **N10**：[DaoCloud 镜像加速站使用说明](https://docs.daocloud.io/community/mirror/)。镜像加速不等同于来源签名验证，也不提供本客户节点可达性的保证。
