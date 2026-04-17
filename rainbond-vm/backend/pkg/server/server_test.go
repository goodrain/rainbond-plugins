package server

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

type stubGate struct {
	allowed bool
	message string
}

func (g stubGate) Allowed() bool {
	return g.allowed
}

func (g stubGate) Message() string {
	return g.message
}

func TestStaticRouteIsRemoved(t *testing.T) {
	srv := New(Config{
		Addr: ":0",
		Gate: stubGate{allowed: false, message: "blocked"},
	})

	req := httptest.NewRequest(http.MethodGet, "/static/main.js", nil)
	rec := httptest.NewRecorder()
	srv.httpServer.Handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", rec.Code)
	}
}

func TestHealthzUsesGateState(t *testing.T) {
	srv := New(Config{
		Addr: ":0",
		Gate: stubGate{allowed: false, message: "license expired"},
	})

	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	rec := httptest.NewRecorder()
	srv.httpServer.Handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503, got %d", rec.Code)
	}

	if rec.Body.String() != "license expired" {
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
		Gate:       stubGate{allowed: false, message: "blocked"},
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
