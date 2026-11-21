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
RUN apk add --no-cache git clang lld

COPY go.mod go.sum ./
RUN GOPROXY=${GOPROXY} go mod download

# Keep module downloads shared by both targets before selecting the C sysroot.
ARG TARGETPLATFORM
RUN xx-apk add --no-cache gcc musl-dev

# Copy source code
COPY cmd/ cmd/
COPY internal/ internal/
COPY pkg/ pkg/

# CGO stays on for SQLite; xx-go configures Go and Clang for the target.
RUN CGO_ENABLED=1 xx-go build -a -ldflags '-w -s' -o rbd-pipeline-api cmd/api/main.go \
    && xx-verify rbd-pipeline-api

# Runtime stage
FROM alpine:3.18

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
