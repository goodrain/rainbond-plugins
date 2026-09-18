# rbd-pipeline-executor

Workflow execution engine that runs as a Kubernetes Job for each pipeline execution.

## Overview

The executor is responsible for:
1. Reading the Workflow CR specification
2. Executing stages sequentially
3. Executing tasks within each stage (serial or parallel based on taskLayout)
4. Updating Workflow CR status in real-time
5. Logging execution progress to stdout

## Architecture

```
rbd-pipeline-executor/
├── cmd/executor/         # Main entry point
├── internal/
│   ├── executor/         # Workflow and stage execution logic
│   │   ├── types.go              # Workflow types
│   │   ├── workflow_executor.go  # Workflow executor
│   │   └── stage_executor.go     # Stage executor
│   ├── k8s/              # Kubernetes client
│   │   └── client.go             # Workflow CR operations
│   └── utils/            # Utilities
└── Dockerfile            # Container image definition
```

## Execution Flow

1. **Initialization**
   - Read WORKFLOW_CR_NAME and WORKFLOW_CR_NAMESPACE from env vars
   - Create Kubernetes client
   - Fetch Workflow CR

2. **Status Initialization**
   - Initialize StageStatuses and TaskStatuses if not present
   - Set initial phases to "Pending"

3. **Stage Execution (Sequential)**
   - For each stage in order:
     - Update stage status to "Running"
     - Execute tasks based on taskLayout:
       - `serial`: Execute tasks one by one
       - `parallel`: Execute all tasks concurrently using goroutines
     - Update stage status to "Succeeded" or "Failed"

4. **Task Execution**
   - Update task status to "Running"
   - Execute task logic based on type (deploy, approval, notification, etc.)
   - Update task status to "Succeeded" or "Failed"
   - Update Workflow CR status after each task/stage

5. **Completion**
   - Exit with code 0 on success
   - Exit with code 1 on failure

## Environment Variables

| Variable | Description | Required |
|----------|-------------|----------|
| `WORKFLOW_CR_NAME` | Name of the Workflow CR to execute | Yes |
| `WORKFLOW_CR_NAMESPACE` | Kubernetes namespace of the Workflow CR | No (default: rbd-pipeline) |

## Build

```bash
go mod tidy
go build -o bin/executor cmd/executor/main.go
```

## Run Locally

```bash
# Set environment variables
export WORKFLOW_CR_NAME=test-workflow
export WORKFLOW_CR_NAMESPACE=rbd-pipeline

# Ensure you have access to Kubernetes cluster
export KUBECONFIG=~/.kube/config

# Run executor
./bin/executor
```

## Docker Build

```bash
docker build -t rbd-pipeline-executor:latest .
```

## Task Types (Extensible)

The executor is designed to support multiple task types:

- **deploy**: Deploy application using Rainbond API
- **notification**: Send notifications (email, Slack, etc.)
- **approval**: Wait for manual approval
- **canary**: Perform canary deployment
- **rollback**: Rollback to previous version
- **script**: Execute custom script
- **http**: Make HTTP request
- **wait**: Wait for specified duration

Task implementations can be added in `internal/executor/tasks/` directory.

## Status Updates

The executor updates the Workflow CR status after each state change:
- Stage starts → Update currentStage, set stage phase to "Running"
- Task starts → Set task phase to "Running"
- Task completes → Set task phase to "Succeeded"/"Failed", record completion time
- Stage completes → Set stage phase to "Succeeded"/"Failed"

This provides real-time visibility into execution progress.

## Logging

All logs are written to stdout in structured format:
- Timestamps included
- Stage and task progress clearly marked
- Errors logged with details

Logs can be collected by:
- Kubernetes log aggregation (stdout)
- Sidecar container uploading to object storage
- DaemonSet log collector

## Error Handling

- Task failure → Stage fails → Workflow fails (fail-fast)
- Status updates are best-effort (failures logged but don't halt execution)
- Kubernetes Job will retry on executor crashes

## License

Apache 2.0
