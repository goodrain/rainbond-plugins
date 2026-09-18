# Rainbond Pipeline - Root Makefile

# Configuration
REGISTRY ?= registry.cn-hangzhou.aliyuncs.com/zhangqihang
VERSION ?= 1.0.0
PLATFORM ?= linux/amd64

# Image names
API_IMAGE = $(REGISTRY)/rbd-pipeline-api:$(VERSION)
OPERATOR_IMAGE = $(REGISTRY)/rbd-pipeline-operator:$(VERSION)
EXECUTOR_IMAGE = $(REGISTRY)/rbd-pipeline-executor:$(VERSION)

.PHONY: help
help: ## Display this help
	@awk 'BEGIN {FS = ":.*##"; printf "\nUsage:\n  make \033[36m<target>\033[0m\n"} /^[a-zA-Z_0-9-]+:.*?##/ { printf "  \033[36m%-20s\033[0m %s\n", $$1, $$2 } /^##@/ { printf "\n\033[1m%s\033[0m\n", substr($$0, 5) } ' $(MAKEFILE_LIST)

##@ Build

.PHONY: build-all
build-all: ## Build all components locally
	@echo "Building all components..."
	cd rbd-pipeline-api && go build -o bin/rbd-pipeline-api cmd/api/main.go
	cd rbd-pipeline-operator && go build -o bin/manager cmd/main.go
	cd rbd-pipeline-executor && go build -o bin/executor cmd/executor/main.go
	@echo "All components built successfully!"

.PHONY: build-api
build-api: ## Build API service
	cd rbd-pipeline-api && go build -o bin/rbd-pipeline-api cmd/api/main.go

.PHONY: build-operator
build-operator: ## Build operator
	cd rbd-pipeline-operator && go build -o bin/manager cmd/main.go

.PHONY: build-executor
build-executor: ## Build executor
	cd rbd-pipeline-executor && go build -o bin/executor cmd/executor/main.go

##@ Docker Images

.PHONY: docker-build
docker-build: ## Build all Docker images
	./build-images.sh --no-push

.PHONY: docker-build-push
docker-build-push: ## Build and push all Docker images
	./build-images.sh

.PHONY: docker-build-api
docker-build-api: ## Build API Docker image
	docker buildx build --platform $(PLATFORM) -t $(API_IMAGE) --load ./rbd-pipeline-api

.PHONY: docker-build-operator
docker-build-operator: ## Build Operator Docker image
	docker buildx build --platform $(PLATFORM) -t $(OPERATOR_IMAGE) --load ./rbd-pipeline-operator

.PHONY: docker-build-executor
docker-build-executor: ## Build Executor Docker image
	docker buildx build --platform $(PLATFORM) -t $(EXECUTOR_IMAGE) --load ./rbd-pipeline-executor

.PHONY: docker-push
docker-push: ## Push all Docker images
	docker push $(API_IMAGE)
	docker push $(OPERATOR_IMAGE)
	docker push $(EXECUTOR_IMAGE)

##@ Development

.PHONY: test
test: ## Run all tests
	cd rbd-pipeline-api && go test ./...
	cd rbd-pipeline-operator && go test ./...
	cd rbd-pipeline-executor && go test ./...

.PHONY: vet
vet: ## Run go vet
	cd rbd-pipeline-api && go vet ./...
	cd rbd-pipeline-operator && go vet ./...
	cd rbd-pipeline-executor && go vet ./...

.PHONY: fmt
fmt: ## Run go fmt
	cd rbd-pipeline-api && go fmt ./...
	cd rbd-pipeline-operator && go fmt ./...
	cd rbd-pipeline-executor && go fmt ./...

.PHONY: tidy
tidy: ## Run go mod tidy
	cd rbd-pipeline-api && go mod tidy
	cd rbd-pipeline-operator && go mod tidy
	cd rbd-pipeline-executor && go mod tidy

##@ Deployment

.PHONY: deploy
deploy: ## Deploy to Kubernetes
	cd deploy && make deploy-all

.PHONY: undeploy
undeploy: ## Undeploy from Kubernetes
	cd deploy && make uninstall

.PHONY: status
status: ## Check deployment status
	cd deploy && make status

##@ Database

.PHONY: db-migrate
db-migrate: ## Run database migrations (requires running MySQL)
	cd deploy && make run-migrations

##@ Clean

.PHONY: clean
clean: ## Clean build artifacts
	rm -rf rbd-pipeline-api/bin
	rm -rf rbd-pipeline-operator/bin
	rm -rf rbd-pipeline-executor/bin
	find . -name "*.test" -type f -delete
	find . -name "coverage.txt" -type f -delete

##@ Info

.PHONY: info
info: ## Display build information
	@echo "Registry: $(REGISTRY)"
	@echo "Version:  $(VERSION)"
	@echo "Platform: $(PLATFORM)"
	@echo ""
	@echo "Images:"
	@echo "  API:      $(API_IMAGE)"
	@echo "  Operator: $(OPERATOR_IMAGE)"
	@echo "  Executor: $(EXECUTOR_IMAGE)"
