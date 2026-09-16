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
PLATFORM="linux/arm64"

echo -e "${GREEN}========================================${NC}"
echo -e "${GREEN}Building ARM64 Docker Image${NC}"
echo -e "${GREEN}========================================${NC}"
echo -e "${YELLOW}Image:${NC} ${FULL_IMAGE_NAME}"
echo -e "${YELLOW}Platform:${NC} ${PLATFORM}"
echo -e "${YELLOW}Timestamp:${NC} ${TIMESTAMP}"
echo ""

# 构建镜像
echo -e "${YELLOW}Building image...${NC}"
docker buildx build \
    --platform ${PLATFORM} \
    -t "${FULL_IMAGE_NAME}" \
    -t "${REGISTRY}/${IMAGE_NAME}:latest-arm64" \
    --load \
    .

if [ $? -eq 0 ]; then
    echo ""
    echo -e "${GREEN}✓ Build successful!${NC}"
else
    echo -e "${RED}✗ Build failed!${NC}"
    exit 1
fi

# 推送镜像
echo ""
echo -e "${YELLOW}Pushing image to registry...${NC}"
docker push "${FULL_IMAGE_NAME}"
docker push "${REGISTRY}/${IMAGE_NAME}:latest-arm64"

if [ $? -eq 0 ]; then
    echo ""
    echo -e "${GREEN}✓ Push successful!${NC}"
    echo -e "${GREEN}Image: ${FULL_IMAGE_NAME}${NC}"
    echo -e "${GREEN}Tag: ${REGISTRY}/${IMAGE_NAME}:latest-arm64${NC}"
else
    echo -e "${RED}✗ Push failed!${NC}"
    exit 1
fi

echo ""
echo -e "${GREEN}========================================${NC}"
echo -e "${GREEN}Done!${NC}"
echo -e "${GREEN}========================================${NC}"
