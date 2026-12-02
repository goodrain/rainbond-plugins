# Rainbond SourceScan

Rainbond 源码检测插件，用于与 SonarQube 集成，提供组件级别的代码质量检测服务。

## 功能特性

- 组件级别的代码检测管理
- 支持从 SonarQube 获取扫描结果
- 支持多种数据库（SQLite、MySQL、PostgreSQL）
- RESTful API 接口
- 检测状态管理（检测中、检测通过、检测不通过）

## 技术栈

- Go 1.23
- Gin (HTTP 框架)
- GORM (ORM)
- SonarQube API

## 自动构建与发布

仓库的 Plugin Release 流程构建 API、插件前端和扫描任务镜像。扫描任务镜像的构建上下文是
[`scanner/`](scanner/Dockerfile)，与插件使用相同的发布版本号，并通过 API 组件的
`SCANNER_IMAGE` 环境变量传递给按需创建的 Kubernetes Job；它不需要单独的常驻组件。

扫描任务固定使用 SonarScanner CLI `8.0.1.6346`、Amazon Corretto `21.0.9.11.1`
和 Node `22.19.0`，保持原 x86 扫描器的工具版本。
通用 CLI 发行包校验 SHA-256，Java 基础镜像固定到同时包含 amd64、arm64 的索引摘要，
Node 的 x64/arm64 官方发行包分别固定 SHA-256。镜像保留现有 Job 所需的 `/bin/sh`、`git` 和 PATH 中的
`sonar-scanner`，发布检查使用 `sonar-scanner --version` 验证，不发起实际代码扫描。

原私仓与官方的 `sonar-scanner-cli:latest` 均不能作为 ARM 发布依据；发布流程使用经过双架构检查的
版本化扫描任务镜像。完整入口参见[插件发布说明](../docs/plugin-ci.md)。

## 快速开始

### 前置条件

- Go 1.23+
- SonarQube 实例（已配置并运行）
- 数据库（可选，默认使用 SQLite）

### 安装

1. 克隆项目

```bash
cd rainbond-sourcescan
```

2. 复制配置文件

```bash
cp .env.example .env
```

3. 编辑 `.env` 文件，配置 SonarQube 连接信息

```env
SONARQUBE_URL=http://your-sonarqube-server:9000
SONARQUBE_TOKEN=your_token_here
```

4. 构建项目

```bash
go build -o sourcescan cmd/server/main.go
```

5. 运行服务

```bash
./sourcescan
```

或者直接运行：

```bash
go run cmd/server/main.go
```

## 环境变量配置

| 变量名 | 说明 | 默认值 |
|--------|------|--------|
| SERVER_PORT | 服务端口 | 8080 |
| DB_TYPE | 数据库类型 (sqlite/mysql/postgres) | sqlite |
| DB_DSN | 数据库连接字符串 | ./data/sourcescan.db |
| SONARQUBE_URL | SonarQube 服务器地址 | - (必填) |
| SONARQUBE_TOKEN | SonarQube 认证 Token | - (必填) |

### 数据库连接字符串示例

**SQLite:**
```
./data/sourcescan.db
```

**MySQL:**
```
username:password@tcp(localhost:3306)/rainbond_sourcescan?charset=utf8mb4&parseTime=True&loc=Local
```

**PostgreSQL:**
```
host=localhost user=username password=password dbname=rainbond_sourcescan port=5432 sslmode=disable
```

## API 接口

### 健康检查

```
GET /health
```

### 开启组件检测

创建一条组件的检测记录，开启检测。`component_id` 将自动作为 SonarQube 的 project key。

```
POST /api/v1/components
Content-Type: application/json

{
  "component_id": "component-123",
  "component_name": "My Component"
}
```

**响应:**

```json
{
  "code": 200,
  "message": "Scan enabled successfully",
  "data": {
    "id": 1,
    "component_id": "component-123",
    "component_name": "My Component",
    "sonarqube_project_key": "component-123",
    "status": "pending",
    "created_at": "2024-01-01T00:00:00Z",
    "updated_at": "2024-01-01T00:00:00Z"
  }
}
```

### 关闭组件检测

删除组件的检测记录，关闭检测。

```
DELETE /api/v1/components/:component_id
```

**响应:**

```json
{
  "code": 200,
  "message": "Scan disabled successfully"
}
```

### 获取组件检测状态

调用 SonarQube API 获取最新的检测状态，并更新数据库中的状态信息。

```
GET /api/v1/components/:component_id/status
```

**响应（检测已开启）:**

```json
{
  "code": 200,
  "message": "Success",
  "data": {
    "enabled": true,
    "component_id": "component-123",
    "component_name": "My Component",
    "status": "passed",
    "status_desc": "检测通过",
    "updated_at": "2024-01-01 12:30:45"
  }
}
```

**响应（检测未开启）:**

```json
{
  "code": 200,
  "message": "检测未开启",
  "data": {
    "component_id": "component-123",
    "enabled": false
  }
}
```

### 查询组件检测信息

查询数据库中的组件信息，判断检测是否已开启。

```
GET /api/v1/components/:component_id
```

**响应（检测已开启）:**

```json
{
  "code": 200,
  "message": "Success",
  "data": {
    "enabled": true,
    "id": 1,
    "component_id": "component-123",
    "component_name": "My Component",
    "sonarqube_project_key": "component-123",
    "status": "passed",
    "created_at": "2024-01-01T00:00:00Z",
    "updated_at": "2024-01-01T00:00:00Z"
  }
}
```

**响应（检测未开启）:**

```json
{
  "code": 200,
  "message": "检测未开启",
  "data": {
    "component_id": "component-123",
    "enabled": false
  }
}
```

## 检测状态说明

- `pending`: 待检测 - 组件刚创建，还未开始检测
- `checking`: 检测中 - 正在进行代码检测
- `passed`: 检测通过 - 代码质量检测通过
- `failed`: 检测不通过 - 代码质量检测未通过

状态基于 SonarQube 的 Quality Gate 结果自动更新：
- 初始创建 → `pending`
- Quality Gate OK → `passed`
- Quality Gate ERROR → `failed`
- 其他 Quality Gate 状态 → `checking`

## 项目结构

```
rainbond-sourcescan/
├── cmd/
│   └── server/          # 服务启动入口
├── internal/
│   ├── api/
│   │   ├── handler/     # HTTP 请求处理
│   │   └── router/      # 路由配置
│   ├── config/          # 配置管理
│   ├── model/           # 数据模型
│   ├── repository/      # 数据访问层
│   ├── service/         # 业务逻辑层
│   └── sonarqube/       # SonarQube 客户端
├── pkg/
│   └── database/        # 数据库连接
├── ui/                  # React 前端插件
├── .env.example         # 配置文件示例
├── go.mod               # Go 模块定义
└── README.md            # 项目文档
```

## 开发说明

### 添加新功能

1. 在 `internal/model/` 中定义数据模型
2. 在 `internal/repository/` 中实现数据访问
3. 在 `internal/service/` 中实现业务逻辑
4. 在 `internal/api/handler/` 中添加 HTTP 处理器
5. 在 `internal/api/router/` 中注册路由

### 前端开发

```bash
cd ui
yarn install --frozen-lockfile
yarn dev
```

构建生产版插件：

```bash
cd ui
yarn build
```

### 测试

```bash
go test ./...
```

## License

MIT
