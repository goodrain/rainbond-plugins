#!/bin/bash

# 设置变量
IMAGE_NAME="registry.cn-hangzhou.aliyuncs.com/rbd-plugins/rainbond-kb"
TAG=${1:-$(TZ=Asia/Shanghai date '+%Y%m%d-%H%M%S')}
PLATFORMS="linux/amd64,linux/arm64"
DOCKERFILE_PATH="deploy/docker/Dockerfile"

echo "开始构建并推送 Docker 镜像..."
echo "镜像名称: ${IMAGE_NAME}"
echo "标签: ${TAG}"
echo "目标平台: ${PLATFORMS}"
echo "Dockerfile 路径: ${DOCKERFILE_PATH}"

# 构建并推送多架构镜像
if docker buildx build \
    --platform "${PLATFORMS}" \
    -f "${DOCKERFILE_PATH}" \
    -t "${IMAGE_NAME}:${TAG}" \
    --push \
    .; then
    echo "镜像构建并推送成功!"
    echo "远程镜像信息:"
    docker buildx imagetools inspect "${IMAGE_NAME}:${TAG}"

    echo ""
    echo "运行命令示例:"
    echo "docker run -p 8080:8080 ${IMAGE_NAME}:${TAG}"
else
    echo "镜像构建或推送失败!"
    exit 1
fi 
