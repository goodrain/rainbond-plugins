# Rainbond VM Backend

`backend/` 是 `rainbond-vm` 的 Go 插件后端。

## 主要职责

- 服务前端产物：`GET /static/main.js`
- 健康检查：`GET /healthz`
- 安装状态接口：`GET /api/v1/install/status`
- KubeVirt 配置接口：
  - `GET /api/v1/kubevirt/config`
  - `PUT /api/v1/kubevirt/config`
- 监听并引导：
  - `kubevirts.kubevirt.io` -> 创建 `rbd-plugins/kubevirt`
  - `cdis.cdi.kubevirt.io` -> 创建 `cdi`

## 构建

```bash
make check
```

`Makefile` 会优先使用本机的 `go1.24.6`，如果不存在则退回默认 `go`。

## 运行

### free edition

```bash
./bin/rainbond-vm -edition=free -kubeconfig=$HOME/.kube/config
```

### enterprise edition

```bash
./bin/rainbond-vm \
  -edition=enterprise \
  -kubeconfig=$HOME/.kube/config \
  -public-key=public.pem
```

## 前端产物

前端构建完成后，将 `ui/dist/main*.js` 复制到：

`cmd/plugin/static/main.js`
