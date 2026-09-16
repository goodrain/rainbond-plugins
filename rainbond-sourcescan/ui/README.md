# Rainbond 源码检测插件

Rainbond 企业版源码检测插件，基于 React 16 + Ant Design 5 + Webpack 5 构建，用于组件源码质量扫描和问题检测。

## 主要功能

- 源码检测开关：支持按组件开启/关闭代码扫描
- 扫描状态监控：实时展示待检测、检测中、检测通过、检测未通过等状态
- 质量门条件：展示未通过的质量指标条件
- 质量概览：
  - 缺陷（Bugs）- 代码中的功能缺陷
  - 漏洞（Vulnerabilities）- 安全缺陷
  - 不规范（Code Smells）- 代码设计问题
  - 重复率（Duplication Rate）- 重复代码占比
- 问题详情：展示具体代码问题，包括文件位置、描述、类型、严重程度、行号
- 严重程度分级：阻断、严重、主要、次要、提示

## 技术栈

| 技术 | 版本 | 说明 |
|------|------|------|
| React | 16.8.6 | 前端框架 |
| Ant Design | 5.19.3 | UI 组件库 |
| Webpack | 5.53.0 | 构建工具 |
| Less | 4.2.0 | CSS 预处理器 |

## 项目结构

```
├── build/                      # Webpack 配置目录
├── public/                     # 静态资源目录
├── src/
│   ├── api/                    # API 接口定义
│   │   └── index.js               # 源码扫描相关 API
│   ├── locales/                # 国际化文件
│   ├── modules/                # 模块入口
│   ├── pages/
│   │   └── content/            # 主页面（源码检测）
│   ├── utils/                  # 工具函数
│   ├── index.js                # 开发环境入口
│   └── moudle.js               # 生产环境入口
└── package.json
```

## API 接口

| 接口 | 方法 | 说明 |
|------|------|------|
| `/api/v1/components` | POST | 开启代码扫描 |
| `/api/v1/components/{id}` | DELETE | 关闭代码扫描 |
| `/api/v1/components/{id}/status` | GET | 获取扫描状态 |
| `/api/v1/components/{id}/report` | GET | 获取检测报告 |

## 开发命令

```bash
# 安装依赖
npm install

# 启动开发服务器
npm run dev

# 构建生产版本
npm run build

# 构建并生成分析报告
npm run build:report
```

## 代码规范

项目使用 ESLint + Prettier + Husky + Commitlint 保证代码质量。

提交信息遵循 Conventional Commits 规范：

```bash
feat: 新增功能
fix: 修复 bug
docs: 文档更新
style: 代码格式调整
refactor: 代码重构
```
