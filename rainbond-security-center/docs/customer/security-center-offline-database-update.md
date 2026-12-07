# 安全中心内网与完全离线漏洞库更新方案

> 开发更新：客户自主下载、上传、启用已在本次开发版本实现，尚未上线。产品操作以[客户自主更新说明](security-center-database-update.md)为准；本文的“当前状态”描述原部署基线和人工方案。
核查日期：2026-12-07（Asia/Shanghai）

适用版本：Trivy 0.71.1、Trivy Operator 0.31.2、Helm Chart 标识 0.33.2。配套说明：[生产环境联网告知与放行清单](security-center-network-access.md)。

## 1. 方案选择与责任

漏洞库是 OCI 数据制品，不是运行容器。主漏洞库负责漏洞匹配，Java 索引库辅助识别 JAR 包，配置检查规则负责配置/节点检查，四者与扫描器程序版本分别管理。仅搬运程序镜像或设置 `skip update` 不能完成离线交付。

| 方案 | 外部访问位置 | 生产侧依赖 | 适用条件 |
| --- | --- | --- | --- |
| A：联网中转机 + 内网 OCI 仓库 | 仅批准的中转机；可经客户代理 | 内网仓库/认证/存储、集群内服务 | 推荐用于生产不出网、但可以安排持续同步的客户 |
| B：完全隔离 + 介质导入 | 联网制作端；与隔离区无网络连通 | 隔离区 OCI 仓库，或预装缓存/镜像 | 每批更新需审核介质、校验、批准维护窗口、导入与验收 |

方案 B 优先在隔离区使用 OCI 仓库：生产只能连接隔离区内服务，不访问公网，库和规则通过介质送入。没有 OCI 仓库时，可预装主库和 Java 缓存，但 Operator 的节点规则 loader 仍需单独适配，见第 5 节；不能直接把当前清单称为“无仓库全功能离线就绪”。

以下步骤是供客户执行的操作规程及配置示例，**本次仅完成文档和源码可行性核查，未在客户环境执行导入、部署、全量下载或网络变更**。真实凭据由客户受控注入，不写入本文、包清单或普通 ConfigMap。操作前应完成变更审批，具备集群/仓库操作权限、备份和恢复窗口。

建议在交付单填写具名负责人：客户安全负责人批准源、介质、规则版本和老化阈值；平台运维制作/同步或导入、验证和回退；应用负责人确认依赖识别和报告覆盖；供应方负责版本兼容验证、交付说明及升级支持。日常更新的执行者、替班人和失败升级联系人必须明确。

## 2. 兼容性基线及制品清单

| 制品 | 当前来源 / 格式 | 离线交付要求 |
| --- | --- | --- |
| 主漏洞库 | `ghcr.m.daocloud.io/aquasecurity/trivy-db:2`；官方对应 `ghcr.io/aquasecurity/trivy-db:2`；schema 2 | 保留 manifest、层、digest；展开后为 `db/trivy.db` 与 `db/metadata.json` |
| Java 索引库 | `ghcr.m.daocloud.io/aquasecurity/trivy-java-db:1`；官方对应 `ghcr.io/aquasecurity/trivy-java-db:1`；schema 1 | 展开后为 `java-db/trivy-java.db` 与 `java-db/metadata.json`；**每个扫描 Job 客户端需要可用缓存或内网源** |
| 当前规则 | `mirror.gcr.io/aquasec/trivy-checks:1` | 为保持当前行为保留原 digest；Operator 节点采集会调用 loader，不能因工作负载配置了嵌入规则就漏搬 |
| 待验证规则 | Trivy 0.71.1 默认 `BundleVersion=2`；例如官方 `ghcr.io/aquasecurity/trivy-checks:2` | 作为独立候选，与 `:1` 分开存储；验证规则、节点命令及格式后批准切换，不能改 tag 冒充格式升级 |
| Server | `docker.m.daocloud.io/aquasec/trivy:0.71.1` | 记录 digest、OS/架构、来源；与实际 Server 启动版本一致 |
| Operator | `docker.m.daocloud.io/aquasec/trivy-operator:0.31.2` | Chart 0.33.2 不是程序版本；此版本源码依赖 Trivy 0.71.1 |
| scanner wrapper | `goodrain.me/rbd-plugins-trivy-k3s:0.71.1` | 保留 containerd socket/namespace 配置；如重建必须重新记录 digest 和版本，不能假定同 tag 同内容 |
| node-collector | `ghcr.m.daocloud.io/aquasecurity/node-collector:0.3.1` | 节点采集辅助镜像，也需预置到会调度采集 Job 的节点或内网仓库 |
| 安全中心插件、业务样本及其他实际运行镜像 | 构建目录配置插件源为 `registry.cn-hangzhou.aliyuncs.com/rbd-plugins/rainbond-security-center-backend`、`registry.cn-hangzhou.aliyuncs.com/rbd-plugins/rainbond-security-center`；版本取最终 BOM | RBDPlugin 清单未锁定插件运行镜像；包冻结前补齐实际 tag/digest及架构，不能只带上述四个扫描相关镜像 |

数据库层 media type 分别为 `application/vnd.aquasec.trivy.db.layer.v1.tar+gzip` 和 `application/vnd.aquasec.trivy.javadb.layer.v1.tar+gzip`；规则下载路径期望 `application/vnd.cncf.openpolicyagent.layer.v1.tar+gzip`。仓库和搬运工具必须保留自定义 media type、manifest 注解及所有 blob。**不要使用 `docker run` 运行漏洞库，也不要用 `docker save/load` 替代 OCI 数据制品搬运**。运行镜像可用常规镜像搬运，数据库/规则使用 ORAS 等 OCI 工具。[依据 O1、O2]

来源可信与完整性是两件事：SHA-256/digest 可发现内容变化，但单独校验和不能证明发布者身份。先确认官方来源或获批镜像源、可信 TLS，记录源 digest；若上游提供并经客户确认可验证的签名/证明，验证后随包保留；对交付包由客户批准的流程签名。不要声称当前 Trivy 拉库会自动验证所有发布者签名。镜像加速站的同名 tag 也需与获批源比较 digest，不能默认等价。

## 3. 方案 A：联网中转机与内网 OCI 仓库

### 3.1 准备与源锁定

1. 准备持久化内网 OCI 仓库，确认支持上述非标准数据库层类型、镜像索引及所需架构，保留至少当前和前一已验收批次。仓库认证服务、blob 存储也必须留在内网，避免内网 URL 再重定向到公网。
2. 中转机预装客户批准版本的 ORAS、Trivy **0.71.1**、Python 3 和校验工具；保存版本输出。下例按 ORAS 1.4 官方命令语法编写；用其他版本时先检查 `oras cp --help`、`oras resolve --help`。中转机只处理公开制品，不需要业务镜像、源码或扫描报告。
3. 源地址按获批来源确定。下面列举官方数据库源和当前扫描镜像源；若用镜像加速，替换源并记录与官方 digest 的验证关系。登录使用交互输入、凭据助手或 `--password-stdin` 的受控输入，禁止把密码写入命令行、脚本或输出。
4. 以唯一批次号入仓（如客户定义的 UTC 日期与序号），先到候选 tag，**验收前不覆盖生产 tag**。当前规则 1 与候选规则 2 分别评估。

以下操作在中转机运行；环境变量均为路径/非敏感标识，由客户填写。`SECURITY_REGISTRY` 为内网仓库主机（含端口时保留端口），`SECURITY_RELEASE` 为每批唯一编号，`SECURITY_STAGE` 为新建空目录。

```bash
set -euo pipefail
: "${SECURITY_REGISTRY:?请设置内网仓库主机}"
: "${SECURITY_RELEASE:?请设置本批唯一编号}"
: "${SECURITY_STAGE:?请设置本批新建工作目录}"
mkdir -p "$SECURITY_STAGE"
oras version > "$SECURITY_STAGE/oras-version.txt"
trivy --version > "$SECURITY_STAGE/trivy-version.txt"

# 列为：包内名称、来源仓库、来源 tag；新增插件实际交付镜像后再冻结清单。
cat > "$SECURITY_STAGE/sources.tsv" <<'EOF'
db ghcr.io/aquasecurity/trivy-db 2
java-db ghcr.io/aquasecurity/trivy-java-db 1
checks-current mirror.gcr.io/aquasec/trivy-checks 1
checks-v2 ghcr.io/aquasecurity/trivy-checks 2
server docker.m.daocloud.io/aquasec/trivy 0.71.1
operator docker.m.daocloud.io/aquasec/trivy-operator 0.31.2
scanner goodrain.me/rbd-plugins-trivy-k3s 0.71.1
node-collector ghcr.m.daocloud.io/aquasecurity/node-collector 0.3.1
EOF

: > "$SECURITY_STAGE/lock.tsv"
while read -r name source tag; do
  digest=$(oras resolve "$source:$tag")
  case "$digest" in sha256:*) ;; *) exit 1 ;; esac
  destination="$SECURITY_REGISTRY/security/$name:$SECURITY_RELEASE"
  # 锁定 digest 后复制，避免源 tag 在制作过程中变化。
  oras cp "$source@$digest" "$destination"
  test "$(oras resolve "$destination")" = "$digest"
  printf '%s\t%s\t%s\t%s\t%s\n' \
    "$name" "$source" "$tag" "$digest" "$destination" \
    >> "$SECURITY_STAGE/lock.tsv"
done < "$SECURITY_STAGE/sources.tsv"
```

此脚本遇错停止，不会把半成品发布成生产批次；同名候选目录/批次不得重复使用。ORAS 复制镜像索引会复制其子 manifest；还应核对客户实际节点架构，不能只测试制作机的架构。如需要搬运签名等 referrer，按客户签名方案使用 ORAS 的递归复制，并在目标重新验证；普通复制命令不代表签名证明都已带齐。[依据 O3]

### 3.2 在候选源上验证，不扫描业务数据

新建独立验证缓存，使用与生产相同的 Trivy 0.71.1，从候选 tag 下载两套库。不要复用已有缓存，否则会因元信息尚未到期而跳过目标下载。

```bash
: "${SECURITY_STAGE:?}"
: "${SECURITY_REGISTRY:?}"
: "${SECURITY_RELEASE:?}"
mkdir -p "$SECURITY_STAGE/verify-cache"
trivy image --cache-dir "$SECURITY_STAGE/verify-cache" \
  --db-repository "$SECURITY_REGISTRY/security/db:$SECURITY_RELEASE" \
  --download-db-only
trivy image --cache-dir "$SECURITY_STAGE/verify-cache" \
  --java-db-repository "$SECURITY_REGISTRY/security/java-db:$SECURITY_RELEASE" \
  --download-java-db-only
python3 - "$SECURITY_STAGE/verify-cache" <<'PY'
import json, pathlib, sys
root = pathlib.Path(sys.argv[1])
for subdir, schema, filename in [('db', 2, 'trivy.db'),
                                  ('java-db', 1, 'trivy-java.db')]:
    meta = json.loads((root/subdir/'metadata.json').read_text())
    assert meta['Version'] == schema, (subdir, meta)
    assert (root/subdir/filename).stat().st_size > 0
    assert meta.get('UpdatedAt') and meta.get('NextUpdate')
    print(subdir, json.dumps(meta, ensure_ascii=False))
PY
```

随后在不含业务数据的预生产集群测试含已知依赖的 OS/JAR 样本、配置审计和节点采集：核对包名/版本识别、规则结果、Node collector 成功和扫描器退出状态。单靠 JSON 字段、`/healthz` 或“漏洞数为零”不足以验证数据库可用。规则 1 和规则 2 分别使用 Operator 0.31.2 验证；没有验证结果时不得宣告规则主版本切换完成。

### 3.3 生产配置映射

以下是需要合并到客户现有配置的**片段**，不是可直接整体覆盖资源的清单。保留已有配置和 containerd socket 设置，变更经客户审阅后实施。示例 `registry.internal.example` 是内网占位域名，部署前替换。

Server：替换运行镜像为内网已验收引用，将主库源指向内网；删除或不依赖 Server 上无效的 Java 库配置。主库数据目录改用 PVC。

```yaml
# StatefulSet trivy-server 的容器 env 片段
- name: TRIVY_DB_REPOSITORY
  value: registry.internal.example/security/db:2
- name: TRIVY_CACHE_DIR
  value: /home/scanner/.cache/trivy
# Pod volumes 中 trivy-cache 的目标结构；替换现有 emptyDir，不能两者并存。
# volumes:
# - name: trivy-cache
#   persistentVolumeClaim:
#     claimName: customer-trivy-cache
```

扫描器 ConfigMap `trivy-operator-trivy-config` 的 `data` 片段：

```yaml
trivy.repository: "registry.internal.example/security/scanner"
trivy.tag: "0.71.1"
trivy.mode: "ClientServer"
trivy.serverURL: "http://trivy-service.rbd-plugins:4954"
trivy.dbRepository: "registry.internal.example/security/db:2"
trivy.javaDbRepository: "registry.internal.example/security/java-db:1"
trivy.skipJavaDBUpdate: "false"
trivy.offlineScan: "true"
trivy.configFile: |
  scan:
    offline: true
    skip-version-check: true
    disable-telemetry: true
```

此处保持从**内网**更新 Java 库，所以不设置 `skipJavaDBUpdate=true`。`offlineScan` 限制远程依赖识别，不阻止从内网 OCI 取库。`trivy.configFile` 是该版本 Operator 已支持的配置文件注入路径，不存在通用 `trivy.disableTelemetry` ConfigMap 键；验收时检查新 Job 已挂载 `/etc/trivy/trivy-config.yaml` 且命令包含 `--config`。若已有 `trivy.configFile`，合并其嵌套项，不直接覆盖业务已有设置。扫描命令专属通知参数不能直接复制为 Server 的命令行参数。[依据 O4]

Operator 主 ConfigMap `trivy-operator` 的 `data` 片段：

```yaml
node.collector.imageRef: "registry.internal.example/security/node-collector:0.3.1"
policies.bundle.oci.ref: "registry.internal.example/security/checks-current:1"
policies.bundle.insecure: "false"
```

若客户批准切换并验收规则 2，上述规则引用才改为内网 `checks-v2:2`。Operator Deployment 运行镜像也改为内网 `operator:0.31.2`，Server 镜像为内网 `server:0.71.1`。第 3.1 节同步的是批次 tag；只有验收后才在各内网仓库创建上述运行 tag，或者使用已验收的 digest/不可变版本。`trivy.repository` 与 `trivy.tag` 由 Operator 拼接并参与版本判断，scanner 的版本 tag 应保留合法的 `0.71.1` 形式，再由仓库策略确保其与本批 digest 一致，避免直接填入日期批次号导致参数版本判断失效。

认证和证书要分别覆盖：节点拉取镜像、Server 下载主库、扫描客户端下载 Java 库、Operator 取规则。不能用一份 Kubernetes `imagePullSecret` 代表四条链路均已认证。当前 Operator 规则 loader 从其配置读取 OCI 认证字段，缺少直接的独立 Secret 引用能力；可优先提供网络隔离、只读匿名访问的专用公共安全制品库（不存业务镜像），或交付安全凭据注入/认证代理适配并验收。不要把真实密码塞进普通 ConfigMap。内网私有 CA 必须在各相关运行环境中受信任。[依据 O4、O5]

### 3.4 持久化、发布和失败回退

- **Server**：将 `/home/scanner/.cache/trivy` 迁移到客户存储类的 PVC，确认单副本访问模式、权限、容量、备份、Pod 重建及节点迁移恢复。`/tmp` 的临时下载空间也需足够；仅挂 PVC 不会消除临时解压占用。
- **Java 客户端**：当前每个 Job 的 `/tmp/trivy/.cache` 属于独立 emptyDir，内网方案能避免公网流量但仍会重复从内网下载。首版可先接受并测量该行为；需要共享缓存时，用版本化只读 Java 目录或每任务初始化副本，不能让多个进程同时更新同一数据库。可用已有 `scanJob.customVolumes` / `scanJob.customVolumesMount` 挂载单独 `java-db` 子目录；这两个值是 JSON 字符串，必须**追加合并**原有 containerd socket 挂载，不能覆盖原数组。具体存储与读写隔离需单独验证。
- **规则**：Operator loader 使用 24h 进程内缓存，重启可重新从内网取规则。当前写入相对路径 `tmp/policy`，现有 `/tmp` emptyDir 不代表有持久化保证；应验证镜像工作目录/写权限。单独持久化下载目录不等于消除了 loader 再次下载的行为。
- **发布**：中转机按批次同步 → 校验 → 预生产完整下载/扫描 → 客户批准 → 在维护窗口提升内网运行 tag/配置。各仓库 tag 的切换不构成跨资源事务；需要一致切换时暂停新扫描、待在途完成，记录本批主库、Java 库、规则及镜像组合后恢复。
- **失败**：中转机下载/校验/样本失败时不提升生产 tag；保留最后已验收批次并告警。重试建议中转端按 5/15/60 分钟退避且受批准窗口限制（这是建议调度策略，当前插件未实现），不得遇错直接清库。
- **生效**：Server 仍按本地 `NextUpdate` 和最近下载时间判定，发布内网 tag 不保证马上重新下载。可等待满足条件后的下一检查周期；若客户要求窗口内立即生效，按第 5.3 节切换一套已预装的新缓存并重启，不删除正在使用的数据库来强迫更新。规则缓存也需按其生命周期安排重载。
- **回退**：保留上一批源 digest、运行 tag、配置及独立缓存快照。回退 tag 不保证正在运行的数据库立即回退，应暂停扫描并恢复上一套缓存/配置后启动。必要时在维护期间用已有兼容库及 `TRIVY_SKIP_DB_UPDATE=true` 防止重新覆盖，恢复更新策略必须记录在变更单。更新文件过程不能当作数据库事务。

### 3.5 建议同步频率

主库建议中转机每 6 小时检查一次上游 tag digest，只有变化才传输；紧急漏洞按客户 SLA 加急。Java 索引建议每日检查，规则建议每日检查，程序镜像随批准版本更新。以上为**建议的运维同步计划**，不是插件已实现的定时任务，也不是上游必然按此周期发版。Trivy 的主库每小时检查及 Java 本地缓存门槛见配套联网说明，不等于中转计划或整库下载频率。

## 4. 方案 B：完全隔离更新包

### 4.1 联网端制作可审计更新包

在联网端完成第 2 节来源审核、digest 锁定及预生产兼容测试。包中至少含：

```text
本批目录/
  release.json              # 实际版本、格式、时间、覆盖范围、责任人和验收信息
  lock.tsv                  # 名称/来源/tag/真实 digest/目标引用
  sources.tsv
  tools/                    # 工具版本记录；需带入的工具及其来源校验
  oci/<制品名称>/           # 每个制品的完整 OCI image layout
  cache/db/                 # 可选原始缓存，用于不走 OCI 的预装
  cache/java-db/
  configuration/            # 审阅后的无凭据覆盖、恢复说明
  acceptance/               # 不含业务数据的样本清单、预期检查与验收记录
  SHA256SUMS
```

`release.json` 必填字段：批次号、制作 UTC 时间、Trivy/Operator/node-collector 实际版本与 digest、节点架构、主库 schema 2、Java schema 1、每库原始 `UpdatedAt/NextUpdate/DownloadedAt`、规则 tag/digest/主版本及兼容测试、每制品来源与许可记录、文件大小、已知覆盖限制、最近可回退批次、制作/审核人。制品构建时间、联网端下载时间、包制作时间、客户介质接收/导入时间分别记录，不能互相替代。没有取得的元信息标明缺失，不使用样例时间填充。

下面把第 3.1 节已锁定的制品制作成 OCI layout，**只在联网制作端运行**。`SECURITY_PACKAGE` 必须是本批新建目录；包内不要放认证配置或命令调试日志。

```bash
set -euo pipefail
: "${SECURITY_STAGE:?}"
: "${SECURITY_PACKAGE:?请设置本批新建包目录}"
mkdir -p "$SECURITY_PACKAGE/oci"
cp "$SECURITY_STAGE/lock.tsv" "$SECURITY_STAGE/sources.tsv" "$SECURITY_PACKAGE/"
while IFS=$'\t' read -r name source tag digest destination; do
  oras cp --to-oci-layout "$source@$digest" \
    "$SECURITY_PACKAGE/oci/$name:$tag"
done < "$SECURITY_PACKAGE/lock.tsv"
```

若制作端不经过内网中转仓库，也可先执行锁定步骤、把目标列记录为拟导入地址，直接按源 digest 制包；仍需全量获取所有层及相同版本离线验证。需要 raw cache 时，从独立缓存按第 3.2 节下载两套库，再将 `db/` 和 `java-db/` 完整复制到包的 `cache/`。**不携带 Trivy 的业务镜像分析缓存、扫描报告、凭据目录或无关用户缓存**。

完成 release.json、配置及样本记录后生成校验清单：

```bash
python3 - "$SECURITY_PACKAGE" <<'PY'
import hashlib, pathlib, sys
root = pathlib.Path(sys.argv[1]).resolve()
lines = []
for p in sorted(root.rglob('*')):
    if p.is_symlink():
        raise SystemExit('包内不允许符号链接')
    if not p.is_file() or p.name == 'SHA256SUMS':
        continue
    rel = p.relative_to(root).as_posix()
    if '\n' in rel or '\r' in rel:
        raise SystemExit('包内文件名含换行')
    with p.open('rb') as content:
        checksum = hashlib.sha256()
        for block in iter(lambda: content.read(1024 * 1024), b''):
            checksum.update(block)
        digest = checksum.hexdigest()
    lines.append(f'{digest}  {rel}\n')
(root/'SHA256SUMS').write_text(''.join(lines))
PY
```

上述校验脚本使用 Python 3 标准库；也可以使用客户已有的等价流式 SHA-256 校验工具。将目录封装归档后，另计算归档 SHA-256，并通过独立的可信渠道或客户批准签名验证其来源。校验文件随包同传只能检错，不能单独阻止整包被替换。制作端私钥留在客户批准的签名系统，不放进离线包。

### 4.2 客户介质接收与完整性检查

1. 按客户介质审批、恶意文件检查和双人复核流程接收，登记批次、归档摘要、制作者、批准人、接收人、日期和存放位置。
2. 在隔离的暂存目录核对外部可信摘要/签名，再检查归档路径：禁止绝对路径、`..` 路径穿越、符号/硬链接和异常展开体积；不要以高权限直接解压到生产缓存。包中路径必须保持在暂存目录内。
3. 进入解压后的包根目录执行 `sha256sum -c SHA256SUMS`（或客户系统等价命令），核对制品数量、无额外未登记文件、格式/架构、真实元信息和本批批准版本。任一失败即停止，不覆盖旧版本。
4. 隔离区运维记录本次实际导入时间，保留联网端 `DownloadedAt` 原值；不得修改库元信息为“刚更新”。离线包比联网端最新数据有时间差，验收记录注明截至哪一构建时间。

### 4.3 导入隔离区 OCI 仓库

以下在隔离区导入机执行。该机只需访问隔离区内网仓库，无需公网。仓库、认证服务及 blob 内容地址均应在隔离区。

```bash
set -euo pipefail
: "${SECURITY_PACKAGE:?}"
: "${SECURITY_REGISTRY:?}"
: "${SECURITY_RELEASE:?}"
while IFS=$'\t' read -r name source tag digest destination; do
  candidate="$SECURITY_REGISTRY/security/$name:$SECURITY_RELEASE"
  oras cp --from-oci-layout "$SECURITY_PACKAGE/oci/$name:$tag" "$candidate"
  test "$(oras resolve "$candidate")" = "$digest"
done < "$SECURITY_PACKAGE/lock.tsv"
```

导入后执行第 3.2 节的两库下载和隔离区样本验证，然后按第 3.3 节配置全部内网引用，按第 3.4 节持久化及分批发布。可以在验收后用 `oras tag "$SECURITY_REGISTRY/security/db:$SECURITY_RELEASE" 2` 创建主库运行 tag；Java 为 `1`，当前规则为 `1`，待验证规则为 `2`，程序镜像保持相应合法版本 tag。批次 tag 不可覆盖，生产 tag 的前后 digest 要进入审计记录。

**隔离区使用内网 OCI 自动取库时，不必设置主库/Java 的 skip 更新**：这仍是完全隔离公网，只允许内网请求。必须显式配置内网主库、Java、规则和镜像，关闭远程 Java 解析、版本检查及遥测，保持 VEX、外部 SBOM 来源、模块和 webhook 不启用。不能保留公共源作为自动 fallback，也不能依赖“连接公网失败后也许能继续扫描”。

## 5. 不使用 OCI 自动取库时的缓存预装

### 5.1 主库和 Java 缓存布局

需要在维护阶段由获批工具、init container 或离线预装镜像将已校验的一套数据放入实际缓存，**先有文件再设 skip**。

```text
Server TRIVY_CACHE_DIR=/home/scanner/.cache/trivy
  db/trivy.db
  db/metadata.json

每个 scanner Job 的实际 cache-dir（当前 /tmp/trivy/.cache）
  java-db/trivy-java.db
  java-db/metadata.json
```

Server 上设置 `TRIVY_SKIP_DB_UPDATE=true`。扫描 Job 使用 `trivy.skipJavaDBUpdate: "true"` 和 `trivy.offlineScan: "true"`；必要时 `trivy.clientServerSkipUpdate: "true"` 防止客户端自行主库更新，它**不控制 Server**。同时通过已有 `trivy.configFile` 合并：

```yaml
scan:
  offline: true
  skip-version-check: true
  disable-telemetry: true
db:
  java-skip-update: true
rego:
  skip-check-update: true
```

此配置用于扫描客户端，不是 Operator 进程的通用配置。若使用独立 standalone Trivy，还需在它的实际缓存预装主库并设置 `db.skip-update: true`，或使用等价 `--skip-db-update`。Java 索引缺失时设置 skip 会失败；主库缺文件或 schema 不匹配时也不能靠 skip 启动。

当前 Job `/tmp` 会覆盖同路径镜像内文件，因此不能只把 Java 库写进 wrapper 镜像的 `/tmp/trivy/.cache/java-db`。可将校验过的 Java 库放到镜像中不被卷覆盖的位置（例如 `/opt/trivy-offline-cache`），相应设置 `trivy.imageScanCacheDir`，或用获批初始化流程复制到每个 Job 的实际缓存；另一方式是挂载版本化的只读 Java 库目录。镜像内置方式每次库更新都需发布新镜像并核对 tag、digest 与实际 scanner 版本。上述方式需要客户交付覆盖与验证，**当前仓库未提供这套预装镜像/初始化流程**。

### 5.2 规则与辅助镜像的限制

`trivy.useBuiltinRegoPolicies=false`、`trivy.useEmbeddedRegoPolicies=true` 可让工作负载配置审计使用 Operator 编译时嵌入规则，但覆盖和新规则时效受该版本限制。节点采集控制器仍调用 `GetPoliciesAndBundlePath()`；`trivy.configFile` 中的 `skip-check-update` 不会传给这段 Operator loader。

因此，要求维持现有节点检查功能时，应采用第 4.3 节的**隔离区 OCI 规则源**。若确实没有仓库，需额外交付“Operator 规则 loader 从受校验本地目录读取”的代码/镜像适配并单独验收；或者经客户确认关闭节点基础设施检查，明确报告缺口、既有报告陈旧性及页面提示。当前未实现该适配，不能把可能的嵌入回退当作完整交付证明。

所有程序/辅助镜像还需进入隔离区运行时缓存或内网仓库。使用运行时预装时，应在每个可能调度的节点、正确的 containerd namespace 导入并核对 digest/架构，保留 k3s wrapper 的 socket 及 `k8s.io` namespace 配置；新节点加入与缓存清理后重复验证。`offline-scan` 不会禁止查找/拉取缺失镜像，需保证业务镜像本地可用或从隔离区仓库获取，并在客户出口策略下验证没有意外公网尝试。

### 5.3 原子切换和回退步骤

原始缓存更新不能对正在打开的 `trivy.db` 或 Java SQLite 库直接覆盖。推荐用“新目录/新 PVC + 停止读取后切换”，使更新前后各是一套完整文件：

1. 在暂存卷解包，校验全部摘要、schema、原始元信息和空间；以生产相同版本 Trivy 实际打开并运行离线样本。记录新版本目录、权限及可回退上一批目录/存储快照。
2. 在批准窗口暂停 Operator 调度新任务，待现有 Job 完成；如需取消任务则经客户确认并保留状态。暂停 Operator 不会停止既有 Job，需单独检查。保存原始副本数和非敏感配置。
3. 停止 Server 和所有读取待替换 Java 缓存的进程。原库、元信息和运行配置成套备份。当前 emptyDir 缓存不能作为可恢复备份：首次改造前要准备上一已验收制品/缓存包或独立备份，避免删 Pod 后失去回退来源。
4. 把新包写入**独立版本目录或独立 PVC**，不覆盖旧目录。改 Server 的缓存卷引用/路径及 Job 的版本化缓存挂载；或在同一文件系统上以原子 rename 切换指向完整版本目录的入口，切换前须确认消费者和卷挂载方式能感知该入口。跨文件系统移动不是原子操作，Kubernetes `subPath` 也不应被假定会跟随软链接变化。
5. 先启动带 `TRIVY_SKIP_DB_UPDATE=true` 的 Server，检查 `/version` 和样本；再启动使用新 Java 缓存及显式离线选项的扫描任务。配置、主库、Java 库及规则切换作为同一维护批次记录，不声称跨多个 Kubernetes 资源是原子事务。
6. 验收通过再恢复原调度并记录实际导入/启用时间。保留至少上一批完整数据与配置直至保留期结束。
7. 任一步失败，保持调度暂停，停止使用新库的进程，恢复上一目录/PVC与配置，再启动并重做最低验收。不得将新库与旧 `metadata.json` 混用；回退理由、丢失覆盖时间及恢复结果入审计。

此流程提供维护窗口内的一致切换与回退；它是客户运维规程，**不是当前插件已有的“离线导入/原子回退”按钮**。

## 6. 上线验收标准

| 检查项 | 必须留存的证据 |
| --- | --- |
| 来源和完整性 | 源、目标真实 digest 一致；包签名/可信摘要与文件校验通过；完整 manifest 和所有 blob 可读 |
| 格式和程序匹配 | 生产实际 Trivy 0.71.1 打开主库 schema 2、Java schema 1；规则 1/2 的独立兼容结论；镜像架构/版本/digest |
| 真实时间 | Server `/version` 的主库 `UpdatedAt/DownloadedAt/NextUpdate`，Java 独立元信息，规则 digest/版本；客户导入/启用时间单独记录 |
| 样本及覆盖 | OS/JAR 包名和版本识别、漏洞匹配、配置审计、节点采集和报告创建均通过；不能只看数量或健康探针 |
| 无公网依赖 | 在公网默认拒绝条件下完成冷启动、重建 Server/Operator Pod、新 Job、Java 样本、节点采集，并观察至少一个 Server 小时检查周期和规则缓存过期后的需求触发；保存防火墙/DNS/代理证据。需要完整验证 24h 缓存路径，不能只观察几分钟就签收 |
| 缓存与资源 | 重建后使用已验收缓存/内网源；记录压缩及展开大小、临时峰值空间、耗时、内存/CPU和并发；新节点镜像供应有保障 |
| 失败与回退 | 损坏包被拒绝；源不可用/磁盘不足不发布半成品；恢复上一批并重新扫描样本成功 |
| 报告时效 | 新报告确实在更新后生成；库更新时间和扫描时间分别记录；历史快照不能当作本次扫描结果 |

可在获批运维终端通过内网 Service 或临时端口转发只读核对 Server：

```bash
# 在一个获准终端建立只绑定本机的临时转发，检查结束后关闭。
kubectl -n rbd-plugins port-forward --address 127.0.0.1 svc/trivy-service 4954:4954
# 在同一终端机器的另一个 shell 读取；按现场认证方式补充受控配置。
curl --fail --silent --show-error http://127.0.0.1:4954/version
```

`/version` 的 Java 状态不能替代扫描 Job 的 Java 缓存核查，Server 本身不用该库。原始文件导入保留的 `DownloadedAt` 可能是制作端下载时间，不是本机导入时间；状态页面如不能区分，应在交付说明补充，不能造一个“本地同步时间”。主库状态未知、更新到期、库老化和获取失败应分别记录。

## 7. 老化提示与后续维护

离线库停止更新后会持续老化；“扫描成功/零漏洞”只表示在当时数据库与识别覆盖下的结果。到达 `NextUpdate` 代表建议检查更新，不等于数据库立即不可用，也不保证后续扫描一定成功。每个工作日核对主库 `UpdatedAt`、Java 索引元信息、规则版本、最近导入结果及失败原因。

建议与客户约定：主库构建年龄超过 24 小时提示、超过 72 小时升级处理；完全隔离如介质更新无法达到此目标，可约定每周至少一次更新及紧急漏洞加急流程，并在超过 7 天时显著标记“漏洞库老化，结果覆盖截至指定时间”。这些是建议阈值，**不是当前产品内置告警或上游 SLA**；实际阈值、周末/节假日安排和接受风险由客户签收。Java 索引和规则单独记录时效，不以主库新鲜度替代。

平台运维负责执行每日检查、按约定制包/同步及失败恢复；安全负责人决定超期处理和紧急包优先级；供应方对 schema 或规则主版本变更提供兼容验证。连续失败时保留最后可用批次，向客户报告“当前覆盖截至时间、缺失功能、下一更新计划”，不得以改时间、清空告警或删报告掩盖失败。

## 8. 当前支持能力与交付缺口

| 能力 | 当前状态 |
| --- | --- |
| 内网主库/Java 库源、规则源与镜像地址 | 底层 Trivy/Operator 支持相应配置，现有清单仍为公网/镜像加速引用；需客户部署覆盖和验收 |
| 代理、离线解析、跳过更新、扫描配置文件 | 底层支持；不是安全中心页面上的统一联网管理，作用进程必须分别配置 |
| 主库持久化、共享 Java 缓存、资源保障 | 当前 Server/Job 主要使用 emptyDir，未提供完整迁移、并发写隔离与容量模板；需补充交付 |
| 完全离线规则/节点检查 | 隔离区 OCI 可承载；无仓库时本地 loader 适配未实现，需明确功能限制 |
| OCI 私有源认证 | 多条认证链独立；Operator 规则源的安全凭据注入需评估，不把凭据写入 ConfigMap |
| 漏洞库更新时间/状态刷新 | 仓库功能待真实交付和线上验收；只读 `/version`，不等于更新任务 |
| 包制作、可信来源校验、审批导入、原子切换、回退 | 本文提供人工操作规程；插件没有端到端管理功能 |
| 更新计划、失败告警、老化提示、审计台账 | 当前未形成统一闭环；初期用客户现有调度/监控/变更系统承担，未来可补充产品能力 |

这两种方案不要求再次升级语言版本。交付结论必须基于**当前程序版本、当前数据库与规则、实际构建/镜像 digest 和运行验收证据**，不能沿用旧报告的漏洞数量或“已升级所以离线可用”的推断。

## 9. 官方依据

- **O1**：[Trivy 0.71.1 数据库配置与 schema tag](https://github.com/aquasecurity/trivy/blob/v0.71.1/docs/guide/configuration/db.md)、[自托管与手工缓存布局](https://github.com/aquasecurity/trivy/blob/v0.71.1/docs/guide/advanced/self-hosting.md)、[OCI 下载类型检查](https://github.com/aquasecurity/trivy/blob/v0.71.1/pkg/oci/artifact.go)。
- **O2**：[主漏洞库更新及 skip 校验](https://github.com/aquasecurity/trivy/blob/v0.71.1/pkg/db/db.go)、[Java 索引初始化](https://github.com/aquasecurity/trivy/blob/v0.71.1/pkg/javadb/client.go)、[规则主版本与层类型](https://github.com/aquasecurity/trivy/blob/v0.71.1/pkg/policy/policy.go)。
- **O3**：[ORAS 1.4 cp：仓库间复制、OCI layout 导出与导入](https://oras.land/docs/commands/oras_cp/)、[ORAS resolve](https://oras.land/docs/commands/oras_resolve/)。
- **O4**：[Operator 0.31.2 配置文件注入和配置键](https://github.com/aquasecurity/trivy-operator/blob/v0.31.2/pkg/plugins/trivy/config.go)、[扫描 Job 的实际参数、缓存卷和配置挂载](https://github.com/aquasecurity/trivy-operator/blob/v0.31.2/pkg/plugins/trivy/image.go)、[Trivy scan 配置键](https://github.com/aquasecurity/trivy/blob/v0.71.1/pkg/flag/scan_flags.go)、[数据库配置键](https://github.com/aquasecurity/trivy/blob/v0.71.1/pkg/flag/db_flags.go)、[规则 skip 配置键](https://github.com/aquasecurity/trivy/blob/v0.71.1/pkg/flag/rego_flags.go)。
- **O5**：[Operator 规则 loader](https://github.com/aquasecurity/trivy-operator/blob/v0.31.2/pkg/policy/loader.go)、[规则 OCI 认证构造](https://github.com/aquasecurity/trivy-operator/blob/v0.31.2/pkg/operator/operator.go)、[节点采集对规则路径的使用](https://github.com/aquasecurity/trivy-operator/blob/v0.31.2/pkg/configauditreport/controller/node.go)。
- **O6**：[网络边界与独立禁用开关](https://github.com/aquasecurity/trivy/blob/v0.71.1/docs/guide/advanced/air-gap.md)、[版本/遥测请求实现](https://github.com/aquasecurity/trivy/blob/v0.71.1/pkg/notification/notice.go)、[Java 离线依赖覆盖限制](https://github.com/aquasecurity/trivy/blob/v0.71.1/docs/guide/coverage/language/java.md)。
- **O7**：[Server 启动顺序](https://github.com/aquasecurity/trivy/blob/v0.71.1/pkg/commands/server/run.go)、[后台检查与数据库热替换](https://github.com/aquasecurity/trivy/blob/v0.71.1/pkg/rpc/server/listen.go)。
