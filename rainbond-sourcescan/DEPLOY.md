# Rainbond SourceScan 部署指南

本文档介绍如何在 Kubernetes 集群中部署 rainbond-sourcescan 服务。

## 前置条件

1. **Kubernetes 集群**（v1.20+）
2. **kubectl** 命令行工具已配置
3. **SonarQube** 实例已部署并运行
4. **Rainbond MQ** 服务已部署（rbd-mq）
5. **Docker** 用于构建镜像

## 部署步骤

### 1. 构建 Docker 镜像

```bash
# 方式1：使用构建脚本（推荐）
./build.sh -t v1.0.0

# 方式2：手动构建
docker build -t rainbond/rainbond-sourcescan:v1.0.0 .

# 如果需要推送到私有仓库
./build.sh -t v1.0.0 -r your-registry.com -p
```

### 2. 修改配置

编辑 `deploy/kubernetes/deployment.yaml`：

#### 2.1 更新 Secret（必须）

修改 SonarQube 配置：

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: rainbond-sourcescan-secret
  namespace: rbd-system
type: Opaque
stringData:
  SONARQUBE_URL: "http://your-sonarqube-url:9000"  # 修改为实际地址
  SONARQUBE_TOKEN: "your-real-token-here"           # 修改为实际 Token
```

#### 2.2 更新 ConfigMap（可选）

如果需要修改默认配置：

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: rainbond-sourcescan-config
  namespace: rbd-system
data:
  MQ_ADDRESS: "rbd-mq.rbd-system.svc.cluster.local:6300"  # MQ 地址
  SOURCE_BASE_DIR: "/source-code"                          # 源码存储目录
  JOB_TIMEOUT: "30"                                        # Job 超时时间（分钟）
  # ... 其他配置
```

#### 2.3 更新镜像地址

```yaml
spec:
  template:
    spec:
      containers:
        - name: rainbond-sourcescan
          image: rainbond/rainbond-sourcescan:v1.0.0  # 修改为实际镜像地址
```

#### 2.4 存储配置（重要）

如果使用 LocalPath 存储类：

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: source-code-pvc
  namespace: rbd-system
spec:
  storageClassName: local-path  # 取消注释并指定存储类
  accessModes:
    - ReadWriteOnce
  resources:
    requests:
      storage: 50Gi
```

### 3. 部署到 Kubernetes

```bash
# 应用所有配置
kubectl apply -f deploy/kubernetes/deployment.yaml

# 检查部署状态
kubectl get pods -n rbd-system -l app=rainbond-sourcescan

# 查看日志
kubectl logs -f -n rbd-system deployment/rainbond-sourcescan
```

### 4. 验证部署

```bash
# 检查 Pod 状态
kubectl get pods -n rbd-system -l app=rainbond-sourcescan

# 检查服务
kubectl get svc -n rbd-system rainbond-sourcescan

# 测试健康检查（在集群内）
kubectl run -it --rm debug --image=busybox --restart=Never -n rbd-system -- \
  wget -O- http://rainbond-sourcescan:8080/health
```

### 5. 配置 Chaos 集成

在 Rainbond Chaos 组件中添加启动参数：

```bash
--source-scan-url=http://rainbond-sourcescan.rbd-system.svc.cluster.local:8080
```

或修改 Chaos Deployment：

```yaml
spec:
  template:
    spec:
      containers:
        - name: chaos
          args:
            - --source-scan-url=http://rainbond-sourcescan.rbd-system.svc.cluster.local:8080
```

## 常见问题

### 1. Pod 无法启动

**检查日志**：
```bash
kubectl logs -n rbd-system deployment/rainbond-sourcescan
kubectl describe pod -n rbd-system -l app=rainbond-sourcescan
```

**常见原因**：
- SonarQube 连接失败：检查 `SONARQUBE_URL` 和 `SONARQUBE_TOKEN`
- MQ 连接失败：检查 `MQ_ADDRESS` 配置
- PVC 挂载失败：检查存储类和 PVC 状态

### 2. Job 创建失败

**检查 RBAC 权限**：
```bash
kubectl get role rainbond-sourcescan -n rbd-system
kubectl get rolebinding rainbond-sourcescan -n rbd-system
```

**检查 ServiceAccount**：
```bash
kubectl get sa rainbond-sourcescan -n rbd-system
```

### 3. 源码拉取失败

**检查 PVC 挂载**：
```bash
kubectl get pvc -n rbd-system source-code-pvc
kubectl describe pvc -n rbd-system source-code-pvc
```

**检查目录权限**：
```bash
kubectl exec -it -n rbd-system deployment/rainbond-sourcescan -- ls -la /source-code
```

### 4. LocalPath 存储问题

如果使用 LocalPath 存储类，确保：
1. `USE_NODE_AFFINITY=true`（默认已开启）
2. Deployment 和扫描 Job 在同一节点运行
3. 检查节点亲和性配置

### 5. SonarQube 扫描失败

**检查扫描 Job 日志**：
```bash
# 列出扫描 Job
kubectl get jobs -n rbd-system -l app=source-scan

# 查看 Job 日志
kubectl logs -n rbd-system job/sonar-scan-<component-id>
```

## 环境变量说明

| 变量名 | 说明 | 默认值 | 必填 |
|--------|------|--------|------|
| SERVER_PORT | HTTP 服务端口 | 8080 | 否 |
| DB_TYPE | 数据库类型 | sqlite | 否 |
| DB_DSN | 数据库连接字符串 | /app/data/sourcescan.db | 否 |
| SONARQUBE_URL | SonarQube 服务地址 | - | **是** |
| SONARQUBE_TOKEN | SonarQube Token | - | **是** |
| MQ_ADDRESS | MQ 服务地址 | rbd-mq...:6300 | **是** |
| MQ_TOPIC | MQ Topic 名称 | source-scan | 否 |
| SOURCE_BASE_DIR | 源码存储目录 | /source-code | 否 |
| SOURCE_PVC_NAME | 源码 PVC 名称 | source-code-pvc | 否 |
| K8S_NAMESPACE | K8s 命名空间 | rbd-system | 否 |
| SCANNER_IMAGE | 扫描器镜像 | sonarsource/sonar-scanner-cli:latest | 否 |
| JOB_TIMEOUT | Job 超时时间（分钟） | 30 | 否 |
| USE_NODE_AFFINITY | 是否使用节点亲和性 | true | 否 |

## 监控和维护

### 查看服务状态

```bash
# 检查 Pod 运行状态
kubectl get pods -n rbd-system -l app=rainbond-sourcescan

# 查看实时日志
kubectl logs -f -n rbd-system deployment/rainbond-sourcescan

# 查看资源使用
kubectl top pod -n rbd-system -l app=rainbond-sourcescan
```

### 清理扫描 Job

扫描 Job 会自动清理（TTL 1 小时），也可以手动清理：

```bash
# 删除所有已完成的扫描 Job
kubectl delete jobs -n rbd-system -l app=source-scan --field-selector status.successful=1

# 删除所有失败的扫描 Job
kubectl delete jobs -n rbd-system -l app=source-scan --field-selector status.failed=1
```

### 更新服务

```bash
# 更新镜像
kubectl set image deployment/rainbond-sourcescan \
  rainbond-sourcescan=rainbond/rainbond-sourcescan:v1.1.0 \
  -n rbd-system

# 查看滚动更新状态
kubectl rollout status deployment/rainbond-sourcescan -n rbd-system

# 回滚
kubectl rollout undo deployment/rainbond-sourcescan -n rbd-system
```

## 卸载

```bash
# 删除所有资源
kubectl delete -f deploy/kubernetes/deployment.yaml

# 如果需要删除 PVC（会删除所有源码）
kubectl delete pvc -n rbd-system source-code-pvc
```

## 性能调优

### 1. 调整资源限制

根据实际使用情况调整：

```yaml
resources:
  requests:
    memory: "512Mi"
    cpu: "200m"
  limits:
    memory: "2Gi"
    cpu: "2000m"
```

### 2. 调整 Job 超时时间

对于大型项目，增加超时时间：

```yaml
env:
  - name: JOB_TIMEOUT
    value: "60"  # 60 分钟
```

### 3. PVC 存储大小

根据项目数量和大小调整：

```yaml
resources:
  requests:
    storage: 100Gi  # 调整为合适的大小
```

## 安全建议

1. **使用 Secret 存储敏感信息**（已实现）
2. **限制 RBAC 权限**（仅授予必要权限）
3. **使用非 root 用户运行**（已实现）
4. **定期更新镜像**
5. **启用网络策略**（可选）
6. **使用私有镜像仓库**

## 技术支持

如遇到问题，请检查：
1. Pod 日志：`kubectl logs -n rbd-system deployment/rainbond-sourcescan`
2. 事件信息：`kubectl get events -n rbd-system --sort-by=.metadata.creationTimestamp`
3. 资源状态：`kubectl describe deployment -n rbd-system rainbond-sourcescan`
