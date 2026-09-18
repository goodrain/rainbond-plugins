# Docker 镜像构建指南

## 快速开始

### 方式 1: 使用构建脚本（推荐）

```bash
# 使用默认配置构建并推送所有镜像
./build-images.sh

# 或使用简化版本
./build-images-simple.sh
```

### 方式 2: 使用 Makefile

```bash
# 构建并推送所有镜像
make docker-build-push

# 仅构建（不推送）
make docker-build
```

## 详细用法

### 构建脚本参数

`build-images.sh` 支持以下参数：

```bash
./build-images.sh [OPTIONS]

OPTIONS:
    -r, --registry REGISTRY    Docker 镜像仓库
    -v, --version VERSION      镜像版本标签
    -p, --platform PLATFORM    目标平台
    --no-push                  仅构建，不推送
    --api-only                 仅构建 API 服务
    --operator-only            仅构建 Operator
    --executor-only            仅构建 Executor
    -h, --help                 显示帮助信息
```

### 使用示例

#### 1. 默认构建（推送到阿里云）

```bash
./build-images.sh
```

等同于：
```bash
./build-images.sh \
  -r registry.cn-hangzhou.aliyuncs.com/zhangqihang \
  -v 1.0.0 \
  -p linux/amd64
```

构建的镜像：
- `registry.cn-hangzhou.aliyuncs.com/zhangqihang/rbd-pipeline-api:1.0.0`
- `registry.cn-hangzhou.aliyuncs.com/zhangqihang/rbd-pipeline-operator:1.0.0`
- `registry.cn-hangzhou.aliyuncs.com/zhangqihang/rbd-pipeline-executor:1.0.0`

#### 2. 自定义版本

```bash
./build-images.sh -v 2.0.0
```

#### 3. 多平台构建

```bash
./build-images.sh -p linux/amd64,linux/arm64
```

#### 4. 使用私有镜像仓库

```bash
./build-images.sh -r myregistry.com/myproject -v 1.2.3
```

#### 5. 仅构建单个组件

```bash
# 仅构建 API
./build-images.sh --api-only

# 仅构建 Operator
./build-images.sh --operator-only

# 仅构建 Executor
./build-images.sh --executor-only
```

#### 6. 本地构建（不推送）

```bash
./build-images.sh --no-push
```

#### 7. 使用环境变量

```bash
REGISTRY=myregistry.com VERSION=1.2.3 ./build-images.sh
```

### Makefile 命令

```bash
# 构建所有 Go 二进制文件
make build-all

# 构建 Docker 镜像（不推送）
make docker-build

# 构建并推送 Docker 镜像
make docker-build-push

# 仅构建单个组件
make docker-build-api
make docker-build-operator
make docker-build-executor

# 推送镜像
make docker-push

# 查看配置信息
make info
```

### 自定义 Makefile 配置

```bash
# 自定义镜像仓库和版本
make docker-build-push REGISTRY=myregistry.com VERSION=2.0.0

# 自定义平台
make docker-build PLATFORM=linux/arm64
```

## Docker Buildx 配置

### 检查 Buildx

```bash
# 检查 buildx 是否可用
docker buildx version

# 列出所有 builder
docker buildx ls
```

### 创建 Builder

脚本会自动创建名为 `rbd-pipeline-builder` 的 builder，也可以手动创建：

```bash
# 创建多平台 builder
docker buildx create --name rbd-pipeline-builder --use

# 启动 builder
docker buildx inspect --bootstrap
```

### 多平台构建

```bash
# 构建 amd64 和 arm64
./build-images.sh -p linux/amd64,linux/arm64

# 构建 amd64、arm64 和 armv7
./build-images.sh -p linux/amd64,linux/arm64,linux/arm/v7
```

## 镜像仓库配置

### 阿里云容器镜像服务

默认使用阿里云杭州节点：
```bash
REGISTRY=registry.cn-hangzhou.aliyuncs.com/zhangqihang
```

其他区域：
```bash
# 北京
REGISTRY=registry.cn-beijing.aliyuncs.com/your-namespace

# 上海
REGISTRY=registry.cn-shanghai.aliyuncs.com/your-namespace

# 深圳
REGISTRY=registry.cn-shenzhen.aliyuncs.com/your-namespace
```

### Docker Hub

```bash
./build-images.sh -r docker.io/your-username
```

### 私有镜像仓库

```bash
./build-images.sh -r your-registry.com:5000/project
```

### Harbor

```bash
./build-images.sh -r harbor.example.com/rbd-pipeline
```

## 登录镜像仓库

### 阿里云

```bash
docker login --username=your-username registry.cn-hangzhou.aliyuncs.com
```

### Docker Hub

```bash
docker login
```

### 私有仓库

```bash
docker login your-registry.com
```

## 验证镜像

```bash
# 查看本地镜像
docker images | grep rbd-pipeline

# 拉取镜像测试
docker pull registry.cn-hangzhou.aliyuncs.com/zhangqihang/rbd-pipeline-api:1.0.0

# 检查镜像详情
docker inspect registry.cn-hangzhou.aliyuncs.com/zhangqihang/rbd-pipeline-api:1.0.0

# 运行测试
docker run --rm registry.cn-hangzhou.aliyuncs.com/zhangqihang/rbd-pipeline-api:1.0.0 --help
```

## 镜像大小优化

所有 Dockerfile 已使用以下优化技术：

1. **多阶段构建**：分离构建和运行环境
2. **Alpine Linux**：使用轻量级基础镜像
3. **精简依赖**：仅安装必要的运行时依赖
4. **编译优化**：使用 `-ldflags '-w -s'` 减小二进制大小

预期镜像大小：
- API: ~20-30 MB
- Operator: ~50-60 MB
- Executor: ~15-20 MB

## 更新 Kubernetes 配置

构建镜像后，需要更新以下文件中的镜像引用：

### 1. API Service

编辑 `rbd-pipeline-api/deploy/kustomization.yaml`:

```yaml
images:
- name: rbd-pipeline-api
  newName: registry.cn-hangzhou.aliyuncs.com/zhangqihang/rbd-pipeline-api
  newTag: 1.0.0
```

### 2. Operator

编辑 `rbd-pipeline-operator/config/manager/kustomization.yaml`:

```yaml
images:
- name: rbd-pipeline-operator
  newName: registry.cn-hangzhou.aliyuncs.com/zhangqihang/rbd-pipeline-operator
  newTag: 1.0.0
```

### 3. Executor（在 Operator 代码中）

编辑 `rbd-pipeline-operator/controllers/workflow_controller.go`:

```go
Image: "registry.cn-hangzhou.aliyuncs.com/zhangqihang/rbd-pipeline-executor:1.0.0",
```

重新构建 Operator 镜像。

## 完整流程示例

### 开发环境

```bash
# 1. 构建镜像（本地测试）
./build-images.sh --no-push

# 2. 部署到本地 Kubernetes
make deploy
```

### 生产环境

```bash
# 1. 登录镜像仓库
docker login registry.cn-hangzhou.aliyuncs.com

# 2. 构建并推送镜像
./build-images.sh -v 1.0.0

# 3. 更新 Kubernetes 配置中的镜像版本

# 4. 部署到生产环境
kubectl apply -k rbd-pipeline-operator/config/
kubectl apply -k rbd-pipeline-api/deploy/
```

## 故障排查

### 1. Buildx 不可用

```bash
# 安装 buildx
docker buildx install

# 或更新 Docker
# Docker Desktop: 自动包含 buildx
# Linux: 安装最新版 Docker
```

### 2. 多平台构建失败

```bash
# 安装 QEMU
docker run --privileged --rm tonistiigi/bor install

# 验证平台支持
docker buildx inspect --bootstrap
```

### 3. 推送失败

```bash
# 检查登录状态
docker login registry.cn-hangzhou.aliyuncs.com

# 检查网络连接
ping registry.cn-hangzhou.aliyuncs.com

# 检查权限
# 确保在阿里云控制台创建了对应的命名空间
```

### 4. 镜像过大

```bash
# 查看镜像层
docker history registry.cn-hangzhou.aliyuncs.com/zhangqihang/rbd-pipeline-api:1.0.0

# 检查 .dockerignore 是否正确配置
cat .dockerignore
```

## CI/CD 集成

### GitHub Actions 示例

```yaml
name: Build and Push Images

on:
  push:
    tags:
      - 'v*'

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v3

      - name: Set up Docker Buildx
        uses: docker/setup-buildx-action@v2

      - name: Login to Registry
        uses: docker/login-action@v2
        with:
          registry: registry.cn-hangzhou.aliyuncs.com
          username: ${{ secrets.REGISTRY_USERNAME }}
          password: ${{ secrets.REGISTRY_PASSWORD }}

      - name: Build and Push
        run: |
          VERSION=${GITHUB_REF#refs/tags/v}
          ./build-images.sh -v $VERSION
```

### GitLab CI 示例

```yaml
build-images:
  stage: build
  script:
    - docker login -u $CI_REGISTRY_USER -p $CI_REGISTRY_PASSWORD registry.cn-hangzhou.aliyuncs.com
    - ./build-images.sh -v $CI_COMMIT_TAG
  only:
    - tags
```

## 相关文档

- [DEPLOYMENT.md](./DEPLOYMENT.md) - 完整部署指南
- [DOCKER_AND_K8S_DEPLOYMENT.md](./DOCKER_AND_K8S_DEPLOYMENT.md) - 部署文件说明
- [README.md](./README.md) - 项目概述
