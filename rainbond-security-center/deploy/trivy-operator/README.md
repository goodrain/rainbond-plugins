# Trivy Operator YAML 部署说明

本目录用于在平台 YAML 部署中安装 Trivy Operator 0.33.2。

## 推荐部署顺序

如果集群使用 k3s/containerd，使用受管的 Trivy scanner wrapper。这个镜像只内置
`CONTAINERD_ADDRESS=/run/containerd/containerd.sock` 和
`CONTAINERD_NAMESPACE=k8s.io`，用于让 scan job 能读到 k3s 的本地镜像缓存。

Plugin Release 的独立构建上下文为
[`runtime/trivy/`](../../runtime/trivy/Dockerfile)，固定 Trivy `0.71.1` 的 amd64/arm64
镜像索引摘要。受管镜像名为 `rainbond-security-center-trivy`，组件版本为 `0.71.1-r1`；
复用时校验构建上下文摘要和双架构清单，检查命令 `trivy --version` 不发起扫描。

此镜像由 Trivy Operator 的 ConfigMap `trivy-operator-trivy-config` 中的
`trivy.repository`、`trivy.tag` 选择，不读取安全中心后端的环境变量。
部署时应将这两个字段指向已经校验的受管镜像。本目录现有 YAML 地址保持原值，
构建 wrapper 本身不会修改集群配置。

先部署 CRD：

```bash
kubectl apply -f 00-crds.yaml
kubectl wait --for condition=established crd --all --timeout=120s
```

再部署 Trivy Server 和 Operator：

```bash
kubectl create namespace rbd-plugins --dry-run=client -o yaml | kubectl apply -f -
kubectl apply -f 20-trivy-server.yaml
kubectl -n rbd-plugins wait --for=condition=ready pod -l app.kubernetes.io/name=trivy-server --timeout=300s
kubectl apply -f 10-trivy-operator.yaml
```

## 平台导入建议

在平台上部署时，建议拆成两个 YAML 部署步骤：

1. 导入 `00-crds.yaml`
2. 导入 `20-trivy-server.yaml`
3. Trivy Server 就绪后，再导入 `10-trivy-operator.yaml`

`trivy-operator-all-in-one.yaml` 是合并文件，只适合平台能保证 CRD 和 Trivy Server 先建立完成后再提交后续资源的场景。否则可能出现：

```text
no matches for kind "ClusterComplianceReport" in version "aquasecurity.github.io/v1alpha1"
```

## 验证

```bash
kubectl get crd | grep aquasecurity
kubectl get pods -n rbd-plugins
kubectl -n rbd-plugins exec deploy/trivy-operator -- wget -qO- http://trivy-service.rbd-plugins:4954/healthz
kubectl get vulnerabilityreports -A
kubectl get configauditreports -A
kubectl get exposedsecretreports -A
```

安全中心当前读取漏洞、配置审计、敏感信息、RBAC、基础设施和集群级报告；不依赖 `ClusterComplianceReport`。本目录默认关闭 Trivy Operator 的合规报告，避免平台分步导入 CRD 时出现合规报告资源未注册导致的部署失败。

安装清单默认排除 `rbd-plugins`、`rbd-system`、`kube-system`、`kube-public` 和
`kube-node-lease`。这些命名空间不属于安全中心的平台团队范围，排除后可避免每次重装
都重新扫描 Rainbond 与 Kubernetes 系统组件；普通团队命名空间仍会自动生成报告。
