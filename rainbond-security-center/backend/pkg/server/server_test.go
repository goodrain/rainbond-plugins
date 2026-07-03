package server

import (
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"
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

func TestStaticJSRequiresGateApproval(t *testing.T) {
	srv := New(Config{
		Addr:     ":0",
		Gate:     stubGate{allowed: false, message: "blocked"},
		StaticFS: fstest.MapFS{"static/main.js": {Data: []byte("console.log('test')")}},
	})

	req := httptest.NewRequest(http.MethodGet, "/static/main.js", nil)
	rec := httptest.NewRecorder()
	srv.httpServer.Handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403, got %d", rec.Code)
	}
}

func TestStaticJSServesEmbeddedFileWhenAllowed(t *testing.T) {
	srv := New(Config{
		Addr:     ":0",
		Gate:     stubGate{allowed: true, message: "ok"},
		StaticFS: fstest.MapFS{"static/main.js": {Data: []byte("console.log('ok')")}},
	})

	req := httptest.NewRequest(http.MethodGet, "/static/main.js", nil)
	rec := httptest.NewRecorder()
	srv.httpServer.Handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}

	body, err := io.ReadAll(rec.Body)
	if err != nil {
		t.Fatalf("read response body: %v", err)
	}

	if string(body) != "console.log('ok')" {
		t.Fatalf("unexpected body %q", string(body))
	}
}

func TestHealthzUsesGateState(t *testing.T) {
	srv := New(Config{
		Addr:     ":0",
		Gate:     stubGate{allowed: false, message: "license expired"},
		StaticFS: fstest.MapFS{"static/main.js": {Data: []byte("console.log('ok')")}},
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

func TestAPIRequiresGateApproval(t *testing.T) {
	srv := New(Config{
		Addr:     ":0",
		Gate:     stubGate{allowed: false, message: "blocked"},
		StaticFS: fstest.MapFS{"static/main.js": {Data: []byte("console.log('ok')")}},
		APIHandler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusOK)
			w.Write([]byte("api"))
		}),
	})

	req := httptest.NewRequest(http.MethodGet, "/api/v1/security-reports/platform", nil)
	rec := httptest.NewRecorder()
	srv.httpServer.Handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403, got %d", rec.Code)
	}
}

func TestAPIRoutesToConfiguredHandlerWhenAllowed(t *testing.T) {
	srv := New(Config{
		Addr:     ":0",
		Gate:     stubGate{allowed: true, message: "ok"},
		StaticFS: fstest.MapFS{"static/main.js": {Data: []byte("console.log('ok')")}},
		APIHandler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/api/v1/security-reports/platform" {
				t.Fatalf("unexpected path %q", r.URL.Path)
			}
			w.WriteHeader(http.StatusOK)
			w.Write([]byte("api"))
		}),
	})

	req := httptest.NewRequest(http.MethodGet, "/api/v1/security-reports/platform", nil)
	rec := httptest.NewRecorder()
	srv.httpServer.Handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if rec.Body.String() != "api" {
		t.Fatalf("unexpected body %q", rec.Body.String())
	}
}
