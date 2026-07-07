# Rainbond 安全中心插件后端设计

## 目标

安全中心作为 Rainbond 插件交付，后端负责：

- 提供插件静态资源 `/static/main.js`
- 复用企业版授权网关
- 提供平台视图和组件视图所需的业务 API
- 汇聚 Trivy Operator 报告、网络隔离策略、基础配置和扫描历史

## 插件视图

- 平台视图：平台安全态势、四类安全域汇总、团队安全汇总、安全问题清单
- 组件视图：当前组件安全报告、组件问题明细

## API 契约

| Method | Path | 用途 |
| --- | --- | --- |
| GET | `/api/v1/security-reports/platform` | 获取平台级安全报告 |
| GET | `/api/v1/security-reports/teams` | 获取团队安全汇总，默认按问题总数倒序 |
| GET | `/api/v1/security-reports/component` | 获取组件安全报告 |
| GET | `/api/v1/security-issues` | 获取安全问题清单，支持团队筛选和组件名称搜索 |
| POST | `/api/v1/scans` | 提交扫描任务，支持 `scope=global` 和 `scope=component` |
| GET | `/api/v1/scans` | 获取历史扫描概要 |
| GET/PUT | `/api/v1/config` | 读取和更新基础配置 |

## 当前实现

### 数据来源

- 镜像安全：读取 Trivy Operator `VulnerabilityReport`、`ClusterVulnerabilityReport`，归并 CVE、包名、镜像、组件、团队
- 运行安全：读取 Trivy Operator `ConfigAuditReport`、`RbacAssessmentReport`、`InfraAssessmentReport` 以及对应的 `Cluster*Report`，识别工作负载配置、权限和基础设施风险；集群级报告统一归属为“平台级”
- 敏感信息：读取 Trivy Operator `ExposedSecretReport`，展示镜像内敏感信息问题
- 网络安全：读取集群 `NetworkPolicy` 数量，用于平台网络隔离策略覆盖展示
- 访问配置：通过插件 ConfigMap 持久化验证码、登录限制和功能开关配置
- 网络隔离总开关：通过 `NETWORK_POLICY_ENABLED` 环境变量显式传入；未设置时按已启用处理并展示实际策略数量
- 兼容不同 Trivy Operator 安装参数：某类可选报告 CRD 未安装时跳过该类数据源，不影响平台报告、团队汇总和全局扫描触发

### 数据存储

插件后端不写 Rainbond 主库，当前使用插件运行命名空间下的 ConfigMap：

- `rainbond-security-center-history`：保存最近 20 次扫描快照，数据键为 `history.json`
- `rainbond-security-center-config`：保存基础配置，数据键为 `config.json`

插件运行命名空间按 `POD_NAMESPACE` 环境变量、serviceaccount namespace 文件、`rbd-plugins` 回退顺序解析。部署时需要给插件 Pod 使用的 ServiceAccount 授权：

- 在插件运行命名空间读写上述两个 ConfigMap
- 在 `rbd-system` 读取企业版授权 ConfigMap `rbd-license-info`
- 集群级读取 Trivy Operator 报告 CR、Pod 和 NetworkPolicy
- 触发全局扫描时删除 Trivy Operator 报告 CR，等待 Operator 重新生成；组件扫描只删除匹配当前组件的命名空间级报告

`POST /api/v1/scans` 在 `scope=global` 时会先读取当前报告并记录一次扫描快照，然后删除已有的命名空间级和集群级 Trivy 报告：`VulnerabilityReport`、`ConfigAuditReport`、`ExposedSecretReport`、`RbacAssessmentReport`、`InfraAssessmentReport`、`ClusterVulnerabilityReport`、`ClusterConfigAuditReport`、`ClusterRbacAssessmentReport`、`ClusterInfraAssessmentReport`。Trivy Operator 会在 CR 删除后重新生成报告，因此接口返回 `triggered` 表示已触发重扫，最新结果由后续轮询平台报告接口获取。`scope=component` 时接口使用 `team_name`、`service_alias`、`service_id` 定位组件，只删除该组件匹配的 `VulnerabilityReport`、`ConfigAuditReport`、`ExposedSecretReport`、`RbacAssessmentReport`、`InfraAssessmentReport`，不会删除其他组件或集群级报告。

### 汇总规则

- 平台问题清单来自所有已存在的 Trivy 报告 CR，按严重程度排序
- 团队安全汇总以已扫描覆盖的团队为准：有问题团队按问题数靠前，已覆盖但 0 问题的团队保留并排在后面
- 导出报告会分页读取完整问题清单，避免只导出第一页问题

## 安全与授权

- `/static/main.js` 和 `/api/` 均经过 license gate
- API 不返回内部错误堆栈
- 当前无密钥、密码、Token 写入代码
- 用户输入仅用于筛选，真实数据库接入时必须使用参数化查询

## 扩展点

`internal/service.SecurityService` 是后端核心边界：

- 当前生产实现：`TrivySecurityService`
- 本地/测试实现：`MockSecurityService`
- HTTP handler 不直接感知扫描工具、数据库或 Kubernetes client
