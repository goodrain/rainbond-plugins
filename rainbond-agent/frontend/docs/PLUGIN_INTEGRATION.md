# Rainbond UI 插件集成文档（主项目视角）

本文面向 `rainbond-ui`（主项目），说明通过 `SystemJS` 加载子项目插件的机制，以及主项目向插件传值的处理方式。

## 1. 目标与范围

- 插件类型：`plugin_type === 'JSInject'`
- 运行方式：主项目运行时动态加载插件前端模块
- 集成协议：主项目 `rainbond-ui` + 协议库 `xu-demo-data` + 子项目 `moudle.js`

## 2. 关键代码位置

- 路由入口：
  - `config/router.config.js`
  - 典型路径：`/enterprise/:eid/plugins/:pluginId`
  - 典型路径：`/team/:teamName/region/:regionName/plugins/:pluginId`
  - 典型路径：`/team/:teamName/region/:regionName/apps/:appID/plugins/:pluginId`
- 动态加载核心：
  - `src/utils/importPlugins.js`
- 渲染与传值：
  - `src/components/RBDPluginsCom/index.js`
  - `src/components/EnterprisePluginsCom/index.js`
- 渲染键选择：
  - `src/utils/pulginUtils.js`

## 3. 动态加载流程（SystemJS）

### 3.1 模块注册与共享依赖暴露

`src/utils/importPlugins.js` 中初始化 `SystemJS`：

- `SystemJS.config({ baseURL: '/public', ... })`
- 通过 `exposeToPlugin()` 将宿主依赖暴露给插件：
  - `lodash`
  - `moment`
  - `react`
  - `react-dom`
  - `xu-demo-data`

这样插件产物可将上述依赖声明为 external，避免重复打包。

### 3.2 插件地址解析

主项目通过：

```js
`/console/regions/${regionName}/static/plugins/${meta.name}`
```

调用 `SystemJS.import()` 进行加载。  
其中：
- `regionName` 来自当前区域上下文
- `meta.name` 来自后端插件列表（`global/getPluginList` 回包）

### 3.3 插件实例构建

加载完成后主项目读取 `pluginExports.plugin`：

- 若存在：直接使用
- 若不存在：按场景回退为 `new RainbondRootPagePlugin()` 或 `new RainbondEnterprisePagePlugin()`

随后执行：

- `plugin.init(meta)`
- `plugin.meta = meta`

这一步保证插件可拿到安装元数据（名称、描述、视图范围、类型等）。

## 4. 页面渲染键约定

主项目按键名取插件页面组件并渲染：

- 团队/应用/组件场景：
  - `root`
  - `OtherPages`
  - `viewPages` 中声明的多视图键（`Platform` / `Team` / `Application` / `Component`）
- 企业场景（日志、权限等）：
  - `OperationLogPage`
  - `EntryLogPage`
  - `PermissionPage`
  - `CustomizationPage`
  - `AppBackUpPage`
  - `PackageUploadPage`

键名映射逻辑见 `src/utils/pulginUtils.js`：

- `isCurrentPluginMultiView()`：根据 `plugin_views` 和当前 URL 决定渲染 `root` 还是 `OtherPages`
- `determineRenderKey()`：将业务 key（如 `Operation`）映射到企业插件页面 key（如 `OperationLogPage`）

子项目构建多视图时应只导出一个 AMD 模块，并在同一个 `plugin` 实例上同时声明旧协议页面和精确多视图映射：

```js
export const plugin = new RainbondRootPagePlugin()
  .setRootPage(PlatformPage)
  .addOtherPage(ApplicationPage)

plugin.viewPages = {
  Platform: PlatformPage,
  Team: TeamPage,
  Application: ApplicationPage,
  Component: ComponentPage,
}
```

- `setRootPage()` 继续提供 `root` 页面，`addOtherPage()` 继续提供 `OtherPages` 页面。
- `plugin.viewPages` 用于承载多视图精确映射，key 必须与后端返回的 `plugin_views` / 主项目渲染键保持一致。
- 宿主支持的页面位置为 `Platform` / `Team` / `Application` / `Component`；其中 `Team` 对应团队级路径 `/team/:teamName/region/:regionName/plugins/:pluginId`。
- 多视图不要拆成多个 webpack entry；主项目只读取 `pluginExports.plugin`。

## 5. 主项目传值处理（重点）

插件页面本质是 React 组件，主项目会在渲染时透传参数。  
不同容器传值不同，下面按场景说明。

### 5.1 团队/应用插件容器（RBDPluginsCom）

文件：`src/components/RBDPluginsCom/index.js`

传入参数：

- `dispatch`
- `formatMessage`
- `jumpRouter(url)`：宿主路由跳转
- `globalUtile`
- `baseInfo`

`baseInfo` 字段：

- `colorPrimary`
- `currentLocale`
- `cluster_info`
- `currentUser`
- `token`
- `pluginsList`
- `overviewInfo`
- `appDetail`

### 5.2 企业插件容器（EnterprisePluginsCom）

文件：`src/components/EnterprisePluginsCom/index.js`

传入参数：

- `dispatch`
- `jumpRouter(url)`
- `formatMessage`
- `componentData`
- `reduxInfo`（聚合多个 model 状态）
- `baseInfo`（企业插件专用）

企业 `baseInfo` 来源：`src/components/EnterprisePluginsCom/baseInfo.js`，核心字段包括：

- `enterprise_id`
- `team_name`
- `region_name`
- `app_id`
- `component_id`
- `baseUrl`
- `imageUploadUrl`
- `token`
- `currentLocale`
- `colorPrimary`
- `roleUtil` / `userUtil` / `rainbondUtil` / `sourceUtil` / `globalUtile`

## 6. 子项目必须遵守的契约

1. 产物需要可被 `SystemJS` 成功加载（建议 AMD）。
2. `moudle.js` 必须命名导出 `plugin`。
3. `plugin` 应由 `xu-demo-data` 的插件类构造，常见为：
   - `new RainbondRootPagePlugin().setRootPage(...).addOtherPage(...)`
4. 多视图插件必须在同一个 `plugin` 实例上补充 `plugin.viewPages`，不要另行导出多个插件实例。
5. 组件应兼容主项目透传字段差异（字段可选时要兜底）。

## 7. 常见问题排查

1. `SystemJS.import` 成功但页面空白  
检查 `pluginExports.plugin` 是否存在命名导出 `plugin`。

2. 报错 `Cannot read properties of undefined (reading 'page')`  
优先检查导出契约或渲染键（`root/OtherPages/...`）是否匹配。

3. 样式冲突  
插件侧应使用自定义 `prefixCls`，并使用主项目暴露的主题色（`baseInfo.colorPrimary` 或 CSS 变量）。

4. 接口 401/403  
确认插件请求是否带 `GRJWT`，并检查 region/plugin 路径拼接是否正确。

## 8. 与 xu-demo-data 的关系

`xu-demo-data` 是主项目与子项目共同依赖的协议层：

- 定义插件类与页面键结构
- 统一 `setRootPage/addOtherPage` 等注册方式
- 让主项目可以用固定键读取插件页面
- 多视图场景下，`viewPages` 是 `root/OtherPages` 之外的页面键映射补充

若 `xu-demo-data` 版本不一致，可能出现页面键缺失、方法不可用或初始化行为不一致的问题。
