# 安全中心组件网络策略依赖规则设计文档

## 一、项目背景
### 1.1 项目架构
安全中心以 Rainbond 插件交付，前端位于 `rainbond-security-center/ui`，通过 JSInject 加载到组件视图；后端位于 `rainbond-security-center/backend`，负责授权网关、安全报告 API 和 Kubernetes NetworkPolicy 写入。

组件视图当前已有“安全中心 / 网络策略配置”页面，用户开启“收紧策略”后，前端调用插件后端 `PUT /api/v1/security-reports/component/network-policy`，后端创建或更新当前组件的 Kubernetes NetworkPolicy。

### 1.2 现有基础
- 前端 `ui/src/pages/component/index.js` 已有开启/关闭策略、手动新增规则、删除规则和列表展示。
- 前端 `ui/src/api/index.js` 已有组件报告和网络策略读写 API。
- 后端 `backend/internal/service/trivy_service.go` 已能按当前组件 Pod 标签创建 NetworkPolicy，并按 `service_id` / `service_alias` / `component_alias` / `name` / `app.kubernetes.io/name` 构造 peer selector。
- Rainbond Console 已有组件依赖接口：
  - `GET /console/teams/{team}/apps/{service_alias}/dependency`：当前组件依赖谁。
  - `GET /console/teams/{team}/apps/{service_alias}/dependency-list`：谁依赖当前组件。
  - `GET /console/teams/{team}/apps/{service_alias}/un_dependency`：可作为访问目标的组件候选。
  - `GET /console/teams/{team}/apps/{service_alias}/dependency-reverse`：可作为访问来源的组件候选。

### 1.3 核心需求
开启收紧策略后，系统应自动根据当前组件的依赖关系生成网络策略白名单。依赖自动生成的规则不允许在安全中心删除；只有用户手动新增的访问来源或访问目标可以删除。同时，新增访问来源/目标不应让用户手写组件标识，而应提供组件选择器。

## 二、用户旅程
### 2.1 用户操作流程
- 用户进入组件详情页，打开“安全中心”插件页。
- 用户展开“网络策略配置”，点击“收紧策略 / 开启”。
- 系统读取当前组件依赖关系：
  - “谁可以访问我”：读取依赖当前组件的组件，生成入站白名单。
  - “我可以访问谁”：读取当前组件依赖的组件，生成出站白名单。
- 页面展示自动生成规则，规则标记为“依赖自动生成”，删除按钮不可用。
- 用户点击“新增访问来源”或“新增访问目标”时，使用下拉选择组件，再选择端口并保存。
- 用户手动新增的规则标记为“手动新增”，允许在安全中心删除。
- 用户如需删除依赖自动生成规则，需要到组件“依赖”页解除对应组件依赖关系，再回到安全中心同步策略。

### 2.2 页面原型
- 网络策略配置主区域：
  - 顶部保持现有收紧策略开关。
  - 左列“谁可以访问我”展示自动入站规则和手动入站规则。
  - 右列“我可以访问谁”展示自动出站规则和手动出站规则。
- 新增访问来源表单：
  - “来源组件”改为可搜索选择器。
  - “端口”改为选择器，默认使用当前组件可被访问的端口。
- 新增访问目标表单：
  - “目标组件”改为可搜索选择器。
  - “端口”改为选择器，默认使用目标组件可访问端口。

### 2.3 外部系统交互
- 前端直接调用 Rainbond Console 现有依赖接口获取依赖关系和候选组件。
- 前端继续调用安全中心插件后端写入 NetworkPolicy。
- 后端继续通过 Kubernetes API 创建、更新、删除 NetworkPolicy，不新增数据库依赖。

## 三、整体架构设计
### 3.1 系统架构图
```mermaid
flowchart LR
  User["用户"] --> UI["安全中心组件页"]
  UI --> ConsoleDeps["Console 依赖接口"]
  UI --> PluginAPI["安全中心插件后端"]
  PluginAPI --> K8s["Kubernetes NetworkPolicy"]
```

### 3.2 核心流程
开启收紧策略时，前端先拉取依赖快照，再生成自动规则，与已有手动规则合并后提交给插件后端。后端写入 NetworkPolicy，并在 NetworkPolicy annotation 中保留规则元数据，确保下次读取时能恢复“依赖自动生成 / 手动新增”和是否可删除。

## 四、数据模型设计
### 4.1 新增数据库表
不新增数据库表。

### 4.2 数据关系
现有 `NetworkPolicyRule` 保持字段：
- `peer`：组件标识，优先使用 `service_id`。
- `port`：NetworkPolicy 端口。
- `origin`：规则来源，依赖规则为“依赖自动生成”，手动规则为“手动新增”。
- `removable`：依赖规则为 `false`，手动规则为 `true`。

后端在 NetworkPolicy annotation 中保存规则元数据，建议 key：
`rainbond-security-center.rainbond.io/rule-meta`

内容为 JSON，按规则稳定 key 保存 `origin` 和 `removable`，避免从 Kubernetes NetworkPolicy spec 反查时丢失来源信息。

## 五、API 设计
### 5.1 接口列表
- 复用安全中心插件接口：
  - `GET /api/v1/security-reports/component/network-policy`
  - `PUT /api/v1/security-reports/component/network-policy`
- 复用 Console 接口：
  - `GET /console/teams/{team}/apps/{service_alias}/dependency`
  - `GET /console/teams/{team}/apps/{service_alias}/dependency-list`
  - `GET /console/teams/{team}/apps/{service_alias}/un_dependency`
  - `GET /console/teams/{team}/apps/{service_alias}/dependency-reverse`

### 5.2 请求/响应结构
安全中心插件接口继续使用现有结构：
```json
{
  "enabled": true,
  "inbound_rules": [
    {
      "id": "auto-in-service-a-8080",
      "peer": "service-a",
      "port": 8080,
      "origin": "依赖自动生成",
      "removable": false
    }
  ],
  "outbound_rules": [
    {
      "id": "manual-out-service-b-6379",
      "peer": "service-b",
      "port": 6379,
      "origin": "手动新增",
      "removable": true
    }
  ]
}
```

Console 依赖接口返回结构沿用现状，前端从 `list` 中读取 `service_id`、`service_alias`、`service_cname`、`group_name`、`ports_list`，从 `bean.port_list` 获取当前组件端口。

## 六、核心实现设计
### 6.1 关键逻辑
- 自动入站规则：
  - 来源组件取 `/dependency-list` 的 `list`。
  - 端口取当前组件自身端口，即响应 `bean.port_list`。
  - 生成规则 `origin=依赖自动生成`，`removable=false`。
- 自动出站规则：
  - 目标组件取 `/dependency` 的 `list`。
  - 端口取目标组件 `ports_list`。
  - 生成规则 `origin=依赖自动生成`，`removable=false`。
- 手动入站规则：
  - 组件候选取 `/dependency-reverse`。
  - 端口候选取当前组件端口。
  - 生成规则 `origin=手动新增`，`removable=true`。
- 手动出站规则：
  - 组件候选取 `/un_dependency`。
  - 端口候选取目标组件端口。
  - 生成规则 `origin=手动新增`，`removable=true`。
- 去重规则：
  - 按 `direction + peer + port` 去重。
  - 自动规则优先级高于手动规则；若同一规则既来自依赖又来自手动，则展示为“依赖自动生成”且不可删除。
- 空端口处理：
  - 若依赖组件没有可用端口，不自动生成该规则。
  - UI 保留手动新增入口，让用户选择已有可用端口。

### 6.2 复用现有代码
- 复用 `ComponentSecurityReport` 的现有状态和保存流程。
- 复用 Console 组件依赖接口，不给插件后端新增 Rainbond 主库连接。
- 复用后端 NetworkPolicy 创建逻辑，只补充规则元数据 annotation 的写入和读取。

## 七、实施计划
### 跨层覆盖检查
- [ ] Go (rainbond): 不涉及 — 不改 Rainbond 核心 API。
- [ ] Python (console): 不涉及 — 复用现有依赖接口。
- [ ] React (rainbond-ui): 不涉及 — 插件前端独立实现。
- [ ] Plugin frontend (security-center ui): 需要 — 自动依赖规则、组件选择器、端口选择器、不可删除展示。
- [ ] Plugin backend (security-center backend): 需要 — 保留并恢复 NetworkPolicy 规则元数据。

### Sprint 1: 后端规则元数据
#### Task 1.1: NetworkPolicy 规则元数据持久化
- 仓库：`rainbond-plugins/rainbond-security-center`
- 文件：`backend/internal/service/trivy_service.go`
- 实现内容：
  - 写入 NetworkPolicy 时，将规则 `origin/removable` 保存到 annotation。
  - 读取 NetworkPolicy 时，从 annotation 恢复规则来源和删除权限。
  - 保持缺失 annotation 的旧策略兼容，默认按“手动新增 / 可删除”处理。
- 验收标准：
  - 后端测试覆盖手动规则与依赖规则的 metadata round-trip。

#### Task 1.2: 后端测试补充
- 仓库：`rainbond-plugins/rainbond-security-center`
- 文件：`backend/internal/service/network_policy_service_test.go`
- 实现内容：
  - 增加依赖自动生成规则 `removable=false` 的创建和读取测试。
  - 验证旧 NetworkPolicy 无 annotation 时仍能读取。
- 验收标准：
  - `go test ./internal/service` 通过。

### Sprint 2: 前端自动规则和选择器
#### Task 2.1: 增加 Console 依赖 API 封装
- 仓库：`rainbond-plugins/rainbond-security-center`
- 文件：`ui/src/api/index.js`
- 实现内容：
  - 新增依赖列表、反向依赖列表、候选访问来源、候选访问目标 API。
  - 兼容 `baseInfo` 和当前 URL 中的 team / service alias 信息。
- 验收标准：
  - API 路径与 Rainbond Console 现有服务函数一致。

#### Task 2.2: 生成并同步依赖自动规则
- 仓库：`rainbond-plugins/rainbond-security-center`
- 文件：`ui/src/pages/component/index.js`
- 实现内容：
  - 加载网络策略时同时加载依赖快照。
  - 开启策略时自动生成 inbound/outbound dependency rules。
  - 与手动规则合并并去重。
  - 严格模式下依赖变化后重新保存同步策略。
- 验收标准：
  - 开启策略后两个白名单区域自动显示依赖规则。
  - 依赖规则不可删除，手动规则可删除。

#### Task 2.3: 新增规则改为选择器
- 仓库：`rainbond-plugins/rainbond-security-center`
- 文件：`ui/src/pages/component/index.js`
- 实现内容：
  - 将组件标识输入框改为可搜索 Select。
  - 选中组件后展示该方向可用端口 Select。
  - 保存时提交 `service_id` 和端口。
- 验收标准：
  - 新增访问来源/目标不再需要手填组件标识。

### Sprint 3: 构建与打包
#### Task 3.1: 构建前端并复制静态资源
- 仓库：`rainbond-plugins/rainbond-security-center`
- 文件：`backend/cmd/plugin/static/main.js`
- 实现内容：
  - 执行 `./scripts/build-ui.sh`。
  - 将最新 AMD 构建产物复制到后端 embed 静态文件。
- 验收标准：
  - `ui` 构建通过。
  - 后端 embed 文件更新。

#### Task 3.2: 完整验证
- 仓库：`rainbond-plugins/rainbond-security-center`
- 文件：无
- 实现内容：
  - 执行后端 `make check` 或等价 `go test ./...`、`go vet ./...`、`go build ./...`。
  - 执行前端 `yarn build`。
- 验收标准：
  - 所有验证命令通过。

## 八、关键参考代码
| 功能 | 文件 | 说明 |
|------|------|------|
| 组件网络策略页面 | `ui/src/pages/component/index.js` | 开关、规则列表、手动新增和删除逻辑 |
| 插件前端 API | `ui/src/api/index.js` | 安全中心前端 API 封装 |
| NetworkPolicy 创建 | `backend/internal/service/trivy_service.go` | 创建、读取、解析组件 NetworkPolicy |
| NetworkPolicy 测试 | `backend/internal/service/network_policy_service_test.go` | 组件网络策略行为测试 |
| Console 依赖接口 | `rainbond-console/console/views/app_config/app_dependency.py` | 已有依赖、反向依赖、可依赖组件接口 |
| Console 前端服务 | `rainbond-ui/src/services/app.js` | Rainbond UI 对依赖接口的调用方式 |
