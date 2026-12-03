# GPU Webhook 初始化镜像

该目录只提供安装时的一次性 TLS/注册工具，不修改 GPU 前后端。集中 CI 构建固定版本 `1.0.1` 的 amd64、arm64 镜像；脚本、基础镜像或工具发生变化时发布新的工具版本，不覆盖旧标签。

工具来源：

- [kube-webhook-certgen v1.6.9](https://github.com/kubernetes/ingress-nginx/tree/b70485329a3008128affa906895e526be18e61ac/images/kube-webhook-certgen)：官方双架构 OCI index 固定到 `sha256:01038e7de14b78d702d2849c3aad72fd25903c4765af63cf16aa3398f5d5f2dd`。只复制原生 `/kube-webhook-certgen`，Dockerfile 同时校验两架构实际二进制 SHA256。
- kubectl `v1.30.4`：分别下载 [amd64](https://dl.k8s.io/release/v1.30.4/bin/linux/amd64/kubectl.sha256)、[arm64](https://dl.k8s.io/release/v1.30.4/bin/linux/arm64/kubectl.sha256) 官方校验和对应的二进制，与目标环境 Kubernetes minor 一致。
- Debian bookworm-slim：使用仓库已有、固定 OCI index 的 shell 基础镜像；仅添加 CA 和 curl。

`/usr/local/bin/bootstrap --self-check` 只检查 shell 语法、kubectl client version、certgen help、curl、SHA256 和 GNU timeout 工具，不连接集群、不生成证书。

每次 kubectl 调用由外层 `timeout 15s` 限时，保留独立 cache-dir。固定的 kubectl v1.30.4 中，`--request-timeout` 会修改客户端配置，影响默认配置的深比较，使自动 in-cluster 回退跳过并尝试 localhost。此处保留 kubectl 默认请求配置，由进程超时保证有界调用；依据官方 [merged_client_builder.go](https://github.com/kubernetes/kubernetes/blob/v1.30.4/staging/src/k8s.io/client-go/tools/clientcmd/merged_client_builder.go) 与 [loader.go](https://github.com/kubernetes/kubernetes/blob/v1.30.4/staging/src/k8s.io/client-go/tools/clientcmd/loader.go) 的默认配置判断。

正常运行从 Pod downward API 接收 `NAMESPACE`，使用既有 `default` ServiceAccount 和标准 in-cluster 客户端。Job 不增加 RBAC、不读取 token 文件或导出 kubeconfig；所在平台必须已允许该身份读取 Pod、Endpoint、RBDPlugin、目标 Secret 的公开 CA/证书，创建 Secret、MutatingWebhookConfiguration，并读取、创建和 CAS 更新自己的公开标记 ConfigMap。

首次安装仅在 Secret、Webhook 均不存在时调用官方 `certgen create`，将 `ca`、`tls.crt`、`tls.key` 直接保存在目标集群的 `rainbond-gpu-webhook-tls` Secret。生成过程不经本地文件、构建层、日志或市场包。已有 Secret 从不重建；已有 webhook 却缺 Secret 时直接失败。已有手工 Secret 没有 `data.ca` 时，可使用既有 webhook 的公开 CA 验证原配置；首次注册则必须提供公开 `data.ca`。

脚本最多等待 600 秒，从 `app=rainbond-gpu` 且 Running、未删除的后端 Pod IP 列表与目标 Service 的 443 Endpoint（`addresses` 或 `notReadyAddresses`）取交集。仅使用该交集中的数字 IPv4/IPv6，通过 curl `--resolve` 将最终 Service DNS 的 8080、443 固定到选出的 Pod IP；URL、Host/SNI 和 CA/SAN 校验仍使用 `rainbond-gpu.<namespace>.svc`。应用 `/ready` 必须返回 200，真实 HTTPS handler 必须返回预期 405，并且本次 RBDPlugin 已出现，才注册 webhook。此过程不等待 Pod Ready，避免与标记探针循环等待，也不修改平台生成 Service 的 selector 或未就绪地址策略。

最终 Service 优先复用普通组件端口配置生成的 `rainbond-gpu`；已有该 Service 时不得额外打包同名 Service。仅在端口配置不生成该名称时使用可选的纯 ClusterIP Service 模板。规则和 `failurePolicy: Ignore` 保持原约定。Job 总时限为 3600 秒，脚本主等待仍为 600 秒；使用 `restartPolicy: Never`、`backoffLimit: 2`，保留失败 Pod 供查看初始化日志。

实际 webhook 的 CA、Service 名称、namespace、端口和路径再次核验成功后，Job 才创建 `rainbond-gpu-webhook-ready` ConfigMap，仅含公开证书 `tls.crt` 的 SHA256，key 为 `tls.crt.sha256`。标记的 ownerReference 使用本次 RBDPlugin 的实时 UID；已有标记必须属于同一 owner。证书正常更新且 HTTPS 验证通过时，只通过 resourceVersion/旧摘要测试的 JSON Patch CAS 更新这个公开摘要；冲突立即失败，不覆盖其他配置。Job 不读取 `tls.key`。

后端以 optional、只读目录挂载标记，用 exec readiness 同时检查本机 HTTP `/ready` 和 `/app/tls/tls.crt` 摘要与标记一致，保留原有缓存及 HTTPS 就绪语义。标记缺失时 Pod 保持 Running/NotReady，注册失败不能通过 CI 的组件健康检查。完整挂载与探针配置见部署指南；不要使用 subPath，否则标记更新不能正常投射到容器，见 [ConfigMap 挂载更新说明](https://kubernetes.io/docs/concepts/configuration/configmap/#mounted-configmaps-are-updated-automatically)。

已有 webhook 的 CA 必须与 Secret 的公开 CA（若有）一致，所有策略和配置保持原样。新建 webhook 和公开标记的 ownerReference 使用运行时实际 RBDPlugin UID；正常卸载删除该 CR 后由 Kubernetes GC 清理。旧手工 webhook 沿用原有清理方式。Secret 不设 owner，不在卸载时自动删除，供重新安装复用；生成的 Secret 和标记均不纳入应用关联资源或市场包。此工具不执行证书轮换。

安装引用与只读挂载配置见 [部署指南](../../backend/deploy/README.md)。
