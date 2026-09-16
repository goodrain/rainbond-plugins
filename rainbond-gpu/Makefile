.PHONY: help build run clean test install fmt lint docker-build docker-push docker-up docker-down deploy undeploy build-all

# Variables
BINARY_NAME=rainbond-gpu
CONFIG_PATH=./config/config.yaml
DOCKER_IMAGE=rainbond/rainbond-gpu
VERSION?=latest
GO=go
GOFLAGS=-v
GOOS?=$(shell go env GOOS)
GOARCH?=$(shell go env GOARCH)

help:
	@echo "Available targets:"
	@echo "  make build         - Build the application"
	@echo "  make run           - Run the application"
	@echo "  make clean         - Clean build artifacts"
	@echo "  make test          - Run tests"
	@echo "  make install       - Install dependencies"
	@echo "  make fmt           - Format code"
	@echo "  make lint          - Lint code"
	@echo "  make docker-build  - Build Docker image"
	@echo "  make docker-push   - Push Docker image to registry"
	@echo "  make docker-up     - Start services with Docker Compose"
	@echo "  make docker-down   - Stop Docker Compose services"
	@echo "  make deploy        - Deploy to Kubernetes"
	@echo "  make undeploy      - Remove from Kubernetes"
	@echo "  make build-all     - Build for multiple platforms"
	@echo ""
	@echo "Variables:"
	@echo "  VERSION       - Docker image version (default: latest)"
	@echo "  GOOS          - Target OS (default: current OS)"
	@echo "  GOARCH        - Target architecture (default: current arch)"

build:
	@echo "Building $(BINARY_NAME)..."
	@mkdir -p bin
	@CGO_ENABLED=0 GOOS=$(GOOS) GOARCH=$(GOARCH) $(GO) build \
		-ldflags="-w -s" \
		-o bin/$(BINARY_NAME) \
		cmd/server/main.go
	@echo "Build complete: bin/$(BINARY_NAME)"

run:
	@echo "Running $(BINARY_NAME)..."
	$(GO) run cmd/server/main.go -config $(CONFIG_PATH)

clean:
	@echo "Cleaning..."
	@rm -rf bin/
	@rm -f $(BINARY_NAME)
	@rm -f coverage.out coverage.html
	@echo "Clean complete"

test:
	@echo "Running tests..."
	$(GO) test -v -race -coverprofile=coverage.out ./...
	@$(GO) tool cover -html=coverage.out -o coverage.html
	@echo "Coverage report: coverage.html"

install:
	@echo "Installing dependencies..."
	$(GO) mod download
	$(GO) mod tidy
	@echo "Dependencies installed"

fmt:
	@echo "Formatting code..."
	$(GO) fmt ./...
	@echo "Format complete"

lint:
	@echo "Linting code..."
	golangci-lint run ./...
	@echo "Lint complete"

# Docker targets
docker-build:
	@echo "Building Docker image $(DOCKER_IMAGE):$(VERSION)..."
	@docker build -t $(DOCKER_IMAGE):$(VERSION) .
	@docker tag $(DOCKER_IMAGE):$(VERSION) $(DOCKER_IMAGE):latest
	@echo "Docker image built: $(DOCKER_IMAGE):$(VERSION)"

docker-push:
	@echo "Pushing Docker image $(DOCKER_IMAGE):$(VERSION)..."
	@docker push $(DOCKER_IMAGE):$(VERSION)
	@docker push $(DOCKER_IMAGE):latest
	@echo "Docker image pushed"

docker-up:
	@echo "Starting services with Docker Compose..."
	@docker-compose up -d
	@echo "Services started. Check status with: docker-compose ps"

docker-down:
	@echo "Stopping Docker Compose services..."
	@docker-compose down
	@echo "Services stopped"

docker-logs:
	@docker-compose logs -f rainbond-gpu

# Kubernetes targets
deploy:
	@echo "Deploying to Kubernetes..."
	@kubectl apply -f deploy/kubernetes/deployment.yaml
	@echo "Deployment complete. Check status with: kubectl get pods -n rainbond-system"

undeploy:
	@echo "Removing from Kubernetes..."
	@kubectl delete -f deploy/kubernetes/deployment.yaml
	@echo "Removal complete"

k8s-logs:
	@kubectl logs -f -n rainbond-system -l app=rainbond-gpu

k8s-status:
	@kubectl get pods,svc,deploy -n rainbond-system -l app=rainbond-gpu

# Multi-platform build
build-all:
	@echo "Building for multiple platforms..."
	@mkdir -p bin
	@GOOS=linux GOARCH=amd64 $(MAKE) build && mv bin/$(BINARY_NAME) bin/$(BINARY_NAME)-linux-amd64
	@GOOS=linux GOARCH=arm64 $(MAKE) build && mv bin/$(BINARY_NAME) bin/$(BINARY_NAME)-linux-arm64
	@GOOS=darwin GOARCH=amd64 $(MAKE) build && mv bin/$(BINARY_NAME) bin/$(BINARY_NAME)-darwin-amd64
	@GOOS=darwin GOARCH=arm64 $(MAKE) build && mv bin/$(BINARY_NAME) bin/$(BINARY_NAME)-darwin-arm64
	@GOOS=windows GOARCH=amd64 $(MAKE) build && mv bin/$(BINARY_NAME) bin/$(BINARY_NAME)-windows-amd64.exe
	@echo "Build complete for all platforms in bin/"

.DEFAULT_GOAL := help
