# 企业版插件前端授权镜像

企业版插件（目录里 `distribution: enterprise`、前端类型 `plugin-js`）的前端镜像不用 nginx，而是把插件的 main.js 嵌进 rainbond-plugin-template 的 Go 服务：

- 启动时读 `rbd-system/rbd-license-info`，验签并检查授权里包含本插件 ID。
- 授权有效时 `/static/main.js` 返回插件 JS，否则返回 403；`/healthz` 授权有效时 200，否则 503。
- 插件 ID 和版本在构建时通过 `-ldflags` 写入，镜像检查用 `/bin/plugin -public-key /app/public.pem -check`。

`template/` 是 [goodrain/rainbond-plugin-template](https://github.com/goodrain/rainbond-plugin-template) 的代码副本（来源提交 `df7248f158e0a2bd036e609f72c742ff7ef2d074`）。模板仓库是私有的，Actions 拿不到它，所以放一份在这里。模板有改动时，把 `cmd`、`pkg`、`go.mod`、`go.sum`、`public.pem` 重新复制过来，并更新上面的提交号。

单个插件不想要授权层时，在目录里给前端加 `"license": false`。
