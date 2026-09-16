# RBD Pipeline Operator 部署指南

## 快速部署

### 方式一：使用部署脚本（推荐）

```bash
cd deploy
bash deploy.sh
```

部署脚本会按以下顺序自动完成所有步骤：
1. 创建 Namespace
2. 安装 Workflow CRD
3. 创建 ServiceAccount
4. 配置 RBAC (ClusterRole + ClusterRoleBinding)
5. 部署 Operator

### 方式二：手动部署

```bash
# 1. 创建 Namespace
kubectl create namespace rbd-pipeline

# 2. 安装 CRD
kubectl apply -f ../config/crd/bases/workflow.rainbond.io_workflows.yaml

# 等待 CRD 建立
kubectl wait --for condition=established --timeout=60s crd/workflows.workflow.rainbond.io

# 3. 创建 ServiceAccount
kubectl apply -f ../config/rbac/service_account.yaml

# 4. 创建 RBAC
kubectl apply -f ../config/rbac/role.yaml
kubectl apply -f ../config/rbac/role_binding.yaml

# 5. 部署 Operator
kubectl apply -f ../config/manager/deployment.yaml
```

## 故障排查

### 问题 1: Informer 同步超时

**错误信息：**
```
ERROR controller-runtime.source.EventHandler failed to get informer from cache
{"error": "Timeout: failed waiting for *v1.Job Informer to sync"}
```

或

```
ERROR setup problem running manager
{"error": "failed to wait for workflow caches to sync: timed out waiting for cache to be synced for Kind *v1alpha1.Workflow"}
```

**可能原因和解决方案：**

#### 1. CRD 未安装或未完全建立

**检查：**
```bash
# 检查 CRD 是否存在
kubectl get crd workflows.workflow.rainbond.io

# 检查 CRD 状态
kubectl get crd workflows.workflow.rainbond.io -o jsonpath='{.status.conditions[?(@.type=="Established")].status}'
```

**解决：**
```bash
# 安装 CRD
kubectl apply -f ../config/crd/bases/workflow.rainbond.io_workflows.yaml

# 等待 CRD 建立
kubectl wait --for condition=established --timeout=60s crd/workflows.workflow.rainbond.io
```

#### 2. RBAC 权限不足

**检查：**
```bash
# 检查 ServiceAccount 是否存在
kubectl get sa rbd-pipeline-operator -n rbd-pipeline

# 检查 ClusterRole 是否存在
kubectl get clusterrole rbd-pipeline-operator

# 检查 ClusterRoleBinding 是否存在
kubectl get clusterrolebinding rbd-pipeline-operator

# 测试权限（以 ServiceAccount 身份）
kubectl auth can-i list workflows.workflow.rainbond.io --as=system:serviceaccount:rbd-pipeline:rbd-pipeline-operator
kubectl auth can-i list jobs.batch --as=system:serviceaccount:rbd-pipeline:rbd-pipeline-operator
```

**解决：**
```bash
# 重新应用 RBAC 配置
kubectl apply -f ../config/rbac/service_account.yaml
kubectl apply -f ../config/rbac/role.yaml
kubectl apply -f ../config/rbac/role_binding.yaml

# 重启 Operator
kubectl rollout restart deployment/rbd-pipeline-operator -n rbd-pipeline
```

#### 3. Deployment 配置错误

**检查：**
```bash
# 检查 Deployment 的 ServiceAccount
kubectl get deployment rbd-pipeline-operator -n rbd-pipeline -o jsonpath='{.spec.template.spec.serviceAccountName}'
```

**期望输出：** `rbd-pipeline-operator`

**解决：**
确保 deployment.yaml 中设置了正确的 ServiceAccount：
```yaml
spec:
  template:
    spec:
      serviceAccountName: rbd-pipeline-operator
```

### 使用诊断脚本

运行自动诊断脚本检查所有配置：

```bash
bash diagnose.sh
```

诊断脚本会检查：
- Namespace 是否存在
- Workflow CRD 是否安装
- ServiceAccount 是否存在
- ClusterRole 是否存在且权限正确
- ClusterRoleBinding 是否正确绑定
- Operator Pod 状态

## 查看日志

```bash
# 查看 Operator 日志
kubectl logs -n rbd-pipeline -l app=rbd-pipeline-operator -f

# 查看最近 50 行日志
kubectl logs -n rbd-pipeline -l app=rbd-pipeline-operator --tail=50

# 查看之前的 Pod 日志（如果 Pod 重启过）
kubectl logs -n rbd-pipeline -l app=rbd-pipeline-operator --previous
```

## 验证部署

创建测试 Workflow CR：

```bash
cat <<EOF | kubectl apply -f -
apiVersion: workflow.rainbond.io/v1alpha1
kind: Workflow
metadata:
  name: test-workflow
  namespace: rbd-pipeline
spec:
  name: "测试流水线"
  description: "用于验证 Operator 部署"
  cancelled: false
  stages:
    - name: "测试阶段"
      taskLayout: serial
      tasks:
        - type: test
          name: "测试任务"
          config:
            message: "Hello World"
EOF
```

检查 Workflow 状态：

```bash
# 查看 Workflow
kubectl get workflows -n rbd-pipeline

# 查看详细信息
kubectl describe workflow test-workflow -n rbd-pipeline

# 查看 Executor Job
kubectl get jobs -n rbd-pipeline -l workflow-name=test-workflow
```

清理测试资源：

```bash
kubectl delete workflow test-workflow -n rbd-pipeline
```

## 卸载

```bash
# 删除 Operator
kubectl delete -f ../config/manager/deployment.yaml

# 删除 RBAC
kubectl delete -f ../config/rbac/role_binding.yaml
kubectl delete -f ../config/rbac/role.yaml
kubectl delete -f ../config/rbac/service_account.yaml

# 删除 CRD（会删除所有 Workflow CR）
kubectl delete -f ../config/crd/bases/workflow.rainbond.io_workflows.yaml

# 删除 Namespace
kubectl delete namespace rbd-pipeline
```

## 常见配置

### 修改 Executor 镜像

编辑 deployment.yaml 中的环境变量：

```yaml
env:
- name: EXECUTOR_IMAGE
  value: "your-registry/rbd-pipeline-executor:your-tag"
- name: EXECUTOR_IMAGE_PULL_POLICY
  value: "Always"  # 或 "IfNotPresent"
```

然后重新应用：

```bash
kubectl apply -f ../config/manager/deployment.yaml
kubectl rollout restart deployment/rbd-pipeline-operator -n rbd-pipeline
```

### 启用 Leader Election

如果要运行多个 Operator 副本（高可用），需要启用 Leader Election：

编辑 deployment.yaml：

```yaml
args:
- --leader-elect=true  # 修改为 true
```

调整副本数：

```yaml
spec:
  replicas: 2  # 或更多
```

### 调整资源限制

编辑 deployment.yaml 中的 resources：

```yaml
resources:
  requests:
    cpu: 200m      # 根据实际情况调整
    memory: 256Mi
  limits:
    cpu: 1000m
    memory: 1Gi
```

## 监控指标

Operator 暴露 Prometheus 指标在端口 8080：

```bash
kubectl port-forward -n rbd-pipeline deployment/rbd-pipeline-operator 8080:8080
curl http://localhost:8080/metrics
```

## 健康检查

Operator 提供健康检查端点：

```bash
kubectl port-forward -n rbd-pipeline deployment/rbd-pipeline-operator 8081:8081

# Liveness
curl http://localhost:8081/healthz

# Readiness
curl http://localhost:8081/readyz
```
