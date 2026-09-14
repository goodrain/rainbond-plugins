# rainbond-security-center

Rainbond 安全中心插件，包含平台视图和组件视图。

## 目录

- `ui/`: React 16.8 + Ant Design 5 插件前端，构建 AMD `main.js`
- `backend/`: Go 插件后端，提供授权网关、静态资源和安全中心业务 API
- `deploy/trivy-operator/`: Trivy Operator CRD 和 Operator YAML
- `scripts/`: 本地构建脚本
- `docs/`: 设计文档

## 后端数据来源

- 安全报告来自 Trivy Operator 生成的 `aquasecurity.github.io/v1alpha1` CRD：
  - `VulnerabilityReport`
  - `ConfigAuditReport`
  - `ExposedSecretReport`
  - `RbacAssessmentReport`
  - `InfraAssessmentReport`
  - 以及对应的集群级报告
- 团队和组件信息优先使用报告/Pod 标签，缺失时通过 Pod 镜像匹配补齐。
- 扫描历史写入插件运行命名空间的 ConfigMap，默认名称 `rainbond-security-center-history`。
- 基础配置写入插件运行命名空间的 ConfigMap，默认名称 `rainbond-security-center-config`。
- 企业版授权仍读取 `rbd-system/rbd-license-info`。

插件运行命名空间默认按 Pod serviceaccount namespace 自动识别；没有集群环境时回退为 `rbd-plugins`。

## 本地验证

```bash
cd ui && yarn build
cd ../backend && GO=/opt/homebrew/Cellar/go@1.23/1.23.12/bin/go make check
```

后端要求 Go 1.23；如果系统默认 `go` 已经是 1.23，可以直接执行 `make check`。

## 打包前端到后端

```bash
./scripts/build-ui.sh
```

脚本会构建 `ui/dist/main.*.js`，并以内容哈希文件名复制到 `backend/cmd/plugin/static/`。

## 构建后端镜像

```bash
./scripts/build-backend-amd64-image.sh
```

默认构建并推送 amd64 免费版测试镜像：

```text
registry.cn-hangzhou.aliyuncs.com/zhangqihang/rainbond-plugins:rainbond-security-center
```

如需构建企业版授权镜像，显式指定：

```bash
EDITION=enterprise ./scripts/build-backend-amd64-image.sh
```

构建脚本默认通过 DaoCloud 拉取 Docker 官方基础镜像，并使用阿里云 Alpine
软件源和 `goproxy.cn`，避免访问 Docker Hub 或官方软件源超时。所有镜像源均可覆盖：

```bash
BASE_IMAGE_REGISTRY=docker.io \
APK_REPOSITORY=https://dl-cdn.alpinelinux.org/alpine \
GOPROXY=https://proxy.golang.org,direct \
GOSUMDB=sum.golang.org \
./scripts/build-backend-amd64-image.sh
```

仅在本机验证镜像、不推送仓库时使用：

```bash
PUSH_FLAG=--load IMAGE_TAG=rainbond-security-center:local \
./scripts/build-backend-amd64-image.sh
```
