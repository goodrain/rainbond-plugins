#!/bin/bash

# Rainbond Pipeline - Docker Images Build Script with Timestamp Tag
# This script builds and pushes component images using timestamp as tag

set -e

# Color output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Generate timestamp tag (format: YYYYMMDD-HHMMSS)
TIMESTAMP=$(date +%Y%m%d-%H%M%S)

# Default configuration
REGISTRY="${REGISTRY:-registry.cn-hangzhou.aliyuncs.com/zhangqihang}"
VERSION="${VERSION:-${TIMESTAMP}}"
PLATFORM="${PLATFORM:-linux/amd64}"
PUSH="${PUSH:-true}"

# Image names
API_IMAGE="${REGISTRY}/rbd-pipeline-api:${VERSION}"
OPERATOR_IMAGE="${REGISTRY}/rbd-pipeline-operator:${VERSION}"
EXECUTOR_IMAGE="${REGISTRY}/rbd-pipeline-executor:${VERSION}"

# Function to print colored messages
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

# Function to print usage
usage() {
    cat << EOF
Usage: $0 [OPTIONS] [SERVICE]

Build and push Docker images for rbd-pipeline components with timestamp tag.

SERVICE:
    api                        Build only API service
    operator                   Build only Operator
    executor                   Build only Executor
    (no service specified)     Build all services

OPTIONS:
    -r, --registry REGISTRY    Docker registry (default: registry.cn-hangzhou.aliyuncs.com/zhangqihang)
    -v, --version VERSION      Image version tag (default: timestamp YYYYMMDD-HHMMSS)
    -p, --platform PLATFORM    Target platform (default: linux/amd64)
    --no-push                  Build only, don't push to registry
    -h, --help                 Display this help message

EXAMPLES:
    # Build and push all services with timestamp tag
    $0

    # Build only API service
    $0 api

    # Build only Operator service
    $0 operator

    # Build only Executor service
    $0 executor

    # Build with custom version
    $0 -v 1.2.3

    # Build for multiple platforms
    $0 -p linux/amd64,linux/arm64

    # Build without pushing
    $0 --no-push api

    # Build with custom registry
    $0 -r myregistry.com/myproject operator

    # Using environment variables
    REGISTRY=myregistry.com $0 executor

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
        --no-push)
            PUSH=false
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

# Print configuration
print_info "==================== Build Configuration ===================="
echo "Registry:  ${REGISTRY}"
echo "Version:   ${VERSION}"
echo "Platform:  ${PLATFORM}"
echo "Push:      ${PUSH}"
echo ""
echo "Images to build:"
[[ "$BUILD_API" == "true" ]] && echo "  - ${API_IMAGE}"
[[ "$BUILD_OPERATOR" == "true" ]] && echo "  - ${OPERATOR_IMAGE}"
[[ "$BUILD_EXECUTOR" == "true" ]] && echo "  - ${EXECUTOR_IMAGE}"
print_info "============================================================="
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
    print_info "Using existing buildx builder: ${BUILDER_NAME}"
    docker buildx use ${BUILDER_NAME}
fi

# Function to build and push image
build_image() {
    local component=$1
    local image=$2
    local context=$3

    print_info "Building ${component} image: ${image}"

    local build_args="--platform ${PLATFORM} -t ${image}"

    if [[ "$PUSH" == "true" ]]; then
        build_args="${build_args} --push"
    else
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

# Build API image
if [[ "$BUILD_API" == "true" ]]; then
    echo ""
    print_info "========== Building API Service =========="
    if ! build_image "API" "${API_IMAGE}" "./rbd-pipeline-api"; then
        build_failed=true
    fi
fi

# Build Operator image
if [[ "$BUILD_OPERATOR" == "true" ]]; then
    echo ""
    print_info "========== Building Operator =========="
    if ! build_image "Operator" "${OPERATOR_IMAGE}" "./rbd-pipeline-operator"; then
        build_failed=true
    fi
fi

# Build Executor image
if [[ "$BUILD_EXECUTOR" == "true" ]]; then
    echo ""
    print_info "========== Building Executor =========="
    if ! build_image "Executor" "${EXECUTOR_IMAGE}" "./rbd-pipeline-executor"; then
        build_failed=true
    fi
fi

# Print summary
echo ""
print_info "==================== Build Summary ===================="

if [[ "$build_failed" == "true" ]]; then
    print_error "Some images failed to build!"
    exit 1
else
    print_success "All images built successfully!"
    echo ""
    echo "Built images:"
    [[ "$BUILD_API" == "true" ]] && echo "  ✓ ${API_IMAGE}"
    [[ "$BUILD_OPERATOR" == "true" ]] && echo "  ✓ ${OPERATOR_IMAGE}"
    [[ "$BUILD_EXECUTOR" == "true" ]] && echo "  ✓ ${EXECUTOR_IMAGE}"

    if [[ "$PUSH" == "true" ]]; then
        echo ""
        print_success "Images pushed to registry: ${REGISTRY}"
        echo ""
        print_info "Image tags:"
        [[ "$BUILD_API" == "true" ]] && echo "  API:      ${VERSION}"
        [[ "$BUILD_OPERATOR" == "true" ]] && echo "  Operator: ${VERSION}"
        [[ "$BUILD_EXECUTOR" == "true" ]] && echo "  Executor: ${VERSION}"
        echo ""
        print_info "Use these tags in your Kubernetes manifests"
    else
        echo ""
        print_info "Images built locally (not pushed to registry)"
    fi
fi

print_info "======================================================="
