# Kubernetes 部署指南

rainbond-gpu 保留 HTTP API `8080`，并在 Pod 与集群内 Service 上统一通过 HTTPS `443` 提供 Admission Webhook。Webhook 不需要 NodePort 或 Ingress。

## 前置条件

- 准备一个签发 CA，以及由该 CA 签发的服务端证书和私钥。
- 服务端证书的 DNS SAN 必须包含 `rainbond-gpu.rbd-plugins.svc`。
- 将 CA 证书、服务端证书和私钥保存在部署机上的受控位置，不要提交到仓库。
- 默认 SQLite 和内存缓存部署固定为单副本。
- 集群需要可用的默认 StorageClass，为 SQLite PVC 动态供给 1 GiB 存储；如无默认 StorageClass，请先按集群规范调整 PVC。

本功能不需要自定义 CRD。若集群已有 cert-manager，可以选择使用 `Certificate` 和 `Issuer`/`ClusterIssuer` 生成证书；这些是可选的 cert-manager CR，不是 rainbond-gpu 的安装依赖。

## 平台插件市场安装

市场模板使用 [webhook-bootstrap](../../runtime/webhook-bootstrap/README.md) `1.0.1` 一次性 Job 自动供给首次安装的 TLS Secret，不需要预先准备私钥或安装 cert-manager。集中 CI 构建工具镜像，发布时将 `kubernetes/webhook-bootstrap-job.yaml.tpl` 中的 `${WEBHOOK_BOOTSTRAP_IMAGE}` 替换为该版本经核验的双架构 OCI index 固定引用 `image@sha256:...`，将 Job 作为普通应用关联资源打包。若普通组件端口配置已生成 `rainbond-gpu` Service，直接复用，不能再添加同名关联 Service；只有端口配置未提供该名称时，才打包可选的 `kubernetes/webhook-service.yaml` 纯 ClusterIP 模板。Job 名为 `rainbond-gpu-webhook-bootstrap-1-0-1`，随工具版本递增；使用 `restartPolicy: Never`、`backoffLimit: 2` 保留失败 Pod，便于检查初始化日志。

后端组件必须保存以下 Kubernetes 属性，随快照一起导出；Secret 与组件、Job、Service 必须在同一 namespace：

```yaml
labels:
  app: rainbond-gpu
volumes:
  - name: webhook-tls
    secret:
      secretName: rainbond-gpu-webhook-tls
  - name: admission-ready
    configMap:
      name: rainbond-gpu-webhook-ready
      optional: true
      items:
        - key: tls.crt.sha256
          path: tls.crt.sha256
volumeMounts:
  - name: webhook-tls
    mountPath: /app/tls
    readOnly: true
  - name: admission-ready
    mountPath: /app/admission-ready
    readOnly: true
readinessProbe:
  exec:
    command:
      - /bin/sh
      - -ec
      - |
        wget -q -T 2 -O /dev/null http://127.0.0.1:8080/ready
        test -s /app/admission-ready/tls.crt.sha256
        actual="$(sha256sum /app/tls/tls.crt)"
        test "${actual%% *}" = "$(cat /app/admission-ready/tls.crt.sha256)"
  initialDelaySeconds: 5
  periodSeconds: 5
  timeoutSeconds: 3
  failureThreshold: 3
```

这些属性只引用 Secret/ConfigMap 名称，不包含 Secret data。标记必须 optional 并挂载整个目录，不使用 subPath；首次安装缺标记时后端仍能启动，但保持 NotReady，标记生成后由 kubelet 自动投射。市场包只包含 Job、必要时的可选 ClusterIP Service、镜像和挂载/探针引用，不包含生成的 Secret、公开标记或预先注册的 MutatingWebhookConfiguration。已有其他自定义卷/挂载/标签时应合并保留。

Job 沿用平台现有 `default` ServiceAccount 权限，不附加新 RBAC。它先保留或创建 Secret，从带 `app=rainbond-gpu` 的 Running、未删除后端 Pod IP 与最终 Service 的 443 Endpoint（含 NotReadyAddresses）取交集，再用 `curl --resolve` 向选出的数字 IPv4/IPv6 请求 HTTP `/ready` 和 HTTPS handler；请求保留最终 Service DNS、Host/SNI 及 CA/SAN 校验，不传认证头、不跳过 TLS。两项分别返回 200、405 且实际 RBDPlugin UID 已出现后才注册 webhook。不会覆盖平台生成 Service 的 selector 或 `publishNotReadyAddresses`，也不等待 Pod Ready。已有 Secret 与 webhook 不做轮换或策略覆盖；CA 不匹配、已有 webhook 却缺 Secret时失败并保留现状。Job 总时限 3600 秒，脚本主等待 600 秒。

实际注册的 CA 和 Service 目标确认正确后，Job 才创建仅含 `tls.crt.sha256` 的公开 ConfigMap 标记；内容是公开 `tls.crt` 的 SHA256，不是证书或私钥。已有标记验证实时 owner 和摘要，更新仅对自己的公开摘要执行 resourceVersion/旧值 CAS；发生冲突就停止。后端 exec readiness 保留缓存及 HTTPS 就绪语义，必须同时满足 `/ready` 和挂载证书摘要匹配，确保首次注册失败时 CI 不会把组件当成可发布状态。

首次注册的 webhook 与公开标记使用集群级 RBDPlugin 的实时 UID 作为 owner，正常删除该 CR 后由 Kubernetes GC 清理；已有手工注册继续沿用原有卸载方式。生成的 Secret 不列为应用关联资源，默认保留供重新安装复用。下面的手工证书流程仍适用于已有外部签发体系。

以下命令使用路径变量，不包含任何真实证书或私钥：

```bash
export CA_CERT_FILE=/secure/path/ca.crt
export TLS_CERT_FILE=/secure/path/tls.crt
export TLS_KEY_FILE=/secure/path/tls.key

# 确认证书 SAN 包含 rainbond-gpu.rbd-plugins.svc
openssl x509 -in "$TLS_CERT_FILE" -noout -subject -issuer -dates -ext subjectAltName

kubectl create namespace rbd-plugins --dry-run=client -o yaml | kubectl apply -f -
kubectl create secret tls rainbond-gpu-webhook-tls \
  --namespace rbd-plugins \
  --cert="$TLS_CERT_FILE" \
  --key="$TLS_KEY_FILE" \
  --dry-run=client -o yaml | kubectl apply -f -
```

Secret 必须命名为 `rainbond-gpu-webhook-tls`。容器以只读方式将其挂载到 `/app/tls`。

## 安装

可以使用拆分清单：

```bash
kubectl apply -f rbac.yaml
kubectl apply -f deployment.yaml
```

也可以使用包含 RBAC、PVC、Deployment 和 Service 的聚合清单：

```bash
kubectl apply -f kubernetes/deployment.yaml
```

两份 Deployment 清单的关键配置一致：

| 配置 | 值 |
|---|---|
| HTTP API | `0.0.0.0:8080` |
| Webhook HTTPS | `0.0.0.0:443` |
| Service 路由 | `443 -> targetPort: webhook`（容器端口 `443`） |
| 证书文件 | `/app/tls/tls.crt` |
| 私钥文件 | `/app/tls/tls.key` |
| 服务 DNS | `rainbond-gpu.rbd-plugins.svc` |
| 存活检查 | HTTP `GET /health`，端口 `8080` |
| 就绪检查 | HTTP `GET /ready`，端口 `8080` |

HTTP `8080` 管理 API 当前没有内置身份认证。它只能通过 Rainbond 已认证的网关/代理或受限网络策略访问，不要直接暴露为 NodePort、LoadBalancer 或公网 Ingress。为该 API 增加认证和租户授权属于单独的跨调用方改造，不由 Admission Webhook 的 TLS 代替。

先确认 Deployment 就绪且 Service Endpoint 已生成，再注册 Webhook：

```bash
kubectl rollout status deployment/rainbond-gpu -n rbd-plugins
kubectl get endpoints rainbond-gpu -n rbd-plugins

# 在一个终端保持端口转发，再在另一个终端请求 /ready。
kubectl port-forward -n rbd-plugins service/rainbond-gpu 18080:8080
curl --fail http://127.0.0.1:18080/ready
```

将签发 CA 的 PEM 内容编码后注入模板。`caBundle` 必须是 CA 证书，不是服务端私钥：

```bash
export CA_BUNDLE="$(base64 < "$CA_CERT_FILE" | tr -d '\n')"
envsubst '${CA_BUNDLE}' < kubernetes/webhook.yaml.tpl | kubectl apply -f -
```

不要在 endpoint 就绪前创建 `MutatingWebhookConfiguration`。即使模板使用 `failurePolicy: Ignore`，提前注册仍会产生无意义的调用失败。

## Webhook 规则

`webhook.yaml.tpl` 注册 `admissionregistration.k8s.io/v1` 的 `MutatingWebhookConfiguration`，处理：

- `apps/v1` 的 `Deployment` 和 `StatefulSet`；
- `CREATE` 和 `UPDATE`；
- 仅处理带有 `service_alias` 标签的对象；
- `sideEffects: None`、`failurePolicy: Ignore`、`timeoutSeconds: 2`；
- `reinvocationPolicy: Never`，避免 CREATE 重入时把客户端注解误当成 Webhook 的可信旧状态；
- 请求路径 `/admission/v1/mutate-workloads`。

Kubernetes 的 `objectSelector` 在 UPDATE 上会比较新旧对象；旧对象或新对象任一匹配即可调用 Webhook。因此，从一个已受管 workload 上移除 `service_alias` 标签时仍会进入 Admission 链路，用于清理原先注入的受管资源。

仅有一个普通容器时会自动作为 GPU 目标。多容器 workload 必须在 PodTemplate 上显式指定目标，避免给 sidecar 重复分配 GPU：

```yaml
spec:
  template:
    metadata:
      annotations:
        gpu.rainbond.io/container: main
```

模板初始使用 `failurePolicy: Ignore` 便于灰度，Webhook/证书故障时 workload 会继续创建但不会注入 GPU。若 GPU 注入是强制策略，稳定验证后应改为 `Fail`；切换后必须确保 endpoint、证书轮换和缓存 readiness 可用，否则目标 workload 会被阻塞。

## 验证

检查的是 `MutatingWebhookConfiguration` 和 Service Endpoint，不是 `APIService`：

```bash
kubectl get mutatingwebhookconfiguration rainbond-gpu -o yaml
kubectl get endpoints rainbond-gpu -n rbd-plugins
kubectl get pods -n rbd-plugins -l app=rainbond-gpu
kubectl logs -n rbd-plugins deployment/rainbond-gpu
```

持续查看每次有效 AdmissionReview 的处理结果：

```bash
kubectl logs -n rbd-plugins deployment/rainbond-gpu \
  --follow \
  --timestamps \
  | grep 'Admission webhook handled'
```

日志为单行 `key=value` 格式。例如，`allowed=true mutated=true` 表示 Webhook 允许请求并返回了 JSON Patch；`allowed=true mutated=false` 表示请求命中 Webhook 但无需修改；`allowed=false` 表示 Webhook 主动拒绝请求。日志只记录请求身份、决策和耗时，不记录完整 workload 或 Patch。

权限检查：

```bash
kubectl auth can-i update deployments \
  --as system:serviceaccount:rbd-plugins:rainbond-gpu
kubectl auth can-i patch statefulsets \
  --as system:serviceaccount:rbd-plugins:rainbond-gpu
kubectl auth can-i create mutatingwebhookconfigurations.admissionregistration.k8s.io \
  --as system:serviceaccount:rbd-plugins:rainbond-gpu
```

以上三项在 Webhook 模式下都应返回 `no`。应用 ServiceAccount 没有 Deployment/StatefulSet 权限，也没有创建或更新 `MutatingWebhookConfiguration` 的权限。

创建或更新带 `service_alias` 的测试 Deployment/StatefulSet 后，应确认：

- PodTemplate 中 GPU requests/limits 在首次持久化前已注入；
- 一次业务更新只产生一次预期的 ReplicaSet/StatefulSet revision；
- rainbond-gpu 不再对 workload 执行二次 `update/patch`。

## 单副本限制

当前 Admission 热路径只读进程内缓存，组件 GPU 配置写入成功后也只更新当前进程的缓存。部署清单固定 `replicas: 1`，禁止直接扩为 3 副本，否则不同 Pod 的缓存可能不一致。

在增加数据库变更通知、缓存广播或可验证的一致性同步机制前，即使改用 MySQL，也不能直接横向扩容 Webhook。

## 证书轮换

使用相同 Secret 名更新 TLS key pair，并同步更新 `MutatingWebhookConfiguration.clientConfig.caBundle`（若签发 CA 发生变化）。CA 轮换应先让 `caBundle` 同时信任旧 CA 和新 CA，再切换服务端证书，验证成功后最后移除旧 CA，避免轮换窗口内 fail-open 或阻塞。更新后重新检查 `/ready`、Endpoint 和一次 Admission 请求。不要把证书或私钥复制到 Deployment、ConfigMap、文档或 Git 中。

## 卸载

必须先删除 Webhook 注册，避免 API Server 调用已经停止的 endpoint：

卸载服务本身不会修改业务 workload，已注入的 GPU requests/limits 会保留。若需要同时清理它们，应在 Webhook 仍可用时先删除对应组件 GPU 配置，再对每个 workload 发起一次正常 PodTemplate 更新，确认 `gpu.rainbond.io/managed-resources` 及受管 GPU 资源已被移除后，再执行以下卸载命令。

```bash
kubectl delete mutatingwebhookconfiguration rainbond-gpu --ignore-not-found
kubectl delete deployment rainbond-gpu -n rbd-plugins --ignore-not-found
kubectl delete service rainbond-gpu -n rbd-plugins --ignore-not-found
kubectl delete configmap rainbond-gpu-config -n rbd-plugins --ignore-not-found
kubectl delete clusterrolebinding rainbond-gpu --ignore-not-found
kubectl delete clusterrole rainbond-gpu --ignore-not-found
kubectl delete serviceaccount rainbond-gpu -n rbd-plugins --ignore-not-found
```

以上命令不会删除共享的 `rbd-plugins` Namespace，也默认保留 SQLite PVC 和 TLS Secret。确认不再需要配置数据和证书后，可显式删除：

```bash
kubectl delete pvc rainbond-gpu-data -n rbd-plugins --ignore-not-found
kubectl delete secret rainbond-gpu-webhook-tls -n rbd-plugins --ignore-not-found
```

## 故障排查

```bash
kubectl describe deployment rainbond-gpu -n rbd-plugins
kubectl describe mutatingwebhookconfiguration rainbond-gpu
kubectl get endpoints rainbond-gpu -n rbd-plugins
kubectl logs -n rbd-plugins deployment/rainbond-gpu
```

若 Pod 因证书失败而未就绪，检查 Secret 是否存在、key pair 是否匹配、证书是否在有效期内，以及 SAN 是否包含 `rainbond-gpu.rbd-plugins.svc`。
