# Database Migrations

This directory contains SQL migration scripts for the rbd-pipeline database.

## Migration Files

| File | Description |
|------|-------------|
| `001_create_workflow_templates.sql` | Workflow template storage table |
| `002_create_triggers.sql` | Trigger configuration table |
| `003_create_workflow_executions.sql` | Workflow execution history index table |

## Schema Overview

### workflow_templates
Stores workflow pipeline template definitions including stages and tasks in JSON format.

### triggers
Stores trigger configurations (schedule, webhook, template_version) with their specific settings.

### workflow_executions
Indexes workflow execution records with references to Kubernetes Workflow CRs. Detailed execution status is stored in K8s ETCD via Workflow CR.

## Usage

### MySQL/MariaDB
```bash
mysql -u root -p rbd_pipeline < 001_create_workflow_templates.sql
mysql -u root -p rbd_pipeline < 002_create_triggers.sql
mysql -u root -p rbd_pipeline < 003_create_workflow_executions.sql
```

### PostgreSQL (Alternative)
For PostgreSQL, you'll need to modify:
- `AUTO_INCREMENT` → `SERIAL` or use sequences
- `JSON` → `JSONB` (recommended for better performance)
- Engine and charset declarations

## Notes

- All tables use soft delete pattern (`deleted_at` column in workflow_templates)
- JSON fields store complex configurations to allow flexibility
- Foreign key constraints ensure referential integrity
- Indexes are optimized for common query patterns
