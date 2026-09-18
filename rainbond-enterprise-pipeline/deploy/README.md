# Deployment Guide

This directory contains deployment manifests for the rbd-pipeline system.

## Prerequisites

- Kubernetes cluster 1.24+
- kubectl configured
- MySQL 8.0+ or PostgreSQL 13+ (or use the included example)
- MinIO or S3-compatible object storage (or use the included example)

## Quick Start

### 1. Create Namespace

```bash
kubectl apply -f namespace.yaml
```

### 2. Install Workflow CRD

```bash
kubectl apply -f ../crds/workflow.rainbond.io_workflows.yaml
```

### 3. Deploy Database (Optional - for testing)

If you don't have an external MySQL instance:

```bash
kubectl apply -f mysql.yaml
```

### 4. Deploy Object Storage (Optional - for testing)

If you don't have an external S3/MinIO instance:

```bash
kubectl apply -f minio.yaml
```

### 5. Deploy Components

#### Deploy Operator

```bash
# Build and push image
cd ../rbd-pipeline-operator
make docker-build IMG=your-registry/rbd-pipeline-operator:v1.0.0
docker push your-registry/rbd-pipeline-operator:v1.0.0

# Deploy
kubectl apply -k config/
```

#### Deploy API Service

```bash
# Update secret with your database password
kubectl apply -f ../rbd-pipeline-api/deploy/secret.yaml

# Build and push image
cd ../rbd-pipeline-api
make docker-build IMG=your-registry/rbd-pipeline-api:v1.0.0
docker push your-registry/rbd-pipeline-api:v1.0.0

# Deploy
kubectl apply -k deploy/
```

#### Build Executor Image

```bash
# Build and push image
cd ../rbd-pipeline-executor
make docker-build IMG=your-registry/rbd-pipeline-executor:v1.0.0
docker push your-registry/rbd-pipeline-executor:v1.0.0

# Note: Executor is deployed by Operator as Jobs, no manual deployment needed
```

### 6. Verify Deployment

```bash
# Check all pods are running
kubectl get pods -n rbd-pipeline

# Check Workflow CRD
kubectl get crd workflows.workflow.rainbond.io

# Check API service
kubectl get svc -n rbd-pipeline rbd-pipeline-api

# Test API health
kubectl port-forward -n rbd-pipeline svc/rbd-pipeline-api 8080:8080
curl http://localhost:8080/health
```

## Using Kustomize

Each component has a `kustomization.yaml` for easier deployment:

```bash
# Deploy operator
kubectl apply -k ../rbd-pipeline-operator/config/

# Deploy API
kubectl apply -k ../rbd-pipeline-api/deploy/
```

## Production Deployment

### Image Registry

Update image references in:
- `rbd-pipeline-operator/config/manager/kustomization.yaml`
- `rbd-pipeline-api/deploy/kustomization.yaml`
- `rbd-pipeline-operator/controllers/workflow_controller.go` (executor image)

### Database Configuration

Update database credentials in:
- `rbd-pipeline-api/deploy/secret.yaml`
- `rbd-pipeline-api/deploy/configmap.yaml`

### Storage Configuration

Update object storage credentials in:
- `rbd-pipeline-api/deploy/secret.yaml`
- `rbd-pipeline-api/deploy/configmap.yaml`

### Ingress

Update ingress host in:
- `rbd-pipeline-api/deploy/ingress.yaml`

### Resource Limits

Adjust resource requests/limits in deployment manifests based on your workload:
- `rbd-pipeline-operator/config/manager/deployment.yaml`
- `rbd-pipeline-api/deploy/deployment.yaml`

## Testing

Create a test workflow:

```bash
kubectl apply -f ../rbd-pipeline-operator/config/samples/workflow_sample.yaml
```

Watch the workflow execution:

```bash
kubectl get workflow -n rbd-pipeline sample-workflow -w
kubectl describe workflow -n rbd-pipeline sample-workflow
```

Check executor pod logs:

```bash
kubectl logs -n rbd-pipeline -l workflow-name=sample-workflow
```

## Troubleshooting

### Operator not creating Jobs

Check operator logs:
```bash
kubectl logs -n rbd-pipeline -l app=rbd-pipeline-operator
```

### Executor Job fails

Check Job status:
```bash
kubectl get jobs -n rbd-pipeline
kubectl describe job -n rbd-pipeline workflow-exec-sample-workflow
```

Check executor pod logs:
```bash
kubectl logs -n rbd-pipeline <executor-pod-name>
```

### API service can't connect to database

Check database connectivity:
```bash
kubectl exec -it -n rbd-pipeline <api-pod-name> -- sh
# Try connecting to database
```

Check secrets:
```bash
kubectl get secret -n rbd-pipeline rbd-pipeline-api-secret -o yaml
```

## Uninstall

```bash
# Delete components
kubectl delete -k ../rbd-pipeline-api/deploy/
kubectl delete -k ../rbd-pipeline-operator/config/

# Delete CRD (this will delete all Workflow resources!)
kubectl delete -f ../crds/workflow.rainbond.io_workflows.yaml

# Delete namespace
kubectl delete -f namespace.yaml
```

## Monitoring

### Prometheus Metrics

Both API and Operator expose Prometheus metrics:
- API: `http://rbd-pipeline-api:8080/metrics`
- Operator: `http://rbd-pipeline-operator-metrics:8080/metrics`

### ServiceMonitor Example

```yaml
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

## High Availability

### API Service

The API service can be scaled horizontally:

```bash
kubectl scale deployment -n rbd-pipeline rbd-pipeline-api --replicas=3
```

### Operator

The operator uses leader election, only one replica should be active:

```yaml
spec:
  replicas: 1  # Keep at 1, leader election handles failover
```

For high availability, deploy multiple replicas and rely on leader election:

```bash
kubectl scale deployment -n rbd-pipeline rbd-pipeline-operator --replicas=2
```
