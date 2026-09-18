# rbd-pipeline-api

RESTful API service for Rainbond Pipeline management.

## Features

- Workflow template CRUD operations
- Workflow execution management
- Trigger configuration (schedule, webhook, template version)
- Real-time execution monitoring
- Log streaming and historical log retrieval
- YAML import/export for workflow templates

## Architecture

```
rbd-pipeline-api/
├── cmd/api/              # Application entry point
├── internal/
│   ├── api/              # HTTP handlers and routing
│   │   ├── handler/      # Request handlers
│   │   └── middleware/   # HTTP middleware
│   ├── service/          # Business logic layer
│   ├── repository/       # Data access layer
│   ├── model/            # Data models
│   └── utils/            # Utilities (config, logger, response)
├── pkg/
│   └── k8s/              # Kubernetes client wrapper
└── config/               # Configuration files
```

## Prerequisites

- Go 1.21+
- MySQL 8.0+ or PostgreSQL 13+
- Kubernetes cluster (for production)
- Access to Kubernetes API (for creating Workflow CRs)

## Configuration

Edit `config/config.yaml`:

```yaml
server:
  port: 8080

database:
  driver: mysql
  host: localhost
  port: 3306
  username: root
  password: ""
  database: rbd_pipeline

kubernetes:
  in_cluster: false
  kubeconfig: ~/.kube/config
  namespace: rbd-pipeline
```

## Build

```bash
go mod tidy
go build -o bin/rbd-pipeline-api cmd/api/main.go
```

## Run

```bash
./bin/rbd-pipeline-api -config config/config.yaml
```

## Development

```bash
# Run with hot reload (using air or similar)
go run cmd/api/main.go -config config/config.yaml
```

## API Endpoints

### Health Check
- `GET /health` - Health check endpoint

### Workflow Templates
- `POST /api/v1/workflows/templates` - Create template
- `GET /api/v1/workflows/templates` - List templates
- `GET /api/v1/workflows/templates/:uuid` - Get template details
- `PUT /api/v1/workflows/templates/:uuid` - Update template
- `DELETE /api/v1/workflows/templates/:uuid` - Delete template
- `POST /api/v1/workflows/templates/import` - Import YAML
- `GET /api/v1/workflows/templates/:uuid/export` - Export YAML

### Workflow Execution
- `POST /api/v1/workflows/templates/:uuid/execute` - Execute workflow
- `GET /api/v1/workflows/templates/:uuid/executions` - List executions
- `GET /api/v1/workflows/executions/:executionId` - Get execution details
- `POST /api/v1/workflows/executions/:executionId/cancel` - Cancel execution
- `GET /api/v1/workflows/executions/:executionId/logs` - Get logs (supports streaming)

### Triggers
- `GET /api/v1/workflows/templates/:uuid/triggers` - List triggers for template
- `GET /api/v1/workflows/triggers/:triggerId` - Get trigger details
- `PUT /api/v1/workflows/triggers/:triggerId` - Update trigger
- `DELETE /api/v1/workflows/triggers/:triggerId` - Delete trigger

## License

Apache 2.0
