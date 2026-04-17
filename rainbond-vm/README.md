# Rainbond VM

`rainbond-vm` 是一个 Rainbond 平台插件项目，包含：

- `backend/`: Go 插件后端，负责 KubeVirt/CDI CRD 监听、基础 CR 自动创建、配置 API、静态前端产物服务
- `ui/`: 平台层插件页面，负责展示安装状态并编辑 KubeVirt 受控配置

## 当前能力

- 监听 `kubevirts.kubevirt.io`，自动创建 `rbd-plugins/kubevirt`
- 监听 `cdis.cdi.kubevirt.io`，自动创建 `cdi`
- 提供 `GET /api/v1/install/status`
- 提供 `GET /api/v1/kubevirt/config`
- 提供 `PUT /api/v1/kubevirt/config`
- 前端通过 Rainbond 平台代理访问后端：
  - `/console/regions/{regionName}/backend/plugins/rainbond-vm/api/v1/...`

## 本地构建

### 前端

```bash
cd ui
yarn install --ignore-scripts
yarn build
```

### 后端

```bash
cd backend
make check
```

### 更新嵌入前端

前端构建后，将 `ui/dist/main*.js` 复制到：

`backend/cmd/plugin/static/main.js`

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
