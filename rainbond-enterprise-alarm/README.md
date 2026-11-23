# 告警中心（rainbond-enterprise-alarm）

| 目录 | 内容 | 发版时 |
|---|---|---|
| `plugin/` | 控制台里的插件 JS（React，用 iframe 嵌入夜莺页面） | 构建为组件「插件」，带授权服务 |
| `n9e/` | 夜莺（Nightingale）后端，来自 git.goodrain.com/goodrain/nightingale 的 `cloud` 分支（提交 aab4d49） | 构建为组件「N9e」 |
| `web/` | 夜莺 Web 页面（vite），构建后嵌入 `n9e/front/statik` | 不单独构建 |

改了 `web/` 之后运行 `scripts/refresh-n9e-front.sh`，把新页面嵌入 N9e，再提交 `n9e/front/statik/statik.go`。

N9e-Mysql、N9e-Redis 是第三方镜像，发版不改，原样随快照发布。
