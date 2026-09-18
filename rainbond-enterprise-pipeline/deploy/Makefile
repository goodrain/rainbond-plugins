# Deployment Makefile for rbd-pipeline

.PHONY: help
help: ## Display this help
	@awk 'BEGIN {FS = ":.*##"; printf "\nUsage:\n  make \033[36m<target>\033[0m\n"} /^[a-zA-Z_0-9-]+:.*?##/ { printf "  \033[36m%-20s\033[0m %s\n", $$1, $$2 } /^##@/ { printf "\n\033[1m%s\033[0m\n", substr($$0, 5) } ' $(MAKEFILE_LIST)

##@ Prerequisites

.PHONY: check-kubectl
check-kubectl: ## Check if kubectl is installed
	@which kubectl > /dev/null || (echo "kubectl not found, please install it" && exit 1)

.PHONY: check-kustomize
check-kustomize: ## Check if kustomize is installed
	@which kustomize > /dev/null || (echo "kustomize not found, please install it" && exit 1)

##@ Installation

.PHONY: install-namespace
install-namespace: check-kubectl ## Create rbd-pipeline namespace
	kubectl apply -f namespace.yaml

.PHONY: install-crd
install-crd: check-kubectl ## Install Workflow CRD
	kubectl apply -f ../crds/workflow.rainbond.io_workflows.yaml

.PHONY: install-mysql
install-mysql: check-kubectl ## Install MySQL (for testing)
	kubectl apply -f mysql.yaml
	@echo "Waiting for MySQL to be ready..."
	kubectl wait --for=condition=ready pod -l app=mysql -n rbd-pipeline --timeout=300s

.PHONY: install-minio
install-minio: check-kubectl ## Install MinIO (for testing)
	kubectl apply -f minio.yaml
	@echo "Waiting for MinIO to be ready..."
	kubectl wait --for=condition=ready pod -l app=minio -n rbd-pipeline --timeout=300s

.PHONY: install-database
install-database: install-mysql ## Install database (alias for install-mysql)

.PHONY: install-storage
install-storage: install-minio ## Install object storage (alias for install-minio)

.PHONY: run-migrations
run-migrations: ## Run database migrations
	@echo "Running database migrations..."
	kubectl exec -it -n rbd-pipeline mysql-0 -- mysql -uroot -prootpassword rbd_pipeline < ../migrations/001_create_workflow_templates.sql
	kubectl exec -it -n rbd-pipeline mysql-0 -- mysql -uroot -prootpassword rbd_pipeline < ../migrations/002_create_triggers.sql
	kubectl exec -it -n rbd-pipeline mysql-0 -- mysql -uroot -prootpassword rbd_pipeline < ../migrations/003_create_workflow_executions.sql

##@ Deployment

.PHONY: deploy-operator
deploy-operator: check-kubectl check-kustomize ## Deploy operator
	kubectl apply -k ../rbd-pipeline-operator/config/

.PHONY: deploy-api
deploy-api: check-kubectl check-kustomize ## Deploy API service
	kubectl apply -k ../rbd-pipeline-api/deploy/

.PHONY: deploy-all
deploy-all: install-namespace install-crd install-database install-storage deploy-operator deploy-api ## Deploy all components
	@echo "\n=== Deployment Complete ==="
	@echo "Check status with: make status"

##@ Status

.PHONY: status
status: ## Show deployment status
	@echo "=== Namespace ==="
	kubectl get namespace rbd-pipeline
	@echo "\n=== CRDs ==="
	kubectl get crd workflows.workflow.rainbond.io
	@echo "\n=== Pods ==="
	kubectl get pods -n rbd-pipeline
	@echo "\n=== Services ==="
	kubectl get svc -n rbd-pipeline
	@echo "\n=== Workflows ==="
	kubectl get workflows -n rbd-pipeline

.PHONY: logs-operator
logs-operator: ## Show operator logs
	kubectl logs -n rbd-pipeline -l app=rbd-pipeline-operator --tail=100 -f

.PHONY: logs-api
logs-api: ## Show API logs
	kubectl logs -n rbd-pipeline -l app=rbd-pipeline-api --tail=100 -f

##@ Testing

.PHONY: test-workflow
test-workflow: ## Create a test workflow
	kubectl apply -f ../rbd-pipeline-operator/config/samples/workflow_sample.yaml

.PHONY: watch-workflow
watch-workflow: ## Watch workflow execution
	kubectl get workflow -n rbd-pipeline -w

.PHONY: test-api
test-api: ## Test API health endpoint
	kubectl port-forward -n rbd-pipeline svc/rbd-pipeline-api 8080:8080 &
	sleep 2
	curl http://localhost:8080/health
	pkill -f "port-forward.*rbd-pipeline-api"

##@ Cleanup

.PHONY: delete-workflows
delete-workflows: ## Delete all workflows
	kubectl delete workflows -n rbd-pipeline --all

.PHONY: delete-operator
delete-operator: ## Delete operator
	kubectl delete -k ../rbd-pipeline-operator/config/

.PHONY: delete-api
delete-api: ## Delete API service
	kubectl delete -k ../rbd-pipeline-api/deploy/

.PHONY: delete-storage
delete-storage: ## Delete MinIO
	kubectl delete -f minio.yaml

.PHONY: delete-database
delete-database: ## Delete MySQL
	kubectl delete -f mysql.yaml

.PHONY: delete-crd
delete-crd: ## Delete Workflow CRD (WARNING: deletes all workflows!)
	kubectl delete -f ../crds/workflow.rainbond.io_workflows.yaml

.PHONY: delete-namespace
delete-namespace: ## Delete namespace (WARNING: deletes everything!)
	kubectl delete -f namespace.yaml

.PHONY: uninstall
uninstall: delete-workflows delete-api delete-operator delete-crd delete-namespace ## Uninstall everything
	@echo "Uninstallation complete"

##@ Development

.PHONY: port-forward-api
port-forward-api: ## Port forward API service to localhost:8080
	kubectl port-forward -n rbd-pipeline svc/rbd-pipeline-api 8080:8080

.PHONY: port-forward-mysql
port-forward-mysql: ## Port forward MySQL to localhost:3306
	kubectl port-forward -n rbd-pipeline svc/mysql 3306:3306

.PHONY: port-forward-minio
port-forward-minio: ## Port forward MinIO to localhost:9000 and console to 9001
	kubectl port-forward -n rbd-pipeline svc/minio 9000:9000 9001:9001

.PHONY: shell-mysql
shell-mysql: ## Get MySQL shell
	kubectl exec -it -n rbd-pipeline mysql-0 -- mysql -uroot -prootpassword rbd_pipeline
