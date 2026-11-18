# 构建阶段
FROM golang:1.24-alpine AS builder

# CI 在海外 runner 上传入空值，保留镜像自带的 Alpine 官方源。
ARG ALPINE_MIRROR=https://mirrors.aliyun.com/alpine
RUN if [ -n "${ALPINE_MIRROR}" ]; then sed -i "s#https://dl-cdn.alpinelinux.org/alpine#${ALPINE_MIRROR}#g" /etc/apk/repositories; fi

# 安装构建依赖（包含 gcc 用于 CGO）
RUN apk add --no-cache git ca-certificates tzdata gcc musl-dev

WORKDIR /app

# 配置 Go 模块代理，避免构建时直连 proxy.golang.org 超时
ARG GOPROXY=https://goproxy.cn,direct
ARG GOSUMDB=sum.golang.org
ENV GOPROXY=${GOPROXY} \
    GOSUMDB=${GOSUMDB}

# 复制依赖文件
COPY go.mod go.sum* ./
RUN go mod download

# 复制源代码
COPY . .

# 构建二进制文件（启用 CGO 以支持 SQLite）
# 注意：在 Alpine 容器中构建时，不需要显式指定 GOARCH，避免交叉编译问题
RUN CGO_ENABLED=1 go build -ldflags="-w -s" -o /disaster-backup-plugin ./cmd/main.go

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
