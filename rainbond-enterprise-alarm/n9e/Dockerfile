# N9e (Nightingale) for the alarm plugin. The alarm web UI (../web) is embedded
# as front/statik; refresh it with ../scripts/refresh-n9e-front.sh.
FROM --platform=$BUILDPLATFORM golang:1.22-alpine AS builder

ARG TARGETOS
ARG TARGETARCH
ARG GOPROXY=https://proxy.golang.org,direct
ARG VERSION=dev

WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download

COPY . .
RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build \
    -ldflags "-s -w -X github.com/ccfos/nightingale/v6/pkg/version.Version=${VERSION}" \
    -o /out/n9e ./cmd/center

FROM python:3-slim

WORKDIR /app
COPY --from=builder /out/n9e /app/n9e
COPY etc/ /app/
COPY integrations /app/integrations/
RUN pip install --no-cache-dir requests

EXPOSE 17000

CMD ["sh", "-c", "/app/n9e"]
