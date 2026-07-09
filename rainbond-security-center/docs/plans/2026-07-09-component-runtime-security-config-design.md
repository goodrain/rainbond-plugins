# 组件运行安全配置打通设计文档

## 一、项目背景
### 1.1 项目架构
组件视图安全中心位于 `rainbond-security-center` 插件前端，宿主通过 Rainbond UI 加载插件 AMD bundle。插件前端既可以调用插件后端 `/api/v1/*`，也可以复用 Rainbond Console 的 `/console/*` 接口。

Rainbond 已支持组件 Kubernetes 属性 `component_k8s_attributes`。其中 `securityContext` 会在 rainbond worker 生成工作负载时解析为容器 `securityContext`，并在下一次组件更新或重启时生效。

### 1.2 现有基础
- 插件页面已有“运行安全配置”UI，但 `saveConfig()` 只弹出成功提示，没有调用 Rainbond。
- Rainbond Console 已提供组件 K8s 属性接口：
  - `GET /console/teams/{team}/components/{service_alias}/k8s-attributes`
  - `POST /console/teams/{team}/components/{service_alias}/k8s-attributes`
  - `PUT /console/teams/{team}/components/{service_alias}/k8s-attributes/{name}`
  - `DELETE /console/teams/{team}/components/{service_alias}/k8s-attributes/{name}`
- rainbond core 已支持 `securityContext` K8s 属性，无需新增 core API。

### 1.3 核心需求
在组件视图安全中心保存运行安全配置时，只写入 Rainbond 组件配置，不触发更新、重启、部署或扫描。配置在用户下一次更新或重启组件时生效。

## 二、用户旅程
### 2.1 用户操作流程
- 用户进入组件视图安全中心，展开“运行安全配置”。
- 页面读取当前组件 K8s 属性，并把 `securityContext` 回填到开关和 capability 选择器。
- 用户调整运行安全配置并点击保存。
- 页面写入 Rainbond `securityContext` K8s 属性，并提示“已保存，下一次更新/重启组件后生效”。

### 2.2 页面原型
涉及现有组件安全中心页面：
- 入口：组件视图 → 安全中心 → 配置 → 运行安全配置。
- 控件：
  - 非 root 用户运行：`runAsNonRoot`
  - 禁止 privileged：反向控制 `privileged`
  - 只读根文件系统：`readOnlyRootFilesystem`
  - 禁止权限提升：`allowPrivilegeEscalation`
  - Capabilities：`capabilities.add` 与 `capabilities.drop`
- 不新增独立页面或弹窗。

### 2.3 外部系统交互
不涉及 webhook、回调或第三方系统。保存动作仅调用 Rainbond Console 现有接口。

## 三、整体架构设计
### 3.1 系统架构图
```text
rainbond-security-center ui
  -> /console/teams/{team}/components/{service_alias}/k8s-attributes
  -> rainbond-console k8s_attribute_service
  -> rainbond region /v2/tenants/{team}/services/{service_alias}/k8s-attributes
  -> component_k8s_attributes
  -> next component update/restart renders container securityContext
```

### 3.2 核心流程
加载：
1. 插件前端调用 Console K8s 属性列表接口。
2. 查找 `securityContext`，解析 YAML/对象/字符串格式。
3. 查找旧 `privileged` 属性，用于兼容历史配置展示。
4. 更新页面 state。

保存：
1. 前端根据控件生成 `securityContext` YAML。
2. 如果已存在 `securityContext`，调用 PUT；否则调用 POST。
3. 如果存在旧 `privileged` 属性，保存后删除它，避免 rainbond worker 用旧 `privileged` 覆盖完整 `securityContext`。
4. 不调用组件更新、重启、部署或扫描接口。

## 四、数据模型设计
### 4.1 新增数据库表
不新增数据库表。

### 4.2 数据关系
复用 Rainbond 已有 `component_k8s_attributes`：
```yaml
name: securityContext
save_type: yaml
attribute_value: |
  runAsNonRoot: true
  privileged: false
  readOnlyRootFilesystem: true
  allowPrivilegeEscalation: false
  capabilities:
    drop:
    - ALL
    add:
    - NET_BIND_SERVICE
```

旧属性兼容：
```yaml
name: privileged
save_type: string
attribute_value: "true|false"
```
保存新配置后删除旧 `privileged` 属性。

## 五、API 设计
### 5.1 接口列表
不新增后端接口，复用 Console：
- 获取属性列表：`GET /console/teams/{team}/components/{service_alias}/k8s-attributes`
- 新增属性：`POST /console/teams/{team}/components/{service_alias}/k8s-attributes`
- 更新属性：`PUT /console/teams/{team}/components/{service_alias}/k8s-attributes/{name}`
- 删除属性：`DELETE /console/teams/{team}/components/{service_alias}/k8s-attributes/{name}`

### 5.2 请求结构
新增或更新 `securityContext`：
```json
{
  "attribute": {
    "name": "securityContext",
    "save_type": "yaml",
    "attribute_value": "runAsNonRoot: true\nprivileged: false\n"
  }
}
```

## 六、核心实现设计
### 6.1 关键逻辑
- 新增插件前端 API wrapper：获取、创建、更新、删除组件 K8s 属性。
- 解析 `securityContext` 时支持对象、数组 key/value、YAML 字符串和 JSON 字符串的有限格式。
- YAML 生成只覆盖运行安全控件对应字段，避免引入用户无法编辑的大范围 Pod 配置。
- 保存时仅写配置，不触发任何组件生命周期操作。
- 删除旧 `privileged` 属性，避免覆盖 `securityContext`。

### 6.2 复用现有代码
- 复用插件已有 `request` 和 `getConsoleComponentPath` 风格。
- 复用 Rainbond Console K8s 属性服务。
- 复用 rainbond core `securityContext` K8s 属性渲染能力。

## 七、实施计划
### 跨层覆盖检查
- [ ] Go (rainbond): 不涉及 — 已支持 `securityContext` K8sAttribute。
- [ ] Python (console): 不涉及 — 已支持组件 K8s 属性接口。
- [ ] React 插件前端: 需要 — 运行安全配置加载、保存、提示、旧 `privileged` 清理。
- [ ] Plugin backend: 不涉及业务 API — 需要重新构建并更新嵌入的 `static/main.js`。

### Sprint 1: 插件前端打通
#### Task 1.1: 补组件 K8s 属性 API wrapper
- 仓库：rainbond-security-center
- 文件：`ui/src/api/index.js`
- 实现内容：新增 list/create/update/delete wrappers。
- 验收标准：插件前端可以调用 Console K8s 属性接口。

#### Task 1.2: 运行安全配置加载与保存
- 仓库：rainbond-security-center
- 文件：`ui/src/pages/component/index.js`
- 实现内容：替换假保存，加载 `securityContext`，保存 YAML，删除旧 `privileged`。
- 验收标准：保存只写配置，不触发更新/重启；页面提示下一次更新或重启后生效。

#### Task 1.3: 样式与构建产物
- 仓库：rainbond-security-center
- 文件：`ui/src/pages/component/index.less`、`backend/cmd/plugin/static/main.js`
- 实现内容：补状态提示样式，运行构建脚本复制 AMD bundle。
- 验收标准：`./scripts/build-ui.sh` 通过。

## 八、关键参考代码
| 功能 | 文件 | 说明 |
|------|------|------|
| Console K8s 属性接口 | `rainbond-console/console/views/k8s_attribute.py` | 已有组件 K8s 属性视图 |
| Console K8s 属性服务 | `rainbond-console/console/services/k8s_attribute.py` | 负责 console DB 和 region 同步 |
| Core securityContext 渲染 | `rainbond/worker/appm/conversion/version.go` | `createSecurityContext` 读取并解析 `securityContext` |
| 现有 K8s 属性 UI | `rainbond-ui/src/pages/Component/kubernets.js` | 主平台 K8s 属性管理参考 |
| 插件组件安全页 | `rainbond-security-center/ui/src/pages/component/index.js` | 本次实现入口 |
