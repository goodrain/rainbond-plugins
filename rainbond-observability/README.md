# Rainbond 企业级可观测性插件

Rainbond 企业级可观测性监控中心插件，基于 React 16 + Ant Design 5 + Webpack 5 构建。

## 主要功能

- 平台概览：实时展示集群数、CPU、团队数、内存、应用数、磁盘、实例数等核心指标
- 集群监控：集成 Grafana 监控面板，支持多集群切换
- 多维度监控视图：
  - 集群概览
  - 团队监控
  - 节点监控/节点性能
  - Pod 监控/Pod 性能
  - 守护进程监控
  - 工作负载监控
  - 无状态/有状态应用监控
- 资源分析：桑基图可视化展示流量分析和内存分析
- 全屏模式：支持资源分析图表全屏查看
- 国际化：支持中英文切换

## 技术栈

| 技术 | 版本 | 说明 |
|------|------|------|
| React | 16.8.6 | 前端框架 |
| Ant Design | 5.19.3 | UI 组件库 |
| Webpack | 5.53.0 | 构建工具 |
| ECharts | - | 桑基图可视化 |
| Less | 4.2.0 | CSS 预处理器 |

## 项目结构

```
├── build/                      # Webpack 配置目录
├── public/                     # 静态资源目录
├── src/
│   ├── api/                    # API 接口定义
│   ├── assets/                 # 静态资源
│   ├── components/             # 公共组件
│   │   └── ObservabilitySankey/   # 桑基图组件
│   ├── locales/                # 国际化文件
│   ├── modules/                # 模块入口
│   ├── pages/
│   │   └── content/            # 主页面（监控中心）
│   ├── utils/                  # 工具函数
│   ├── index.js                # 开发环境入口
│   └── moudle.js               # 生产环境入口
└── package.json
```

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

## 开发说明

### 监控面板配置

监控页面通过 iframe 嵌入 Grafana 面板，配置在 `monitorPages` 数组中：

```javascript
const monitorPages = [
  { key: 'cluster-overview', name: '集群概览', path: 'd/cluster-overview/...' },
  { key: 'node-overview', name: '节点监控', path: 'd/node-overview/...' },
  // ...
]
```

### 资源分析

资源分析使用桑基图展示，支持两种分析类型：
- `resource_over_view` - 流量分析
- `component_memory_overview` - 内存分析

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
