FROM --platform=$BUILDPLATFORM node:22-alpine AS frontend
WORKDIR /frontend
RUN corepack enable && corepack prepare yarn@1.22.22 --activate
COPY ui/package.json ui/yarn.lock ./
RUN HUSKY=0 yarn install --frozen-lockfile --network-timeout 600000
COPY ui/ ./
RUN yarn build

FROM --platform=$BUILDPLATFORM golang:1.25-alpine AS builder
WORKDIR /app
ARG GOPROXY=https://goproxy.cn,direct
ENV GOPROXY=${GOPROXY}
RUN apk add --no-cache git ca-certificates
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/ ./
COPY --from=frontend /frontend/dist/main.js ./cmd/plugin/static/main.js
ARG VERSION=dev
ARG TARGETOS=linux
ARG TARGETARCH
RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build \
    -ldflags "-s -w -X main.Version=${VERSION}" -o /bin/plugin ./cmd/plugin \
    && CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build -trimpath -o /app/node-inventory ./cmd/node-inventory \
    && CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build -trimpath -o /app/node-cleanup ./cmd/node-cleanup \
    && CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build -trimpath -o /app/registry-acceptance ./cmd/registry-acceptance

FROM alpine:3.19
RUN apk add --no-cache ca-certificates tzdata
WORKDIR /app
COPY --from=builder /bin/plugin /bin/plugin
COPY --from=builder /app/node-inventory /app/node-inventory
COPY --from=builder /app/node-cleanup /app/node-cleanup
COPY --from=builder /app/registry-acceptance /app/registry-acceptance
COPY --from=builder /app/public.pem /app/public.pem
RUN adduser -D -u 1000 plugin
USER plugin
EXPOSE 8080
ENTRYPOINT ["/bin/plugin", "-public-key", "/app/public.pem"]
CMD ["-plugin-id", "rainbond-enterprise-base"]
