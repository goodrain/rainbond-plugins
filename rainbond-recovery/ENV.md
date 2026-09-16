# 环境变量配置说明

本程序支持通过环境变量配置所有参数，优先级如下：

**命令行参数 > 环境变量 > 默认值**

## HTTP服务配置

| 环境变量 | 命令行参数 | 默认值 | 说明 |
|---------|-----------|--------|------|
| `HTTP_PORT` | `--port` / `-p` | `8080` | HTTP服务监听端口 |
| `UPLOAD_DIR` | `--upload-dir` | `/data/backups/uploaded` | 备份文件上传目录 |

## Plugin数据库配置（读写）

### 方式1: 使用DSN字符串（推荐用于配置文件）

| 环境变量 | 命令行参数 | 说明 |
|---------|-----------|------|
| - | `--plugin-db-dsn` | 完整DSN字符串 |

示例：
```bash
--plugin-db-dsn="user:password@tcp(localhost:3306)/plugin_db?charset=utf8mb4&parseTime=True&loc=Local"
```

### 方式2: 分开配置（推荐用于环境变量）

| 环境变量 | 命令行参数 | 默认值 | 说明 |
|---------|-----------|--------|------|
| `PLUGIN_DB_HOST` | `--plugin-db-host` | - | 数据库地址 |
| `PLUGIN_DB_PORT` | `--plugin-db-port` | `3306` | 数据库端口 |
| `PLUGIN_DB_USER` | `--plugin-db-user` | - | 数据库用户名 |
| `PLUGIN_DB_PASSWORD` | `--plugin-db-password` | - | 数据库密码 |
| `PLUGIN_DB_NAME` | `--plugin-db-name` | - | 数据库名称 |

## Console数据库配置（只读）

### 方式1: 使用DSN字符串

| 环境变量 | 命令行参数 | 说明 |
|---------|-----------|------|
| - | `--console-db-dsn` | 完整DSN字符串 |

### 方式2: 分开配置

| 环境变量 | 命令行参数 | 默认值 | 说明 |
|---------|-----------|--------|------|
| `CONSOLE_DB_HOST` | `--console-db-host` | - | 数据库地址 |
| `CONSOLE_DB_PORT` | `--console-db-port` | `3306` | 数据库端口 |
| `CONSOLE_DB_USER` | `--console-db-user` | - | 数据库用户名 |
| `CONSOLE_DB_PASSWORD` | `--console-db-password` | - | 数据库密码 |
| `CONSOLE_DB_NAME` | `--console-db-name` | - | 数据库名称 |

## Region数据库配置（只读）

### 方式1: 使用DSN字符串

| 环境变量 | 命令行参数 | 说明 |
|---------|-----------|------|
| - | `--region-db-dsn` | 完整DSN字符串 |

### 方式2: 分开配置

| 环境变量 | 命令行参数 | 默认值 | 说明 |
|---------|-----------|--------|------|
| `REGION_DB_HOST` | `--region-db-host` | - | 数据库地址 |
| `REGION_DB_PORT` | `--region-db-port` | `3306` | 数据库端口 |
| `REGION_DB_USER` | `--region-db-user` | - | 数据库用户名 |
| `REGION_DB_PASSWORD` | `--region-db-password` | - | 数据库密码 |
| `REGION_DB_NAME` | `--region-db-name` | - | 数据库名称 |

## 使用示例

### 示例1: Docker/Kubernetes环境（使用环境变量）

```bash
# Docker run
docker run -d \
  -e HTTP_PORT=8080 \
  -e UPLOAD_DIR=/data/backups \
  -e PLUGIN_DB_HOST=mysql.example.com \
  -e PLUGIN_DB_PORT=3306 \
  -e PLUGIN_DB_USER=plugin_user \
  -e PLUGIN_DB_PASSWORD=plugin_pass \
  -e PLUGIN_DB_NAME=plugin_db \
  -e CONSOLE_DB_HOST=mysql.example.com \
  -e CONSOLE_DB_USER=console_user \
  -e CONSOLE_DB_PASSWORD=console_pass \
  -e CONSOLE_DB_NAME=console_db \
  -e REGION_DB_HOST=mysql.example.com \
  -e REGION_DB_USER=region_user \
  -e REGION_DB_PASSWORD=region_pass \
  -e REGION_DB_NAME=region_db \
  rainbond-disaster-backup:latest
```

### 示例2: Kubernetes ConfigMap + Secret

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: disaster-backup-config
data:
  HTTP_PORT: "8080"
  UPLOAD_DIR: "/data/backups"
  PLUGIN_DB_HOST: "mysql.default.svc.cluster.local"
  PLUGIN_DB_PORT: "3306"
  PLUGIN_DB_NAME: "plugin_db"
  CONSOLE_DB_HOST: "mysql.default.svc.cluster.local"
  CONSOLE_DB_NAME: "console_db"
  REGION_DB_HOST: "mysql.default.svc.cluster.local"
  REGION_DB_NAME: "region_db"

---
apiVersion: v1
kind: Secret
metadata:
  name: disaster-backup-secret
type: Opaque
stringData:
  PLUGIN_DB_USER: "plugin_user"
  PLUGIN_DB_PASSWORD: "plugin_pass"
  CONSOLE_DB_USER: "console_user"
  CONSOLE_DB_PASSWORD: "console_pass"
  REGION_DB_USER: "region_user"
  REGION_DB_PASSWORD: "region_pass"

---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: disaster-backup
spec:
  replicas: 1
  selector:
    matchLabels:
      app: disaster-backup
  template:
    metadata:
      labels:
        app: disaster-backup
    spec:
      containers:
      - name: disaster-backup
        image: rainbond-disaster-backup:latest
        envFrom:
        - configMapRef:
            name: disaster-backup-config
        - secretRef:
            name: disaster-backup-secret
        ports:
        - containerPort: 8080
```

### 示例3: 命令行启动（使用命令行参数）

```bash
./disaster-backup-plugin \
  --port=8080 \
  --upload-dir=/data/backups \
  --plugin-db-host=localhost \
  --plugin-db-port=3306 \
  --plugin-db-user=root \
  --plugin-db-password=password \
  --plugin-db-name=plugin_db \
  --console-db-host=localhost \
  --console-db-user=root \
  --console-db-password=password \
  --console-db-name=console_db \
  --region-db-host=localhost \
  --region-db-user=root \
  --region-db-password=password \
  --region-db-name=region_db
```

### 示例4: 混合方式（DSN + 环境变量）

```bash
# 使用DSN配置Plugin数据库，其他使用环境变量
export CONSOLE_DB_HOST=localhost
export CONSOLE_DB_USER=console_user
export CONSOLE_DB_PASSWORD=console_pass
export CONSOLE_DB_NAME=console_db
export REGION_DB_HOST=localhost
export REGION_DB_USER=region_user
export REGION_DB_PASSWORD=region_pass
export REGION_DB_NAME=region_db

./disaster-backup-plugin \
  --plugin-db-dsn="root:password@tcp(localhost:3306)/plugin_db?charset=utf8mb4&parseTime=True&loc=Local"
```

## 注意事项

1. **优先级**: 如果同时提供了DSN和分开的配置参数，DSN优先级更高
2. **密码安全**: 在生产环境中，建议使用环境变量或Kubernetes Secret管理敏感信息，避免在命令行中暴露密码
3. **数据库权限**:
   - Plugin数据库需要读写权限
   - Console和Region数据库只需要只读权限
4. **字符集**: 程序会自动添加`charset=utf8mb4&parseTime=True&loc=Local`参数
5. **测试环境**: 如果不提供任何数据库配置，程序会使用内存SQLite数据库（仅用于测试）
