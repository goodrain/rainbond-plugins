# 企业基础插件

企业基础功能与磁盘清理共用一个插件、一个 Go 服务和一份企业基础授权。
沿用本仓库 `rainbond-hub`、`rainbond-vm` 等插件的前后端目录组织方式。

```text
rainbond-enterprise-base/
├── ui/                   # React 16 / Ant Design 5 前端，输出 AMD main.js
│   └── src/diskCleanup/   # 磁盘清理页面、规则和 API 调用
├── backend/              # Go 1.25 服务、授权网关和清理执行程序
│   ├── cmd/plugin/       # HTTP 服务及嵌入的前端
│   ├── internal/diskcleanup/
│   ├── deploy/           # 安装资源定义
│   └── scripts/          # 企业基础插件交付包处理
├── Makefile              # 编译前端、嵌入产物、检查后端
└── Dockerfile            # 从同一目录构建完整插件镜像
```

## 开发与验证

需要 Node.js 22、Yarn 1.22 和 Go 1.25。首次执行：

```sh
corepack enable
corepack prepare yarn@1.22.22 --activate
make install
make check
```

`make check` 会构建 `ui/dist/main.js`，复制到
`backend/cmd/plugin/static/main.js`，再运行后端的 `go vet ./...`、测试、
`go build ./...`、四个程序的构建及交付包测试。只编译程序可执行 `make build`。

前端开发在 `ui/` 中运行 `yarn dev`。页面仍通过宿主插件协议加载，磁盘清理使用
`DiskCleanupPage` 渲染键和 `rainbond-disk` 别名；备份、个性化、权限、上传和日志等
企业基础页面保留在同一前端包内。

## 镜像与交付

本地完整构建以本目录作为镜像构建上下文：

```sh
docker build --build-arg VERSION="$VERSION" -t "$IMAGE" .
```

根 Dockerfile 自动编译前端并嵌入 Go 二进制，避免遗漏最新页面。镜像包含
`/bin/plugin`、`/app/node-inventory`、`/app/node-cleanup` 和
`/app/registry-acceptance`，默认插件 ID 为 `rainbond-enterprise-base`。

通过平台插件交付流程发布、安装此镜像；磁盘清理随企业基础插件一起安装。
配套平台代码负责自动注入安装作用域、注册入口并协调状态卷与运行配置。
本目录不复制平台 Core、Console、UI 和 Operator 的代码，使用时仍需配套平台版本。

已有企业基础应用导出模板可使用保留的交付包处理工具：

```sh
python3 backend/scripts/bundle_enterprise_cleanup.py \
  --template enterprise-base-template.json \
  --namespace "$INSTALL_NAMESPACE" \
  --output enterprise-base-with-cleanup.json
```

模板中的组件镜像应使用上面构建的完整插件镜像。工具仅处理本地交付包，
不会连接集群、清理数据或生成签名凭据。

## 代码来源

- 前端：`rainbond-enterprise-base` 的 `4fc0133643b0b6ad40367cf6d775910a541f3e6e`。
- 后端：`rainbond-plugin-template` 的 `967c2f02df19e688a8c88cca2f3b04c9197717bd`。

本次整合保留业务实现；前端插件元数据使用企业基础插件的正式 ID，
子项目安装依赖时不再重复安装仓库级 Git hook。
同仓库的独立 `rainbond-disk-cleanup/` 目录不属于本插件的构建依赖。

## GitHub 自动化构建与发布

维护入口为 `goodrain/rainbond-plugins` 的本目录。GitLab 来源为
`034175bafc453550112bd325ca945a35b11537a4`（官方 main 合入点 `5e4b7f2`）。
不自动同步其他平台分支或旧独立插件仓库。

`build/plugin-catalog.json` 使用前端 `ui/` 和 `runtime_directory: backend/`
（实际值为仓库相对路径）。统一构建脚本先生产构建前端，再将新 main.js 和 Go
服务、执行程序源码一起打包；产出一个 `rainbond-enterprise-base:<version>` 镜像，
对应一个 `frontend` 运行组件。无需部署第二个清理应用。

PR 门禁包含前端生产构建、Go vet/test/build 和镜像冒烟。`-check` 离线校验
公钥、嵌入页面与节点执行程序；`-capabilities` 供平台探测安装协议。集中
Plugin Release 使用相同打包脚本，发布时继续验证 Go 代码。

完整清理要求平台支持安装协议 1：Core 的 installations/registry-view/reconcile
接口、Console 的签名代理和安装/发布模板处理、Operator 的 registryCoordination
字段及仓库协调器。旧平台即使有基础引用协调 API，也不等于支持这套安装协议。
插件会返回 `CLEANUP_PLATFORM_UPGRADE_REQUIRED`。首次在某架构发布前，应先配置
该环境的 PLUGIN_STAGING_TARGETS（只需 frontend 组件），并验证平台配套及全新安装。
不把源环境的 PVC、签名材料或安装配置复制到发布包。

扫描条件与展示、业务编排和执行程序可随插件更新。安装协议、平台引用模型、
仓库写入协调或 Operator schema 变化需要配套平台升级；插件发布流程不会自动
构建或替换 Rainbond 的 API、Chaos、MQ、Console 或 Operator。

## 节点本地镜像清理

节点镜像通过 containerd 的 CRI 接口采集和删除，沿用磁盘清理页的节点分类、显式选择和任务结果。
平台会从 rbd-chaos 的实际挂载识别运行时 socket，兼容直接 socket 挂载及运行时目录挂载；只把解析后的 socket 投射到对应节点的辅助任务，不要求用户填写宿主机路径。

镜像目标绑定节点UID、CRI不可变镜像ID以及完整tag/digest/size指纹。平台记录、期望工作负载和本地容器仍使用的镜像以及运行时标记为Pinned的镜像保持保护；执行前会重新校验引用与原生身份。
同一共享缓存卷上的所有节点分别采集本地镜像，共享缓存仅统计一次。

镜像闲置时间从首次确认无引用时开始持久记录。默认保留30天；镜像规则可设置0天，选择当前确认未使用的镜像，其他缓存和上传保留规则不因此放宽。
节点镜像删除交给运行时处理本地副本；只有选中了仓库镜像或有关联的仓库产物时才安排仓库GC。
镜像的逻辑大小不等于物理回收量，没有独立物理测量时不返回编造的回收字节数。

清理效果先写持久回执并上报，原进程退出后才完成协调操作。恢复只处理原任务的回执，不再次执行 RemoveImage。
配套Core通过 `node_image_protocol: 1` 声明节点镜像任务支持；旧Core不声明该能力时，节点镜像不进入可删除候选。
