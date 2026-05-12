# Build stage
FROM --platform=$BUILDPLATFORM golang:1.24-alpine AS builder

WORKDIR /app

RUN apk add --no-cache git ca-certificates

COPY go.mod go.sum ./
RUN go mod download

COPY . .

ARG VERSION=dev
ARG TARGETOS=linux
ARG TARGETARCH=amd64

RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build \
    -ldflags "-s -w -X main.Version=${VERSION}" \
    -o /bin/rainbond-hub ./cmd/plugin

# Final stage
FROM alpine:3.19

RUN apk add --no-cache ca-certificates tzdata

WORKDIR /app

COPY --from=builder /bin/rainbond-hub /bin/rainbond-hub

RUN adduser -D -u 1000 plugin \
    && mkdir -p /var/lib/rainbond-hub \
    && chown -R plugin:plugin /var/lib/rainbond-hub

ENV RAINBOND_HUB_DB_PATH=/var/lib/rainbond-hub/rainbond-hub.db
USER plugin

EXPOSE 8080

ENTRYPOINT ["/bin/rainbond-hub"]
