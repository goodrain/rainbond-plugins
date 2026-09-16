# Rainbond 灾难恢复系统 - 部署示例

## 环境变量配置

### 必需的环境变量

```bash
# 排除的命名空间列表（逗号分隔）
# 重要：必须包含备份恢复插件自己所在的命名空间！
export EXCLUDE_NAMESPACES="backup-system,kube-system,kube-public,kube-node-lease,default"

# 数据库配置
export PLUGIN_DB_HOST="mysql-host"
export PLUGIN_DB_PORT="3306"
export PLUGIN_DB_USER="root"
export PLUGIN_DB_PASSWORD="password"
export PLUGIN_DB_NAME="backup_recovery"

export CONSOLE_DB_HOST="console-mysql-host"
export CONSOLE_DB_PORT="3306"
export CONSOLE_DB_USER="root"
export CONSOLE_DB_PASSWORD="password"
export CONSOLE_DB_NAME="console"

export REGION_DB_HOST="region-mysql-host"
export REGION_DB_PORT="3306"
export REGION_DB_USER="root"
export REGION_DB_PASSWORD="password"
export REGION_DB_NAME="region"
```

## Kubernetes 部署示例

### 1. 创建专用命名空间

```yaml
apiVersion: v1
kind: Namespace
metadata:
  name: backup-system
  labels:
    name: backup-system
```

### 2. 创建 ConfigMap（可选）

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: rainbond-recovery-config
  namespace: backup-system
data:
  # 排除的命名空间
  exclude-namespaces: "backup-system,kube-system,kube-public,kube-node-lease,default,monitoring"
```

### 3. 创建 Secret（数据库密码）

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: rainbond-recovery-db
  namespace: backup-system
type: Opaque
stringData:
  plugin-db-password: "your-plugin-db-password"
  console-db-password: "your-console-db-password"
  region-db-password: "your-region-db-password"
  encryption-key: "your-32-char-encryption-key!!"  # 用于加密 S3 密钥
```

### 4. 创建 Deployment

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: rainbond-recovery
  namespace: backup-system
  labels:
    app: rainbond-recovery
spec:
  replicas: 1
  selector:
    matchLabels:
      app: rainbond-recovery
  template:
    metadata:
      labels:
        app: rainbond-recovery
    spec:
      serviceAccountName: rainbond-recovery
      containers:
      - name: rainbond-recovery
        image: rainbond/rainbond-recovery:latest
        imagePullPolicy: Always
        ports:
        - name: http
          containerPort: 8080
          protocol: TCP
        env:
        # K8s 配置 - 排除命名空间
        - name: EXCLUDE_NAMESPACES
          valueFrom:
            configMapKeyRef:
              name: rainbond-recovery-config
              key: exclude-namespaces
              optional: true
          # 或直接设置
          # value: "backup-system,kube-system,kube-public,kube-node-lease"

        # Plugin 数据库配置
        - name: PLUGIN_DB_HOST
          value: "mysql-service.database.svc.cluster.local"
        - name: PLUGIN_DB_PORT
          value: "3306"
        - name: PLUGIN_DB_USER
          value: "backup_user"
        - name: PLUGIN_DB_PASSWORD
          valueFrom:
            secretKeyRef:
              name: rainbond-recovery-db
              key: plugin-db-password
        - name: PLUGIN_DB_NAME
          value: "backup_recovery"

        # Console 数据库配置
        - name: CONSOLE_DB_HOST
          value: "console-mysql.rainbond.svc.cluster.local"
        - name: CONSOLE_DB_PORT
          value: "3306"
        - name: CONSOLE_DB_USER
          value: "console"
        - name: CONSOLE_DB_PASSWORD
          valueFrom:
            secretKeyRef:
              name: rainbond-recovery-db
              key: console-db-password
        - name: CONSOLE_DB_NAME
          value: "console"

        # Region 数据库配置
        - name: REGION_DB_HOST
          value: "region-mysql.rainbond.svc.cluster.local"
        - name: REGION_DB_PORT
          value: "3306"
        - name: REGION_DB_USER
          value: "region"
        - name: REGION_DB_PASSWORD
          valueFrom:
            secretKeyRef:
              name: rainbond-recovery-db
              key: region-db-password
        - name: REGION_DB_NAME
          value: "region"

        # 加密密钥（用于加密 S3 存储配置中的 SecretKey）
        - name: ENCRYPTION_KEY
          valueFrom:
            secretKeyRef:
              name: rainbond-recovery-db
              key: encryption-key

        # 工作目录和上传目录
        - name: WORK_DIR
          value: "/data/work"
        - name: UPLOAD_DIR
          value: "/data/uploads"

        volumeMounts:
        - name: data
          mountPath: /data

        resources:
          limits:
            cpu: "2"
            memory: 2Gi
          requests:
            cpu: "500m"
            memory: 512Mi

        livenessProbe:
          httpGet:
            path: /api/health
            port: 8080
          initialDelaySeconds: 30
          periodSeconds: 10
          timeoutSeconds: 5
          failureThreshold: 3

        readinessProbe:
          httpGet:
            path: /api/health
            port: 8080
          initialDelaySeconds: 10
          periodSeconds: 5
          timeoutSeconds: 3
          failureThreshold: 3

      volumes:
      - name: data
        persistentVolumeClaim:
          claimName: rainbond-recovery-data
```

### 5. 创建 Service

```yaml
apiVersion: v1
kind: Service
metadata:
  name: rainbond-recovery
  namespace: backup-system
  labels:
    app: rainbond-recovery
spec:
  type: ClusterIP
  ports:
  - name: http
    port: 8080
    targetPort: 8080
    protocol: TCP
  selector:
    app: rainbond-recovery
```

### 6. 创建 ServiceAccount 和 RBAC

```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: rainbond-recovery
  namespace: backup-system
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: rainbond-recovery
rules:
# 读取和恢复所有资源的权限
- apiGroups: [""]
  resources:
  - namespaces
  - pods
  - services
  - configmaps
  - secrets
  - persistentvolumes
  - persistentvolumeclaims
  verbs: ["get", "list", "watch", "create", "update", "patch", "delete", "deletecollection"]

- apiGroups: ["apps"]
  resources:
  - deployments
  - statefulsets
  - daemonsets
  - replicasets
  verbs: ["get", "list", "watch", "create", "update", "patch", "delete", "deletecollection"]

- apiGroups: ["batch"]
  resources:
  - jobs
  - cronjobs
  verbs: ["get", "list", "watch", "create", "update", "patch", "delete", "deletecollection"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: rainbond-recovery
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: rainbond-recovery
subjects:
- kind: ServiceAccount
  name: rainbond-recovery
  namespace: backup-system
```

### 7. 创建 PVC（用于临时文件存储）

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: rainbond-recovery-data
  namespace: backup-system
spec:
  accessModes:
  - ReadWriteOnce
  resources:
    requests:
      storage: 50Gi
  storageClassName: standard
```

### 8. 创建 Ingress（可选）

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: rainbond-recovery
  namespace: backup-system
  annotations:
    kubernetes.io/ingress.class: nginx
    cert-manager.io/cluster-issuer: letsencrypt-prod
spec:
  tls:
  - hosts:
    - backup.example.com
    secretName: rainbond-recovery-tls
  rules:
  - host: backup.example.com
    http:
      paths:
      - path: /
        pathType: Prefix
        backend:
          service:
            name: rainbond-recovery
            port:
              number: 8080
```

## 一键部署脚本

```bash
#!/bin/bash

# 设置命名空间
NAMESPACE="backup-system"

# 创建命名空间
kubectl create namespace $NAMESPACE --dry-run=client -o yaml | kubectl apply -f -

# 创建 Secret
cat <<EOF | kubectl apply -f -
apiVersion: v1
kind: Secret
metadata:
  name: rainbond-recovery-db
  namespace: $NAMESPACE
type: Opaque
stringData:
  plugin-db-password: "${PLUGIN_DB_PASSWORD}"
  console-db-password: "${CONSOLE_DB_PASSWORD}"
  region-db-password: "${REGION_DB_PASSWORD}"
  encryption-key: "${ENCRYPTION_KEY}"
EOF

# 创建 ConfigMap
cat <<EOF | kubectl apply -f -
apiVersion: v1
kind: ConfigMap
metadata:
  name: rainbond-recovery-config
  namespace: $NAMESPACE
data:
  exclude-namespaces: "$NAMESPACE,kube-system,kube-public,kube-node-lease,default"
EOF

# 应用所有其他资源
kubectl apply -f deploy/ -n $NAMESPACE

echo "Deployment completed!"
echo "Check status: kubectl get pods -n $NAMESPACE"
```

## 验证部署

```bash
# 检查 Pod 状态
kubectl get pods -n backup-system

# 检查日志
kubectl logs -f deployment/rainbond-recovery -n backup-system

# 检查服务
kubectl get svc -n backup-system

# 测试健康检查
kubectl port-forward -n backup-system svc/rainbond-recovery 8080:8080

# 在另一个终端测试
curl http://localhost:8080/api/health
```

## 重要注意事项

### 1. 排除命名空间配置

**必须将备份恢复插件所在的命名空间添加到排除列表！**

```bash
# 错误示例（没有排除 backup-system）
EXCLUDE_NAMESPACES="kube-system,kube-public"

# 正确示例
EXCLUDE_NAMESPACES="backup-system,kube-system,kube-public,kube-node-lease"
```

如果不排除，会导致：
- 备份时包含插件自己的资源
- **恢复时删除正在运行的备份插件，导致恢复中断**

### 2. RBAC 权限

备份恢复插件需要集群级别的权限来：
- 读取所有命名空间的资源
- 删除和创建资源（恢复时）
- 操作 PV 和 PVC

### 3. 存储配置

- 工作目录需要足够的空间存储临时备份文件
- 建议至少 50GB 的 PVC 用于临时文件
- S3 存储用于长期保存备份

### 4. 数据库连接

- Plugin DB：存储备份恢复元数据
- Console DB：Rainbond 控制台数据库（只读）
- Region DB：Rainbond Region 数据库（只读）

### 5. 加密密钥

`ENCRYPTION_KEY` 用于加密 S3 存储配置中的 `SecretKey`，必须是 32 字符的字符串。

生成方法：
```bash
# 生成随机 32 字符密钥
openssl rand -base64 24
```

## Helm Chart（未来支持）

```bash
# 添加 Helm 仓库
helm repo add rainbond https://charts.rainbond.com
helm repo update

# 安装
helm install rainbond-recovery rainbond/rainbond-recovery \
  --namespace backup-system \
  --create-namespace \
  --set excludeNamespaces="backup-system\,kube-system\,kube-public\,kube-node-lease" \
  --set database.plugin.host="mysql-host" \
  --set database.plugin.password="password" \
  --set database.console.host="console-mysql-host" \
  --set database.console.password="password" \
  --set database.region.host="region-mysql-host" \
  --set database.region.password="password"
```

## 故障排除

### Pod 无法启动

```bash
# 检查 Pod 事件
kubectl describe pod -n backup-system -l app=rainbond-recovery

# 检查日志
kubectl logs -n backup-system -l app=rainbond-recovery --tail=100
```

### 数据库连接失败

```bash
# 测试数据库连接
kubectl run -it --rm mysql-test --image=mysql:8.0 --restart=Never -n backup-system -- \
  mysql -h $DB_HOST -u $DB_USER -p$DB_PASSWORD -e "SELECT 1"
```

### K8s API 权限不足

```bash
# 检查 ServiceAccount 权限
kubectl auth can-i list pods --all-namespaces \
  --as=system:serviceaccount:backup-system:rainbond-recovery
```

## 监控和告警

建议配置：
- Prometheus 监控指标
- 备份成功/失败告警
- 存储空间告警
- 数据库连接告警

## 更新升级

```bash
# 更新镜像
kubectl set image deployment/rainbond-recovery \
  rainbond-recovery=rainbond/rainbond-recovery:v2.0 \
  -n backup-system

# 查看滚动更新状态
kubectl rollout status deployment/rainbond-recovery -n backup-system

# 回滚
kubectl rollout undo deployment/rainbond-recovery -n backup-system
```
