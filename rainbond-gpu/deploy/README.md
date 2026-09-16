# Kubernetes 部署指南

## 快速开始

使用 ServiceAccount 方式部署（推荐），无需配置文件：

```bash
# 1. 部署 RBAC 权限
kubectl apply -f rbac.yaml

# 2. 部署应用
kubectl apply -f deployment.yaml

# 3. 验证部署
kubectl get pods -n rainbond-system
kubectl logs -f -n rainbond-system deployment/rainbond-gpu
```

## 文件说明

### rbac.yaml
定义 Kubernetes RBAC 权限：
- **ServiceAccount**: `rainbond-gpu`
- **ClusterRole**: 包含访问 Pod、ConfigMap、Node、Deployment 等资源的权限
- **ClusterRoleBinding**: 将权限绑定到 ServiceAccount

### deployment.yaml
应用部署清单：
- **Namespace**: `rainbond-system`
- **Deployment**: 单副本部署（可根据需要调整）
- **Service**: ClusterIP 服务，端口 8080
- **环境变量**: 可配置服务器、数据库等参数

## 配置说明

### 使用默认配置（推荐）

应用会使用以下默认值：
- **服务地址**: 0.0.0.0:8080
- **数据库**: SQLite（/app/data/rainbond-gpu.db）
- **Kubernetes**: In-cluster config（自动使用 ServiceAccount）

无需任何额外配置即可运行。

### 自定义配置

#### 方式一：环境变量（推荐）

编辑 `deployment.yaml`，在 `env` 部分添加或修改环境变量：

```yaml
env:
  - name: SERVER_PORT
    value: "9090"
  - name: DB_TYPE
    value: "mysql"
  - name: MYSQL_HOST
    value: "mysql.default.svc.cluster.local"
  - name: MYSQL_USER
    valueFrom:
      secretKeyRef:
        name: mysql-secret
        key: username
  - name: MYSQL_PASSWORD
    valueFrom:
      secretKeyRef:
        name: mysql-secret
        key: password
```

#### 方式二：配置文件

1. 创建 ConfigMap：
```bash
kubectl create configmap rainbond-gpu-config \
  --from-file=config.yaml=../config/config.yaml \
  -n rainbond-system
```

2. 修改 `deployment.yaml`，取消注释配置文件相关部分

## 权限说明

应用需要以下 Kubernetes API 权限：

| 资源 | 权限 | 用途 |
|-----|-----|-----|
| pods | get, list, watch, update, patch | 监控和修改 Pod |
| pods/exec | create | 执行 Pod 内命令（GPU quota 检查）|
| configmaps | get, list, watch, create, update, patch, delete | 管理 GPU 配置 |
| nodes | get, list, watch | 获取节点 GPU 信息 |
| deployments | get, list, watch, update, patch | GPU 自动配置 |
| statefulsets | get, list, watch, update, patch | GPU 自动配置 |
| events | create, patch | 记录事件（可选）|

## 高可用部署

### 多副本部署

编辑 `deployment.yaml`：

```yaml
spec:
  replicas: 3  # 增加副本数
```

**注意**：多副本部署需要使用 MySQL 数据库（SQLite 不支持并发写入）。

### 使用 MySQL

```yaml
env:
  - name: DB_TYPE
    value: "mysql"
  - name: MYSQL_HOST
    value: "mysql.default.svc.cluster.local"
  - name: MYSQL_PORT
    value: "3306"
  - name: MYSQL_USER
    value: "rainbond"
  - name: MYSQL_PASSWORD
    valueFrom:
      secretKeyRef:
        name: mysql-secret
        key: password
  - name: MYSQL_DBNAME
    value: "rainbond_gpu"
```

## 访问服务

### 集群内访问

```bash
http://rainbond-gpu.rainbond-system.svc.cluster.local:8080
```

### 端口转发（测试）

```bash
kubectl port-forward -n rainbond-system svc/rainbond-gpu 8080:8080
curl http://localhost:8080/health
```

### Ingress（生产环境）

创建 Ingress 资源：

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: rainbond-gpu
  namespace: rainbond-system
spec:
  rules:
    - host: rainbond-gpu.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: rainbond-gpu
                port:
                  number: 8080
```

## 故障排查

### 查看日志

```bash
kubectl logs -f -n rainbond-system deployment/rainbond-gpu
```

### 检查权限

```bash
# 检查 ServiceAccount
kubectl get sa rainbond-gpu -n rainbond-system

# 检查 ClusterRole
kubectl get clusterrole rainbond-gpu

# 检查 ClusterRoleBinding
kubectl get clusterrolebinding rainbond-gpu
```

### 测试 API 访问

```bash
# 进入 Pod
kubectl exec -it -n rainbond-system deployment/rainbond-gpu -- sh

# 测试 API
wget -qO- http://localhost:8080/health
```

## 卸载

```bash
kubectl delete -f deployment.yaml
kubectl delete -f rbac.yaml
```

## 更多信息

详细文档请参考：[../docs/deployment.md](../docs/deployment.md)
