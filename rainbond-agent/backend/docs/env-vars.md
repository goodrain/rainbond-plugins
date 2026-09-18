# Server Environment Variables

API 服务（`src/server`）读取的环境变量参考。未列出的变量请到对应仓库 grep `process.env`。

## 飞书 IM

飞书应用开关、App ID 和 App Secret 由企业插件“配置 / 飞书 IM 对接”页面管理，并加密保存到 Agent 数据库。全新安装不需要配置 `FEISHU_ENABLED`、`FEISHU_APP_ID` 或 `FEISHU_APP_SECRET`。

升级旧版本时，下面三个变量仅作为兼容来源：目标企业第一次读取飞书配置且数据库中尚无记录时，Agent 会将旧值加密导入数据库；导入后数据库是事实来源，后续应从部署配置中删除这些变量。API、日志、遥测和飞书业务表均不得包含 App Secret 明文。

| 变量 | 默认 | 允许范围 | 说明 |
|---|---|---|---|
| `FEISHU_ENABLED` | `false` | boolean | 已废弃的兼容导入来源；新安装使用页面开关。 |
| `FEISHU_APP_ID` | - | 非空 | 已废弃的兼容导入来源；新安装在页面填写。 |
| `FEISHU_APP_SECRET` | - | 非空 | 已废弃的兼容导入来源；仅升级导入期间保留。 |
| `FEISHU_CONFIG_REFRESH_INTERVAL_MS` | `10000` | `>=5000` | 多副本从数据库同步飞书配置 revision 的轮询间隔。 |
| `FEISHU_BINDING_CODE_TTL_SECONDS` | `600` | `60-1800` | 一次性管理员绑定码有效期。明文只返回一次，仅 SHA-256 摘要入库。 |
| `FEISHU_IDENTITY_SNAPSHOT_TTL_SECONDS` | `86400` | `60-2592000` | 旧部署兼容项。新配置由飞书页面的“授权有效期（天）”管理，范围 1-30 天。 |
| `FEISHU_CARD_UPDATE_INTERVAL_MS` | `500` | `100-5000` | 流式卡片更新的最小间隔。 |
| `FEISHU_INBOX_WORKER_CONCURRENCY` | `2` | `1-32` | Inbox worker 并发数。 |
| `FEISHU_OUTBOX_WORKER_CONCURRENCY` | `2` | `1-32` | Outbox worker 并发数。 |
| `FEISHU_MAX_ATTEMPTS` | `8` | `1-20` | Inbox/Outbox 最大尝试次数。 |
| `FEISHU_BINDING_CODE_RATE_LIMIT_PER_MINUTE` | `3` | `1-10` | 每个 canonical 管理员每分钟创建绑定码上限。 |
| `FEISHU_BIND_ATTEMPT_LIMIT_PER_10_MINUTES` | `5` | `1-20` | 每个飞书用户十分钟内绑定尝试上限。 |
| `FEISHU_MESSAGE_RATE_LIMIT_PER_MINUTE` | `10` | `1-120` | 每个有效绑定每分钟消息上限。 |

## 网络

| 变量 | 默认 | 说明 |
|---|---|---|
| `COPILOT_API_HOST` | `0.0.0.0` | HTTP 监听地址。 |
| `COPILOT_API_PORT` | `8787` | HTTP 监听端口。 |
| `COPILOT_CONSOLE_BASE_URL` | `http://127.0.0.1:7070` | 上游 Rainbond Console 基地址。 |
| `COPILOT_LLM_CONFIG_CACHE_TTL_MS` | `60000` | 从 Console 拉取 AI 助手配置后的本地缓存时间，单位毫秒。 |
| `http_proxy` / `HTTP_PROXY` | — | 后端 `fetch` 的 HTTP 出站代理；未配置 HTTPS 代理时也用于 HTTPS 请求。代理地址必须以 `http://` 或 `https://` 开头。 |
| `https_proxy` / `HTTPS_PROXY` | — | 后端 `fetch` 的 HTTPS 出站代理，可与 HTTP 代理不同。HTTPS 目标也可以使用 `http://` 代理地址，通过 CONNECT 隧道访问。 |
| `no_proxy` / `NO_PROXY` | — | 绕过代理的主机列表，以逗号或空格分隔；支持主机、`主机:端口`、`.example.com` / `*.example.com` 后缀，以及 `*` 全部直连。不支持 CIDR 网段。 |

代理在 API 服务启动、加载 `.env` / `.env.local` 后初始化，覆盖模型 API（包括流式响应）、技能 CDN 下载和遥测等使用 `fetch` 的调用。`COPILOT_CONSOLE_BASE_URL` 的主机和端口自动加入直连列表，确保登录校验、Rainbond MCP、Console 配置/凭据请求不会被送往出站代理；同一主机的其他端口仍遵循代理配置。非空小写变量优先于大写变量；全部留空时保持原有直连行为。修改配置后需要重启 API 服务。

例如，在服务运行环境或 `.env` 中设置以下变量，将其他需要直连的内网服务主机名或 IP 加入 `no_proxy`：

```sh
http_proxy=http://proxy.example.com:7890
https_proxy=http://proxy.example.com:7890
no_proxy=localhost,127.0.0.1,[::1],.svc,.cluster.local
```

旧版本升级时若提示“登录状态可能已失效”，请确认 Console 请求未被代理：例如 `http://rbd-app-ui.rbd-system:7070` 中的短服务名不匹配 `.svc` / `.svc.cluster.local`，旧版本需在现有 `no_proxy` / `NO_PROXY` 中追加 `rbd-app-ui.rbd-system` 后重启。`10.0.0.0/8` 等 CIDR 条目不会匹配 IP 或服务名，需要列出具体主机或受支持的域名后缀。

容器部署时应将这些变量注入**运行中的容器**；Dockerfile 的 `--build-arg HTTP_PROXY=...` 只影响镜像构建。代理地址必须能从容器内部访问，容器中的 `127.0.0.1` 指向容器自身。

此配置不改变浏览器、Vite 开发服务器转发、Kubernetes 原生 HTTP/WebSocket 客户端或飞书 WebSocket 的代理行为；飞书 HTTP SDK 和 Git 子进程仍遵循各自对环境变量的支持。代理规则使用 [Undici EnvHttpProxyAgent](https://github.com/nodejs/undici/blob/v6.x/docs/docs/api/EnvHttpProxyAgent.md)。

## Rainbond MCP 服务态凭据

定时任务通过 cron 自动执行时没有浏览器 Cookie。为了让定时任务和普通对话使用同一套 Rainbond MCP / skills / workflow 链路，agent 会读取服务态 MCP 凭据。该凭据只用于 `sourceSystem=scheduled_task|scheduled_task_test` 且请求 actor 没有用户态 `Authorization + Cookie` 的场景，不会绕过 agent 的审批与审计。

生产环境不需要用户手动填写这两个变量：定时任务运行时，`rainbond-agent` 会通过集群内直连调用 `rainbond-console` 的内部接口，由 Console 生成服务态 MCP 凭据并仅在内存中用于本次 MCP 初始化。下列环境变量仅作为旧版本部署或本地开发的兼容兜底。

| 变量 | 默认 | 说明 |
|---|---|---|
| `COPILOT_SERVICE_AUTHORIZATION` | — | 兼容兜底：Agent 服务身份的 `Authorization` 请求头。飞书委托优先通过 Console 集群内端点动态获取短期 purpose-bound JWT。 |
| `COPILOT_SERVICE_COOKIE` | — | 兼容兜底：Agent 服务身份的 `Cookie` 请求头。飞书委托优先通过 Console 集群内端点动态获取短期 purpose-bound JWT。 |
| `RAINBOND_AGENT_SERVICE_AUTHORIZATION` | — | `COPILOT_SERVICE_AUTHORIZATION` 的兼容别名。 |
| `RAINBOND_AGENT_SERVICE_COOKIE` | — | `COPILOT_SERVICE_COOKIE` 的兼容别名。 |

Console 内部接口不可用且未配置兼容兜底变量时，定时任务里的 Rainbond MCP 工具会返回明确不可用错误；Kubernetes 直连工具仍然可以基于 agent 本地 kube credential 执行。开发环境如需绕过 Console 内部接口验证定时任务调用 Rainbond MCP，可以临时手动设置上述变量。

飞书委托先通过集群内 `/console/internal/agent-mcp-credentials/service` 动态获取 30 分钟的 purpose-bound Agent 服务 JWT，再调用用户委托接口获取 30 分钟的绑定用户 JWT。Agent 最多缓存 5 分钟；飞书 MCP 请求遇到 401 时会强制刷新两层凭据、重建 MCP 会话并仅重试一次。`COPILOT_SERVICE_AUTHORIZATION` 和 `COPILOT_SERVICE_COOKIE` 只保留为滚动升级兼容兜底。该流程不参与 Console LLM Runtime 配置读取，也不替代 rainbond-ui 用户 JWT/Cookie 或定时任务原有服务态凭据解析。动态端点和兼容凭据均不可用时，仅飞书 MCP 操作失败关闭，不回退到超管身份，也不影响 Web 对话和定时任务。

## 存储

| 变量 | 默认 | 说明 |
|---|---|---|
| `COPILOT_STORE_MODE` | `memory` | 存储后端：`memory` / `file` / `file+mysql` / `mysql`。`memory` 进程内、重启即丢；`file` 写本地 JSON；`file+mysql` 双写；`mysql` 仅 MySQL。 |
| `COPILOT_DATA_DIR` | `.copilot-data` | `file`/`file+mysql` 模式下的 JSON 存储目录。 |
| `COPILOT_MYSQL_HOST` | — | MySQL 主机。`mysql` / `file+mysql` 模式必填。 |
| `COPILOT_MYSQL_PORT` | `3306` | MySQL 端口。 |
| `COPILOT_MYSQL_USER` | — | MySQL 用户名。必填。 |
| `COPILOT_MYSQL_PASSWORD` | — | MySQL 密码。必填，**不要写进 manifest/CLAUDE.md**，用 Rainbond 连接信息或私密环境变量。 |
| `COPILOT_MYSQL_DATABASE` | `copilot` | MySQL 数据库名。 |
| `COPILOT_MYSQL_POOL_SIZE` | `20` | 连接池大小。 |
| `COPILOT_MYSQL_QUERY_TIMEOUT_MS` | `10000` | 单条查询超时（ms）。 |
| `COPILOT_CREDENTIAL_ENCRYPTION_KEY` | — | App Secret 与 Kubernetes 凭据共用的 AES-256-GCM 主密钥，生产环境必填。 |
| `COPILOT_KUBE_CREDENTIAL_KEY` | — | 旧 Kubernetes 凭据密钥兼容名；未配置通用主密钥时使用。 |
| `COPILOT_DISABLE_APPROVAL_RESUME_WORKER` | `0` | 仅测试/维护使用；设为 `1` 时停用已批准 Run 的数据库 lease 恢复 Worker。生产环境不得启用。 |

修改 App Secret 且 App ID 不变时，现有绑定继续有效；修改 App ID 或删除配置会使该企业旧绑定失效，需要使用新应用重新绑定。`readonly` profile 和历史记录继续保留用于滚动升级兼容，但 Web Agent、MCP 与飞书默认共用 `ops` Kubernetes 凭据。

“授权有效期（天）”默认 1 天，可配置 1-30 天。有效期在账号成功绑定时写入 `snapshot_expires_at`，后续修改只影响新绑定；已有绑定需要解绑并重新绑定才会采用新的时长。

## 恢复 Cron（`src/server/runtime/recovery-cron.ts`）

恢复 cron 每 5 分钟跑一次，目前包含四个子任务：

1. **`recoverStaleAborts`** — 重放 abort 截断协议，修复崩溃后留在 `running`/`waiting_approval` 的 run。
2. **`recoverStaleClears`** — 兜底已 soft-delete 但未 hard-delete 完成的会话。
3. **`recoverStatusBackfill`** — 用事件日志回填遗失的 run 终态。
4. **`recoverIdleSessions`** — **空闲会话清理**：扫描 `updatedAt` 超过阈值且未被清空的活跃会话，先 soft-delete，再走和控制器清空相同的 hard-delete 链路（events → approvals → runs → session）。这是为了堵住"用户从不点清空 → `copilot_run` / `copilot_event` 无限增长"的尾部。

| 变量 | 默认 | 取值 | 说明 |
|---|---|---|---|
| `COPILOT_DISABLE_RECOVERY_CRON` | 未设置 | `"1"` 关闭，其余值开启 | **整个**恢复 cron 的总开关。**不要随便关**——它同时管 abort 截断和清空兜底，关掉会让崩溃后的会话留下脏数据。仅在测试 / 一次性脚本中使用。 |
| `COPILOT_IDLE_SESSION_MS` | `2592000000`（30 天） | 整数毫秒；`0` 关闭；负数 / 非数字回退默认 | **空闲会话清理阈值**。仅控制 `recoverIdleSessions` 子任务，其他三个子任务不受影响。设置 `0` 表示"目前不要自动清空闲会话"，cron 继续跑其它子任务。建议生产环境先观察一段时间再放开（例如先 `5184000000` = 60 天试水）。 |

### 当前 Rainbond 生产环境（团队 `dhn9y6sk` / 应用 `rainbond-copilot` / 组件 `api`）

为避免引入新行为带来的回归，**已显式设置 `COPILOT_IDLE_SESSION_MS=0` 关闭**空闲清理。后续如果要开启：

1. 把这个值改成想要的毫秒数，例如 30 天 = `2592000000`。
2. 点 "更新组件" 让 env 进 Pod。
3. 观察 `copilot_run` / `copilot_event` 行数曲线。

### 启用前的检查清单

- [ ] 业务上确认 N 天没动的会话可以丢弃（不存在长 idle、定期回看的合法场景）。
- [ ] 监控就位：每天看一下 `copilot_session` 行数和被清的数量。
- [ ] 兜底准备：万一清错了，提醒用户重新发起；目前没有"恢复已 hard-delete"的逻辑。

## 上下文压缩（`src/server/runtime/compaction.ts`）

上下文压缩采用代码内固定的 token 策略，不再读取字符阈值、保留轮数或保留 token 的环境变量：

- 有效上下文窗口：256000 token。
- 历史消息估算达到 120000 token 时，在本轮回答结束后触发压缩。
- 最近 32000 token 的完整用户轮次原样保留。
- 压缩必须至少节省 4000 token，且节省比例达到 5%。
- 只有旧摘要而没有已完成用户轮次可压缩时直接跳过。
- 存储兜底最多保留 160000 token 的历史尾部，为下一轮 system、工具定义和输出留出空间。

这些值集中定义在 `src/server/runtime/compaction.ts`，属于当前产品容量设计。`COPILOT_COMPACT_REQUEST_TIMEOUT_MS` 仍可配置摘要请求超时；它不改变上下文容量和压缩选区。

`COPILOT_COMPACT_TRIGGER_CHARS`、`COPILOT_COMPACT_RETAIN_TOKENS`、`COPILOT_COMPACT_KEEP_RECENT_TURNS` 和 `COPILOT_COMPACT_MIN_INTERVAL_TURNS` 不再参与运行时决策，部署配置中应删除这些遗留变量。

## Skills 加载（`src/server/skills/skill-source.ts`）

控制 server 启动时从哪里加载 rainbond-skills 的内容。**默认 `local` 模式不变**：从 vendor 副本 `skills-src/rainbond/` 加载（与改造前一致）。配 `RAINBOND_SKILLS_SOURCE=cdn` 即启用 CDN 动态加载，详见 [`docs/plans/2026-05-26-skill-cdn-channel-distribution-plan.md`](plans/2026-05-26-skill-cdn-channel-distribution-plan.md)。

| 变量 | 默认 | 说明 |
|---|---|---|
| `RAINBOND_SKILLS_DIR` | — | 显式指定本地 skill 目录，**最高优先级**（设置后忽略其他 SKILLS_* 变量，走 local 模式）。主要给测试 / 离线开发用。 |
| `RAINBOND_SKILLS_SOURCE` | `local` | `local` \| `cdn`。`local` 走 generated embedded vendor；`cdn` 只拉取 embedded/MCP channel manifest 和 tarball。 |
| `RAINBOND_SKILLS_CHANNEL` | `stable` | cdn 模式下生效。读取 `profiles/embedded/channels/{stable,canary}.json`，不会读取 CLI channel。 |
| `RAINBOND_SKILLS_VERSION` | — | 严格固定到具体 sha（覆盖 channel）。只接受该 sha 的 embedded CDN 产物或精确缓存；失败时不回退到其他 LATEST/vendor。 |
| `RAINBOND_SKILLS_CDN_BASE` | `https://get.rainbond.com/rainskills` | CDN 根路径。私有化部署可换成内网镜像。 |
| `RAINBOND_SKILLS_CACHE_DIR` | `/tmp/rainagent-skills` | 缓存根目录。embedded 缓存位于 `embedded/<sha>/`，指针为 `embedded/LATEST`；产物清单会在命中和 fallback 时重新校验。 |

**优先级（从高到低）：**

```
RAINBOND_SKILLS_DIR > RAINBOND_SKILLS_VERSION > RAINBOND_SKILLS_CHANNEL > 默认 stable
```

**Fallback 链（cdn 模式失败时自动降级）：**

```
CDN（fetch embedded channel + 下载 manifest.tarball_url + 校验）
  ↓ 失败
cache（cacheDir/embedded/LATEST 指向的上次成功 embedded sha）
  ↓ 失败
vendor（skills-src/rainbond/，永久保留作为最终兜底）
  ↓ 失败
启动失败
```

启动日志会输出实际加载来源，便于排查"线上跑的是哪版"：

```
[skills] loaded profile=embedded sha=abc1234 channel=stable source=cdn root=/tmp/rainagent-skills/embedded/abc1234 (took 1234ms)
```

## Admin API（`src/server/admin/skills-admin.ts`）

| 变量 | 默认 | 说明 |
|---|---|---|
| `RAINAGENT_ADMIN_TOKEN` | — | **未配置或为空 → admin 路由完全不注册**，请求返回 404，对外不可见。配置了才注册 `POST /admin/skills/reload` 和 `GET /admin/skills/version`，要求 `Authorization: Bearer <token>` 匹配。 |

**安全设计：**

- 发布出去的版本默认**不带 token**，admin API 默认禁用。
- 不能设默认 token——hardcode 默认值一旦泄漏，等于给所有用户开了远程操纵 LLM 行为的后门（reload 切到恶意 sha → skill 内容能影响主 LLM 决策）。
- 我们自己的内部部署应在 Rainbond 连接信息 / k8s secret 里配 token。
- 多实例当前不做集群广播，运维脚本逐实例调用即可。

**用法（运维参考）：**

```bash
# 查当前版本
curl -H "Authorization: Bearer $RAINAGENT_ADMIN_TOKEN" \
  https://<rainagent>/admin/skills/version

# 重新拉一次（picks up channel 变更）
curl -X POST -H "Authorization: Bearer $RAINAGENT_ADMIN_TOKEN" \
  https://<rainagent>/admin/skills/reload

# 临时切到指定 sha（要求 SOURCE=cdn）
curl -X POST -H "Authorization: Bearer $RAINAGENT_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"sha":"abc1234"}' \
  https://<rainagent>/admin/skills/reload
```

## LLM / 其它

| 变量 | 说明 |
|---|---|
| `OPENAI_API_KEY` | LLM Provider 的 Key。**机密**，仅通过 Rainbond 连接信息或 Secret 注入；切勿提交到 git。 |
| `OPENAI_BASE_URL` | Provider 兼容端点基地址。 |
| `OPENAI_MODEL` | 调用模型 ID（如 `mimo-v2.5`、`gpt-4o-mini`）。 |
| `LLM_THINKING_ENABLED` | **三态开关**：`true`/`1`/`yes` → 请求体带 `thinking:{type:"enabled"}` 强制开启思考；`false`/`0`/`no` → 请求体带 `thinking:{type:"disabled"}` 强制关闭；未设置 → 字段省略，按模型默认。⚠️ 小米 MiMo（`mimo-v2.5`、`mimo-v2.5-pro`、`mimo-v2-pro`、`mimo-v2-omni`）和 DeepSeek `deepseek-v4-pro` 等 hybrid thinking 模型**默认会输出 reasoning_content**，前端会渲染"思考过程"折叠面板。两家用的是同一套 `thinking:{type:...}` 语义，要彻底关掉只能显式设为 `false`（不传字段无效）。 |
| `LLM_REASONING_EFFORT` | `low` / `medium` / `high`。仅与 `LLM_THINKING_ENABLED=true` 搭配才有意义；显式 `false` 时模型不思考，本参数被忽略。 |
| Console 全局配置 | Agent 通过 `COPILOT_CONSOLE_BASE_URL` 和 Console 自动注入的 `agent_service` JWT 读取平台级 AI 助手配置；服务凭据缺失、Console 不可用或声明不匹配时回退到以上本地 LLM 环境变量。 |
| `COPILOT_DEBUG_WORKFLOW` | `1` 打开工作流详细日志。 |
