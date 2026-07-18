# Rainbond VM

`rainbond-vm` 是一个 Rainbond 平台插件项目，包含：

- `backend/`: Go 插件后端，负责 KubeVirt/CDI CRD 监听、基础 CR 自动创建和配置 API
- `ui/`: 前端源码参考目录，可单独打包部署

## 当前能力

- 监听 `kubevirts.kubevirt.io`，自动创建 `rbd-plugins/kubevirt`
- 监听 `cdis.cdi.kubevirt.io`，自动创建 `cdi`
- 提供 `GET /api/v1/install/status`
- 提供 `GET /api/v1/kubevirt/config`
- 提供 `PUT /api/v1/kubevirt/config`
- 前端通过 Rainbond 平台代理访问后端：
  - `/console/regions/{regionName}/backend/plugins/rainbond-vm/api/v1/...`

## 本地构建

### 后端

```bash
cd backend
make check
```

## 一键构建镜像

```bash
./scripts/build-image.sh amd
```

默认镜像 tag：

`registry.cn-hangzhou.aliyuncs.com/zhangqihang/rainbond-plugins:vm1.0`

支持三种模式：

```bash
./scripts/build-image.sh amd   # 默认，构建 linux/amd64 到本地 docker
./scripts/build-image.sh arm   # 构建 linux/arm64 到本地 docker
./scripts/build-image.sh all   # 构建并 push linux/amd64,linux/arm64 多架构镜像
```

也可以临时覆盖镜像 tag：

```bash
IMAGE_TAG=registry.cn-hangzhou.aliyuncs.com/zhangqihang/rainbond-plugins:vm1.1 ./scripts/build-image.sh amd
```

默认使用 `public.ecr.aws/docker/library` 下的 Docker Official Images 副本作为基础镜像，避免本地 Docker Hub mirror 不稳定时拉取失败。也可以临时覆盖基础镜像：

```bash
GOLANG_IMAGE=docker.1ms.run/library/golang:1.24-alpine \
ALPINE_IMAGE=docker.1ms.run/library/alpine:3.19 \
./scripts/build-image.sh amd
```

脚本只负责构建后端镜像，不再处理前端产物。
