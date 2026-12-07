# 首次启用与安装排障参考

正常首装由产品页面完成：管理员上传或确认在线获取更新包，校验通过后点击“首次启用漏洞库”。插件会自动启动首次种库、核对实际版本并启用扫描服务；日常更新继续使用“更新漏洞库”。无需客户执行本章的集群命令。

以下声明约束仍用于市场安装基线；后面的手工配方仅为受信交付人员的异常安装排障工具，不能替代正常产品首装验收。自动首次启用只接受从未管理过漏洞库、Server/Operator 停止且扫描 Pod 确认不存在的安装。失败或中断保留目录，停止服务；已完成的同包缓存可校验后复用，任何不同包或未知已有目录均不自动覆盖。

这是首次种库，**没有旧库可回滚**。现有“更新漏洞库”要求旧库健康，不能拿它直接启动空 PVC；也不能伪造旧库或导入其他客户的 Active/state/journal。

## 市场基线约束

市场模板保留可迁移 VCT、固定 StatefulSet `trivy-server`、ordinal 0、写入缓存的 `trivy-cache` 挂载。Server 初始缓存路径固定为 `/home/scanner/.cache/trivy/bootstrap`，`TRIVY_SKIP_DB_UPDATE=true`。不能带源环境的包 ID、`/managed/slot-*`、`security-database-prepare`、bundle annotation、坏端口或已激活包引用；不能带实际 PV/PVC 绑定、源 storageClassName、源企业 ID 或源 backend state。

VCT 必须同时保留下面的同名显式 volume 和 Server 根挂载。VCT 会给 Pod 注入卷，但不会反向写回 PodTemplate；只带 VCT 虽然能种库启动，后续 Apply 的持久卷检查仍会拒绝。claim 名是固定 STS/name 与 ordinal 0 推导值，不是源 PV 绑定：

```yaml
spec:
  template:
    spec:
      volumes:
      - name: trivy-cache
        persistentVolumeClaim:
          claimName: trivy-cache-trivy-server-0
      containers:
      - name: trivy-server
        volumeMounts:
        - name: trivy-cache
          mountPath: /home/scanner/.cache/trivy
  volumeClaimTemplates:
  - metadata:
      name: trivy-cache
    spec:
      accessModes: [ReadWriteOnce]
      resources:
        requests:
          storage: 15Gi
```

不要给上述 mount 设置只读、subPath/subPathExpr，也不要填其他客户 claim；渲染器会拒绝这些配置。

市场首装基线的 Server 与 Operator 副本均为 0，直至种库完成；否则 Trivy 即使跳过更新也可能先创建空的 bootstrap 缓存目录。后端单写者与自己的包 PVC 可独立启动。企业版从有效验签许可取企业范围；Free 版由安装方提供外部安装配置。内网读取 OCI 必须指向目标安装的后端服务，并已通过连通验证。

安装 BOM 必须已在目标节点或内网仓库提供同版本 Trivy 0.71.1-r1、Operator、scanner wrapper、node-collector 和插件镜像；本流程只从内网后端取库，不临时拉公网程序镜像。

## 1. 上传并校验官方包

启动后端/页面，进入“漏洞库更新”，上传供应方配套的完整 `.tar`，等待“校验通过”。**暂不点击更新漏洞库**。报告/扫描服务不可用不妨碍独立的上传与校验入口。

受信安装终端准备已认证访问和正确 Kubernetes context。以下变量由安装人员按目标填写；真实认证值只保存在受控环境变量中，禁止粘贴进文档、开启 shell trace 或保存到快照：

```bash
set -eu
: "${SECURITY_API_BASE:?目标Console的插件后端代理根地址}"
: "${RAINBOND_USER_AUTH:?目标企业管理员的受控认证环境变量}"
: "${SCANNER_NAMESPACE:?目标扫描器namespace}"
: "${SECURITY_REGISTRY_HOST:?目标插件后端host:port，不带协议路径}"
: "${FIRST_INSTALL_WORK:?本次新建且位于仓库外的工作目录}"
mkdir "$FIRST_INSTALL_WORK"
curl --fail --silent --show-error \
  --header "Authorization: $RAINBOND_USER_AUTH" \
  "$SECURITY_API_BASE/api/v1/database-updates" \
  > "$FIRST_INSTALL_WORK/pending.json"
```

`pending.json` 是目标系统已校验的包状态，不含认证凭据；不能用源环境的文件代替。

## 2. 停止写入者并渲染安装资源

```bash
kubectl -n "$SCANNER_NAMESPACE" scale statefulset/trivy-server --replicas=0
kubectl -n "$SCANNER_NAMESPACE" scale deployment/trivy-operator --replicas=0
kubectl -n "$SCANNER_NAMESPACE" get pod trivy-server-0 --ignore-not-found -o name
```

等待上条命令输出为空且成功，并确认没有旧扫描 Job/恢复 Job 正在使用该卷。API 错误、鉴权失败或 Pod 仍在终止均不能当作空输出成功。随后：

```bash
kubectl -n "$SCANNER_NAMESPACE" get statefulset trivy-server -o json \
  > "$FIRST_INSTALL_WORK/statefulset.json"
python3 deploy/trivy-operator/render-first-install.py \
  --statefulset "$FIRST_INSTALL_WORK/statefulset.json" \
  --pending-state "$FIRST_INSTALL_WORK/pending.json" \
  --registry-host "$SECURITY_REGISTRY_HOST" \
  --output-directory "$FIRST_INSTALL_WORK/rendered" \
  --confirm-no-old-library
```

命令从 `rainbond-security-center` 目录运行。渲染器不会修改集群，只从目标声明取镜像、VCT、与其一致的显式 PVC/根挂载和安全上下文。它拒绝仍有 Server 副本、已管理的升级状态、源活动槽/包 ID、非默认存储类或 PV 绑定。

生成的 `cache-pvc.json`、`first-library-job.json` **仅本次安装使用，不加入应用资源记录或市场模板**。市场只保留 VCT 及上面的同名 volume/mount 声明，让各客户使用自己的默认存储。

## 3. 创建一次性种库 Job

先核实 `trivy-cache-trivy-server-0` 是否已由 VCT 创建：

```bash
kubectl -n "$SCANNER_NAMESPACE" get pvc trivy-cache-trivy-server-0 \
  --ignore-not-found -o name > "$FIRST_INSTALL_WORK/claim-name.txt"
if [ ! -s "$FIRST_INSTALL_WORK/claim-name.txt" ]; then
  kubectl create -f "$FIRST_INSTALL_WORK/rendered/cache-pvc.json"
fi
```

已有同名 claim 时必须确认它属于本次目标安装、没有其他写入者、不是其他应用或旧客户数据；不能删除重建来绕过检查。新 PVC 会使用目标集群默认 SC，实际被默认化的 SC/PV 名不入发布声明。

```bash
kubectl create -f "$FIRST_INSTALL_WORK/rendered/first-library-job.json"
kubectl -n "$SCANNER_NAMESPACE" wait --for=condition=complete \
  job/security-center-first-library --timeout=600s
kubectl -n "$SCANNER_NAMESPACE" logs job/security-center-first-library \
  > "$FIRST_INSTALL_WORK/first-library.log"
```

Job 用现有 Trivy 镜像，从已上传 Pending 包的内网 OCI 地址下载主库，打开数据库验证；最终库先写同一 PVC 的新暂存目录，再原子改名为 `bootstrap`。它不挂 Kubernetes 凭据、不会自动重试，不覆盖已有 `bootstrap`。临时压缩下载空间可为临时卷，最终主库始终在持久卷。

失败时 Server/Operator继续停止，不标记可用、不宣称回滚。检查原因后仅处理本次暂存残留；已出现的 `bootstrap` 不可自动删除或覆盖，需先核对是否已完成一次种库。保留官方包、校验记录和失败日志，由受信安装人员决定重新执行。

## 4. 确认首次可用，再纳入正常管理

Job 成功后，先删除其 Pod，释放卷的安装写入者：

```bash
kubectl delete -f "$FIRST_INSTALL_WORK/rendered/first-library-job.json" \
  --cascade=foreground --wait=true --timeout=180s
kubectl -n "$SCANNER_NAMESPACE" set env statefulset/trivy-server \
  TRIVY_CACHE_DIR=/home/scanner/.cache/trivy/bootstrap TRIVY_SKIP_DB_UPDATE=true
kubectl -n "$SCANNER_NAMESPACE" scale statefulset/trivy-server --replicas=1
kubectl -n "$SCANNER_NAMESPACE" rollout status statefulset/trivy-server --timeout=300s
```

从内网 `/version` 或仅绑定本机的端口转发读取：`Version=0.71.1`、`VulnerabilityDB.Version=2`、真实 `UpdatedAt` 与 Pending 包主库构建时间一致，并确认新 Pod 挂载目标 PVC。只有这些通过，才记录“初始库已可用”；`/healthz` 或 Job Complete 单独不足以交付。

例如在一个终端保持以下仅本机转发：

```bash
kubectl -n "$SCANNER_NAMESPACE" port-forward --address 127.0.0.1 svc/trivy-service 4954:4954
```

在另一个已设置相同工作目录变量的终端核对（结束后关闭转发）：

```bash
curl --fail --silent --show-error http://127.0.0.1:4954/version \
  > "$FIRST_INSTALL_WORK/first-version.json"
python3 - "$FIRST_INSTALL_WORK/pending.json" "$FIRST_INSTALL_WORK/first-version.json" <<'PY_CHECK'
import json, sys
state = json.load(open(sys.argv[1]))
if 'data' in state and 'phase' not in state:
    state = state['data']
version = json.load(open(sys.argv[2]))
expected = state['pending']
assert version['Version'] == expected['scanner_version'] == '0.71.1'
assert version['VulnerabilityDB']['Version'] == 2
assert version['VulnerabilityDB']['UpdatedAt'] == expected['artifacts']['db']['updated_at']
print('Initial library is available. First seeding had no older version to roll back.')
PY_CHECK
```

现在已有一份真实健康的基线库，可以点击现有“更新漏洞库”启用同一 Pending 包，或由已授权安装终端调用：

```bash
curl --fail --silent --show-error --request POST \
  --header "Authorization: $RAINBOND_USER_AUTH" \
  "$SECURITY_API_BASE/api/v1/database-updates/apply"
```

轮询原状态接口直至 `phase=succeeded`。这一步才进入正常有旧库回退的流程，记录 Active/operation，并把 Java 索引和规则配置为目标包的内网引用。之前的种库没有旧库，不能把它的失败当成“旧版本已恢复”。

```bash
kubectl -n "$SCANNER_NAMESPACE" scale deployment/trivy-operator --replicas=1
kubectl -n "$SCANNER_NAMESPACE" rollout status deployment/trivy-operator --timeout=300s
```

最后在公网拒绝条件下验证一个含 JAR 的样本、配置审计、节点采集与 Server/后端 Pod 重建。确认 Java/规则均从内网后端获取，已有报告未被删除，之后客户使用原页面自主更新即可。

首次安装的 package ID、Job、动态 PVC 绑定及运行时 Active/state/journal 不回写为下一位客户的市场基线。源码基线和已运行实例必须分开验收。
