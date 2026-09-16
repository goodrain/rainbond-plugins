# Deployment Documentation

Complete deployment guide for rbd-pipeline on Kubernetes.

## Architecture Overview

```
┌─────────────────────────────────────────┐
│         Kubernetes Cluster              │
│                                         │
│  ┌────────────────────────────────┐   │
│  │  Namespace: rbd-pipeline       │   │
│  │                                │   │
│  │  ┌──────────────────────┐     │   │
│  │  │  rbd-pipeline-api    │     │   │
│  │  │  (Deployment x2)     │     │   │
│  │  └──────────────────────┘     │   │
│  │           ▲                    │   │
│  │           │                    │   │
│  │  ┌────────┴──────────────┐    │   │
│  │  │ rbd-pipeline-operator │    │   │
│  │  │ (Deployment x1)       │    │   │
│  │  └───────────────────────┘    │   │
│  │           │                    │   │
│  │           ▼ (creates Jobs)     │   │
│  │  ┌───────────────────────┐    │   │
│  │  │ Executor Pods         │    │   │
│  │  │ (Jobs - dynamic)      │    │   │
│  │  └───────────────────────┘    │   │
│  │                                │   │
│  │  ┌─────────┐  ┌─────────┐    │   │
│  │  │ MySQL   │  │ MinIO   │    │   │
│  │  └─────────┘  └─────────┘    │   │
│  └────────────────────────────────┘   │
└─────────────────────────────────────────┘
```

## Component Images

| Component | Image | Purpose |
|-----------|-------|---------|
| API Service | `rbd-pipeline-api:latest` | RESTful API server |
| Operator | `rbd-pipeline-operator:latest` | Workflow orchestrator |
| Executor | `rbd-pipeline-executor:latest` | Workflow execution engine (Job) |

## Deployment Files Structure

```
rbd-pipeline/
├── deploy/                           # Main deployment directory
│   ├── namespace.yaml                # Namespace definition
│   ├── mysql.yaml                    # MySQL StatefulSet (testing)
│   ├── minio.yaml                    # MinIO Deployment (testing)
│   ├── Makefile                      # Deployment automation
│   └── README.md                     # Deployment guide
│
├── crds/
│   └── workflow.rainbond.io_workflows.yaml  # Workflow CRD
│
├── rbd-pipeline-api/
│   ├── Dockerfile                    # API image build
│   └── deploy/
│       ├── configmap.yaml            # Configuration
│       ├── secret.yaml               # Sensitive data
│       ├── serviceaccount.yaml       # RBAC
│       ├── deployment.yaml           # API deployment
│       ├── service.yaml              # ClusterIP service
│       ├── ingress.yaml              # External access
│       └── kustomization.yaml        # Kustomize overlay
│
├── rbd-pipeline-operator/
│   ├── Dockerfile                    # Operator image build
│   └── config/
│       ├── rbac/
│       │   ├── service_account.yaml  # Operator SA
│       │   ├── role.yaml             # ClusterRole
│       │   ├── role_binding.yaml     # Binding
│       │   └── executor_role.yaml    # Executor RBAC
│       ├── manager/
│       │   ├── deployment.yaml       # Operator deployment
│       │   └── service.yaml          # Metrics service
│       ├── samples/
│       │   ├── workflow_sample.yaml  # Example workflow
│       │   └── workflow_with_approval.yaml
│       └── kustomization.yaml
│
└── rbd-pipeline-executor/
    └── Dockerfile                    # Executor image build
```

## Quick Deployment (Development)

### Using Makefile

```bash
cd deploy/

# Deploy everything (namespace, CRD, MySQL, MinIO, Operator, API)
make deploy-all

# Check status
make status

# View logs
make logs-api
make logs-operator

# Test
make test-workflow
make watch-workflow
```

### Manual Steps

```bash
# 1. Create namespace
kubectl apply -f deploy/namespace.yaml

# 2. Install CRD
kubectl apply -f crds/workflow.rainbond.io_workflows.yaml

# 3. Deploy database (for testing)
kubectl apply -f deploy/mysql.yaml

# 4. Deploy storage (for testing)
kubectl apply -f deploy/minio.yaml

# 5. Deploy operator
kubectl apply -k rbd-pipeline-operator/config/

# 6. Deploy API
kubectl apply -k rbd-pipeline-api/deploy/

# 7. Check status
kubectl get pods -n rbd-pipeline
```

## Production Deployment

### 1. Prerequisites

- External MySQL/PostgreSQL database
- S3-compatible object storage
- Container registry for images
- Ingress controller (nginx/traefik)

### 2. Build Images

```bash
# Set your registry
export REGISTRY=your-registry.com/rbd-pipeline

# Build API
cd rbd-pipeline-api
docker build -t $REGISTRY/api:v1.0.0 .
docker push $REGISTRY/api:v1.0.0

# Build Operator
cd ../rbd-pipeline-operator
docker build -t $REGISTRY/operator:v1.0.0 .
docker push $REGISTRY/operator:v1.0.0

# Build Executor
cd ../rbd-pipeline-executor
docker build -t $REGISTRY/executor:v1.0.0 .
docker push $REGISTRY/executor:v1.0.0
```

### 3. Configure Secrets

```bash
# Update database credentials
kubectl create secret generic rbd-pipeline-api-secret \
  -n rbd-pipeline \
  --from-literal=database-password='your-secure-password' \
  --from-literal=storage-access-key='your-access-key' \
  --from-literal=storage-secret-key='your-secret-key'
```

### 4. Update ConfigMaps

Edit `rbd-pipeline-api/deploy/configmap.yaml`:

```yaml
database:
  host: your-production-db.example.com
  port: 3306
  database: rbd_pipeline
  username: rbd_user

storage:
  type: s3
  endpoint: https://s3.amazonaws.com
  bucket: your-production-bucket
  region: us-east-1
  use_ssl: true
```

### 5. Update Image References

Edit kustomization files to use your images:

```yaml
# rbd-pipeline-api/deploy/kustomization.yaml
images:
- name: rbd-pipeline-api
  newName: your-registry.com/rbd-pipeline/api
  newTag: v1.0.0

# rbd-pipeline-operator/config/manager/kustomization.yaml
images:
- name: rbd-pipeline-operator
  newName: your-registry.com/rbd-pipeline/operator
  newTag: v1.0.0
```

### 6. Update Executor Image in Operator

Edit `rbd-pipeline-operator/controllers/workflow_controller.go`:

```go
Image: "your-registry.com/rbd-pipeline/executor:v1.0.0",
```

Rebuild operator image.

### 7. Deploy

```bash
# Apply CRD
kubectl apply -f crds/workflow.rainbond.io_workflows.yaml

# Deploy operator
kubectl apply -k rbd-pipeline-operator/config/

# Deploy API
kubectl apply -k rbd-pipeline-api/deploy/

# Verify
kubectl get pods -n rbd-pipeline
kubectl get svc -n rbd-pipeline
```

### 8. Configure Ingress

Update `rbd-pipeline-api/deploy/ingress.yaml`:

```yaml
spec:
  rules:
  - host: rbd-pipeline.your-domain.com
    http:
      paths:
      - path: /api
        pathType: Prefix
        backend:
          service:
            name: rbd-pipeline-api
            port:
              name: http
```

Apply changes:
```bash
kubectl apply -f rbd-pipeline-api/deploy/ingress.yaml
```

## Resource Requirements

### Minimum

| Component | CPU Request | Memory Request | CPU Limit | Memory Limit |
|-----------|-------------|----------------|-----------|--------------|
| API | 100m | 128Mi | 500m | 512Mi |
| Operator | 100m | 128Mi | 500m | 512Mi |
| Executor (per Job) | 100m | 128Mi | 500m | 512Mi |

### Recommended (Production)

| Component | CPU Request | Memory Request | CPU Limit | Memory Limit | Replicas |
|-----------|-------------|----------------|-----------|--------------|----------|
| API | 500m | 512Mi | 2000m | 2Gi | 2-3 |
| Operator | 200m | 256Mi | 1000m | 1Gi | 1 |
| Executor (per Job) | 500m | 512Mi | 2000m | 2Gi | N/A |

## Monitoring

### Prometheus Integration

Both API and Operator expose metrics on `/metrics`:

```yaml
# ServiceMonitor for Prometheus Operator
apiVersion: monitoring.coreos.com/v1
kind: ServiceMonitor
metadata:
  name: rbd-pipeline
  namespace: rbd-pipeline
spec:
  selector:
    matchLabels:
      app.kubernetes.io/part-of: rbd-pipeline
  endpoints:
  - port: metrics
    interval: 30s
```

### Key Metrics

- `workflow_executions_total` - Total workflow executions
- `workflow_execution_duration_seconds` - Execution duration histogram
- `workflow_failures_total` - Failed workflows
- `api_request_duration_seconds` - API request latency

## High Availability

### API Service

Scale API horizontally:

```bash
kubectl scale deployment rbd-pipeline-api -n rbd-pipeline --replicas=3
```

### Operator

Operator uses leader election. Deploy multiple replicas for HA:

```bash
# config/manager/deployment.yaml
spec:
  replicas: 2  # Only one will be active leader
```

### Database

Use managed database service or MySQL cluster:
- AWS RDS
- Google Cloud SQL
- Azure Database for MySQL
- Percona XtraDB Cluster

### Object Storage

Use managed S3 service:
- AWS S3
- Google Cloud Storage
- Azure Blob Storage
- MinIO (clustered)

## Backup & Restore

### Database Backup

```bash
# Backup
kubectl exec -n rbd-pipeline mysql-0 -- \
  mysqldump -uroot -p$(kubectl get secret mysql-secret -n rbd-pipeline -o jsonpath='{.data.root-password}' | base64 -d) \
  rbd_pipeline > backup.sql

# Restore
kubectl exec -i -n rbd-pipeline mysql-0 -- \
  mysql -uroot -p$(kubectl get secret mysql-secret -n rbd-pipeline -o jsonpath='{.data.root-password}' | base64 -d) \
  rbd_pipeline < backup.sql
```

### Workflow CRs Backup

```bash
# Backup all workflows
kubectl get workflows -n rbd-pipeline -o yaml > workflows-backup.yaml

# Restore
kubectl apply -f workflows-backup.yaml
```

## Troubleshooting

### API Service Issues

```bash
# Check logs
kubectl logs -n rbd-pipeline -l app=rbd-pipeline-api --tail=100

# Check database connectivity
kubectl exec -n rbd-pipeline <api-pod> -- nc -zv mysql 3306

# Check endpoints
kubectl get endpoints -n rbd-pipeline rbd-pipeline-api
```

### Operator Issues

```bash
# Check logs
kubectl logs -n rbd-pipeline -l app=rbd-pipeline-operator --tail=100

# Check leader election
kubectl get leases -n rbd-pipeline

# Check CRD
kubectl get crd workflows.workflow.rainbond.io
```

### Executor Issues

```bash
# List jobs
kubectl get jobs -n rbd-pipeline

# Check job logs
kubectl logs -n rbd-pipeline job/workflow-exec-<name>

# Describe job
kubectl describe job -n rbd-pipeline workflow-exec-<name>
```

### Common Issues

1. **Pods in CrashLoopBackOff**
   - Check logs for errors
   - Verify ConfigMap and Secret
   - Check resource limits

2. **Operator not creating Jobs**
   - Check RBAC permissions
   - Verify executor image is accessible
   - Check operator logs for errors

3. **API can't connect to database**
   - Verify secret contains correct password
   - Check network policies
   - Test database connectivity from pod

4. **Workflow stuck in Pending**
   - Check operator is running
   - Verify CRD is installed
   - Check for resource quota limits

## Security

### RBAC

- API has minimal permissions (only workflow CRs and pod logs)
- Operator has cluster-wide permissions for CRD and Jobs
- Executor has namespace-scoped permissions for workflow status updates

### Secrets Management

Store sensitive data in Kubernetes Secrets:
- Database passwords
- Object storage credentials
- API tokens

Consider using:
- Sealed Secrets
- External Secrets Operator
- HashiCorp Vault

### Network Policies

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: rbd-pipeline-api
  namespace: rbd-pipeline
spec:
  podSelector:
    matchLabels:
      app: rbd-pipeline-api
  policyTypes:
  - Ingress
  - Egress
  ingress:
  - from:
    - namespaceSelector: {}
    ports:
    - protocol: TCP
      port: 8080
  egress:
  - to:
    - podSelector:
        matchLabels:
          app: mysql
    ports:
    - protocol: TCP
      port: 3306
```

## Upgrade

### Rolling Update

```bash
# Update image tag in kustomization.yaml
# Then apply changes

kubectl apply -k rbd-pipeline-api/deploy/
kubectl apply -k rbd-pipeline-operator/config/

# Check rollout status
kubectl rollout status deployment/rbd-pipeline-api -n rbd-pipeline
kubectl rollout status deployment/rbd-pipeline-operator -n rbd-pipeline
```

### Database Migration

```bash
# Run migrations before deploying new version
kubectl exec -it -n rbd-pipeline mysql-0 -- \
  mysql -uroot -p$(kubectl get secret mysql-secret -n rbd-pipeline -o jsonpath='{.data.root-password}' | base64 -d) \
  rbd_pipeline < migrations/004_new_migration.sql
```

## Cleanup

```bash
# Delete all workflows
kubectl delete workflows -n rbd-pipeline --all

# Delete components
make uninstall

# Or manually
kubectl delete -k rbd-pipeline-api/deploy/
kubectl delete -k rbd-pipeline-operator/config/
kubectl delete -f crds/workflow.rainbond.io_workflows.yaml
kubectl delete namespace rbd-pipeline
```
