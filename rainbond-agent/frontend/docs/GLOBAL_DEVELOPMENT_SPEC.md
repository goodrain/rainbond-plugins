# Rainbond 插件前端全局开发规范（Demo 模板基线）

## 1. 目标与适用范围

本规范用于统一 Rainbond 插件前端项目的开发、联调、打包、发布流程，基于当前 `demo` 模板仓库沉淀为“可复制、可执行、可交付”的标准。

适用对象：
- 新建插件项目（从 0 到 1）
- 现有插件项目改造（补齐规范）
- AI 自动化生成插件项目

---

## 2. 基线技术栈与依赖版本（必须对齐）

### 2.1 运行时依赖（dependencies）

| 包名 | 版本 | 用途 |
|---|---|---|
| react | ^16.8.6 | 前端框架核心 |
| react-dom | ^16.8.6 | React DOM 渲染 |
| antd | 5.19.3 | UI 组件库 |
| @ant-design/icons | ^5.5.1 | 图标组件 |
| axios | ^0.24.0 | HTTP 请求库 |
| js-cookie | ^3.0.5 | token 读取 |
| react-intl-universal | ^2.11.3 | 国际化 |
| moment | ^2.30.1 | 日期处理（宿主可能提供） |
| @swc/core | ^1.7.6 | SWC 编译内核 |
| swc-loader | ^0.2.6 | SWC Loader |
| xu-demo-data | 3.0.1 | Rainbond 插件注册能力 |
| @babel/runtime | ^7.15.4 | Babel runtime |
| @babel/runtime-corejs3 | ^7.15.4 | core-js runtime |

### 2.2 构建与规范依赖（devDependencies）

| 包名 | 版本 | 用途 |
|---|---|---|
| webpack | ^5.53.0 | 打包工具 |
| webpack-cli | ^4.8.0 | 打包 CLI |
| webpack-dev-server | ^4.2.1 | 本地开发服务 |
| webpack-merge | ^5.8.0 | 配置合并 |
| html-webpack-plugin | ^5.3.2 | HTML 模板注入 |
| copy-webpack-plugin | ^10.0.0 | 构建产物复制 |
| replace-in-file-webpack-plugin | ^1.0.6 | 产物占位符替换 |
| webpack-bundle-analyzer | ^4.4.2 | 体积分析 |
| terser-webpack-plugin | ^5.3.10 | 压缩优化 |
| babel-loader | ^8.2.2 | Babel Loader |
| @babel/core | ^7.15.5 | Babel 核心 |
| @babel/preset-env | ^7.15.6 | Babel 预设 |
| @babel/preset-react | ^7.14.5 | React 预设 |
| @babel/plugin-transform-runtime | ^7.15.0 | runtime 转换 |
| babel-plugin-import | ^1.13.8 | 组件按需加载 |
| less | ^4.2.0 | Less 编译 |
| less-loader | ^12.2.0 | Less Loader |
| css-loader | ^6.3.0 | CSS Loader |
| style-loader | ^3.3.0 | 样式注入 |
| postcss | ^8.3.8 | PostCSS 核心 |
| postcss-loader | ^6.1.1 | PostCSS Loader |
| postcss-preset-env | ^6.7.0 | CSS 兼容增强 |
| eslint | ^8.1.0 | 代码检查 |
| eslint-webpack-plugin | ^3.0.1 | 构建期 lint |
| eslint-plugin-react | ^7.26.1 | React lint |
| eslint-plugin-react-hooks | ^4.2.0 | Hooks lint |
| eslint-config-prettier | ^8.3.0 | 与 Prettier 协同 |
| eslint-plugin-prettier | ^4.0.0 | Prettier 规则集成 |
| prettier | ^2.4.1 | 代码格式化 |
| husky | ^7.0.4 | Git hooks |
| lint-staged | ^11.2.4 | 暂存区 lint |
| @commitlint/cli | ^13.2.1 | 提交信息校验 |
| @commitlint/config-conventional | ^13.2.0 | Conventional Commits 规范 |

### 2.3 浏览器兼容基线

`.browserslistrc`：
- `last 2 versions`
- `> 0.01%`
- `not dead`

### 2.4 Node / npm 运行时基线（新增，强制）

为避免依赖安装与构建链路出现环境型故障，必须满足：
- Node.js：`>= 16.20.0`（推荐 `18 LTS`）
- npm：`>= 8`

落地要求：
- `package.json` 必须声明 `engines`：
  - `"node": ">=16.20.0"`
  - `"npm": ">=8"`
- 不满足版本时，优先升级 Node/npm，不允许通过临时降级依赖规避。

已知问题说明（本规范反向补充）：
- 在 Node `14.15.0` 等较低版本下，`less-loader@12` 可能报错 `Cannot find module 'node:path'`。
- 该问题属于环境不达标，不视为业务代码问题。

---

## 3. 标准目录结构与职责

```text
build/                      # webpack 配置与构建工具
public/                     # HTML 模板
src/
  api/                      # API 函数
  assets/                   # 静态资源
  locales/                  # i18n 词条
  modules/                  # 插件运行入口（root/other）
  pages/                    # 业务页面
  utils/                    # request/global 等工具
  index.js                  # 本地独立开发入口
  moudle.js                 # 生产插件入口（保留现有拼写）
  pluginData.json           # 插件元数据
README.md                   # 使用文档
```

职责说明：
- `src/index.js`：仅用于本地独立调试。
- `src/moudle.js`：用于 Rainbond 插件注册与宿主加载。
- `build/webpack.watch.config.js`：用于联调时自动同步产物到主项目。

---

## 4. 开发命令与模式（必须区分）

## 4.1 命令清单

```bash
npm install
npm run dev
npm run build
npm run dev:watch
npm run build:report
npm run eslint:fix
```

安装兜底命令（仅在无 `.git` 或 CI 场景使用）：

```bash
HUSKY=0 npm install
npm install --ignore-scripts
```

说明：
- 若仓库缺失 `.git` 目录，`prepare -> husky install` 可能失败（典型报错：`.git can't be found`）。
- 优先使用 `HUSKY=0 npm install`；若仍受安装脚本影响，再使用 `npm install --ignore-scripts`。
- 生产/团队仓库中建议修正 `prepare` 脚本为“有 `.git` 才执行”。

### 4.2 模式说明

1) 独立开发模式（`npm run dev`）
- `NODE_ENV=development`
- 入口：`src/index.js`
- 启动 webpack dev server
- 支持热更新
- 代理 `/api/v1` 到配置目标地址
- 默认端口 `3000`；端口占用时必须支持通过 `PORT` 或 `--port` 覆盖（如 `3001`）

2) 联调监听模式（`npm run dev:watch`）
- 启动 watch 编译
- 基于生产配置改为开发模式（不压缩）
- 每次构建后自动拷贝 `dist` 到主项目插件目录
- 必须先配置 `MAIN_PROJECT_PLUGIN_PATH`

3) 生产构建模式（`npm run build`）
- `NODE_ENV=production`
- 入口：`src/moudle.js`
- 产物为 AMD 模块
- 文件名带 contenthash

### 4.3 入口切换规则

由 `build/utils.js` 控制：
- `NODE_ENV !== development` -> `src/moudle.js`
- `NODE_ENV === development` -> `src/index.js`

---

## 5. 打包与发布规范（必须遵守）

### 5.1 webpack 基础能力

- JS/JSX 编译链：`swc-loader` + `babel-loader`
  - loader 声明顺序建议：`[swc-loader, babel-loader]`（保持稳定执行链路）
  - 若出现 Babel 报错 `.inputSourceMap must be a boolean, object, or undefined`，先检查 loader 顺序与 sourceMap 传递
  - Babel 侧必须确保“不会吞掉 ESM 导出”：
    - 若使用 `@babel/preset-env`，必须显式设置 `modules: false`
    - 必须具备 JSX 解析能力（如 `@babel/preset-react`），否则会报 `Support for the experimental syntax 'jsx'`
    - 禁止在构建链中把 `export const plugin` 变成仅模块内变量（宿主将无法读取 `pluginExports.plugin`）
- Less 使用 CSS Modules
- alias：`@ -> src`
- 构建时执行 ESLint 插件

### 5.1.1 宿主兼容构建对齐（新增，强制）

为避免“本地可构建、宿主加载失败”，`build/*` 需要与可用基线一致：
- `build/utils.js` 统一提供：
  - `getEntryFile()`（`NODE_ENV !== development -> src/moudle.js`）
  - `hasReadme()` / `getPackageJsonInfo()` / `getPluginId()` / `getTodayDate()`
- `webpack.base` 统一约束：
  - `entry` 必须使用 `getEntryFile()`，禁止使用多入口对象包裹单入口（避免导出对象层级漂移）
  - `context` 建议固定为 `src`
- `webpack.prod` 统一约束：
  - 输出 `AMD`（`library.type = 'amd'`）
  - `externals` 必须包含：`lodash/moment/react/react-dom/xu-demo-data`
  - 产物拷贝与占位符替换必须由 `copy-webpack-plugin + replace-in-file-webpack-plugin` 完成
- `webpack.watch` 统一约束：
  - 构建后必须同步 `dist` 到 `MAIN_PROJECT_PLUGIN_PATH`（支持环境变量覆盖）

### 5.2 生产打包规则

- 输出目录：`dist/`
- 输出格式：AMD（`library.type = 'amd'`）
- externals（宿主注入，不打入包）：
  - `lodash`
  - `moment`
  - `react`
  - `react-dom`
  - `xu-demo-data`

### 5.3 构建产物处理

生产构建阶段必须完成：
- 复制文档与配置：
  - `README.md`（优先 `src/README.md`，否则根目录 `README.md`）
  - `pluginData.json`
  - `LICENSE`（可选）
  - `CHANGELOG.md`（可选）
  - `**/*.json`
- 占位符替换：
  - `%VERSION%` -> `package.json.version`
  - `%TODAY%` -> 当天日期（`YYYY-MM-DD`）
  - `%PLUGIN_ID%` -> `src/pluginData.json.id`

### 5.4 联调同步规范

`build/webpack.watch.config.js` 中必须配置：
- `MAIN_PROJECT_PLUGIN_PATH` 指向主项目 `public/plugins/dist`

构建完成后由 `CopyAfterBuildPlugin` 自动同步，确保主项目可直接加载最新插件产物。

---

## 6. 页面与插件配置规范

### 6.1 插件元信息（`pluginData.json`）

字段约定：

```json
{
  "type": "page-app",
  "name": "plugin-name",
  "id": "plugin-id",
  "version": "%VERSION%",
  "updated": "%TODAY%",
  "to": "/plugins/%PLUGIN_ID%"
}
```

规则：
- `id` 必须全局唯一，建议 kebab-case。
- `to` 必须与插件路由约定一致。
- `version/updated/to` 占位符必须可被构建替换。

### 6.2 模块注册（`src/moudle.js`）

必须使用：
- `new RainbondRootPagePlugin()`
- `.setRootPage(App)`
- `.addOtherPage(Other)`（如有副页面）

导出约束（新增，强制）：
- 必须导出命名变量：`export const plugin = ...`
- 默认推荐仅保留命名导出 `plugin`；若额外保留 `default`，必须验证不会影响宿主按 `pluginExports.plugin` 取值
- 禁止仅使用 `default export` 而没有命名导出 `plugin`

原因说明：
- 宿主加载侧通常按 `pluginExports.plugin` 读取插件实例。
- 若只导出 `default`，宿主可能回退到空插件实例，导致页面不显示。
- 在错误的 Babel/loader 配置下，即使源码写了 `export const plugin`，也可能在产物中丢失命名导出，必须做产物级校验。

产物校验（新增，强制）：
- `npm run build` 后，必须验证“宿主读取路径可用”：
  - 方式 A：在宿主 `System.import()` 回调中确认 `pluginExports.plugin` 为对象
  - 方式 B：对打包产物做快速检查，确认存在 `plugin` 命名导出绑定
- 若宿主报错 `Cannot read properties of undefined (reading 'page')`，优先判定为 `pluginExports.plugin` 为空并回查导出链路。

### 6.3 页面容器规范（`src/modules/root.js`、`src/modules/other.js`）

必须包含：
- `ConfigProvider`
- `theme.token.colorPrimary`（读取 `baseInfo.colorPrimary`）
- `locale`（中英切换）
- `prefixCls='demo-ant'`（或项目自定义前缀）
- `intl.init()` 初始化后再渲染页面内容

### 6.4 本地调试壳页面（`src/pages/index.js`）

建议维持：
- Tab 容器切换主/副页
- 使用同一套 `ConfigProvider` 和 i18n 初始化逻辑
- 与插件模式保持视觉与行为一致，降低环境差异

### 6.5 主项目集成与传值规范（SystemJS + xu-demo-data）

本节是“子项目接入主项目”的唯一规范入口，README 仅保留链接，不再重复维护细节。

#### 6.5.1 主项目加载链路（必须理解）

主项目 `rainbond-ui` 加载 JSInject 插件的关键流程：

1. 插件路由进入（企业/团队/应用）：
   - `/enterprise/:eid/plugins/:pluginId`
   - `/team/:teamName/region/:regionName/plugins/:pluginId`
   - `/team/:teamName/region/:regionName/apps/:appID/plugins/:pluginId`
2. 主项目调用 `importAppPagePlugin(meta, regionName, type)`。
3. 内部通过 `SystemJS.import('/console/regions/${regionName}/static/plugins/${meta.name}')` 加载插件模块。
4. 主项目读取 `pluginExports.plugin` 后执行：
   - `plugin.init(meta)`
   - `plugin.meta = meta`
5. 按视图选择渲染键：
   - 团队/应用：`root` 或 `OtherPages`
   - 企业：`OperationLogPage` 等企业页面键

主项目关键代码位置：
- `rainbond-ui/src/utils/importPlugins.js`
- `rainbond-ui/src/components/RBDPluginsCom/index.js`
- `rainbond-ui/src/components/EnterprisePluginsCom/index.js`
- `rainbond-ui/src/utils/pulginUtils.js`

#### 6.5.2 插件导出契约（强制）

- 必须命名导出：`export const plugin = ...`
- 插件实例必须使用 `xu-demo-data` 提供的插件类构造：
  - `RainbondRootPagePlugin`
  - `RainbondEnterprisePagePlugin`
- 禁止仅 `default export` 而缺失命名导出 `plugin`。

推荐写法：

```js
import App from '@/modules/root'
import Other from '@/modules/other'
import { RainbondRootPagePlugin } from 'xu-demo-data'

export const plugin = new RainbondRootPagePlugin().setRootPage(App).addOtherPage(Other)
```

#### 6.5.3 主项目传值处理（强制对齐）

主项目会将插件页面作为 React 组件渲染并传值，子项目必须按需兼容。

团队/应用容器（`RBDPluginsCom`）常用透传：
- `dispatch`
- `formatMessage`
- `jumpRouter(url)`
- `globalUtile`
- `baseInfo`（`colorPrimary/currentLocale/cluster_info/currentUser/token/pluginsList/overviewInfo/appDetail`）

企业容器（`EnterprisePluginsCom`）额外透传：
- `reduxInfo`（多 model 聚合状态）
- `componentData`（附加业务参数，如 `eid`）
- `baseInfo`（`enterprise_id/team_name/region_name/app_id/component_id/baseUrl/imageUploadUrl/token/currentLocale/colorPrimary/...`）

#### 6.5.4 子项目接收参数规范（推荐）

- 页面组件按需解构参数，不要强依赖“所有字段都存在”。
- 关键字段必须兜底：
  - 主题色：`baseInfo.colorPrimary`
  - 语言：`baseInfo.currentLocale`
  - 认证：`baseInfo.token`
- API 路径仍必须通过 `getBasePath()` 统一生成（见 7.1）。

#### 6.5.5 xu-demo-data 版本一致性（强制）

`xu-demo-data` 是主项目与子项目共享协议层，定义页面键与插件类结构。  
若主/子项目版本不一致，可能出现：
- `pluginExports.plugin` 可读但页面键不匹配
- `setRootPage/addOtherPage` 等方法行为不一致
- 企业页键缺失导致渲染空白

发布前必须验证：
- 宿主 `System.import` 可读到 `pluginExports.plugin`
- 宿主按目标渲染键可取到页面组件（`root/OtherPages/OperationLogPage...`）

---

## 7. API 请求规范

### 7.1 请求基础路径

必须统一由 `getBasePath()` 生成：

```text
/console/regions/{regionID}/backend/plugins/{pluginID}
```

其中：
- `regionID` 来自 URL hash 参数 `regionName`，默认 `rainbond`
- `pluginID` 来自 `src/pluginData.json.id`

### 7.2 请求封装（`src/utils/request.js`）

统一 axios 实例规范：
- `timeout: 10000`
- 请求拦截统一加头：
  - `authorization: GRJWT ${Cookies.get('token')}`
- 响应归一：
  - 返回 `{ status, data }`

### 7.3 API 函数编写规范（`src/api/index.js`）

约定：
- 一个业务域一个 API 文件（项目变大后可拆分）
- 函数命名必须动词开头：
  - `getXxxList` / `createXxx` / `updateXxx` / `deleteXxx`
- 路径统一使用 `getBasePath()` 拼接
- GET 参数用 `params`，写操作用 `data`

示例：

```js
export async function createStorage(data) {
  return request(`${getBasePath()}/demo/demostorages`, {
    method: 'post',
    data
  })
}
```

### 7.4 错误处理建议（推荐）

- 统一在调用层处理 `try/catch`，按 `status` 与业务码判断。
- 所有新增 API 必须补充 README 的接口说明（路径、方法、参数、响应）。

---

## 8. 样式与主题规范

### 8.1 CSS Modules

- `*.less` 默认模块化引入：
  - `import styles from './index.less'`
- 组件样式建议使用同目录 `index.less`

### 8.2 Ant Design 样式隔离（强制）

由于宿主与插件 antd 版本可能不同，必须使用 `prefixCls` 隔离样式。

要求：
- `ConfigProvider` 设置 `prefixCls`（如 `demo-ant`）
- 所有 `:global` 覆盖类名必须同步该前缀
  - 如 `.demo-ant-tabs-*`
  - 如 `.demo-ant-table-*`

### 8.3 主题变量使用（强制）

需要与宿主视觉一致时，优先使用 `--rbd-*` CSS 变量，不直接硬编码颜色。

### 8.4 公共颜色参数对照表（页面开发直接可用）

以下参数来自示例 `README`，用于新页面开发时统一配色：

| 参数（CSS Variable） | 颜色值 | 用途建议 |
|---|---|---|
| `--rbd-primary-color` | `#155aef` | 品牌主色、主按钮、主操作 |
| `--rbd-success-color` | `#18B633` | 成功提示、成功按钮 |
| `--rbd-warning-color` | `#FF8D3C` | 警告提示、风险提醒 |
| `--rbd-error-color` | `#FC481B` | 错误提示、危险操作 |
| `--rbd-heading-color` | `#495464` | 标题文字 |
| `--rbd-text-color` | `#495464` | 正文主文本 |
| `--rbd-text-color-secondary` | `#676f83` | 次级说明文本 |
| `--rbd-label-color` | `#444444` | Label/字段名称 |
| `--rbd-border-color-base` | `#E2E2E2` | 边框、分割线 |
| `--rbd-background-color` | `#f2f4f7` | 页面背景、块级底色 |
| `--rbd-label-color-secondary` | `#8d9bad` | 次级标签文本 |
| `--rbd-success-status` | `#00D777` | 状态型成功标识 |
| `--rbd-error-status` | `#CD0200` | 状态型异常标识 |
| `--rbd-warning-status` | `#F69D4A` | 状态型警告标识 |
| `--rbd-down-status` | `#708090` | 下线/不可用状态 |
| `--rbd-processing-status` | `#1890ff` | 处理中状态 |

补充说明：
- `--rbd-card-shadow`、`--rbd-card-shadow-hover` 为阴影变量，颜色由宿主主题控制，页面内直接引用变量即可。
- 如果宿主升级主题色，仅需保持变量名不变，页面样式无需逐页修改。

使用示例：

```less
.pageCard {
  background: var(--rbd-background-color);
  border: 1px solid var(--rbd-border-color-base);
  color: var(--rbd-text-color);
  box-shadow: var(--rbd-card-shadow);
}

.title {
  color: var(--rbd-heading-color);
}

.statusSuccess {
  color: var(--rbd-success-status);
}
```

---

## 9. 国际化规范

- 词条文件放在 `src/locales/`（如 `zh-CN.json`、`en-US.json`）。
- 通过 `react-intl-universal` 初始化：
  - `currentLocale` 由 `baseInfo.currentLocale` 提供，默认 `zh`
- `dayjs.locale` 必须与界面 locale 同步。

---

## 10. 代码规范与提交流程

### 10.1 ESLint

- 基线：
  - `eslint:recommended`
  - `plugin:react/recommended`
  - `plugin:react-hooks/recommended`
- React16 项目 JSX 规则（强制）：
  - 默认使用经典 JSX runtime（非自动 runtime）
  - 所有使用 JSX 的文件必须显式引入：`import React from 'react'`
  - ESLint 必须开启：`react/jsx-uses-react`
  - 不允许通过自动修复误删 JSX 文件中的 `React` 导入（否则运行时报 `React is not defined`）

### 10.2 Prettier

统一格式：
- 单引号
- 无分号
- `tabWidth = 2`
- `trailingComma = none`

### 10.3 提交规范

commit message 必须遵循 Conventional Commits：
- `feat: ...`
- `fix: ...`
- `docs: ...`
- `refactor: ...`
- `chore: ...`

### 10.4 hooks 规范建议（落地要求）

项目已具备 `husky` / `lint-staged` / `commitlint` 依赖，建议启用：
- `pre-commit` 执行 `lint-staged`
- `commit-msg` 执行 `commitlint -e`
- `prepare` 建议改为安全写法（避免无 `.git` 环境安装失败），例如：
  - `"prepare": "[ -d .git ] && husky install || true"`

---

## 11. 发布前检查清单（必须逐项打勾）

- [ ] `pluginData.json` 的 `id/name/to` 正确
- [ ] `src/moudle.js` 已导出命名变量 `plugin`
- [ ] `README.md` 已更新为当前业务能力
- [ ] API 文档与实际接口一致
- [ ] `prefixCls` 与 less 全局覆盖前缀一致
- [ ] Node/npm 版本满足基线（Node>=16.20.0, npm>=8）
- [ ] `npm run build` 成功
- [ ] `npm run dev` 可启动（端口冲突时已验证可切换端口）
- [ ] `dist/pluginData.json` 占位符已替换完成
- [ ] 产物可在主项目正确加载
- [ ] 关键页面主流程可用

---

## 12. AI 从 0 到 1 新建项目执行协议（核心）

本节用于确保“你提出一个项目，AI 就能完整落地”。

### 12.1 给 AI 的最小输入（你只要给这些）

```yaml
project_name: "存储管理插件"
plugin_id: "storage-manager"
plugin_route: "/plugins/storage-manager"
pages:
  - key: "root"
    name_zh: "主页面"
    name_en: "Root Page"
  - key: "other"
    name_zh: "副页面"
    name_en: "Other Page"
api_domains:
  - name: "storage"
    base_path: "/api/storages"
    methods: [list, create, update, delete]
theme:
  prefix_cls: "demo-ant"
  use_rbd_vars: true
i18n:
  default_locale: "zh"
  support_locales: ["zh", "en"]
dev:
  proxy_target: "http://14.103.232.255:32222"
watch_sync_path: "/你的主项目/public/plugins/dist"
```

### 12.2 AI 必须输出的交付物（不可缺项）

1) 项目文件结构  
2) `package.json` 与依赖版本  
3) `build/*` 全套 webpack 配置  
4) `src/pluginData.json`、`src/moudle.js`  
5) `src/modules/root.js`、`src/modules/other.js`  
6) `src/pages/*` 页面与样式  
7) `src/api/*`、`src/utils/request.js`  
8) `src/locales/*` 国际化词条  
9) `README.md`（开发命令、API、发布步骤）  
10) 打包与联调验证结果说明

### 12.3 AI 标准执行步骤（固定流程）

1. 初始化目录与配置骨架  
2. 写入依赖与 scripts  
3. 校验 Node/npm 版本是否达标  
4. 生成 webpack 四套配置（base/dev/prod/watch）  
5. 生成插件元数据与模块注册  
6. 生成页面容器、i18n、主题配置  
7. 生成请求层与 API 样例  
8. 生成 README（命令、规范、API、发布）  
9. 执行 `npm install`（必要时使用无 `.git` 兜底安装命令）  
10. 执行构建并校验产物完整性  
11. 执行 `dev` 启动烟雾验证（必要时切换端口）  
12. 输出“上线前检查清单”与风险提示

### 12.4 AI 质量验收标准

达到以下条件才算“可交付”：
- 能 `npm run dev` 本地运行
- 能 `npm run build` 正常产出 AMD 包
- `pluginData` 占位符已替换
- API 路径遵循 `getBasePath` 规范
- `prefixCls` 与 less 前缀一致
- AMD 模块可读取到 `pluginExports.plugin`
- 在主项目中通过 `System.import` 验证 `pluginExports.plugin` 非空
- 无 `React is not defined` 等 JSX 运行时基础错误
- 文档可让新同学 30 分钟内跑通

---

## 13. 复制即用：给 AI 的统一建项指令模板

将以下文本直接发给 AI，可生成完整项目：

```text
请基于 Rainbond 插件 demo 规范，从 0 到 1 创建一个完整前端插件项目。

要求：
1) 严格使用以下依赖版本与构建方式（React16 + Antd5 + Webpack5 + AMD 输出）。
2) 按标准目录创建 build/public/src，并包含 moudle.js、pluginData.json、api/request/i18n/pages/modules。
3) API 必须封装 getBasePath，路径规则为 /console/regions/{region}/backend/plugins/{pluginID}。
4) 页面必须配置 ConfigProvider、prefixCls 样式隔离、国际化初始化。
5) 生成 dev/build/dev:watch/build:report/eslint:fix 命令及说明。
6) `src/moudle.js` 必须导出 `export const plugin = ...`（可同时 default 导出）。
7) 构建后必须验证宿主 `System.import` 可读取 `pluginExports.plugin`，禁止仅做“构建成功”判断。
8) 生成完整 README，包含依赖、开发、联调、打包、发布清单。
9) React16 项目所有 JSX 文件必须显式引入 React，避免运行时报错。
10) 校验 Node/npm 版本基线并处理无 `.git` 安装场景。
11) 最后执行构建与 dev 启动自检，输出关键产物列表和风险项。

项目输入如下：
{{在这里填写 project_name、plugin_id、pages、api_domains、proxy_target、watch_sync_path}}
```

---

## 14. 常见风险与规避

1) 大小写路径风险  
- 目录为 `pages/content`，引用时不要写成 `pages/Content`（在 Linux 环境会报错）。

2) 样式污染风险  
- 更改 `prefixCls` 后，必须全量替换 less 中 `.demo-ant-*`。

3) 联调目录错误  
- `dev:watch` 不生效通常是 `MAIN_PROJECT_PLUGIN_PATH` 配置错误。

4) 文档与代码不一致  
- 每次新增 API/页面后，必须同步更新 `README` 与发布清单。

5) 提交规范未生效  
- 若未配置 husky hooks，`commitlint` 不会自动拦截，需要补齐 `pre-commit` / `commit-msg`。

6) 安装阶段 husky 失败（无 `.git`）  
- 典型报错：`.git can't be found`。  
- 规避方式：`HUSKY=0 npm install` 或 `npm install --ignore-scripts`，并将 `prepare` 改为安全写法。

7) Node 版本过低导致构建失败  
- 典型报错：`Cannot find module 'node:path'`。  
- 规避方式：升级到 Node `>=16.20.0`，并在项目中声明 `engines`。

8) React16 运行时报 `React is not defined`  
- 根因：JSX 文件缺失 `import React from 'react'`（常见于自动修复误删）。  
- 规避方式：React16 项目强制保留 React 显式导入，并启用 `react/jsx-uses-react`。

9) 本地开发端口冲突  
- 典型报错：`EADDRINUSE: address already in use :::3000`。  
- 规避方式：支持 `PORT` 或 `--port` 覆盖端口，避免因环境占用阻断调试。

10) npm 缓存权限异常  
- 典型报错：`Your cache folder contains root-owned files` 或 `_locks/*.lock EPERM`。  
- 规避方式：修复用户目录 `.npm` 权限，避免在项目安装流程中混用 `sudo npm`。

11) 插件在宿主中不显示（导出契约不匹配）  
- 现象：构建成功，但主项目页面为空或只显示空壳。  
- 根因：`src/moudle.js` 仅 `default export`，宿主按 `pluginExports.plugin` 取值失败。  
- 规避方式：强制导出 `export const plugin = ...`，并保持与宿主加载约定一致。

12) 宿主报错 `Cannot read properties of undefined (reading 'page')`  
- 现象：`System.import` 成功，但渲染阶段报 `reading 'page'`。  
- 根因：`pluginExports.plugin` 为 `undefined`，常见于导出链路被 Babel/loader 配置破坏（源码有 `export const plugin`，但产物无命名导出）。  
- 规避方式：  
  - 固定 Babel 为“可解析 JSX + 保留 ESM 导出”（如 `@babel/preset-react` + `@babel/preset-env` with `modules:false`）。  
  - 保持 `webpack.base/prod` 与可用基线对齐（单入口、AMD、externals、copy/replace 链路）。  
  - 将“宿主侧校验 `pluginExports.plugin` 非空”纳入发布前必检项。  

---

## 15. 结论

按本规范执行后，可实现：
- 团队内统一开发与发布标准
- 新插件项目 1 次输入、AI 全流程生成
- 代码结构、请求规则、打包方式、文档质量保持一致
