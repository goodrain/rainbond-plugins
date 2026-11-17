FROM golang:1.24-alpine AS builder

WORKDIR /src

COPY go.mod ./
COPY cmd ./cmd
COPY internal ./internal

RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/nightingale-webhook-logger ./cmd/server

FROM alpine:3.19

RUN apk add --no-cache ca-certificates && \
    addgroup -S app && \
    adduser -S -G app app

COPY --from=builder /out/nightingale-webhook-logger /usr/local/bin/nightingale-webhook-logger

USER app

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:${PORT:-8080}/healthz || exit 1

ENTRYPOINT ["/usr/local/bin/nightingale-webhook-logger"]
