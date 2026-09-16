#!/bin/bash

# Simple version - Build all images with docker buildx

set -e

# Configuration
REGISTRY="registry.cn-hangzhou.aliyuncs.com/zhangqihang"
VERSION="1.0.0"
PLATFORM="linux/amd64"

# Build and push API
echo "Building API..."
docker buildx build --platform ${PLATFORM} \
    -t ${REGISTRY}/rbd-pipeline-api:${VERSION} \
    --push \
    ./rbd-pipeline-api

# Build and push Operator
echo "Building Operator..."
docker buildx build --platform ${PLATFORM} \
    -t ${REGISTRY}/rbd-pipeline-operator:${VERSION} \
    --push \
    ./rbd-pipeline-operator

# Build and push Executor
echo "Building Executor..."
docker buildx build --platform ${PLATFORM} \
    -t ${REGISTRY}/rbd-pipeline-executor:${VERSION} \
    --push \
    ./rbd-pipeline-executor

echo "All images built and pushed successfully!"
echo "  - ${REGISTRY}/rbd-pipeline-api:${VERSION}"
echo "  - ${REGISTRY}/rbd-pipeline-operator:${VERSION}"
echo "  - ${REGISTRY}/rbd-pipeline-executor:${VERSION}"
