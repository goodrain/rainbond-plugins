# 固定交叉编译工具版本，Go 和 C 编译器均在构建机的原生架构上运行。
FROM --platform=$BUILDPLATFORM tonistiigi/xx:1.8.0@sha256:add602d55daca18914838a78221f6bbe4284114b452c86a48f96d59aeb00f5c6 AS xx

FROM --platform=$BUILDPLATFORM golang:1.24-alpine AS builder

COPY --from=xx / /

# CI 在海外 runner 上传入空值，保留镜像自带的 Alpine 官方源。
ARG ALPINE_MIRROR=https://mirrors.aliyun.com/alpine
RUN if [ -n "${ALPINE_MIRROR}" ]; then sed -i "s#https://dl-cdn.alpinelinux.org/alpine#${ALPINE_MIRROR}#g" /etc/apk/repositories; fi

# 安装原生 C 编译器和链接器，目标平台的 C 库在下载 Go 模块后安装。
RUN apk add --no-cache git ca-certificates tzdata clang lld

WORKDIR /app

# 配置 Go 模块代理，避免构建时直连 proxy.golang.org 超时
ARG GOPROXY=https://goproxy.cn,direct
ARG GOSUMDB=sum.golang.org
ENV GOPROXY=${GOPROXY} \
    GOSUMDB=${GOSUMDB}

# 复制依赖文件
COPY go.mod go.sum* ./
RUN go mod download

# 两种架构共享模块下载层，随后分别配置目标平台的 C 库。
ARG TARGETPLATFORM
RUN xx-apk add --no-cache gcc musl-dev

# 复制源代码
COPY . .

# 构建二进制文件（启用 CGO 以支持 SQLite）
RUN CGO_ENABLED=1 xx-go build -ldflags="-w -s" -o /disaster-backup-plugin ./cmd/main.go \
    && xx-verify /disaster-backup-plugin

# 运行阶段
FROM alpine:3.19

ARG ALPINE_MIRROR=https://mirrors.aliyun.com/alpine
RUN if [ -n "${ALPINE_MIRROR}" ]; then sed -i "s#https://dl-cdn.alpinelinux.org/alpine#${ALPINE_MIRROR}#g" /etc/apk/repositories; fi

# 安装运行时依赖
RUN apk add --no-cache ca-certificates tzdata curl mysql-client

# 设置时区为上海
RUN ln -sf /usr/share/zoneinfo/Asia/Shanghai /etc/localtime && \
    echo "Asia/Shanghai" > /etc/timezone

WORKDIR /app

# 从构建阶段复制二进制文件
COPY --from=builder /disaster-backup-plugin /app/disaster-backup-plugin

# 创建数据目录
RUN mkdir -p /data/backups/uploaded && \
    chmod 755 /data/backups/uploaded

# 暴露端口
EXPOSE 8080

# 健康检查
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD curl -f http://localhost:8080/health || exit 1

# 运行服务
ENTRYPOINT ["/app/disaster-backup-plugin"]
