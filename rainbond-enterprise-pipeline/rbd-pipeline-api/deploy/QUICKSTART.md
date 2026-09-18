# 快速开始指南

本指南帮助你在 5 分钟内完成 RBD Pipeline API 的部署。

## 前提条件

- Kubernetes 集群（已部署 Workflow CRD 和 Operator）
- kubectl 命令行工具
- API 服务镜像已构建

## 快速部署（3 步）

### 步骤 1：准备 namespace

```bash
# 在你想要的 namespace 部署（例如 liushuixian）
export NAMESPACE=liushuixian

# 如果 namespace 不存在，创建它
kubectl create namespace $NAMESPACE
```

### 步骤 2：配置 RBAC

```bash
cd deploy

# 一键修复 RBAC 权限
bash fix-rbac.sh $NAMESPACE
```

这个脚本会：
- ✅ 创建 ClusterRole（如果不存在）
- ✅ 创建 ServiceAccount：`rbd-pipeline-api`
- ✅ 创建 ClusterRoleBinding：绑定权限
- ✅ 验证权限配置

### 步骤 3：部署 API 服务

```bash
# 创建数据库密钥
kubectl create secret generic rbd-pipeline-db-secret \
  --from-literal=password='your-password' \
  -n $NAMESPACE

# 部署 API 服务
kubectl apply -f deployment.yaml -n $NAMESPACE
```

**重要：** 确保 deployment.yaml 中设置了正确的 ServiceAccount：
```yaml
spec:
  template:
    spec:
      serviceAccountName: rbd-pipeline-api  # 必须设置
```

## 验证部署

### 1. 检查 Pod 状态
```bash
kubectl get pods -n $NAMESPACE -l app=rbd-pipeline-api
```

期望输出：
```
NAME                                READY   STATUS    RESTARTS   AGE
rbd-pipeline-api-xxxxxxxxxx-xxxxx   1/1     Running   0          30s
```

### 2. 查看日志
```bash
kubectl logs -n $NAMESPACE -l app=rbd-pipeline-api | grep "Kubernetes Namespace"
```

应该看到：
```json
{"level":"info","msg":"Kubernetes Namespace: liushuixian","time":"..."}
```

### 3. 测试 API
```bash
# Port-forward 到本地
kubectl port-forward -n $NAMESPACE svc/rbd-pipeline-api 8080:8080

# 测试健康检查
curl http://localhost:8080/health

# 测试创建 Workflow（使用 Postman 或 curl）
curl -X POST http://localhost:8080/api/v1/workflows/templates/{uuid}/execute
```

### 4. 检查 Workflow CR
```bash
# Workflow CR 应该创建在相同 namespace
kubectl get workflows -n $NAMESPACE
```

## 故障排查

### 问题：权限错误

**错误信息：**
```
cannot create resource "workflows" in API group "workflow.rainbond.io"
```

**解决：**
```bash
# 运行诊断脚本
bash diagnose.sh

# 根据提示修复问题
bash fix-rbac.sh $NAMESPACE

# 重启 API 服务
kubectl rollout restart deployment/rbd-pipeline-api -n $NAMESPACE
```

### 问题：Pod 使用 default ServiceAccount

**检查：**
```bash
kubectl get pod <pod-name> -n $NAMESPACE -o jsonpath='{.spec.serviceAccountName}'
```

**如果输出是 `default`，修复：**
```bash
# 更新 Deployment
kubectl patch deployment rbd-pipeline-api -n $NAMESPACE \
  -p '{"spec":{"template":{"spec":{"serviceAccountName":"rbd-pipeline-api"}}}}'
```

### 问题：找不到 Workflow CRD

**错误信息：**
```
no matches for kind "Workflow"
```

**解决：**
```bash
# 先部署 Operator（Operator 会自动安装 CRD）
# 或手动安装 CRD
kubectl apply -f ../rbd-pipeline-operator/config/crd/bases/workflow.rainbond.io_workflows.yaml
```

## 完整配置示例

### deployment.yaml 示例（关键配置）

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: rbd-pipeline-api
  namespace: liushuixian  # 你的 namespace
spec:
  replicas: 2
  template:
    spec:
      serviceAccountName: rbd-pipeline-api  # ⭐ 必须设置
      containers:
      - name: api
        image: rbd-pipeline-api:latest
        env:
        - name: KUBERNETES_NAMESPACE        # ⭐ 自动注入
          valueFrom:
            fieldRef:
              fieldPath: metadata.namespace
        - name: DATABASE_HOST
          value: "mysql-service"
        - name: DATABASE_PASSWORD
          valueFrom:
            secretKeyRef:
              name: rbd-pipeline-db-secret
              key: password
```

## 下一步

✅ 部署完成后，你可以：

1. **导入 Postman 集合**
   ```bash
   # 导入 postman_collection.json
   # 配置环境变量 baseUrl
   ```

2. **创建流水线模板**
   ```bash
   POST /api/v1/workflows/templates
   ```

3. **执行流水线**
   ```bash
   POST /api/v1/workflows/templates/{uuid}/execute
   ```

4. **查看执行状态**
   ```bash
   GET /api/v1/workflows/executions/{executionId}
   ```

## 常用命令

```bash
# 查看所有 Workflow CR
kubectl get workflows -n $NAMESPACE

# 查看 Workflow 详情
kubectl describe workflow <name> -n $NAMESPACE

# 查看 API 日志
kubectl logs -n $NAMESPACE -l app=rbd-pipeline-api -f

# 重启 API 服务
kubectl rollout restart deployment/rbd-pipeline-api -n $NAMESPACE

# 删除所有 Workflow CR
kubectl delete workflows --all -n $NAMESPACE
```

## 进阶配置

### 使用外部数据库

```yaml
env:
- name: DATABASE_HOST
  value: "mysql.prod.svc.cluster.local"
- name: DATABASE_PORT
  value: "3306"
- name: DATABASE_NAME
  value: "rbd_pipeline"
```

### 启用 Debug 日志

```yaml
env:
- name: LOG_LEVEL
  value: "debug"
```

### 配置资源限制

```yaml
resources:
  requests:
    cpu: 200m
    memory: 256Mi
  limits:
    cpu: 1000m
    memory: 1Gi
```

## 需要帮助？

- 📖 查看 [完整部署文档](README.md)
- 📖 查看 [Namespace 说明](NAMESPACE.md)
- 🔧 运行 [诊断脚本](diagnose.sh)
- 🔧 使用 [修复脚本](fix-rbac.sh)
