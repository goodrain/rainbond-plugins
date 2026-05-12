# Rainbond ImageHub Backend

`backend/` 是 `rainbond-hub` 的 Go 插件后端。

## 主要职责

- 健康检查：`GET /healthz`
- 镜像仓库状态接口：`GET /api/v1/imagehub/status`
- 镜像列表接口：`GET /api/v1/images`
- 镜像详情接口：`GET /api/v1/images/{repository}/tags/{tag}`
- 镜像改 tag 接口：`POST /api/v1/images/{repository}/retag`
- 镜像删除接口：`DELETE /api/v1/images/{repository}/tags/{tag}`
- 预留镜像导入接口：`POST /api/v1/images/import`
- 预留镜像导出接口：`POST /api/v1/images/{repository}/tags/{tag}/export`

## 运行方式

后端启动后会：

1. 读取 `rbd-system/rainbondcluster`
2. 提取 `spec.imageHub`
3. 用该配置访问当前集群镜像仓库

## 构建

```bash
make check
```

## 运行

```bash
./bin/rainbond-hub \
  -kubeconfig=$HOME/.kube/config
```
