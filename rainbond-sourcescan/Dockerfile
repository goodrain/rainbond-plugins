# Build stage
FROM golang:1.23-alpine AS builder

# Install build dependencies including gcc and sqlite-dev for CGO
RUN apk add --no-cache git ca-certificates tzdata gcc musl-dev sqlite-dev

WORKDIR /app

# Copy go mod files
COPY go.mod go.sum ./

# Download dependencies
RUN go mod download && go mod verify

# Copy source code
COPY . .

# Build the application with optimization flags
RUN CGO_ENABLED=1 GOOS=linux GOARCH=amd64 go build \
    -ldflags="-w -s -X main.Version=$(date +%Y%m%d-%H%M%S)" \
    -trimpath \
    -o rainbond-sourcescan ./cmd/server

# Final stage
FROM alpine:latest

# Install runtime dependencies including sqlite libs for CGO binary
RUN apk --no-cache add ca-certificates wget tzdata git sqlite-libs && \
    cp /usr/share/zoneinfo/Asia/Shanghai /etc/localtime && \
    echo "Asia/Shanghai" > /etc/timezone

WORKDIR /app

# Copy timezone data and binary from builder
COPY --from=builder /usr/share/zoneinfo /usr/share/zoneinfo
COPY --from=builder /app/rainbond-sourcescan .

# Create necessary directories
RUN mkdir -p /app/data /source-code && \
    adduser -D -u 1000 appuser && \
    chown -R appuser:appuser /app /source-code

USER appuser

# Expose HTTP port
EXPOSE 8080

# Health check
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:8080/health || exit 1

# Run the application
ENTRYPOINT ["/app/rainbond-sourcescan"]
