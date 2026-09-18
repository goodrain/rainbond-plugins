# Namespace 说明文档

## Workflow CR 部署在哪里？

**简答：Workflow CR 会自动创建在 API 服务所在的 namespace 中。**

## 示例

### 场景 1：API 服务部署在 liushuixian namespace

```bash
# 部署 API 服务
kubectl apply -f deployment.yaml -n liushuixian

# 创建 RBAC 权限
bash fix-rbac.sh liushuixian

# 当你通过 API 创建 Workflow 时
curl -X POST http://api-url/api/v1/workflows/templates/{uuid}/execute

# Workflow CR 会创建在 liushuixian namespace
kubectl get workflows -n liushuixian
```

### 场景 2：API 服务部署在 production namespace

```bash
# 部署 API 服务
kubectl apply -f deployment.yaml -n production

# 创建 RBAC 权限
bash fix-rbac.sh production

# Workflow CR 会创建在 production namespace
kubectl get workflows -n production
```

## 工作原理

### 1. Namespace 自动检测

API 服务通过以下方式自动检测所在 namespace：

```yaml
# deployment.yaml 中的配置
env:
- name: KUBERNETES_NAMESPACE
  valueFrom:
    fieldRef:
      fieldPath: metadata.namespace  # K8s 自动注入 Pod 所在 namespace
```

### 2. 优先级顺序

代码会按以下优先级确定 namespace：

1. **环境变量 `KUBERNETES_NAMESPACE`**（Deployment 通过 downward API 注入）
2. **环境变量 `RBD_PIPELINE_KUBERNETES_NAMESPACE`**（兼容旧配置）
3. **ServiceAccount 文件** `/var/run/secrets/kubernetes.io/serviceaccount/namespace`
4. **默认值** `default`

### 3. 代码实现

```go
// internal/utils/config.go
func getKubernetesNamespace() string {
    // 1. 环境变量（推荐）
    if ns := os.Getenv("KUBERNETES_NAMESPACE"); ns != "" {
        return ns
    }

    // 2. ServiceAccount 文件（自动挂载）
    if data, err := os.ReadFile("/var/run/secrets/kubernetes.io/serviceaccount/namespace"); err == nil {
        return strings.TrimSpace(string(data))
    }

    // 3. 默认值
    return "default"
}
```

## 权限配置

### ClusterRole（推荐）

使用 ClusterRole 可以让 API 服务在任何 namespace 都有权限：

```bash
# 1. 创建 ClusterRole（全局）
kubectl apply -f deploy/rbac.yaml

# 2. 为你的 namespace 创建 ServiceAccount 和绑定
bash deploy/fix-rbac.sh <your-namespace>
```

这样配置后：
- ✅ API 服务可以在任何 namespace 部署
- ✅ Workflow CR 会创建在相同 namespace
- ✅ 不需要 rbd-pipeline namespace

### Role（限制范围）

如果只想在单个 namespace 使用：

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: rbd-pipeline-api
  namespace: liushuixian  # 只在这个 namespace 有效
rules:
- apiGroups: ["workflow.rainbond.io"]
  resources: ["workflows"]
  verbs: ["*"]
```

## 常见问题

### Q1: 为什么不用固定的 rbd-pipeline namespace？

**A:** 为了简化部署，避免跨 namespace 操作：
- ❌ 旧方案：API 在 namespace-A，创建 CR 到 namespace-B，需要复杂的跨 namespace 权限
- ✅ 新方案：API 和 CR 在同一个 namespace，权限管理简单

### Q2: 如何验证 namespace 配置？

```bash
# 1. 查看 API 服务日志
kubectl logs -n <your-namespace> -l app=rbd-pipeline-api | grep "Kubernetes Namespace"

# 输出示例：
# Kubernetes Namespace: liushuixian

# 2. 查看 Workflow CR 创建位置
kubectl get workflows -n <your-namespace>

# 3. 运行诊断脚本
bash deploy/diagnose.sh
```

### Q3: 能否指定不同的 namespace？

**A:** 不建议。设计上 Workflow CR 应该和 API 服务在同一 namespace，原因：
1. 简化 RBAC 配置
2. 避免跨 namespace 权限问题
3. 更好的隔离性

如果确实需要，可以修改代码：
```go
// 不推荐：硬编码 namespace
config.Kubernetes.Namespace = "target-namespace"
```

### Q4: Operator 需要部署在哪里？

**选项 1：同一 namespace（推荐）**
```bash
# Operator 和 API 服务在同一 namespace
kubectl apply -f operator/deploy/deployment.yaml -n liushuixian
```

**选项 2：独立 namespace + ClusterRole**
```bash
# Operator 在单独的 namespace，使用 ClusterRole 监听所有 namespace
kubectl apply -f operator/deploy/deployment.yaml -n rbd-system
```

## 迁移指南

### 从旧配置迁移（rbd-pipeline namespace）

如果之前使用固定的 `rbd-pipeline` namespace：

**步骤 1：确认当前 API 服务位置**
```bash
kubectl get pods -A -l app=rbd-pipeline-api
```

**步骤 2：更新 RBAC**
```bash
bash deploy/fix-rbac.sh <current-namespace>
```

**步骤 3：重启 API 服务**
```bash
kubectl rollout restart deployment/rbd-pipeline-api -n <current-namespace>
```

**步骤 4：验证**
```bash
# 测试创建 Workflow
curl -X POST http://api-url/api/v1/workflows/templates/{uuid}/execute

# 检查 CR 位置
kubectl get workflows -n <current-namespace>
```

**步骤 5：清理旧 namespace（可选）**
```bash
# 如果不再需要 rbd-pipeline namespace
kubectl delete namespace rbd-pipeline
```

## 总结

✅ **推荐配置：**
- API 服务部署在你的业务 namespace（如 `liushuixian`）
- Workflow CR 自动创建在相同 namespace
- 使用 ClusterRole + ClusterRoleBinding 配置权限
- Operator 使用 ClusterRole 监听所有 namespace 的 Workflow CR

✅ **优势：**
- 无需创建额外的 `rbd-pipeline` namespace
- 简化权限配置
- 更好的多租户隔离
- 符合 Kubernetes 最佳实践
