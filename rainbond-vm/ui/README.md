# Rainbond VM UI

`ui/` 是 `rainbond-vm` 的平台层插件前端。

## 页面职责

- 展示 KubeVirt/CDI CRD 与基础 CR 的安装状态
- 读取当前 KubeVirt 受控配置
- 编辑并保存：
  - `featureGates`
  - `pciHostDevices`
  - `usb`

## 请求路径

前端不直接访问插件容器，而是走 Rainbond 平台代理：

`/console/regions/{regionName}/backend/plugins/rainbond-vm/api/v1/...`

## 开发

```bash
yarn install --ignore-scripts
yarn build
```

构建产物在 `dist/`，最终需要将 `main*.js` 复制到：

`../backend/cmd/plugin/static/main.js`
