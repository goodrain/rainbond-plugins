# rbd-pipeline-operator

Kubernetes operator for managing Rainbond Pipeline workflow executions.

## Overview

The rbd-pipeline-operator watches for Workflow custom resources and orchestrates their execution by creating and managing executor Jobs.

## Architecture

```
rbd-pipeline-operator/
├── cmd/                  # Main entry point
├── api/v1alpha1/         # Workflow CRD types
├── controllers/          # Workflow controller
├── pkg/
│   ├── executor/         # Job builder utilities
│   └── utils/            # Helper functions
└── config/               # Kubernetes manifests
    ├── crd/              # CRD definitions
    ├── rbac/             # RBAC configurations
    ├── manager/          # Operator deployment
    └── samples/          # Sample Workflow CRs
```

## Responsibilities

1. **Watch Workflow CRs**: Monitor for new, updated, or deleted Workflow resources
2. **Create Executor Jobs**: Launch executor Jobs for each Workflow execution
3. **Sync Job Status**: Update Workflow CR status based on Job progress
4. **Handle Cancellation**: Delete Jobs when Workflow is cancelled
5. **Cleanup**: Clean up completed Jobs based on retention policy

## Prerequisites

- Go 1.21+
- Kubernetes cluster 1.24+
- kubectl configured

## Build

```bash
go mod tidy
go build -o bin/manager cmd/main.go
```

## Run Locally (Out-of-Cluster)

```bash
# Install CRD
kubectl apply -f ../crds/workflow.rainbond.io_workflows.yaml

# Run operator
./bin/manager --leader-elect=false
```

## Deploy to Cluster

```bash
# Build Docker image
docker build -t rbd-pipeline-operator:latest .

# Deploy operator
kubectl apply -f config/rbac/
kubectl apply -f config/manager/
```

## Testing

Create a sample Workflow:

```yaml
apiVersion: workflow.rainbond.io/v1alpha1
kind: Workflow
metadata:
  name: test-workflow
  namespace: rbd-pipeline
spec:
  name: Test Workflow
  description: A test workflow
  stages:
    - name: Stage 1
      taskLayout: serial
      tasks:
        - type: deploy
          name: Deploy App
          config:
            appName: test-app
```

Apply it:
```bash
kubectl apply -f config/samples/workflow_sample.yaml
```

Watch the workflow:
```bash
kubectl get workflow test-workflow -w
kubectl describe workflow test-workflow
```

## Controller Logic

1. **Pending Phase**: Create executor Job
2. **Running Phase**: Monitor Job status
3. **Succeeded/Failed**: Mark Workflow complete based on Job outcome
4. **Cancelled**: Delete Job and mark Workflow as cancelled

## RBAC Requirements

The operator requires permissions to:
- Read/write Workflow CRs
- Create/delete Jobs
- Read Pods (for log access)
- Create Events

## License

Apache 2.0
