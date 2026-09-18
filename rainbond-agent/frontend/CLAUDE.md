# Rainbond Plugin Frontend — 开发规范

## Overview

基于 React 16.8 + Antd 5 + Webpack 5 的 Rainbond 平台插件前端模板。通过 SystemJS 被主项目 `rainbond-ui` 动态加载。

- **Framework:** React 16.8（class 或 function 组件均可）
- **UI Library:** Ant Design **5.19**（注意：主项目 rainbond-ui 用 Antd 3.19，版本不同）
- **Build:** Webpack 5，输出 **AMD** 模块
- **Plugin Protocol:** xu-demo-data（插件注册 + 页面键协议）
- **i18n:** react-intl-universal
- Node.js >= 16.20.0，npm >= 8

> 详细规范见 `docs/GLOBAL_DEVELOPMENT_SPEC.md`（732 行完整版）
> 主项目集成协议见 `docs/PLUGIN_INTEGRATION.md`

## Key Directories

```
build/                      # webpack 配置（base/dev/prod/watch）
public/                     # HTML 模板
src/
  api/                      # API 函数（getBasePath() + axios）
  assets/                   # 静态资源
  locales/                  # i18n 词条（zh-CN.json / en-US.json）
  modules/                  # 插件运行入口（root.js / other.js）
  pages/                    # 业务页面
  utils/                    # request.js / global 工具
  index.js                  # 本地独立开发入口
  moudle.js                 # 生产插件入口（保留此拼写）
  pluginData.json           # 插件元数据
```

## Critical Rules

### 1. 导出契约（MUST）

`src/moudle.js` 必须命名导出 `plugin`：

```javascript
import PlatformPage from '@/modules/root'
import TeamPage from '@/modules/team'
import ApplicationPage from '@/modules/other'
import ComponentPage from '@/modules/component'
import { RainbondRootPagePlugin } from 'xu-demo-data'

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

- **必须** `export const plugin = ...`
- **禁止** 仅 `default export` 而缺失命名导出
- 宿主通过 `pluginExports.plugin` 读取，缺失会导致页面空白
- 多视图插件必须同时保留 `setRootPage()/addOtherPage()` 和 `plugin.viewPages`
- `setRootPage()` 对应宿主旧协议的 `root` 页面，`addOtherPage()` 对应 `OtherPages`
- `plugin.viewPages` 的 key 必须与宿主/后端 `plugin_views` 约定一致（`Platform` / `Team` / `Application` / `Component`），value 必须是可直接渲染的 React 组件

### 2. API 请求规范

所有 API 路径必须通过 `getBasePath()` 生成：

```
/console/regions/{regionID}/backend/plugins/{pluginID}
```

- `regionID` 来自 URL hash 参数 `regionName`
- `pluginID` 来自 `src/pluginData.json` 的 `id` 字段
- 请求封装统一用 axios，header 带 `authorization: GRJWT ${token}`

### 3. 样式隔离（MUST）

由于宿主 Antd 3.x ≠ 插件 Antd 5.x，必须隔离：

- `ConfigProvider` 设置 `prefixCls`（如 `demo-ant`）
- 所有 `:global` 覆盖类名必须同步该前缀
- 优先使用 `--rbd-*` CSS 变量而非硬编码颜色

### 4. 入口切换

- `NODE_ENV === development` → `src/index.js`（本地调试）
- `NODE_ENV !== development` → `src/moudle.js`（生产插件）

由 `build/utils.js` 的 `getEntryFile()` 控制。

### 5. 构建产物

- 输出格式：AMD（`library.type = 'amd'`）
- externals（宿主注入，不打入包）：`lodash` / `moment` / `react` / `react-dom` / `xu-demo-data`
- `pluginData.json` 占位符替换：`%VERSION%` / `%TODAY%` / `%PLUGIN_ID%`
- 多视图打包不拆分为多个入口，仍由 `src/moudle.js` 单入口导出同一个 `plugin`
- 不要把 `xu-demo-data` 打进产物；宿主通过 SystemJS 暴露协议库，版本必须与宿主一致

## Build & Verify

```bash
npm install                    # 安装依赖
npm run dev                    # 本地开发（端口 3000）
npm run build                  # 生产构建（AMD 输出）
npm run dev:watch              # 联调模式（自动同步到主项目）
npm run build:report           # 体积分析
npm run eslint:fix             # 代码格式化
```

**安装兜底（无 .git 时）：** `HUSKY=0 npm install`

## Quality Gates

1. **`npm run build` 必须通过**
2. **产物校验：** 确认 `pluginExports.plugin` 非空（不只是"构建成功"）
3. **ESLint 检查**
4. **xu-demo-data 版本** 必须与主项目一致

## 宿主传值协议

插件页面作为 React 组件被主项目渲染，接收以下 props：

**团队/应用容器：** `dispatch` / `formatMessage` / `jumpRouter(url)` / `globalUtile` / `baseInfo`

**企业容器额外：** `reduxInfo` / `componentData`

**baseInfo 关键字段：** `colorPrimary` / `currentLocale` / `token` / `enterprise_id` / `team_name` / `region_name`

页面组件按需解构，关键字段必须兜底。

## Coding Conventions

- React 16 — JSX 文件必须 `import React from 'react'`（非自动 runtime）
- CSS Modules：`import styles from './index.less'`
- 单引号、无分号、tabWidth 2（Prettier）
- Conventional Commits 格式
- 新增 API 后必须更新 README
