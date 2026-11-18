# Multi-stage build for rainbond-gpu

# Cross-compilation helpers are pinned so compiler setup is reproducible.
FROM --platform=$BUILDPLATFORM tonistiigi/xx:1.8.0@sha256:add602d55daca18914838a78221f6bbe4284114b452c86a48f96d59aeb00f5c6 AS xx

# Run Go and the C compiler natively, including when targeting ARM64.
FROM --platform=$BUILDPLATFORM golang:1.24-alpine AS builder

COPY --from=xx / /

# CI overrides these with upstream sources on GitHub-hosted runners.
ARG ALPINE_MIRROR=https://mirrors.aliyun.com/alpine
ARG GOPROXY=https://goproxy.cn,direct

RUN if [ -n "${ALPINE_MIRROR}" ]; then sed -i "s#https://dl-cdn.alpinelinux.org/alpine#${ALPINE_MIRROR}#g" /etc/apk/repositories; fi

# Clang/LLD execute on the build machine; target C libraries are installed below.
RUN apk add --no-cache git make clang lld

# Set working directory
WORKDIR /workspace

# Copy go mod files
COPY go.mod go.sum ./

# Download dependencies
RUN GOPROXY=${GOPROXY} go mod download

# Keep module downloads shared by both targets before selecting the C sysroot.
ARG TARGETPLATFORM
RUN xx-apk add --no-cache gcc musl-dev sqlite-dev

# Copy source code
COPY . .

# xx-go configures Go and Clang for the target while preserving SQLite CGO.
RUN CGO_ENABLED=1 xx-go build \
    -ldflags="-w -s" \
    -o /workspace/bin/rainbond-gpu \
    ./cmd/server/main.go \
    && xx-verify /workspace/bin/rainbond-gpu

# Stage 2: Runtime
FROM alpine:3.18

ARG ALPINE_MIRROR=https://mirrors.aliyun.com/alpine

RUN if [ -n "${ALPINE_MIRROR}" ]; then sed -i "s#https://dl-cdn.alpinelinux.org/alpine#${ALPINE_MIRROR}#g" /etc/apk/repositories; fi

# Install runtime dependencies (sqlite-libs required for go-sqlite3; libcap
# grants the non-root process permission to bind the Webhook HTTPS port 443)
RUN apk add --no-cache ca-certificates tzdata sqlite-libs libcap

# Set timezone
ENV TZ=Asia/Shanghai

# Create non-root user
RUN addgroup -g 1000 rainbond && \
    adduser -D -u 1000 -G rainbond rainbond

# Set working directory
WORKDIR /app

# Copy binary from builder
COPY --from=builder /workspace/bin/rainbond-gpu /app/rainbond-gpu

# TLS certificates are mounted from the Kubernetes Secret at /app/tls.
RUN mkdir -p /app/data /app/tls && chown -R rainbond:rainbond /app

# Keep the runtime non-root while allowing only privileged-port binding.
RUN setcap 'cap_net_bind_service=+ep' /app/rainbond-gpu

# Note: Config file is optional. Can be mounted as volume at /app/config/config.yaml
# Kubeconfig is a separate command-line parameter: use -kubeconfig flag to specify path
# If no kubeconfig provided, will use in-cluster ServiceAccount or ~/.kube/config

# Switch to non-root user
USER rainbond

# Expose the HTTP API and HTTPS admission Webhook listeners
EXPOSE 8080 443

# Health check
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:8080/health || exit 1

# Run the application
ENTRYPOINT ["/app/rainbond-gpu"]
# Usage: /app/rainbond-gpu [-config /path/to/config.yaml] [-kubeconfig /path/to/kubeconfig]
# Both flags are optional, will use defaults if not provided
