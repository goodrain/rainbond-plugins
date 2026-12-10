# Build with the alarm directory as context so the current sibling web source is included.
FROM --platform=$BUILDPLATFORM node:22.22.1-alpine AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run test:request-path && npm run build

FROM --platform=$BUILDPLATFORM golang:1.22-alpine AS builder

ARG GOPROXY=https://proxy.golang.org,direct
ARG VERSION=dev

WORKDIR /src
COPY n9e/go.mod n9e/go.sum ./
RUN go mod download
RUN GOBIN=/usr/local/bin go install github.com/rakyll/statik@v0.1.7

COPY n9e/ ./
COPY --from=web /src/web/pub /out/web
# The tracked historical archive is excluded from the context and cannot be a fallback.
RUN rm -rf front/statik && mkdir -p front \
    && statik -f -src=/out/web -dest=./front \
    && CGO_ENABLED=0 go run ./cmd/verify-web-assets -dir /out/web
ARG TARGETOS
ARG TARGETARCH
RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build \
    -ldflags "-s -w -X github.com/ccfos/nightingale/v6/pkg/version.Version=${VERSION}" \
    -o /out/n9e ./cmd/center

FROM python:3-slim

WORKDIR /app
COPY --from=builder /out/n9e /app/n9e
COPY n9e/etc/ /app/
COPY n9e/integrations /app/integrations/
RUN pip install --no-cache-dir requests

EXPOSE 17000

CMD ["sh", "-c", "/app/n9e"]
