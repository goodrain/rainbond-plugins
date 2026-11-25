# Build stage
FROM --platform=$BUILDPLATFORM tonistiigi/xx:1.8.0@sha256:add602d55daca18914838a78221f6bbe4284114b452c86a48f96d59aeb00f5c6 AS xx
FROM --platform=$BUILDPLATFORM golang:1.23-alpine AS builder
COPY --from=xx / /

WORKDIR /workspace

# 配置国内镜像源加速（使用HTTP避免SSL问题）
ARG ALPINE_MIRROR=https://mirrors.aliyun.com/alpine
ARG GOPROXY=https://goproxy.cn,direct
RUN if [ -n "${ALPINE_MIRROR}" ]; then sed -i "s#https://dl-cdn.alpinelinux.org/alpine#${ALPINE_MIRROR}#g" /etc/apk/repositories; fi

# Install build dependencies for SQLite (requires CGO)
RUN apk add --no-cache git clang lld

# 配置 Go 模块代理加速
ENV GOPROXY=${GOPROXY}

# Copy go mod files
COPY go.mod go.sum ./
RUN go mod download

ARG TARGETPLATFORM
RUN xx-apk add --no-cache gcc musl-dev sqlite-dev

# Copy source code
COPY cmd/ cmd/
COPY internal/ internal/
COPY pkg/ pkg/

# Build with CGO enabled for SQLite support
# 使用 TARGETOS 和 TARGETARCH 自动适配架构
RUN CGO_ENABLED=1 xx-go build -trimpath -ldflags '-w -s' -o rbd-pipeline-api cmd/api/main.go \
    && xx-verify rbd-pipeline-api

# Runtime stage
FROM alpine:3.18

# 配置国内镜像源加速（使用HTTP避免SSL问题）
ARG ALPINE_MIRROR=https://mirrors.aliyun.com/alpine
RUN if [ -n "${ALPINE_MIRROR}" ]; then sed -i "s#https://dl-cdn.alpinelinux.org/alpine#${ALPINE_MIRROR}#g" /etc/apk/repositories; fi

RUN apk --no-cache add ca-certificates tzdata

WORKDIR /app

# Copy binary from builder
COPY --from=builder /workspace/rbd-pipeline-api .

# Create data directory for SQLite
RUN mkdir -p /app/data

# Create non-root user
RUN addgroup -g 1000 rbd && \
    adduser -D -u 1000 -G rbd rbd && \
    chown -R rbd:rbd /app

USER rbd

EXPOSE 8080

ENTRYPOINT ["/app/rbd-pipeline-api"]
