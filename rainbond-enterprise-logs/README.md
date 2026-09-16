# Rainbond 企业版日志中心插件

Rainbond 企业版日志中心插件，通过嵌入 Grafana Explore 界面实现 Loki 日志的查询和浏览功能。

## 功能特性

- 集成 Grafana Explore 日志查询界面
- 支持 Loki 数据源的日志检索
- 自动隐藏 Grafana 冗余 UI 元素，提供简洁的查询体验
- 支持中英文国际化

## 技术栈

- React 16.8.6
- Ant Design 5.19.3
- Webpack 5
- Less (CSS Modules)
- react-intl-universal (国际化)

## 项目结构

```
├── build/                     # Webpack 构建配置
│   ├── webpack.base.config.js    # 基础配置
│   ├── webpack.dev.config.js     # 开发环境配置
│   └── webpack.prod.config.js    # 生产环境配置
├── public/                    # 静态资源
│   └── index.html
├── src/
│   ├── api/                   # API 接口
│   ├── assets/                # 静态资源（图片等）
│   ├── locales/               # 国际化文件
│   │   ├── en-US.json
│   │   └── zh-CN.json
│   ├── modules/               # 模块导出
│   │   ├── root.js               # 主页面模块
│   │   └── other.js              # 辅页面模块
│   ├── pages/                 # 页面组件
│   │   ├── content/              # 主内容页
│   │   └── other/                # 辅助页面
│   ├── utils/                 # 工具函数
│   ├── index.js               # 开发环境入口
│   ├── moudle.js              # 生产环境入口（插件导出）
│   └── pluginData.json        # 插件元数据
└── package.json
```

## 快速开始

### 安装依赖

```bash
npm install
```

### 开发模式

```bash
npm run dev
```

启动开发服务器，支持热更新。

### 生产构建

```bash
npm run build
```

构建产物输出到 `dist/` 目录，以 AMD 模块格式导出。

### 构建分析

```bash
npm run build:report
```

生成 bundle 分析报告。

## 插件开发

### 入口配置

生产环境入口文件 `src/moudle.js`：

```javascript
import App from './modules/root'
import Other from './modules/other'
import { RainbondRootPagePlugin } from 'xu-demo-data'

export const plugin = new RainbondRootPagePlugin()
  .setRootPage(App)
  .addOtherPage(Other)
```

### 页面结构

- `pages/content/` - 主页面组件
- `pages/other/` - 辅助页面组件

### 国际化

在 `src/locales/` 目录下添加语言文件：

- `zh-CN.json` - 中文
- `en-US.json` - 英文

## 代码规范

项目集成了完整的代码质量工具链：

- ESLint - 代码检查
- Prettier - 代码格式化
- Husky - Git Hooks
- Commitlint - 提交信息规范

### 提交规范

遵循 [Conventional Commits](https://www.conventionalcommits.org/) 规范：

```
feat: 新功能
fix: 修复 bug
docs: 文档更新
style: 代码格式调整
refactor: 重构
test: 测试相关
chore: 构建/工具相关
```

## License

ISC
