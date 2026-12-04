package server

import (
	"bytes"
	"compress/gzip"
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

func gzipBytes(t *testing.T, content string) []byte {
	t.Helper()

	var buffer bytes.Buffer
	writer := gzip.NewWriter(&buffer)
	if _, err := writer.Write([]byte(content)); err != nil {
		t.Fatalf("write gzip content: %v", err)
	}
	if err := writer.Close(); err != nil {
		t.Fatalf("close gzip writer: %v", err)
	}
	return buffer.Bytes()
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

func TestStaticJSServesHashedEmbeddedFileWhenAllowed(t *testing.T) {
	srv := New(Config{
		Addr:     ":0",
		Gate:     stubGate{allowed: true, message: "ok"},
		StaticFS: fstest.MapFS{"static/a1b2c3d4.js": {Data: []byte("console.log('hashed')")}},
	})

	req := httptest.NewRequest(http.MethodGet, "/static/a1b2c3d4.js", nil)
	rec := httptest.NewRecorder()
	srv.httpServer.Handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if rec.Body.String() != "console.log('hashed')" {
		t.Fatalf("unexpected body %q", rec.Body.String())
	}
}

func TestStaticJSServesPrecompressedGzipWhenAvailable(t *testing.T) {
	const content = "console.log('ok')"
	gzipContent := gzipBytes(t, content)
	srv := New(Config{
		Addr: ":0",
		Gate: stubGate{allowed: true, message: "ok"},
		StaticFS: fstest.MapFS{
			"static/main.js":    {Data: []byte(content)},
			"static/main.js.gz": {Data: gzipContent},
		},
	})

	req := httptest.NewRequest(http.MethodGet, "/static/main.js", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	rec := httptest.NewRecorder()
	srv.httpServer.Handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if rec.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected gzip response, got %q", rec.Header().Get("Content-Encoding"))
	}
	if !bytes.Equal(rec.Body.Bytes(), gzipContent) {
		t.Fatalf("expected precompressed gzip body")
	}
}

func TestStaticJSServesHashedPrecompressedGzipWhenAvailable(t *testing.T) {
	const content = "console.log('hashed gzip')"
	gzipContent := gzipBytes(t, content)
	srv := New(Config{
		Addr: ":0",
		Gate: stubGate{allowed: true, message: "ok"},
		StaticFS: fstest.MapFS{
			"static/a1b2c3d4.js":    {Data: []byte(content)},
			"static/a1b2c3d4.js.gz": {Data: gzipContent},
		},
	})

	req := httptest.NewRequest(http.MethodGet, "/static/a1b2c3d4.js", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	rec := httptest.NewRecorder()
	srv.httpServer.Handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if rec.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected gzip response, got %q", rec.Header().Get("Content-Encoding"))
	}
	if !bytes.Equal(rec.Body.Bytes(), gzipContent) {
		t.Fatalf("expected precompressed gzip body")
	}
}

func TestStaticJSServesGzipWhenAccepted(t *testing.T) {
	srv := New(Config{
		Addr:     ":0",
		Gate:     stubGate{allowed: true, message: "ok"},
		StaticFS: fstest.MapFS{"static/main.js": {Data: []byte("console.log('ok')")}},
	})

	req := httptest.NewRequest(http.MethodGet, "/static/main.js", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	rec := httptest.NewRecorder()
	srv.httpServer.Handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if rec.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected gzip response, got %q", rec.Header().Get("Content-Encoding"))
	}
	if rec.Header().Get("Vary") != "Accept-Encoding" {
		t.Fatalf("expected Vary: Accept-Encoding, got %q", rec.Header().Get("Vary"))
	}

	reader, err := gzip.NewReader(rec.Body)
	if err != nil {
		t.Fatalf("create gzip reader: %v", err)
	}
	defer reader.Close()
	body, err := io.ReadAll(reader)
	if err != nil {
		t.Fatalf("read gzip response body: %v", err)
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

func TestDatabaseStatusRequiresGateApproval(t *testing.T) {
	srv := New(Config{
		Gate: stubGate{allowed: false, message: "blocked"},
		APIHandler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			t.Error("database metadata handler must not run without gate approval")
		}),
	})
	rec := httptest.NewRecorder()
	srv.httpServer.Handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/database-status", nil))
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
