# Build stage. Defaults use mirrors that are reachable from mainland China;
# callers can override every source with docker build --build-arg.
ARG GO_IMAGE=docker.m.daocloud.io/library/golang:1.23-alpine
ARG RUNTIME_IMAGE=docker.m.daocloud.io/library/alpine:3.19

FROM ${GO_IMAGE} AS builder

ARG APK_REPOSITORY=https://mirrors.aliyun.com/alpine
ARG GOPROXY=https://goproxy.cn,direct
ARG GOSUMDB=sum.golang.google.cn
ENV GOPROXY=${GOPROXY} GOSUMDB=${GOSUMDB}

WORKDIR /app

RUN sed -i "s#https://dl-cdn.alpinelinux.org/alpine#${APK_REPOSITORY}#g" /etc/apk/repositories \
    && apk add --no-cache git ca-certificates

COPY go.mod go.sum ./
RUN go mod download

COPY . .

ARG VERSION=dev
ARG EDITION=enterprise

RUN CGO_ENABLED=0 GOOS=linux go build \
    -ldflags "-s -w -X main.Version=${VERSION} -X main.DefaultEdition=${EDITION}" \
    -o /bin/plugin ./cmd/plugin

# Final stage
FROM ${RUNTIME_IMAGE}

ARG APK_REPOSITORY=https://mirrors.aliyun.com/alpine
RUN sed -i "s#https://dl-cdn.alpinelinux.org/alpine#${APK_REPOSITORY}#g" /etc/apk/repositories \
    && apk add --no-cache ca-certificates tzdata

WORKDIR /app

COPY --from=builder /bin/plugin /bin/plugin
COPY --from=builder /app/public.pem /app/public.pem

RUN adduser -D -u 1000 plugin
USER plugin

EXPOSE 8080

ENTRYPOINT ["/bin/plugin", "-public-key", "/app/public.pem"]
