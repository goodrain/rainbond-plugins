# Go build stage
# Runs on the build machine's own architecture and cross-compiles for the
# target, so multi-arch builds do not emulate the whole Go toolchain.
FROM --platform=$BUILDPLATFORM registry.cn-hangzhou.aliyuncs.com/goodrain/golang:1.24-alpine AS builder

# Package and module mirrors. The defaults suit builds inside China; CI on
# GitHub-hosted runners overrides them with the upstream sources. An empty
# ALPINE_MIRROR keeps the image's own repositories.
ARG ALPINE_MIRROR=https://mirrors.aliyun.com/alpine
ARG GOPROXY=https://goproxy.cn,direct

WORKDIR /app

RUN if [ -n "${ALPINE_MIRROR}" ]; then sed -i "s#https://dl-cdn.alpinelinux.org/alpine#${ALPINE_MIRROR}#g" /etc/apk/repositories; fi
RUN apk add --no-cache git ca-certificates

COPY go.mod go.sum ./
RUN GOPROXY=${GOPROXY} go mod download

COPY . .

ARG VERSION=dev
ARG TARGETOS=linux
ARG TARGETARCH

RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build \
    -ldflags "-s -w -X main.Version=${VERSION}" \
    -o /bin/plugin ./cmd/plugin

# Final stage
FROM registry.cn-hangzhou.aliyuncs.com/goodrain/alpine:3.19

ARG ALPINE_MIRROR=https://mirrors.aliyun.com/alpine

RUN if [ -n "${ALPINE_MIRROR}" ]; then sed -i "s#https://dl-cdn.alpinelinux.org/alpine#${ALPINE_MIRROR}#g" /etc/apk/repositories; fi
RUN apk add --no-cache ca-certificates tzdata

WORKDIR /app

COPY --from=builder /bin/plugin /bin/plugin
COPY --from=builder /app/public.pem /app/public.pem

RUN adduser -D -u 1000 plugin
USER plugin

EXPOSE 8080

ENTRYPOINT ["/bin/plugin", "-public-key", "/app/public.pem"]
