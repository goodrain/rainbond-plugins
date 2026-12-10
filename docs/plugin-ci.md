# 插件 PR 检查与发版

本仓库的插件统一登记在 `build/plugin-catalog.json`。CI 和发版都按这份清单工作。

## PR 检查（`.github/workflows/plugin-pr-check.yml`）

PR 和 main 的每次提交，只检查改动到的插件。判断规则在 `scripts/plugin-ci/changed_plugins.py`：

- 插件目录下有文件改动，或它在 `plugin-catalog.json` 里的条目有改动，就算改到了这个插件。
- 登记了后端的插件（`backend`，或多组件插件的 `backends` 列表，见下文「插件的组件」）：每个后端对改动的 Go 文件跑 gofmt，再运行 `go vet`、`go test`、`go build`。校验通过后，amd64 和 arm64 的镜像构建拆成两个并行任务，并在配置了 `smoke_command` 时启动容器检查（arm64 使用 QEMU）。
- `runtime_images` 登记的 Docker 任务镜像分别构建 amd64、arm64 并运行 `smoke_command`，不作为额外的 Go 后端执行检查。
- 后端 Dockerfile 的编译阶段在构建机自身的架构上执行（`FROM --platform=$BUILDPLATFORM`）。纯 Go 后端使用 `GOARCH=$TARGETARCH`；GPU、灾备恢复、源码扫描和流水线 API 后端依赖 CGO SQLite，使用 `tonistiigi/xx` 配置目标平台的头文件、库和 C 编译参数，再通过 `xx-go` 交叉编译并检查产物架构，避免在 QEMU 中运行整个 Go/C 编译过程。apk 源和 GOPROXY 写成构建参数（`ALPINE_MIRROR`、`GOPROXY`），默认值用国内源；GitHub 的机器在海外，CI 会把它们改成官方源。参考 `rainbond-observability/Dockerfile` 和 `rainbond-gpu/backend/Dockerfile`。
- Docker 构建通过 GitHub Actions cache v2 持久保存镜像层和模块下载层，缓存按插件、前后端和独立构建的 CPU 架构区分，并使用 `mode=max` 保留编译阶段。main 分支提交后的检查任务会预热缓存，后续 tag 发版可以读取这些缓存。源码变化会使对应编译层失效，这不等同于持久保存 Go 的增量编译缓存；首次构建或依赖变化仍需要下载和编译。缓存写入失败不会使构建失败。
- `frontend.enabled` 的插件：用发版同一个脚本安装依赖、构建、打包，构建前端镜像并检查它能返回入口文件（`/static/main.js`，spa 类型检查 `/`）。如果 `package.json` 里定义了 `lint` 或 `test`，也会运行。
- 改动了 `build/`、`scripts/`、`tests/`、`docker/` 或 `.github/` 时，还会跑 `tests/plugin-ci` 和 `tests/plugin-frontend`。
- 最后一个任务 `plugin-pr-check` 汇总以上结果。合并前必需检查只需要设置这一个。

标准 Go 插件、源码扫描、告警中心的 n9e、流水线的 API/Operator/Executor 和 KubeBlocks 适配器均已登记后端检查。基础功能扩展包含内置磁盘清理，使用前端与 Go 服务合并的单组件镜像，并已登记发布计划。

## 插件的组件

一次发版构建的镜像由清单决定（`scripts/plugin-ci/changed_plugins.py --release-plan <插件> --version <版本>` 可以查看）：

| 插件类型 | 清单写法 | 构建的镜像 | 例子 |
|---|---|---|---|
| 标准插件 | `backend` + `frontend` | 组件 `backend`、`frontend` | 监控中心 |
| 只有前端 | 只有 `frontend` | 组件 `frontend` | 日志中心 |
| 前后端合并 | `frontend.runtime_directory` 指向 Go 模块 | 一个完整的 `frontend` 镜像/组件 | 基础功能扩展（内置磁盘清理） |
| 多组件 | `backends` 列表 + `frontend` | 每个后端一个组件，加上 `frontend` | 告警中心（n9e）；流水线（api、operator、executor） |
| 只有后端 | `backend`，`frontend.enabled: false` | 组件 `backend` | KubeBlocks 适配器 |
| 下游任务镜像 | 额外的 `runtime_images` | Docker runtime，不增加 Go 后端 | 源码扫描 scanner、安全中心 Trivy wrapper、GPU webhook-bootstrap |

- `frontend.runtime_directory` 用于已有单组件安装协议：前端仍通过统一脚本生产构建，打包时把本次生成的 main.js 嵌入指定 Go runtime，连同节点辅助程序一起构建。PR 运行 Go 检查、交付模板测试与镜像冒烟；发布前再次验证 Go，release plan 只产生一个 frontend 镜像，staging 只映射 frontend。不能再同时登记独立 backend/backends，以免生成第二份不一致的运行组件。新增或更新目录通过 `scripts/register-plugin-frontend.py --update --runtime-directory <插件目录/backend> --release-enabled` 并补齐其他必需参数。
- 基础插件完整清理要求平台安装协议 1，包含 Core 安装准备/registry-view/reconcile、Console 签名和安装/发布模板处理、Operator registryCoordination schema 与仓库协调器。已有部分清理协调路由不代表支持自动安装。集中插件发版不构建或替换平台组件；首次为各架构登记 staging 前需验证平台配套、全新安装和升级，不能把旧环境的 PVC/签名配置打包复制。
- 插件应用里其他组件（Grafana、Loki、SonarQube、数据库等）的第三方镜像和配置原样随快照发布。部署前完整校验发布组件映射，再读取同一应用的健康状态：仅对本次镜像构建或环境更新未覆盖、且状态为 `closed` 的实际组件调用 `start`，运行中或正在部署的组件不重复启动。新启动的依赖继续保持运行，其真实事件和组件就绪状态都通过后才能创建快照；缺失事件或启动结果未知会停止流程，须先核对应用状态，不自动重放。ARM 新启动依赖也须先通过组件架构校验；此流程不会启动其他应用。
- 两种架构在任何发布写入前都会读取实际组件详情，核对本次镜像和环境变量宿主的构建来源；`docker_image`、`docker_run`、`docker_compose` 和既有 `market` 来源可继续。`source_code` 即使语言为 `dockerfile` 仍会重新拉源码，必须先通过平台正常配置将发布目标一次性设为镜像构建；来源未知或详情接口不可用也会停止。CI 不自动覆盖源码仓库或启动命令，也不改变其他依赖组件的构建来源。
- `runtime_images` 用于仓库内有 Docker 构建上下文的运行镜像。每项填写 `component`、`directory`、`image_name` 和 `smoke_command`；通过 `env` 引用的镜像在部署时写入宿主后端环境变量。VM 的 `virtvnc` 是已有独立组件，必须显式填写 `deploy: true`，并在目标 `components.virtvnc` 中映射实际组件 ID；无 `env` 又未显式声明 `deploy` 时会拒绝发版。只需构建的镜像必须明确填写 `deploy: false`，不会创建或查找虚构的 Rainbond 组件。
- runtime 镜像默认跟随应用版本。独立固定版本通过 `version` 声明；例如安全中心 Trivy wrapper 为 `0.71.1-r1`。已有固定版本只在双架构齐全、构建上下文摘要与版本一致且 OCI 来源提交记录存在时复用；应用其他目录的提交不会使它重建或改写。上下文摘要由所选 tag 内该目录的 Git tree 和 Dockerfile 路径计算，上游来源与校验值应固定在 Dockerfile 中；上下文改变需要提升独立版本。首次构建的实际源码提交保留在 OCI revision 中，不伪装为后续应用版本的提交。
- `backends` 里每一项都要有 `component`（组件名，同时是 `PLUGIN_STAGING_TARGETS` 里 `components` 的键）、`directory`、`image_name`，可选 `dockerfile`、`smoke_command`。
- 有的镜像不是一个独立组件，而是由另一个组件引用。例如流水线的 executor 镜像由 operator 按环境变量 `EXECUTOR_IMAGE` 启动成任务。这种后端写 `"env": {"component": "operator", "name": "EXECUTOR_IMAGE"}`：测试环境部署时把新镜像写进 operator 的这个环境变量，再部署 operator。
- 这类通过 `env` 引用的下游镜像仍然构建、冒烟检查并推送到统一镜像仓库，但不需要 `service_id`。快照保存宿主组件中的固定版本引用；下游镜像不会仅因为写进环境变量就被市场自动复制，安装环境需要能拉取这个统一仓库。
- 流水线前端生产构建生成单个 AMD `main.js`，命名导出 `plugin`，由现有授权镜像提供 `/static/main.js`。其中的 React 18 应用在内嵌文档中运行，使用内存路由，适配 Console 的 React 16 宿主。`npm run build:standalone` 用于原来的独立页面构建；CI 额外运行 `test:plugin` 检查单文件及导出契约。
- 发版至少要有一个可构建组件。只有后端的插件不会生成前端镜像。
- `smoke_command` 必须填写完整可执行命令及参数，例如 `kubectl version --client=true --short=true`：CI 用第一词覆盖镜像原 `ENTRYPOINT`，其余词作为参数，不能仅填参数。`test -x <二进制路径>` 仅适用于镜像中确实包含 `test` 时；distroless 镜像应使用真实 CLI 支持的离线版本或帮助命令，不能假设存在 shell 或 `test`。
- KubeBlocks 使用不含 Shell 的 distroless 镜像，启动依赖集群配置，目前不配置离线 `smoke_command`；Go 编译和测试、镜像构建不能替代测试环境中的运行验证。
- 源码扫描的 `scanner` runtime 构建固定上游版本的扫描器镜像，通过 `backend.SCANNER_IMAGE` 注入；安全中心 `trivy-wrapper` runtime 仅构建，消费它的关联 ConfigMap 随应用模板冻结。新登记的 runtime 只对包含该登记的 tag 生效，补发旧 tag 不会强加新组件。
- GPU 的 `webhook-bootstrap` runtime 固定为 `1.0.1`、仅构建，无独立 Rainbond 组件或 `service_id`；安装时由应用关联 Job 引用该镜像，在目标集群生成 TLS Secret 并注册 Webhook。应用模板保存 Job、Service 和只读 Secret 挂载引用，私钥及 Secret 数据不进入镜像或快照。`/usr/local/bin/bootstrap --self-check` 只做离线自检，不连接集群或生成证书；实际安装仍需目标集群具备既有 ServiceAccount 权限且能拉取该镜像。

`PLUGIN_STAGING_TARGETS`（amd64）和 `PLUGIN_ARM_STAGING_TARGETS`（arm64）分别指定实际应用及组件。KubeBlocks 使用平台现有「数据库插件」应用中的 `rainblock` 单组件：清单 id 是 `rainbond-kb`，部署目标增加 `"platform_plugin_id": "rainbond-databases"`，用于等待正确的平台插件状态；快照和市场发布仍走同一应用流程。基础功能扩展、AI 助手和大模型组件暂不接入本次发版。

## 企业版插件的授权

企业版插件（目录里 `distribution: enterprise`，前端类型 `plugin-js`）的前端镜像不是 nginx，而是把 main.js 嵌进 rainbond-plugin-template 的 Go 服务（`docker/plugin-license/`）：

- 授权（`rbd-system/rbd-license-info`）包含该插件 ID 时，`/static/main.js` 正常返回；否则返回 403，控制台里插件不显示。
- 开源插件（`distribution: opensource`）和 `spa` 类型的前端仍然用 nginx。
- 单个企业版插件不需要授权层时，在 `frontend` 里加 `"license": false`。
- CI 检查这类镜像时不启动服务（集群外拿不到授权），而是运行 `/bin/plugin -check`，确认公钥能加载、main.js 已嵌入、插件 ID 已写入。
- 测试环境的授权必须包含要发版的插件 ID，否则发版后在测试环境里插件是 403。

## 发版（`.github/workflows/plugin-release.yml`）

有两种方式开始发版，后面的步骤完全一样。

**方式一：手动运行（推荐，不用自己查版本号）。** Actions → Plugin Release → Run workflow，分支选 main：

- `action` 选 `release`；
- `architecture` 选实际验证和发布的架构：`amd64`（默认）或 `arm64`；
- `plugin` 填插件 id，比如 `rainbond-observability`；
- `bump` 选升级幅度：修 bug 选 `patch`，新功能选 `minor`，不兼容的改动选 `major`。

流水线会找到这个插件最新的 tag，算出下一个版本，在 main 的最新提交上创建 tag，然后在同一次运行里继续往下走。想指定版本号时，可以在 `tag` 里直接填完整 tag，这时会忽略 `plugin` 和 `bump`。新插件的第一个版本必须这样填。两种架构共用 `<插件>/v<版本>` tag 和多架构镜像；ARM 的 `release` 同样会创建下一个全局 tag，但只部署和发布所选架构。需要把同一版本补发到另一架构时，先用该 tag 执行 `staging`，验证成功后执行 `publish`。

版本号必须高于应用市场里所选架构条目已有的所有版本，否则用户看不到升级。创建 tag 前和发布前都会查市场：例如市场最新是 3.2，第一个 tag 应该填 `v3.2.1` 或 `v3.3.0`，填 `v1.0.1` 会被拒绝。

Multica 里的发版助理用的也是这种方式（skill `rainbond-plugin-release`）：在 Multica 建一个「发版 <插件>」任务，由它准备发版报告、在人确认后运行工作流。

**方式二：手动打 tag。** 格式为 `<插件 id>/v<版本>`，tag 必须指向 main 上的提交：

```bash
git tag rainbond-observability/v2.3.0 <main 上的提交>
git push origin rainbond-observability/v2.3.0
```

发版按以下步骤进行：

1. **resolve**：确定 tag（手动运行 `release` 时在这里创建）。使用工作流对应提交的发布工具读取 tag 内的清单，检查插件开启了 `release`，并且 tag 指向的提交在 main 上。旧 tag 无须包含最新版发布工具，也不会被改写；后端测试和镜像构建仍使用 tag 的源码提交。所有动作都先核对所选架构的 URL、令牌和目标映射；目标中没有这个插件或 `arch` 不匹配时，在构建前停下，`release` 也不会创建 tag。创建 tag 前的市场版本检查使用相同架构的市场条目。
2. **verify**：每个后端运行 `go vet`、`go test` 和 `go build`，与 PR 检查保持一致。只有前端的插件跳过这一步。
3. **images**：每个组件一个并行任务，构建 amd64 和 arm64 两个架构的镜像，推到 `registry.cn-hangzhou.aliyuncs.com/rbd-plugins`：
   - 后端：`rbd-plugins/<image_name>:<版本>`，比如 `rainbond-observability-backend:2.3.0`、`rainbond-enterprise-pipeline-operator:3.1.0`。
   - 前端：`rbd-plugins/<插件 id>:<版本>`，比如 `rainbond-observability:2.3.0`。

   后端镜像会同时读取 main 分支 PR 检查产生的 amd64、arm64 缓存；前端镜像和独立前端构建共用对应插件的缓存。不同 tag 的缓存受 GitHub 的分支访问规则限制，因此不能只依赖上一次 tag 的缓存。

   首次 `release` 时，如果同名版本的镜像已经存在，发版会失败。`staging` 或同一次运行的故障重跑会复用已存在的镜像，先核对两个架构齐全且各自的 OCI revision 与 tag 提交一致，再继续冒烟；只有镜像明确不存在时才构建，仓库认证或网络错误会直接失败。镜像推送后检查两个架构是否齐全，然后分别在 amd64 和 arm64 上启动容器做冒烟检查。arm64 用 QEMU 模拟运行，因为私有仓库不能免费使用 GitHub 的 arm64 机器。冒烟检查的内容：后端运行 `smoke_command`，前端检查 `/healthz` 和入口文件。

   `architecture` 决定之后的实际部署、快照和市场发布目标；镜像构建仍同时包含两个架构。ARM 使用独立测试环境、应用和市场条目，不能复用 amd64 应用的快照。第三方组件也必须提前确认支持 ARM；仅有自有组件的多架构镜像并不能保证整套应用能在 ARM 运行。
4. **staging**：调用测试环境 Rainbond 控制台的 MCP 接口：
   1. 先把带 `env` 的镜像写进对应组件的环境变量，再把测试应用里每个组件换成新镜像并重新部署。只改了环境变量的组件也会重新部署。
   2. 等待这些组件都部署成功，并且平台插件状态变为 `RUNNING`。
   3. 给应用创建一个以版本号命名的快照。

**一次 `action=release` 会自动继续以下步骤。** 只有测试环境组件部署成功、平台插件为 `RUNNING` 且快照创建成功时，才会进入市场发布。手动打 tag 默认发布 amd64；普通 main 提交仍只运行 PR 检查。

5. **publish**：在测试环境里找到以这个版本号命名的快照，把它作为已有市场应用（`store_app_id`）的新版本发布到应用市场。快照不存在时会拒绝发布，也就是说，没有在测试环境部署验证过的版本不能发布。
6. 创建 GitHub Release，说明里附上实际验证发布的架构、镜像地址和这个插件目录的提交记录。同一 tag 补发另一架构时，在已有 Release 说明中追加该架构的验证结果。

在 Run workflow 里把 `action` 选为 `staging`（同样可以只填 `plugin`，表示最新的 tag），会核验并复用已有 tag 的镜像（缺失时才构建），然后重新部署到所选测试环境，适合在测试环境出问题后重试。重试时，如果所选架构的测试应用中同名快照已经存在，会直接沿用；不会到另一架构环境查找快照。

需要先准备安装工具镜像时，从 main 运行 `action=build`：填写插件和 `bump`，或指定完整 tag。新 tag 沿用 `release` 的目标和市场版本检查后在 main 上创建；已有 tag 保持不变，仍读取 tag 内清单，并按双架构、来源提交及固定 runtime 上下文摘要校验已有镜像。此模式运行所有后端检查、镜像构建与双架构冒烟后停止，不部署应用、不创建快照、不发布市场或 GitHub Release。GPU 首次接入安装 Job 时，先完成 `build`，再把验证过的初始化镜像 digest 配入应用关联 Job，最后对同一 tag 执行 `staging`、`publish`；默认 `release` 仍是一键完整发布。

`action=staging` 只部署和创建快照。需要单独发布已有快照时，使用 `action=publish`，填写 `plugin` 或完整 tag，并选择该快照所属的 `architecture`；这个入口会跳过构建和部署，但仍校验目标架构。

只读核查使用同一工作流的 `action=audit`，从 main 运行并选择架构。`plugin` 留空或填 `all` 时核查该架构的已配置目标，也可填单个插件 ID。它复用现有测试环境连接，仅读取平台、市场版本、组件镜像和健康状态，不创建 tag、构建、部署或发布；白名单 JSON 报告保存为 `plugin-audit-<架构>-<运行ID>` artifact。

当 Base 目标启用 `require_cleanup_export_validation=true` 时，audit 额外使用同一 publisher 身份执行一次 local versions 可用性读取（目标 `enterprise_id` / SKU，`source=local`，`page=1`、`page_size=100`）。成功只报告 `read_available`、`parent_exists` 和本页 `row_count`，不输出模板或版本原数据，也不作为某次分享的 prepared-export 正证。失败只报告安全数字状态、`domain_error_code` / JSON-RPC 数字码和固定分类；`status_source` 区分 HTTP 传输状态、工具返回状态和未知来源。参考 Console `2d4dc0b` 的 schema 与运行时均允许 page_size=100（上限 200）；该参考不代表现场接口版本已核实。
缺父 AppModel 的 `RbdAppNotFound` 在该参考源码中返回 400 / error_code 400，只有精确匹配其已知消息才分类为 `parent_model_missing`；400 本身不证明缺父。参数、分页、JSON-RPC payload/session 和权限错误按已知固定值分类，其他、畸形或截断内容为 `unknown`。原消息、响应、模板、env、args、凭据均不进入报告或日志。此次审计不创建分享/模型、不发布、不重试写操作，现有仅允许 main 运行的保护保持不变。


KubeBlocks 等应用的快照包含 CRD 清单，请求可能达到数 MiB。CI 使用紧凑 UTF-8 JSON，记录快照请求字节数，并将该请求的默认超时设为 25 分钟；普通请求仍使用 150 秒超时。

平台的市场发布说明最多支持 255 字符。多组件快照的镜像列表超过限制时，市场说明改用应用名和版本号；完整镜像引用保存在快照和 GitHub Release 中。

平台功能扩展依赖模板内的 `platform_plugin` 配置，只有 `is_plugin: true` 并不足够。发布前会从已安装插件读取原有插件 ID、类型和注入位置，绑定当前前端组件的实际名称；KubeBlocks 保留 `rainbond-databases` 身份且不注入页面。无法确定这些配置时会在创建发布草稿前停止。发布后还会确认功能扩展目录返回相同插件 ID 和新版本，验证失败则整个发布任务失败。

修复已发布最新版缺失的平台插件元数据时，可对匹配的测试快照执行 `publish --plugin <插件> --version <当前市场版本> --repair-platform-metadata`。这个入口沿用原版本号和正常镜像同步流程，不执行构建或部署；只允许修复市场最新版及其同版本快照，普通发版仍必须使用更高版本号。

> 为什么不用 GitHub 的环境审批：goodrain 组织是免费版，私有仓库不能使用规则集、分支保护和受保护的环境。所以「谁能发布」靠的是「谁能手动运行工作流」，也就是有仓库写权限的人。Codex-Dev 的 skill 明确禁止它打 tag 和运行这个工作流；发版助理只在 Multica 任务里得到发版负责人的确认后才运行它。

## 需要在 GitHub 上手动设置的内容

以下设置都由仓库管理员完成，CI 不会修改仓库设置。

### 1. 必需检查

goodrain 组织是免费版，私有仓库不能设置必需检查，GitHub 不会阻止合并 CI 没通过的 PR。在升级到 GitHub Team 之前，按以下约定执行：

- 合并前看 PR 页面上的 **`plugin-pr-check`** 是否为绿色。
- Codex-Dev 的 skill 规定，`plugin-pr-check` 没通过时 PR 保持 Draft，不会改为 Ready。

如果以后升级到 Team，到 Settings → Rules 给 `main` 添加规则，把 `plugin-pr-check` 设为必需检查即可，工作流不需要修改。

### 2. 密钥和变量

全部放在仓库级别（Settings → Secrets and variables → Actions）。免费版的私有仓库不能使用环境密钥。

| 名称 | 类型 | 内容 |
|---|---|---|
| `ALIYUN_REGISTRY_USERNAME` / `ALIYUN_REGISTRY_PASSWORD` | Secret | 已有，前端镜像构建也在用 |
| `STAGING_RAINBOND_TOKEN` | Secret | 由测试环境正式 MCP 授权流程签发的 MCP JWT，账号需要有测试团队和企业管理权限；个人中心的 API 访问令牌不能用于此接口 |
| `STAGING_RAINBOND_URL` | Variable | 测试环境控制台地址，例如 `http://14.103.232.255:7071` |
| `PLUGIN_STAGING_TARGETS` | Variable | amd64 应用、组件和市场映射，见下文 |
| `ARM_STAGING_RAINBOND_TOKEN` | Secret | 由 ARM 测试环境正式 MCP 授权流程签发的 MCP JWT，权限同上 |
| `ARM_STAGING_RAINBOND_URL` | Variable | ARM 测试环境控制台地址：`http://8.137.212.43:7070` |
| `PLUGIN_ARM_STAGING_TARGETS` | Variable | ARM 独立应用、组件和市场映射，每项及其 `market` 均必须声明 `"arch": "arm64"` |

两份目标变量的 JSON 结构相同，按插件 id 指定对应测试环境里的应用、组件和市场信息。以下为 amd64 示例（旧条目未填写 `arch` 时也按 amd64 处理）：

```json
{
  "rainbond-observability": {
    "arch": "amd64",
    "team_name": "<测试环境团队英文名>",
    "region_name": "<集群名>",
    "app_id": 0,
    "components": {
      "backend": "<插件后端组件 service_id>",
      "frontend": "<插件前端组件 service_id>"
    },
    "market": {
      "arch": "amd64",
      "market_id": 0,
      "store_app_id": "f200468c0829430b951f3e6065a376a4",
      "app_name": "监控中心",
      "publish_type": "public"
    }
  }
}
```

- `arch` 必须与运行时选择的 `architecture` 一致。ARM 映射及其 `market` 必须显式填写 `"arch": "arm64"`，使用 ARM 环境中实际查询到的 `app_id`、组件 ID 和 ARM 市场应用的 `store_app_id`。ARM 配置缺失时直接失败，不会回退使用 amd64 环境或令牌。ARM 部署前还会读取真实组件架构，创建或复用快照时验证冻结模板与每个组件的架构，并从市场返回的元数据核对目标应用确实是 ARM 条目；配置里的架构声明不能替代这些检查。
- `components` 的键是组件名：标准插件是 `backend` 和 `frontend`，只有前端的插件只写 `frontend`，只有后端的插件只写 `backend`，多组件插件写清单 `backends` 里的 `component`（不写带 `env` 的那几个），再加上实际存在的 `frontend`。例如流水线：`{"api": "<service_id>", "operator": "<service_id>", "frontend": "<service_id>"}`。
- 可选 `plugin_views` 显式覆盖发布时的注入位置；不填则沿用已安装插件。它必须是无重复的数组，成员仅限 `Platform`、`Team`、`Application`、`Component`。非空数组要求配置 `components.frontend`；无页面的后端插件使用 `[]` 并省略 `frontend`，发布时会清除旧页面入口。前后端合并在一个组件时，可显式让 `frontend` 与 `backend` 指向同一 `service_id`。
- 可选 `snapshot_resource_allowlist` 精确选择快照附带的关联资源，例如 `[{"kind":"Job","name":"rainbond-gpu-webhook-bootstrap-1-0-1"}]`；需要私有 Service 时再增加其实际类型和名称。配置必须为非空、无重复的 `{kind,name}` 数组，名称使用 DNS 子域格式；每项必须在正常分享草稿的完整资源列表中恰好匹配一次且 `content` 为非空字符串，未选资源不进入快照，源应用资源保持原样。复用快照须确认冻结资源无额外项，且内容与当前选中资源一致；创建后也会读回校验，单独发布时再次核对冻结资源集合。不配置则保留全部关联资源的原流程；日志只输出类型和名称。
- 可选 `snapshot_resource_normalize_metadata` 必须是布尔值，默认 `false`；设为 `true` 时必须同时配置非空 `snapshot_resource_allowlist`。该开关只在日志插件目标配置中设为 `true`：从正常分享草稿中选出允许的 ConfigMap，在创建快照前去掉根 `metadata` 的现场字段（`namespace`、`uid`、`resourceVersion`、`generation`、时间戳、`managedFields`、`selfLink`）及 `kubectl.kubernetes.io/last-applied-configuration` 注解，保留名称、功能标签/注解、`finalizers` 和配置内容；源应用资源不变。根 `metadata.ownerReferences` 非空时，源资源和冻结资源都直接拒绝，需先通过正常平台流程明确解决所有权再准备快照，CI 不会默默删除所有权；空列表或缺失保持原语义。创建后、复用旧快照及发布前都会严格检查冻结内容；脏快照直接拒绝，必须重新准备干净快照，不能靠发布时自动清理通过。关闭开关时保持原流程。staging、publish 及 PR infra 测试使用 `scripts/plugin-ci/requirements.txt` 中固定版本及 wheel SHA256 的 PyYAML，先安装依赖再处理 YAML；resolve/audit 不需要该依赖。
- 可选 `require_cleanup_export_validation` 必须是布尔值，默认 `false`。仅允许统一单组件的 `rainbond-enterprise-base` 开启；目标的 `arch` 和 `market.arch` 均须显式为本次发布的 `amd64` 或 `arm64`，prepared export 记录、源快照、导出模板及其组件必须与该架构严格一致，缺失或混合架构均拒绝。目标还必须提供真实 `enterprise_id`（32 位小写十六进制）、`plugin_views: []` 和 `components.frontend`，如另配 backend 必须指向同一组件。例如在已声明相同 `arch` / `market.arch` 的 Base 目标增加 `"require_cleanup_export_validation": true, "enterprise_id": "<实际企业 ID>"`。未开启该验证的目标继续沿用原有 amd64 默认兼容；ARM Base 不应关闭该验证绕过导出门禁。此架构支持不代表目标平台的 ARM helper 已通过验证，helper 的 native 镜像及 ABI 仍须按实际平台另行确认，不能复用 AMD native 摘要。
  发布时先读取绑定本应用、本快照 ID 和版本的冻结运行模板作保真基线；正常 submit 成功后、镜像同步与 complete 前，使用同一 publisher 的 `rainbond_query_app_model_versions(source=local, app_model_id=目标 SKU, page=1, page_size=100)` 读取本次实际准备的导出模板。必须唯一匹配本次 `record_id`，并严格核对版本、SKU、源 app、`share_team`（团队英文名）、企业、scope、架构及未完成状态。`is_plugin=false` 在 complete 前正常，不作为失败依据。缺父模型、无当前记录、分页不完整、权限拒绝或畸形数据均为 `UNVERIFIED`，正常放弃分享草稿并阻止 complete；错误只增加固定分类码 `baseline_identity`、`readback_read`、`readback_identity`、`readback_format`、`protocol`、`runtime` 或 `resources`（例如 `UNVERIFIED [protocol]`），并保留 HTTP 401/403/404 等安全分类；原响应、模板、env、args 和凭据均不输出。CI 不重放 submit、不切身份、不创建或修补父模型，也不回退使用旧云版本或私有快照作导出证据。
  实际导出须保持一个完整的 Base 组件、本次显式目标架构、正确 JSInject 身份与空注入位置，包含 `bundled_disk_cleanup=true`、整数 `cleanup_installation_protocol=1` 以及根协议注解字符串 `"1"`。CI 仅在内存中依据现有 Console converter 核对 installer 所有的挂载、PVC/Secret、关联资源、现场节点绑定和两个环境变量列表中的 `CLEANUP_*`、`REGION_NAME`、`ENTERPRISE_DISK_CLEANUP` 已移除；业务环境变量、挂载、资源和完整运行参数必须保留。`service_image` 与稳定组件 UUID 允许标准发布流程的已知转换，冻结的 `image`、`share_image`、`deploy_version` 及组件身份仍须一致。镜像 tag 对应的 digest 由构建及运行验收另行证明，本门禁不会把保持 tag 字符串等同于验证镜像 digest，也不会修改源快照或实际导出模板来通过检查。
- 可选 `staging_recreate_components` 显式允许测试应用短暂中断，例如 `["backend", "frontend"]`，用于容量不足以同时保留新旧 Pod 的环境。默认不配置，保留滚动部署。启用前须人工确认本次目标应用和角色的停机范围；它必须为非空、无重复的 `components` 角色数组，所选物理 ID 不能有其他角色别名，每个角色必须在本次发布计划中恰好拥有一个直接镜像部署。`deploy:false`、仅接收环境变量的角色及 `staging_build_only_components` 均不支持。CI 先验证目标应用成员、独立组件身份、架构、已知且一致的运行状态与布尔 `build_upgrade=true`，再通过正常 `rainbond_operate_app(action="stop")` 一次性停止所选组件，核对全部事件回执；不会停止其他组件。后续只读轮询仍使用原部署总超时，必须从 health 和独立详情同时确认 `closed`，且 Pod 查询成功返回整数 `total=0` 和空 `items`，才允许任何镜像、环境变量或构建写操作。未知/缺失证明、超时或停机回执异常立即阻止后续流程；停机写操作不重放，失败后须先检查现场。证明通过后沿用构建、部署、组件及插件就绪、快照和市场发布门禁，CI 不自动开启此模式或修改目标变量。
- 可选 `staging_http_ports` 声明需保持 HTTP 的已有内部端口，例如 `{"n9e":17000}`，默认不配置、保持原流程。角色须来自 `components`、物理 ID 无别名，且在本次计划中恰好拥有一次直接镜像部署；端口须为 1–65535 的整数，仅接收环境变量的角色和 build-only 角色不支持。任何部署、依赖启动、镜像或环境变量写入前，CI 先通过正常端口 `summary` 完成所有选中组件的身份与端口预读：目标容器端口只能匹配一行，内部服务必须为布尔 `true` 且 Kubernetes Service 名称非空。已有 HTTP 不写入；仅外部服务严格为 `false` 的 TCP/stream 端口允许正常 `update_protocol(port=容器端口号, protocol="http")` 一次，随后重新读取并核对完整端口列表，除该协议外的 ID、映射、别名、服务名称及其他端口全部保持一致。CI 不新增、删除、改名或开关内部/外部端口；写入结果未知即停止，不能重放。创建、复用快照和单独发布时，还按源组件物理 ID 核对冻结模板的对应端口为 HTTP、内部服务及名称与源端口一致；旧 TCP 快照直接拒绝，不修改冻结模板来通过门禁。AMD 与 ARM 目标分别显式配置此字段，CI 不修改目标变量或连接信息。
- 告警中心可显式配置 `alarm_host_sso: {"protocol": 1, "component": "n9e"}`，其中协议必须是整数 `1`，角色必须是本次直接换镜像、无物理 ID 别名的 `components` 角色；该目标还须提供真实 `enterprise_id`。仅 `rainbond-enterprise-alarm` 可启用，不配置时不增加任何调用。CI 先只读核对当前管理员、企业、团队、集群、应用、注册实例及真实 backend service ID，并验证角色架构；通过既有端口与停机门禁后、换镜像前，才通过正常 MCP `rainbond_prepare_alarm_host_sso` 准备一次。Console 计算并持久化六项非敏感绑定，最后启用；CI 不传校验 URL、凭据或 backend 覆盖值，也禁止发布计划用环境变量覆盖 `RAINBOND_SSO_*`。明确拒绝直接停止；5xx/已分类传输未知只允许一次 `rainbond_get_alarm_host_sso_status` 读回完整匹配，不重放写操作。
- SSO 的原始私有恢复快照保留运行绑定；它不等于客户交付模板。发布前重新只读核验 source 绑定，提交分享后必须取得本次 pending record 的真实 prepared receipt，校验完整软件指纹、字符串协议注解 `rainbond.io/alarm-host-sso-protocol=1` 和零 `RAINBOND_SSO_*` 源绑定，之后才同步镜像、complete。提交结果未知仅读当前 owner 的记录，不退回旧 SKU 查询或重复提交。客户从正常本地库/云模板新安装时重新自动生成目标绑定；source 手工环境变量、恢复快照或 source prepare 本身不作为客户自动安装成功证据。此流程直接调用 Console MCP `tools/call`，无需升级本地 Rainskills 包；Console 须已部署对应工具与两项非敏感 Pod 身份 DownwardAPI 配套。
- 可选 `staging_build_only_components` 是默认空的角色数组，例如 `["collector"]`；角色必须来自 `components`，角色及其物理 `service_id` 必须唯一，且不能与本次普通发布计划的组件或环境变量接收组件重叠。首版只支持已有镜像来源组件。该模式构建源应用中的新采集器，不改变旧采集器的启停状态；它不会自动修改「组件构建后自动升级」开关。先通过正常组件设置关闭新采集器的该开关，CI 必须从组件详情严格读到布尔 `build_upgrade=false`，并确认它在目标应用中唯一存在、health 与独立组件详情的状态一致且为 `closed`/`undeploy`、Pod 查询成功并返回整数 `total=0` 与空 `items`。仅在这些证据全部成立后，允许 `critical_blocker=null` 或字面字符串 `"unknown"`：Console 对无 Pod 告警的非 running 组件也返回该空分类信号。它不允许运行状态未知；真实故障分类、分类字段缺失/非字符串异常值、状态不一致和 Pod 查询失败仍拒绝。普通发布计划的组件必须读到 `build_upgrade=true`；任何字段缺失或状态不明都会在部署写操作前失败。
- build-only 源组件使用正常 `rainbond_build_component(is_deploy=true)` 提交真实构建；Console 根据已保存的 `build_upgrade=false` 只构建而不自动启动。CI 校验返回的应用、组件、事件及真实构建完成回执，并要求完成后及快照校验后均为 `CLOSED`、零 Pod。按物理 ID 将它排除在关闭依赖自动启动列表之外，发现异常运行也只报错，不自动启停。插件聚合 `RUNNING` 仍需检查，但不代表这个源采集器 Ready；消费者仍必须在 147 通过真实市场安装并验收全部 4 个组件 Ready。
- 启用该模式时，构建后的正常分享信息是源规格基线：必须完整包含目标应用的全部组件，并具有真实非空版本及镜像；build-only 组件的工作负载类型、全部 Kubernetes 属性、命令、环境变量、挂载、端口及探针必须完整。创建、复用快照和单独发布都会严格比较全部组件规格，仅允许平台追加已成功构建的镜像交付字段；镜像交付 URL 必须非空且相互一致，不接受 `build_upgrade` 或源运行 `status` 写入消费者模板。字段、类型或版本漂移、漏组件和脏旧快照都会拒绝；CI 不会伪造版本或修补冻结模板。未配置或配置 `[]` 时保持原流程。

日志目标的最小增量示例（组件映射必须使用真实 `service_id`，不能填 `gr...` 别名；保留原有团队、应用、市场及 ConfigMap 白名单配置）：

```json
{
  "components": {
    "frontend": "<existing-frontend-service-id>",
    "collector": "<new-managed-collector-service-id>"
  },
  "staging_build_only_components": ["collector"]
}
```

- `app_id` 和 `service_id` 在控制台的应用和组件页面 URL 里能看到，也可以用 rainbond MCP 的 `rainbond_get_team_apps` 和 `rainbond_query_components` 查到。
- `market_id` 是**测试环境**里绑定的市场 ID，用 `rainbond_query_cloud_markets` 查询。这个市场需要有 Write 权限。
- `store_app_id` 是市场里所选架构对应插件应用的 app_key（来自市场只读查询）。例如流水线的 ARM64 条目与 amd64 条目分别配置，新版本只挂在本次所选条目下。

### 3. 测试环境的一次性准备

需要先做人工业务验收时，运行 `release` 并关闭 `auto_publish`：工作流仍创建版本、构建镜像、部署并创建快照，随后停止。验收通过后，对同一 tag 运行 `publish` 发布这份快照。默认 `auto_publish=true`，保留一键完整发布。

1. 在测试环境里，从市场安装一次这个插件（例如「监控中心」），让平台插件列表里出现它的插件 id，并启动应用。
2. 确认 `components` 里列出的组件都是**镜像来源**。如果后端是源码构建或市场来源，需要先在控制台改成镜像来源，否则 `rainbond_change_component_image` 会失败。
3. 在测试环境绑定开源应用市场，并确保有写权限。
4. 测试环境目前是 HTTP 访问，令牌会以明文经过公网。建议给测试环境配置 HTTPS，或者给这个令牌设置较短的有效期并定期更换。

## 首次上线前要人工确认的事项

- 发布走的是控制台原有的「发布到应用市场」流程（MCP 的 `rainbond_create_app_share_record` → `rainbond_submit_app_share_info` → 同步事件 → `rainbond_complete_app_share`），和界面上点「发布」一样，并且固定勾选「作为平台插件」（`is_plugin: true`），新版本会挂在 `store_app_id` 这个已有市场应用下。同步事件会把镜像推到应用市场的镜像仓库，所以发布要几分钟到二十几分钟。目标里可以写 `market.market_name`，不写时按 `market_id` 在测试环境查市场名称。
- 当前生产环境里的「插件前端」组件用的是 `rainbond-enterprise-logs:v1.0-enterprise` 镜像，原因是 rainbond-console 生成 RBDPlugin 时会挑选依赖组件的 svc。发版后，模板里的前端组件会换成 `rbd-plugins/rainbond-observability:<版本>`。

告警 N9e 的 `directory` 保留 Go 模块路径，单独的可选 `context` 包含同一插件内的 Go 源码和 `web`；未配置时 Docker 仍使用 `directory`。生产构建在 BUILDPLATFORM 上用锁定依赖编译当前 `web`（实际输出 `web/pub`），再用 statik v0.1.7 生成归档；构建上下文排除旧归档和本地 Web 产物。Go 原生验证器必须证明文件集合、SHA256 及实际静态 HTTP 响应内容均与本次产物一致，随后才交叉编译 amd64/arm64 的 N9e。源码中的 URL 语义测试也在 Web 构建前运行；无需手工提交 `n9e/front/statik/statik.go`，生成归档不得加入 Git。运行镜像入口、端口和配置路径保持原契约。

N9e 的 IAM 邮件和电话发送集成测试会调用外部通知服务，默认通过 `t.Skip` 跳过。只有人工明确授权通知测试并显式设置 `N9E_RUN_NOTIFICATION_INTEGRATION_TESTS=1` 时才运行；PR 和发布 CI 不得设置该变量，正常 `go test ./...` 仍执行其余全部测试。
