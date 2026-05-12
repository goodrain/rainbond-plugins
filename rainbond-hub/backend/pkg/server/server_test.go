package server

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/sirupsen/logrus"
)

func TestStaticRouteIsRemoved(t *testing.T) {
	srv := New(Config{
		Addr: ":0",
	})

	req := httptest.NewRequest(http.MethodGet, "/static/main.js", nil)
	rec := httptest.NewRecorder()
	srv.httpServer.Handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", rec.Code)
	}
}

func TestHealthzAlwaysReturnsOK(t *testing.T) {
	srv := New(Config{
		Addr: ":0",
	})

	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	rec := httptest.NewRecorder()
	srv.httpServer.Handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}

	if rec.Body.String() != "ok" {
		t.Fatalf("unexpected body %q", rec.Body.String())
	}
}

func TestServerRoutesAPIHandler(t *testing.T) {
	apiHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusAccepted)
		_, _ = w.Write([]byte("api"))
	})

	srv := New(Config{
		Addr:       ":0",
		APIHandler: apiHandler,
	})

	req := httptest.NewRequest(http.MethodGet, "/api/v1/install/status", nil)
	rec := httptest.NewRecorder()
	srv.httpServer.Handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusAccepted {
		t.Fatalf("expected 202, got %d", rec.Code)
	}
	if rec.Body.String() != "api" {
		t.Fatalf("unexpected body %q", rec.Body.String())
	}
}

func TestServerLogsAPIRequests(t *testing.T) {
	var logBuffer bytes.Buffer
	logger := logrus.New()
	logger.SetOutput(&logBuffer)
	logger.SetFormatter(&logrus.TextFormatter{
		DisableTimestamp: true,
		DisableColors:    true,
	})

	apiHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusAccepted)
		_, _ = w.Write([]byte("api"))
	})

	srv := New(Config{
		Addr:       ":0",
		APIHandler: apiHandler,
		Logger:     logger,
	})

	req := httptest.NewRequest(http.MethodGet, "/api/v1/imagehub/status?from=test", nil)
	req.RemoteAddr = "10.0.0.8:12345"
	rec := httptest.NewRecorder()
	srv.httpServer.Handler.ServeHTTP(rec, req)

	logOutput := logBuffer.String()
	for _, expected := range []string{
		"Handled HTTP request",
		"method=GET",
		`path="/api/v1/imagehub/status?from=test"`,
		"status=202",
		`remote_addr="10.0.0.8:12345"`,
	} {
		if !strings.Contains(logOutput, expected) {
			t.Fatalf("expected log output to contain %q, got %q", expected, logOutput)
		}
	}
}

func TestServerUsesExtendedTimeoutsForArchiveTransfers(t *testing.T) {
	srv := New(Config{
		Addr: ":0",
	})

	if srv.httpServer.ReadTimeout < 10*time.Minute {
		t.Fatalf("expected read timeout >= 10m, got %s", srv.httpServer.ReadTimeout)
	}
	if srv.httpServer.WriteTimeout < 10*time.Minute {
		t.Fatalf("expected write timeout >= 10m, got %s", srv.httpServer.WriteTimeout)
	}
	if srv.httpServer.ReadHeaderTimeout != 15*time.Second {
		t.Fatalf("expected read header timeout 15s, got %s", srv.httpServer.ReadHeaderTimeout)
	}
}
