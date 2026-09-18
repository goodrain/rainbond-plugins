# RBD Pipeline API 部署指南

## 重要说明

**Workflow CR 部署位置：** Workflow CR 会自动创建在 API 服务所在的 namespace 中，无需单独创建 `rbd-pipeline` namespace。

例如：
- API 服务部署在 `liushuixian` namespace → Workflow CR 创建在 `liushuixian`
- API 服务部署在 `production` namespace → Workflow CR 创建在 `production`

这是通过以下机制实现的：
1. Deployment 使用 Kubernetes Downward API 自动注入 `KUBERNETES_NAMESPACE` 环境变量
2. API 服务读取该环境变量确定当前 namespace
3. 创建 Workflow CR 时使用相同的 namespace

## 快速诊断和修复

如果遇到权限问题，使用以下工具快速诊断和修复：

### 诊断脚本
```bash
cd deploy
bash diagnose.sh
```

诊断脚本会自动检测：
- API 服务部署的 namespace
- ServiceAccount 配置
- RBAC 权限
- Workflow CRD 状态

### 快速修复
```bash
# 为你的 namespace 创建正确的 RBAC 配置
bash fix-rbac.sh <your-namespace>

# 示例
bash fix-rbac.sh liushuixian
```

## 部署步骤

### 1. 创建 Namespace

```bash
kubectl create namespace rbd-pipeline
```

**注意：** 如果你要部署到其他 namespace（如 `liushuixian`），请使用对应的 namespace 名称。

### 2. 创建 RBAC 权限

API 服务需要访问 K8s API 来创建和管理 Workflow CR。

#### 方式一：使用快速修复脚本（推荐）
```bash
bash deploy/fix-rbac.sh <your-namespace>
```

#### 方式二：手动应用 RBAC 配置
```bash
kubectl apply -f deploy/rbac.yaml
```

这会创建：
- ServiceAccount: `rbd-pipeline-api`（在 rbd-pipeline 和 liushuixian namespace）
- ClusterRole: `rbd-pipeline-api`（包含 Workflow CR 的读写权限）
- ClusterRoleBinding: 绑定 SA 到 ClusterRole

### 3. 创建数据库密钥（可选）

如果使用外部数据库，创建 Secret 存储密码：

```bash
kubectl create secret generic rbd-pipeline-db-secret \
  --from-literal=password='your-db-password' \
  -n rbd-pipeline
```

### 4. 创建 ConfigMap（可选）

如果需要自定义配置：

```bash
kubectl create configmap rbd-pipeline-api-config \
  --from-file=config.yaml=config/config.yaml \
  -n rbd-pipeline
```

### 5. 部署 API 服务

```bash
kubectl apply -f deploy/deployment.yaml
```

### 6. 验证部署

```bash
# 检查 Pod 状态
kubectl get pods -n rbd-pipeline -l app=rbd-pipeline-api

# 查看日志
kubectl logs -n rbd-pipeline -l app=rbd-pipeline-api

# 测试健康检查
kubectl port-forward -n rbd-pipeline svc/rbd-pipeline-api 8080:8080
curl http://localhost:8080/health
```

## 环境变量配置

API 服务支持以下环境变量（会覆盖配置文件）：

### 数据库配置
- `DATABASE_HOST`: 数据库主机
- `DATABASE_PORT`: 数据库端口
- `DATABASE_USERNAME`: 数据库用户名
- `DATABASE_PASSWORD`: 数据库密码
- `DATABASE_NAME`: 数据库名称

### Kubernetes 配置
- `KUBERNETES_NAMESPACE`: Workflow CR 所在的 namespace（默认从 Pod metadata 读取）

### 日志配置
- `LOG_LEVEL`: 日志级别（debug, info, warn, error）
- `LOG_FORMAT`: 日志格式（json, text）

## 自动检测集群内运行

API 服务会自动检测是否运行在 K8s 集群内：
- 检查 `KUBERNETES_SERVICE_HOST` 环境变量
- 如果存在，自动使用 InClusterConfig（Pod 的 ServiceAccount）
- 如果不存在，使用 kubeconfig 文件（本地开发）

**无需手动配置 `in_cluster` 参数！**

## 故障排查

### 问题 1：权限不足，无法创建 Workflow CR

**错误信息：**
```
failed to create workflow CR: workflows.workflow.rainbond.io is forbidden:
User "system:serviceaccount:liushuixian:default" cannot create resource "workflows"
in API group "workflow.rainbond.io" in the namespace "rbd-pipeline"
```

**原因分析：**
1. API 服务使用的是 `default` ServiceAccount，而不是 `rbd-pipeline-api`
2. 当前 ServiceAccount 没有创建 Workflow CR 的权限

**解决方案：**

#### 步骤 1：运行诊断脚本
```bash
cd deploy
bash diagnose.sh
```

诊断脚本会自动检测你的 API 服务部署在哪个 namespace，并检查权限配置。

#### 步骤 2：修复 RBAC 权限
```bash
# 假设你的 API 服务部署在 liushuixian namespace
bash fix-rbac.sh liushuixian
```

这个脚本会：
- 创建 `rbd-pipeline-api` ServiceAccount
- 创建正确的 ClusterRoleBinding
- 验证权限

#### 步骤 3：更新 Deployment 使用正确的 ServiceAccount

编辑你的 Deployment（如果还没有设置的话）：

```bash
kubectl edit deployment rbd-pipeline-api -n liushuixian
```

确保包含以下配置：
```yaml
spec:
  template:
    spec:
      serviceAccountName: rbd-pipeline-api  # 重要！
      containers:
      - name: api
        # ... 其他配置
```

或者使用 kubectl patch：
```bash
kubectl patch deployment rbd-pipeline-api -n liushuixian \
  -p '{"spec":{"template":{"spec":{"serviceAccountName":"rbd-pipeline-api"}}}}'
```

#### 步骤 4：重启 API 服务
```bash
kubectl rollout restart deployment/rbd-pipeline-api -n liushuixian
```

#### 步骤 5：验证
```bash
# 查看日志
kubectl logs -n liushuixian -l app=rbd-pipeline-api -f

# 测试创建 Workflow（通过 API 或 Postman）
# 应该不再报权限错误
```

### 问题 2：找不到 kubeconfig 文件

**错误日志：**
```
failed to create k8s config: stat /home/rbd/.kube/config: no such file or directory
```

**原因：** API 服务尝试使用 kubeconfig 文件，但应该使用 InClusterConfig

**解决方案：**
1. 确保部署使用了正确的 ServiceAccount：`rbd-pipeline-api`
2. 确保 RBAC 已正确配置
3. API 服务会自动检测 `KUBERNETES_SERVICE_HOST` 环境变量并使用 InClusterConfig

### 问题：权限不足

**错误日志：**
```
workflows.workflow.rainbond.io is forbidden: User "system:serviceaccount:xxx:default" cannot create resource "workflows"
```

**原因：** 使用了错误的 ServiceAccount 或 RBAC 未配置

**解决方案：**
1. 确保 Deployment 指定了 `serviceAccountName: rbd-pipeline-api`
2. 确保已应用 RBAC 配置：`kubectl apply -f deploy/rbac.yaml`
3. 检查 ClusterRoleBinding 是否正确绑定

## 卸载

```bash
kubectl delete -f deploy/deployment.yaml
kubectl delete -f deploy/rbac.yaml
kubectl delete secret rbd-pipeline-db-secret -n rbd-pipeline
kubectl delete namespace rbd-pipeline
```
