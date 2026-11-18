# Build stage. Base images and package sources can be overridden with build args.
ARG GO_IMAGE=golang:1.23-alpine
ARG RUNTIME_IMAGE=alpine:3.19

FROM --platform=$BUILDPLATFORM ${GO_IMAGE} AS builder

# Keep APK_REPOSITORY compatible with existing callers; shared CI uses ALPINE_MIRROR.
ARG APK_REPOSITORY=https://mirrors.aliyun.com/alpine
ARG ALPINE_MIRROR=${APK_REPOSITORY}
ARG GOPROXY=https://goproxy.cn,direct
ARG GOSUMDB=sum.golang.org
ENV GOPROXY=${GOPROXY} GOSUMDB=${GOSUMDB}

WORKDIR /app

RUN if [ -n "${ALPINE_MIRROR}" ]; then sed -i "s#https://dl-cdn.alpinelinux.org/alpine#${ALPINE_MIRROR}#g" /etc/apk/repositories; fi
RUN apk add --no-cache git ca-certificates

COPY go.mod go.sum ./
RUN go mod download

COPY . .

ARG VERSION=dev
ARG EDITION=enterprise
ARG TARGETOS=linux
ARG TARGETARCH

RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build \
    -ldflags "-s -w -X main.Version=${VERSION} -X main.DefaultEdition=${EDITION}" \
    -o /bin/plugin ./cmd/plugin

# Final stage
FROM ${RUNTIME_IMAGE}

ARG APK_REPOSITORY=https://mirrors.aliyun.com/alpine
ARG ALPINE_MIRROR=${APK_REPOSITORY}
RUN if [ -n "${ALPINE_MIRROR}" ]; then sed -i "s#https://dl-cdn.alpinelinux.org/alpine#${ALPINE_MIRROR}#g" /etc/apk/repositories; fi
RUN apk add --no-cache ca-certificates tzdata

WORKDIR /app

COPY --from=builder /bin/plugin /bin/plugin
COPY --from=builder /app/public.pem /app/public.pem

RUN adduser -D -u 1000 plugin
USER plugin

EXPOSE 8080

ENTRYPOINT ["/bin/plugin", "-public-key", "/app/public.pem"]
