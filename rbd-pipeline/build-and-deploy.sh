#!/bin/bash

# Rainbond Pipeline - Docker Images Build and Deploy Script
# This script builds images with timestamp tags and updates deployment manifests

set -e

# Color output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
BOLD='\033[1m'
NC='\033[0m' # No Color

# Generate timestamp tag (format: YYYYMMDD-HHMMSS)
TIMESTAMP=$(date +%Y%m%d-%H%M%S)

# Default configuration
REGISTRY="${REGISTRY:-registry.cn-hangzhou.aliyuncs.com/zhangqihang}"
VERSION="${VERSION:-${TIMESTAMP}}"
PLATFORM="${PLATFORM:-linux/amd64}"
NAMESPACE="${NAMESPACE:-rbd-pipeline}"
PUSH="${PUSH:-true}"
LOAD="${LOAD:-true}"  # Load image to local Docker after build
UPDATE_DEPLOY="${UPDATE_DEPLOY:-true}"

# Image names
API_IMAGE="${REGISTRY}/rbd-pipeline-api:${VERSION}"
OPERATOR_IMAGE="${REGISTRY}/rbd-pipeline-operator:${VERSION}"
EXECUTOR_IMAGE="${REGISTRY}/rbd-pipeline-executor:${VERSION}"

# Function to print colored messages
print_header() {
    echo -e "${CYAN}${BOLD}========================================${NC}"
    echo -e "${CYAN}${BOLD}$1${NC}"
    echo -e "${CYAN}${BOLD}========================================${NC}"
}

print_info() {
    echo -e "${BLUE}[INFO]${NC} $1"
}

print_success() {
    echo -e "${GREEN}[SUCCESS]${NC} $1"
}

print_warning() {
    echo -e "${YELLOW}[WARNING]${NC} $1"
}

print_error() {
    echo -e "${RED}[ERROR]${NC} $1"
}

print_command() {
    echo -e "\n${BOLD}${CYAN}▶ $1${NC}\n"
}

# Function to print usage
usage() {
    cat << EOF
${BOLD}Usage:${NC} $0 [OPTIONS] [SERVICE]

${BOLD}SERVICE:${NC}
    api                        Build only API service
    operator                   Build only Operator
    executor                   Build only Executor
    (no service specified)     Build all services

${BOLD}OPTIONS:${NC}
    -r, --registry REGISTRY    Docker registry (default: registry.cn-hangzhou.aliyuncs.com/zhangqihang)
    -v, --version VERSION      Image version tag (default: timestamp YYYYMMDD-HHMMSS)
    -p, --platform PLATFORM    Target platform (default: linux/amd64)
    -n, --namespace NAMESPACE  Kubernetes namespace (default: rbd-pipeline)
    --no-push                  Build only, don't push to registry
    --no-load                  Don't load image to local Docker after build
    --no-update-deploy         Don't update deployment manifests
    -h, --help                 Display this help message

${BOLD}EXAMPLES:${NC}
    # Build and deploy all services
    $0

    # Build only API service
    $0 api

    # Build with custom version
    $0 -v v1.2.3

    # Build for multiple platforms
    $0 -p linux/amd64,linux/arm64

    # Build with custom registry
    $0 -r myregistry.com/myproject

    # Using environment variables
    REGISTRY=myregistry.com VERSION=v1.0.0 $0

EOF
}

# Parse command line arguments
BUILD_API=false
BUILD_OPERATOR=false
BUILD_EXECUTOR=false
BUILD_ALL=true

while [[ $# -gt 0 ]]; do
    case $1 in
        -r|--registry)
            REGISTRY="$2"
            shift 2
            ;;
        -v|--version)
            VERSION="$2"
            shift 2
            ;;
        -p|--platform)
            PLATFORM="$2"
            shift 2
            ;;
        -n|--namespace)
            NAMESPACE="$2"
            shift 2
            ;;
        --no-push)
            PUSH=false
            shift
            ;;
        --no-load)
            LOAD=false
            shift
            ;;
        --no-update-deploy)
            UPDATE_DEPLOY=false
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        api)
            BUILD_API=true
            BUILD_ALL=false
            shift
            ;;
        operator)
            BUILD_OPERATOR=true
            BUILD_ALL=false
            shift
            ;;
        executor)
            BUILD_EXECUTOR=true
            BUILD_ALL=false
            shift
            ;;
        *)
            print_error "Unknown option: $1"
            usage
            exit 1
            ;;
    esac
done

# If no specific service selected, build all
if [[ "$BUILD_ALL" == "true" ]]; then
    BUILD_API=true
    BUILD_OPERATOR=true
    BUILD_EXECUTOR=true
fi

# Update image names with parsed registry and version
API_IMAGE="${REGISTRY}/rbd-pipeline-api:${VERSION}"
OPERATOR_IMAGE="${REGISTRY}/rbd-pipeline-operator:${VERSION}"
EXECUTOR_IMAGE="${REGISTRY}/rbd-pipeline-executor:${VERSION}"

# Print header
print_header "Rainbond Pipeline - Build & Deploy"
echo ""

# Print configuration
print_info "Build Configuration:"
echo "  Registry:     ${REGISTRY}"
echo "  Version:      ${VERSION}"
echo "  Platform:     ${PLATFORM}"
echo "  Namespace:    ${NAMESPACE}"
echo "  Push:         ${PUSH}"
echo "  Load Local:   ${LOAD}"
echo "  Update Deploy: ${UPDATE_DEPLOY}"
echo ""
echo "Services to build:"
[[ "$BUILD_API" == "true" ]] && echo "  ${GREEN}✓${NC} API - ${API_IMAGE}"
[[ "$BUILD_OPERATOR" == "true" ]] && echo "  ${GREEN}✓${NC} Operator - ${OPERATOR_IMAGE}"
[[ "$BUILD_EXECUTOR" == "true" ]] && echo "  ${GREEN}✓${NC} Executor - ${EXECUTOR_IMAGE}"
echo ""

# Check if docker buildx is available
if ! docker buildx version &> /dev/null; then
    print_error "docker buildx is not available. Please install it first."
    exit 1
fi

# Create buildx builder if not exists
BUILDER_NAME="rbd-pipeline-builder"
if ! docker buildx inspect ${BUILDER_NAME} &> /dev/null; then
    print_info "Creating buildx builder: ${BUILDER_NAME}"
    docker buildx create --name ${BUILDER_NAME} --use
else
    print_info "Using buildx builder: ${BUILDER_NAME}"
    docker buildx use ${BUILDER_NAME}
fi

# Function to build and push image
build_image() {
    local component=$1
    local image=$2
    local context=$3

    print_header "Building ${component}"
    print_info "Image: ${image}"
    print_info "Context: ${context}"
    echo ""

    local build_args="--platform ${PLATFORM} -t ${image} --progress=plain"

    if [[ "$PUSH" == "true" ]]; then
        build_args="${build_args} --push"
    fi

    if [[ "$LOAD" == "true" ]]; then
        build_args="${build_args} --load"
    fi

    if docker buildx build ${build_args} ${context}; then
        print_success "${component} image built successfully"
        return 0
    else
        print_error "Failed to build ${component} image"
        return 1
    fi
}

# Build images
build_failed=false

if [[ "$BUILD_API" == "true" ]]; then
    echo ""
    if ! build_image "API" "${API_IMAGE}" "./rbd-pipeline-api"; then
        build_failed=true
    fi
fi

if [[ "$BUILD_OPERATOR" == "true" ]]; then
    echo ""
    if ! build_image "Operator" "${OPERATOR_IMAGE}" "./rbd-pipeline-operator"; then
        build_failed=true
    fi
fi

if [[ "$BUILD_EXECUTOR" == "true" ]]; then
    echo ""
    if ! build_image "Executor" "${EXECUTOR_IMAGE}" "./rbd-pipeline-executor"; then
        build_failed=true
    fi
fi

# Check build result
if [[ "$build_failed" == "true" ]]; then
    echo ""
    print_error "Some images failed to build!"
    exit 1
fi

# Update deployment manifests
if [[ "$UPDATE_DEPLOY" == "true" ]]; then
    echo ""
    print_header "Updating Deployment Manifests"

    # Save image tags to file for reference
    cat > .build-info << EOF
# Build Information
# Generated: $(date)
# Version: ${VERSION}

REGISTRY=${REGISTRY}
VERSION=${VERSION}

API_IMAGE=${API_IMAGE}
OPERATOR_IMAGE=${OPERATOR_IMAGE}
EXECUTOR_IMAGE=${EXECUTOR_IMAGE}
EOF
    print_success "Build info saved to .build-info"

    # Update API deployment
    if [[ "$BUILD_API" == "true" ]]; then
        print_info "Updating API deployment..."
        if [[ -f "rbd-pipeline-api/deploy/deployment.yaml" ]]; then
            sed -i.bak "s|image: rbd-pipeline-api:.*|image: ${API_IMAGE}|g" rbd-pipeline-api/deploy/deployment.yaml
            sed -i.bak "s|imagePullPolicy: IfNotPresent|imagePullPolicy: Always|g" rbd-pipeline-api/deploy/deployment.yaml
            rm -f rbd-pipeline-api/deploy/deployment.yaml.bak
            print_success "API deployment updated"
        fi
    fi

    # Update Operator deployment
    if [[ "$BUILD_OPERATOR" == "true" ]]; then
        print_info "Updating Operator deployment..."
        if [[ -f "rbd-pipeline-operator/config/manager/manager.yaml" ]]; then
            sed -i.bak "s|image: .*rbd-pipeline-operator:.*|image: ${OPERATOR_IMAGE}|g" rbd-pipeline-operator/config/manager/manager.yaml
            rm -f rbd-pipeline-operator/config/manager/manager.yaml.bak
            print_success "Operator deployment updated"
        fi
    fi
fi

# Print deployment commands
echo ""
print_header "Deployment Commands"
echo ""
print_info "Apply updated manifests:"
echo ""

if [[ "$BUILD_API" == "true" ]]; then
    print_command "kubectl apply -f rbd-pipeline-api/deploy/deployment.yaml"
fi

if [[ "$BUILD_OPERATOR" == "true" ]]; then
    print_command "kubectl apply -f rbd-pipeline-operator/config/manager/manager.yaml"
fi

echo ""
print_info "Rollout restart deployments:"
echo ""

if [[ "$BUILD_API" == "true" ]]; then
    print_command "kubectl rollout restart deployment/rbd-pipeline-api -n ${NAMESPACE}"
fi

if [[ "$BUILD_OPERATOR" == "true" ]]; then
    print_command "kubectl rollout restart deployment/rbd-pipeline-operator -n ${NAMESPACE}"
fi

echo ""
print_info "Monitor rollout:"
echo ""
print_command "kubectl get pod -n ${NAMESPACE} -w"

# Print summary
echo ""
print_header "Build Summary"
echo ""
print_success "All images built successfully!"
echo ""
echo -e "${BOLD}Built Images:${NC}"
[[ "$BUILD_API" == "true" ]] && echo "  ${GREEN}✓${NC} ${API_IMAGE}"
[[ "$BUILD_OPERATOR" == "true" ]] && echo "  ${GREEN}✓${NC} ${OPERATOR_IMAGE}"
[[ "$BUILD_EXECUTOR" == "true" ]] && echo "  ${GREEN}✓${NC} ${EXECUTOR_IMAGE}"
echo ""

if [[ "$PUSH" == "true" ]]; then
    print_success "Images pushed to registry: ${REGISTRY}"
else
    print_warning "Images built locally (not pushed to registry)"
fi

echo ""
print_info "Next steps:"
echo "  1. Review deployment manifests"
echo "  2. Apply manifests: kubectl apply -f rbd-pipeline-api/deploy/"
echo "  3. Restart deployments: kubectl rollout restart deployment/rbd-pipeline-api -n ${NAMESPACE}"
echo "  4. Monitor: kubectl get pod -n ${NAMESPACE} -w"
echo ""

print_info "Build info saved to: .build-info"
print_command "cat .build-info"
echo ""
