# Rainbond 企业版备份恢复插件

基于 Rainbond 插件体系开发的企业级备份恢复管理插件，提供集群数据的备份、恢复和 S3 存储管理功能。

## 功能特性

- **备份管理**
  - 手动备份：支持自定义备份名称和存储位置
  - 自动备份：支持配置定时备份策略（每天/每周/每月/自定义 Cron）
  - 备份列表：查看所有备份记录，支持按存储源、状态、类型筛选
  - 备份详情：查看备份基本信息、数据统计和执行日志

- **恢复管理**
  - 从 S3 存储恢复：选择存储源和备份进行恢复
  - 上传备份文件恢复：支持 .tar, .tar.gz, .tgz, .zip 格式
  - 恢复任务列表：查看所有恢复任务，支持状态筛选
  - 恢复详情：查看恢复进度、基本信息和执行日志

- **S3 存储管理**
  - 添加/编辑/删除 S3 存储配置
  - 支持阿里云 OSS、MinIO 等 S3 兼容存储
  - 存储连接测试
  - 默认存储设置

## 技术栈

- React 16.8
- Ant Design 5.x
- Webpack 5
- Less
- Axios

## 项目结构

```
src/
├── api/                    # API 接口
├── assets/                 # 静态资源
├── components/             # 公共组件
│   ├── ManualBackupModal/  # 手动备份弹窗
│   ├── AutoBackupModal/    # 自动备份策略弹窗
│   ├── S3StorageModal/     # S3 存储管理弹窗
│   └── CreateRestoreModal/ # 创建恢复任务弹窗
├── locales/                # 国际化文件
├── modules/                # 模块配置
├── pages/                  # 页面组件
│   ├── content/            # 主内容页
│   │   └── components/     # 页面子组件
│   │       ├── BackupManagement/   # 备份管理
│   │       ├── BackupDetail/       # 备份详情
│   │       ├── RecoveryManagement/ # 恢复管理
│   │       └── RecoveryDetail/     # 恢复详情
│   └── other/              # 其他页面
├── utils/                  # 工具函数
├── index.js                # 入口文件
├── moudle.js               # 模块导出
└── pluginData.json         # 插件配置
```
## 开发

### 环境要求

- Node.js >= 14
- Yarn 或 npm

### 安装依赖

```bash
yarn install
# 或
npm install
```

### 启动开发服务器

```bash
yarn dev
# 或
npm run dev
```

### 构建生产版本

```bash
yarn build
# 或
npm run build
```

### 构建并生成分析报告

```bash
yarn build:report
# 或
npm run build:report
```

## 代码规范

项目使用 ESLint + Prettier 进行代码规范检查：

```bash
# 修复代码格式
yarn eslint:fix
```

提交代码时会自动运行 lint-staged 检查。
