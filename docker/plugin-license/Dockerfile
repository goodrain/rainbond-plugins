# Enterprise plugin frontend: the plugin's main.js embedded in the
# rainbond-plugin-template license server. /static/main.js is served only
# while rbd-system/rbd-license-info grants this plugin ID.
FROM --platform=$BUILDPLATFORM golang:1.24-alpine AS builder

ARG TARGETOS
ARG TARGETARCH
ARG GOPROXY=https://proxy.golang.org,direct

WORKDIR /src
COPY template/go.mod template/go.sum ./
RUN go mod download

COPY template/ ./
COPY main.js cmd/plugin/static/main.js
COPY plugin-id version backend-url ./

RUN go vet ./... && go test ./... && CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build \
    -ldflags "-s -w -X main.PluginID=$(cat plugin-id) -X main.Version=$(cat version) -X main.DefaultBackendURL=$(cat backend-url)" \
    -o /out/plugin ./cmd/plugin

FROM alpine:3.20

RUN apk add --no-cache ca-certificates tzdata \
 && adduser -D -u 1000 plugin

WORKDIR /app
COPY --from=builder /out/plugin /bin/plugin
COPY template/public.pem /app/public.pem

USER 1000
EXPOSE 8080

ENTRYPOINT ["/bin/plugin", "-public-key", "/app/public.pem"]
