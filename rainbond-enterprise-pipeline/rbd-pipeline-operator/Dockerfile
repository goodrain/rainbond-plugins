# Build stage
# Runs on the build machine's own architecture and cross-compiles for the
# target, so multi-arch builds do not emulate the whole Go toolchain.
FROM --platform=$BUILDPLATFORM golang:1.23-alpine AS builder

WORKDIR /workspace

# Package and module mirrors. The defaults suit builds inside China; CI on
# GitHub-hosted runners overrides them with the upstream sources. An empty
# ALPINE_MIRROR keeps the image's own repositories.
ARG ALPINE_MIRROR=https://mirrors.aliyun.com/alpine
ARG GOPROXY=https://goproxy.cn,direct

RUN if [ -n "${ALPINE_MIRROR}" ]; then sed -i "s#https://dl-cdn.alpinelinux.org/alpine#${ALPINE_MIRROR}#g" /etc/apk/repositories; fi

COPY go.mod go.sum ./
RUN GOPROXY=${GOPROXY} go mod download

# Copy source code
COPY cmd/ cmd/
COPY api/ api/
COPY controllers/ controllers/

ARG TARGETOS=linux
ARG TARGETARCH
RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build -a -o manager cmd/main.go

# Runtime stage
FROM alpine:3.18

ARG ALPINE_MIRROR=https://mirrors.aliyun.com/alpine

RUN if [ -n "${ALPINE_MIRROR}" ]; then sed -i "s#https://dl-cdn.alpinelinux.org/alpine#${ALPINE_MIRROR}#g" /etc/apk/repositories; fi

RUN apk --no-cache add ca-certificates

WORKDIR /

COPY --from=builder /workspace/manager .

USER 65532:65532

ENTRYPOINT ["/manager"]
