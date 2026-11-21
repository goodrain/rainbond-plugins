# Build stage
# Cross-compilation helpers are pinned so compiler setup is reproducible.
FROM --platform=$BUILDPLATFORM tonistiigi/xx:1.8.0@sha256:add602d55daca18914838a78221f6bbe4284114b452c86a48f96d59aeb00f5c6 AS xx

# Run Go and the C compiler natively, including when targeting ARM64.
FROM --platform=$BUILDPLATFORM golang:1.23-alpine AS builder

COPY --from=xx / /

WORKDIR /workspace

# Package and module mirrors. The defaults suit builds inside China; CI on
# GitHub-hosted runners overrides them with the upstream sources. An empty
# ALPINE_MIRROR keeps the image's own repositories.
ARG ALPINE_MIRROR=https://mirrors.aliyun.com/alpine
ARG GOPROXY=https://goproxy.cn,direct

RUN if [ -n "${ALPINE_MIRROR}" ]; then sed -i "s#https://dl-cdn.alpinelinux.org/alpine#${ALPINE_MIRROR}#g" /etc/apk/repositories; fi

# Clang/LLD execute on the build machine; target C libraries are installed below.
RUN apk add --no-cache git ca-certificates tzdata clang lld

COPY go.mod go.sum ./
RUN GOPROXY=${GOPROXY} go mod download && go mod verify

# Keep module downloads shared by both targets before selecting the C sysroot.
ARG TARGETPLATFORM
RUN xx-apk add --no-cache gcc musl-dev sqlite-dev

COPY . .

ARG VERSION=dev
# CGO stays on for SQLite; xx-go configures Go and Clang for the target.
RUN CGO_ENABLED=1 xx-go build \
    -ldflags="-w -s -X main.Version=${VERSION}" \
    -trimpath \
    -o rainbond-sourcescan ./cmd/server \
    && xx-verify rainbond-sourcescan

# Final stage
FROM alpine:latest

ARG ALPINE_MIRROR=https://mirrors.aliyun.com/alpine

RUN if [ -n "${ALPINE_MIRROR}" ]; then sed -i "s#https://dl-cdn.alpinelinux.org/alpine#${ALPINE_MIRROR}#g" /etc/apk/repositories; fi

# Install runtime dependencies including sqlite libs for CGO binary
RUN apk --no-cache add ca-certificates wget tzdata git sqlite-libs && \
    cp /usr/share/zoneinfo/Asia/Shanghai /etc/localtime && \
    echo "Asia/Shanghai" > /etc/timezone

WORKDIR /app

# Copy timezone data and binary from builder
COPY --from=builder /usr/share/zoneinfo /usr/share/zoneinfo
COPY --from=builder /workspace/rainbond-sourcescan .

# Create necessary directories
RUN mkdir -p /app/data /source-code && \
    adduser -D -u 1000 appuser && \
    chown -R appuser:appuser /app /source-code

USER appuser

# Expose HTTP port
EXPOSE 8080

# Health check
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:8080/health || exit 1

# Run the application
ENTRYPOINT ["/app/rainbond-sourcescan"]
