package main

import (
	"bytes"
	"context"
	"log"
	"net"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestLoadConfigUsesSafeDefaults(t *testing.T) {
	clearConfigEnv(t)

	config, err := loadConfigFromEnv()
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	if config.Port != 8080 {
		t.Fatalf("expected default port 8080, got %d", config.Port)
	}
	if config.MaxBodyBytes != 1<<20 {
		t.Fatalf("expected 1 MiB body limit, got %d", config.MaxBodyBytes)
	}
	if config.MaxEvents != 100 {
		t.Fatalf("expected 100 event limit, got %d", config.MaxEvents)
	}
	if config.LogRawEvent {
		t.Fatal("raw event logging must be disabled by default")
	}
}

func TestLoadConfigReadsEnvironment(t *testing.T) {
	t.Setenv("PORT", "9090")
	t.Setenv("NIGHTINGALE_WEBHOOK_TOKEN", "configured-outside-source")
	t.Setenv("MAX_BODY_BYTES", "2048")
	t.Setenv("MAX_EVENTS", "5")
	t.Setenv("LOG_RAW_EVENT", "true")

	config, err := loadConfigFromEnv()
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	if config.Port != 9090 || config.Token == "" || config.MaxBodyBytes != 2048 || config.MaxEvents != 5 || !config.LogRawEvent {
		t.Fatalf("unexpected config: %#v", config)
	}
}

func TestLoadConfigRejectsInvalidEnvironment(t *testing.T) {
	tests := []struct {
		name  string
		key   string
		value string
	}{
		{name: "port is not numeric", key: "PORT", value: "http"},
		{name: "port is out of range", key: "PORT", value: "70000"},
		{name: "body limit is not positive", key: "MAX_BODY_BYTES", value: "0"},
		{name: "event limit is not positive", key: "MAX_EVENTS", value: "-1"},
		{name: "raw flag is invalid", key: "LOG_RAW_EVENT", value: "sometimes"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			clearConfigEnv(t)
			t.Setenv(tt.key, tt.value)
			if _, err := loadConfigFromEnv(); err == nil {
				t.Fatalf("expected %s=%q to fail", tt.key, tt.value)
			}
		})
	}
}

func TestNewHTTPServerHasProductionTimeouts(t *testing.T) {
	config := serverConfig{Port: 9090, MaxBodyBytes: 1024, MaxEvents: 10}
	server := newHTTPServer(config, log.New(&bytes.Buffer{}, "", 0))

	if server.Addr != ":9090" {
		t.Fatalf("expected :9090, got %q", server.Addr)
	}
	if server.ReadHeaderTimeout < time.Second || server.ReadTimeout < time.Second || server.WriteTimeout < time.Second || server.IdleTimeout < time.Second {
		t.Fatal("expected all HTTP timeouts to be configured")
	}

	req, err := http.NewRequest(http.MethodGet, "http://example.test/healthz", nil)
	if err != nil {
		t.Fatalf("create request: %v", err)
	}
	res := &responseRecorder{header: make(http.Header)}
	server.Handler.ServeHTTP(res, req)
	if res.status != http.StatusOK {
		t.Fatalf("expected health status 200, got %d", res.status)
	}
}

func TestRunStartsAndStopsWithContext(t *testing.T) {
	clearConfigEnv(t)
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("reserve port: %v", err)
	}
	port := listener.Addr().(*net.TCPAddr).Port
	if err := listener.Close(); err != nil {
		t.Fatalf("release port: %v", err)
	}
	t.Setenv("PORT", strconv.Itoa(port))

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	var output bytes.Buffer
	if err := run(ctx, &output); err != nil {
		t.Fatalf("run server: %v", err)
	}
	if !strings.Contains(output.String(), `"message":"server started"`) {
		t.Fatalf("expected structured startup log, got %q", output.String())
	}
}

func clearConfigEnv(t *testing.T) {
	t.Helper()
	for _, key := range []string{"PORT", "NIGHTINGALE_WEBHOOK_TOKEN", "MAX_BODY_BYTES", "MAX_EVENTS", "LOG_RAW_EVENT"} {
		t.Setenv(key, "")
	}
}

type responseRecorder struct {
	header http.Header
	status int
}

func (r *responseRecorder) Header() http.Header { return r.header }
func (r *responseRecorder) Write(body []byte) (int, error) {
	return len(body), nil
}
func (r *responseRecorder) WriteHeader(status int) { r.status = status }
