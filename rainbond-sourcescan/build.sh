#!/bin/bash

set -e

# 颜色输出
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# 默认配置
IMAGE_NAME="rainbond/rainbond-sourcescan"
IMAGE_TAG="latest"
REGISTRY=""

# 解析参数
while [[ $# -gt 0 ]]; do
    case $1 in
        -t|--tag)
            IMAGE_TAG="$2"
            shift 2
            ;;
        -r|--registry)
            REGISTRY="$2"
            shift 2
            ;;
        -p|--push)
            PUSH=true
            shift
            ;;
        -h|--help)
            echo "Usage: $0 [OPTIONS]"
            echo ""
            echo "Options:"
            echo "  -t, --tag TAG        Image tag (default: latest)"
            echo "  -r, --registry REG   Docker registry"
            echo "  -p, --push           Push image after build"
            echo "  -h, --help           Show this help message"
            exit 0
            ;;
        *)
            echo -e "${RED}Unknown option: $1${NC}"
            exit 1
            ;;
    esac
done

# 构建完整镜像名
if [ -n "$REGISTRY" ]; then
    FULL_IMAGE_NAME="${REGISTRY}/${IMAGE_NAME}:${IMAGE_TAG}"
else
    FULL_IMAGE_NAME="${IMAGE_NAME}:${IMAGE_TAG}"
fi

echo -e "${GREEN}Building Docker image: ${FULL_IMAGE_NAME}${NC}"
echo ""

# 构建镜像
docker build -t "${FULL_IMAGE_NAME}" .

if [ $? -eq 0 ]; then
    echo ""
    echo -e "${GREEN}✓ Build successful!${NC}"
    echo -e "${GREEN}Image: ${FULL_IMAGE_NAME}${NC}"
else
    echo -e "${RED}✗ Build failed!${NC}"
    exit 1
fi

# 推送镜像
if [ "$PUSH" = true ]; then
    echo ""
    echo -e "${YELLOW}Pushing image to registry...${NC}"
    docker push "${FULL_IMAGE_NAME}"

    if [ $? -eq 0 ]; then
        echo -e "${GREEN}✓ Push successful!${NC}"
    else
        echo -e "${RED}✗ Push failed!${NC}"
        exit 1
    fi
fi

echo ""
echo -e "${GREEN}Done!${NC}"
