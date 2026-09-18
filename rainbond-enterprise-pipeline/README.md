# Rainbond Pipeline (rbd-pipeline)

A Kubernetes-native CI/CD pipeline orchestration system for the Rainbond platform.

## Overview

rbd-pipeline provides a flexible, scalable workflow execution system that leverages Kubernetes for resource management and scheduling. It consists of three main components:

1. **API Service** - RESTful API for workflow management
2. **Operator** - Kubernetes operator for workflow orchestration
3. **Executor** - Workflow execution engine running as K8s Jobs

## Architecture

```
┌──────────────────┐
│  workflow-studio │  (Frontend - React/TypeScript)
│  (UI Layer)      │
└────────┬─────────┘
         │ HTTP/WebSocket
         ▼
┌─────────────────────────────────────────────────┐
│  rbd-pipeline-api (Go + Echo)                  │
│  - Workflow Template Management                │
│  - Execution Monitoring                        │
│  - Trigger Scheduling                          │
│  - Database: SQLite (default) / MySQL / PG     │
└────────┬────────────────────────────────────────┘
         │ Creates Workflow CRs
         ▼
┌─────────────────────────────────────────────────┐
│  Kubernetes API Server                         │
│  - Workflow CRs (workflow.rainbond.io/v1alpha1)│
└────────┬────────────────────────────────────────┘
         │ Watch
         ▼
┌─────────────────────────────────────────────────┐
│  rbd-pipeline-operator (Kubebuilder)           │
│  - Watches Workflow CRs                        │
│  - Creates Executor Jobs                      │
│  - Syncs Job Status                           │
└────────┬────────────────────────────────────────┘
         │ Creates Jobs
         ▼
┌─────────────────────────────────────────────────┐
│  rbd-pipeline-executor (K8s Job)               │
│  - Executes Workflow Stages                   │
│  - Serial/Parallel Task Execution             │
│  - Real-time Status Updates                   │
└─────────────────────────────────────────────────┘
```

## Features

- **Visual Workflow Editor**: Drag-and-drop interface for creating pipelines
- **Flexible Execution**: Serial and parallel task execution within stages
- **Real-time Monitoring**: Live status updates and log streaming
- **Multiple Triggers**: Manual, scheduled (cron), and event-based triggers
- **YAML Configuration**: Import/export workflows as YAML
- **Kubernetes Native**: Leverages K8s for scheduling and resource management
- **Extensible**: Plugin architecture for custom task types

## Project Structure

```
rbd-pipeline/
├── workflow-studio/          # Frontend (React + TypeScript)
├── rbd-pipeline-api/         # API Service (Go + Echo)
├── rbd-pipeline-operator/    # Kubernetes Operator
├── rbd-pipeline-executor/    # Workflow Executor
├── crds/                     # Custom Resource Definitions
└── migrations/               # Database migrations
```

## Quick Start

### Prerequisites

- Go 1.22+
- Node.js 18+
- Kubernetes 1.24+
- kubectl configured
- (Optional) MySQL 8.0+ or PostgreSQL 13+ for production

### 1. Database Setup

**Option 1: SQLite (Default - Recommended for development)**

No setup required! The database file will be created automatically when you first run the API.

```bash
# API will create ./data/rbd_pipeline.db automatically
./rbd-pipeline-api
```

**Option 2: MySQL (Recommended for production)**

```bash
# Create database
mysql -u root -p -e "CREATE DATABASE rbd_pipeline CHARACTER SET utf8mb4;"

# Run migrations
mysql -u root -p rbd_pipeline < migrations/001_create_workflow_templates.sql
mysql -u root -p rbd_pipeline < migrations/002_create_triggers.sql
mysql -u root -p rbd_pipeline < migrations/003_create_workflow_executions.sql

# Configure API to use MySQL
export RBD_PIPELINE_DATABASE_DRIVER=mysql
export RBD_PIPELINE_DATABASE_HOST=localhost
export RBD_PIPELINE_DATABASE_PASSWORD=your_password
```

See [DATABASE.md](./DATABASE.md) for detailed database configuration.

### 2. Install Workflow CRD

```bash
kubectl apply -f crds/workflow.rainbond.io_workflows.yaml
kubectl create namespace rbd-pipeline
```

### 3. Build and Run Components

#### API Service

```bash
cd rbd-pipeline-api
go mod tidy
go build -o bin/rbd-pipeline-api cmd/api/main.go

# Edit config
vim config/config.yaml

# Run
./bin/rbd-pipeline-api -config config/config.yaml
```

#### Operator

```bash
cd rbd-pipeline-operator
go mod tidy
go build -o bin/manager cmd/main.go

# Run (out-of-cluster)
./bin/manager --leader-elect=false

# Or deploy to cluster
make docker-build IMG=rbd-pipeline-operator:latest
kubectl apply -f config/rbac/
kubectl apply -f config/manager/
```

#### Executor

```bash
cd rbd-pipeline-executor
go mod tidy
go build -o bin/executor cmd/executor/main.go

# Build Docker image
make docker-build IMG=rbd-pipeline-executor:latest
```

#### Frontend

```bash
cd workflow-studio
npm install
npm run dev
```

### 4. Create Your First Workflow

Access the UI at http://localhost:5173 and create a workflow, or use the API:

```bash
curl -X POST http://localhost:8080/api/v1/workflows/templates \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Test Workflow",
    "description": "My first workflow",
    "stages": [
      {
        "name": "Stage 1",
        "taskLayout": "serial",
        "tasks": [
          {
            "type": "deploy",
            "name": "Deploy App",
            "config": {
              "appName": "my-app"
            }
          }
        ]
      }
    ]
  }'
```

## Development Status

### ✅ Sprint 1: Basic Architecture (Completed)

- [x] Database schema design and migrations
- [x] API service project structure with Echo framework
- [x] Operator project structure with controller-runtime
- [x] Executor project structure
- [x] All components build successfully

### 🚧 Sprint 2: Workflow Template Management (Upcoming)

- [ ] Workflow template CRUD APIs
- [ ] YAML import/export
- [ ] Trigger management

### 📅 Sprint 3: Workflow Execution (Planned)

- [ ] Manual execution API
- [ ] Operator controller logic
- [ ] Executor workflow execution

### 📅 Sprint 4: Monitoring & Logs (Planned)

- [ ] Real-time status monitoring
- [ ] Log streaming (SSE)
- [ ] Historical log storage

### 📅 Sprint 5: Deployment (Planned)

- [ ] Docker images and Helm charts
- [ ] End-to-end testing
- [ ] Production deployment

## API Documentation

### Health Check

```
GET /health
```

### Workflow Templates

```
POST   /api/v1/workflows/templates          # Create template
GET    /api/v1/workflows/templates          # List templates
GET    /api/v1/workflows/templates/:uuid    # Get template
PUT    /api/v1/workflows/templates/:uuid    # Update template
DELETE /api/v1/workflows/templates/:uuid    # Delete template
```

### Workflow Execution

```
POST   /api/v1/workflows/templates/:uuid/execute     # Execute workflow
GET    /api/v1/workflows/executions/:executionId     # Get execution status
POST   /api/v1/workflows/executions/:executionId/cancel  # Cancel execution
GET    /api/v1/workflows/executions/:executionId/logs    # Get logs
```

See individual component READMEs for detailed documentation:
- [API Service](./rbd-pipeline-api/README.md)
- [Operator](./rbd-pipeline-operator/README.md)
- [Executor](./rbd-pipeline-executor/README.md)
- [Frontend](./workflow-studio/README.md)

## Configuration

### API Service (config/config.yaml)

```yaml
server:
  port: 8080

database:
  driver: mysql
  host: localhost
  port: 3306
  database: rbd_pipeline

kubernetes:
  namespace: rbd-pipeline
```

## Workflow YAML Format

```yaml
name: Production Deployment
description: Deploy to production environment
stages:
  - name: Build
    taskLayout: parallel
    tasks:
      - type: build
        name: Build Frontend
        config:
          dockerfile: Dockerfile.frontend
      - type: build
        name: Build Backend
        config:
          dockerfile: Dockerfile.backend

  - name: Deploy
    taskLayout: serial
    tasks:
      - type: deploy
        name: Deploy to Staging
        config:
          environment: staging
      - type: approval
        name: Manual Approval
        config:
          approvers: ["admin@example.com"]
      - type: deploy
        name: Deploy to Production
        config:
          environment: production
```

## Contributing

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (following commit message conventions)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

## License

Apache License 2.0

## Support

- Documentation: [docs/](./docs/)
- Issues: [GitHub Issues](https://github.com/goodrain/rbd-pipeline/issues)
- Slack: #rbd-pipeline

## Roadmap

- [ ] Task plugin system
- [ ] Webhook triggers
- [ ] Workflow templates marketplace
- [ ] GitOps integration
- [ ] Multi-tenancy support
- [ ] Distributed tracing
- [ ] Performance metrics and dashboards

## Deployment

### Docker Images

All components have Dockerfiles for containerization:

- **API Service**: `rbd-pipeline-api/Dockerfile`
- **Operator**: `rbd-pipeline-operator/Dockerfile`
- **Executor**: `rbd-pipeline-executor/Dockerfile`

### Kubernetes Deployment

Complete Kubernetes manifests are provided:

```
deploy/
├── namespace.yaml              # Namespace definition
├── mysql.yaml                  # MySQL StatefulSet (testing)
├── minio.yaml                  # MinIO Deployment (testing)
├── Makefile                    # Deployment automation
└── README.md                   # Detailed deployment guide

rbd-pipeline-api/deploy/
├── configmap.yaml              # Configuration
├── secret.yaml                 # Secrets
├── serviceaccount.yaml         # RBAC
├── deployment.yaml             # Deployment
├── service.yaml                # Service
├── ingress.yaml                # Ingress
└── kustomization.yaml          # Kustomize

rbd-pipeline-operator/config/
├── rbac/                       # RBAC manifests
├── manager/                    # Deployment manifests
├── samples/                    # Sample workflows
└── kustomization.yaml          # Kustomize
```

### Quick Start (Development)

```bash
cd deploy/

# Deploy everything
make deploy-all

# Check status
make status

# Test
make test-workflow

# Clean up
make uninstall
```

For production deployment, see [DEPLOYMENT.md](./DEPLOYMENT.md).

