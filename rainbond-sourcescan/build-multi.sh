#!/bin/bash

set -e

# 颜色输出
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# 镜像配置
REGISTRY="registry.cn-hangzhou.aliyuncs.com/zhangqihang"
IMAGE_NAME="rainbond-sourcescan"
TIMESTAMP=$(date +%Y%m%d-%H%M%S)
TAG="${TIMESTAMP}"
FULL_IMAGE_NAME="${REGISTRY}/${IMAGE_NAME}:${TAG}"
PLATFORMS="linux/amd64,linux/arm64"

echo -e "${GREEN}========================================${NC}"
echo -e "${GREEN}Building Multi-Arch Docker Image${NC}"
echo -e "${GREEN}========================================${NC}"
echo -e "${YELLOW}Image:${NC} ${FULL_IMAGE_NAME}"
echo -e "${YELLOW}Platforms:${NC} ${PLATFORMS}"
echo -e "${YELLOW}Timestamp:${NC} ${TIMESTAMP}"
echo ""

# 检查 buildx 是否可用
if ! docker buildx version > /dev/null 2>&1; then
    echo -e "${RED}Docker buildx is not available!${NC}"
    echo -e "${YELLOW}Please install or enable buildx.${NC}"
    exit 1
fi

# 创建或使用 buildx builder
BUILDER_NAME="multiarch-builder"
if ! docker buildx inspect ${BUILDER_NAME} > /dev/null 2>&1; then
    echo -e "${YELLOW}Creating buildx builder: ${BUILDER_NAME}${NC}"
    docker buildx create --name ${BUILDER_NAME} --use
    docker buildx inspect --bootstrap
else
    echo -e "${YELLOW}Using existing builder: ${BUILDER_NAME}${NC}"
    docker buildx use ${BUILDER_NAME}
fi

# 构建并推送多架构镜像
echo ""
echo -e "${YELLOW}Building and pushing multi-arch image...${NC}"
docker buildx build \
    --platform ${PLATFORMS} \
    -t "${FULL_IMAGE_NAME}" \
    -t "${REGISTRY}/${IMAGE_NAME}:latest" \
    --push \
    .

if [ $? -eq 0 ]; then
    echo ""
    echo -e "${GREEN}✓ Build and push successful!${NC}"
    echo -e "${GREEN}Image: ${FULL_IMAGE_NAME}${NC}"
    echo -e "${GREEN}Tag: ${REGISTRY}/${IMAGE_NAME}:latest${NC}"
    echo -e "${GREEN}Platforms: ${PLATFORMS}${NC}"
else
    echo -e "${RED}✗ Build failed!${NC}"
    exit 1
fi

echo ""
echo -e "${GREEN}========================================${NC}"
echo -e "${GREEN}Done!${NC}"
echo -e "${GREEN}========================================${NC}"
echo ""
echo -e "${YELLOW}Verify the manifest:${NC}"
echo "  docker buildx imagetools inspect ${FULL_IMAGE_NAME}"
