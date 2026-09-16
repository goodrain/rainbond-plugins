# Build stage
FROM golang:1.23-alpine AS builder

WORKDIR /workspace

# 配置国内镜像源加速（使用HTTP避免SSL问题）
RUN sed -i 's/https/http/g' /etc/apk/repositories && \
    sed -i 's/dl-cdn.alpinelinux.org/mirrors.tuna.tsinghua.edu.cn/g' /etc/apk/repositories

# Install build dependencies for SQLite (requires CGO)
RUN apk add --no-cache git gcc musl-dev

# 配置 Go 模块代理加速
ENV GOPROXY=https://goproxy.cn,direct

# Copy go mod files
COPY go.mod go.sum ./
RUN go mod download

# Copy source code
COPY cmd/ cmd/
COPY internal/ internal/
COPY pkg/ pkg/

# Build with CGO enabled for SQLite support
# 使用 TARGETOS 和 TARGETARCH 自动适配架构
ARG TARGETOS TARGETARCH
RUN CGO_ENABLED=1 GOOS=${TARGETOS:-linux} GOARCH=${TARGETARCH:-amd64} go build -a -ldflags '-w -s' -o rbd-pipeline-api cmd/api/main.go

# Runtime stage
FROM alpine:3.18

# 配置国内镜像源加速（使用HTTP避免SSL问题）
RUN sed -i 's/https/http/g' /etc/apk/repositories && \
    sed -i 's/dl-cdn.alpinelinux.org/mirrors.tuna.tsinghua.edu.cn/g' /etc/apk/repositories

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
