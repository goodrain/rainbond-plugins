package server

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/goodrain/rainbond-plugin-template/pkg/license"
)

type testChecker struct{ valid bool }

func (c testChecker) IsValid() bool { return c.valid }
func (c testChecker) GetResult() *license.CheckResult {
	return &license.CheckResult{Valid: c.valid, Message: "not licensed"}
}

func newTestServer(t *testing.T, backend string, valid bool) *Server {
	t.Helper()
	s, err := New(Config{Checker: testChecker{valid}, BackendURL: backend,
		StaticFS: fstest.MapFS{"static/main.js": {Data: []byte("window.pluginFixture = true;")}}})
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestProxyPreservesAPIAndGrafanaRequests(t *testing.T) {
	paths := []string{"/api/v1/platform/overview?window=5m&limit=2", "/grafana/api/health?orgId=1", "/grafana/d/a%2Fb?orgId=1", "/grafana"}
	for _, path := range paths {
		t.Run(path, func(t *testing.T) {
			var gotURI, gotMethod, gotPrefix, gotBody string
			backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				gotURI = r.URL.RequestURI()
				gotMethod = r.Method
				gotPrefix = r.Header.Get("X-Forwarded-Prefix")
				data, _ := io.ReadAll(r.Body)
				gotBody = string(data)
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusAccepted)
				io.WriteString(w, `{"upstream":true}`)
			}))
			defer backend.Close()
			s := newTestServer(t, backend.URL, true)
			req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(`{"probe":true}`))
			req.Header.Set("X-Forwarded-Prefix", "/console/regions/test/proxy/plugins/rainbond-observability")
			rec := httptest.NewRecorder()
			s.httpServer.Handler.ServeHTTP(rec, req)
			if rec.Code != http.StatusAccepted || rec.Header().Get("Content-Type") != "application/json" || rec.Body.String() != `{"upstream":true}` {
				t.Fatalf("response: status=%d type=%q body=%q", rec.Code, rec.Header().Get("Content-Type"), rec.Body.String())
			}
			if gotURI != path || gotMethod != http.MethodPost || gotBody != `{"probe":true}` || gotPrefix != req.Header.Get("X-Forwarded-Prefix") {
				t.Fatalf("forwarded request: uri=%q method=%q body=%q prefix=%q", gotURI, gotMethod, gotBody, gotPrefix)
			}
		})
	}
}

func TestProxyRequiresLicense(t *testing.T) {
	calls := 0
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { calls++; w.WriteHeader(http.StatusNoContent) }))
	defer backend.Close()
	s := newTestServer(t, backend.URL, false)
	for _, path := range []string{"/api/v1/platform/overview", "/grafana", "/grafana/api/health", "/static/main.js"} {
		rec := httptest.NewRecorder()
		s.httpServer.Handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusForbidden {
			t.Errorf("%s status=%d; want 403", path, rec.Code)
		}
	}
	if calls != 0 {
		t.Fatalf("unlicensed requests reached backend: %d", calls)
	}
}

func TestProxyPreservesErrorsRedirectsAndUpgradeHeaders(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/missing":
			http.Error(w, "missing", http.StatusNotFound)
		case "/grafana":
			w.Header().Set("Location", "/grafana/")
			w.WriteHeader(http.StatusFound)
		case "/grafana/api/live/ws":
			if r.Header.Get("Upgrade") != "websocket" || !strings.EqualFold(r.Header.Get("Connection"), "upgrade") {
				t.Errorf("upgrade headers lost: %v", r.Header)
			}
			w.WriteHeader(http.StatusNoContent)
		}
	}))
	defer backend.Close()
	s := newTestServer(t, backend.URL, true)
	for path, want := range map[string]int{"/api/v1/missing": 404, "/grafana": 302, "/grafana/api/live/ws": 204} {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		if strings.HasSuffix(path, "/ws") {
			req.Header.Set("Connection", "Upgrade")
			req.Header.Set("Upgrade", "websocket")
		}
		rec := httptest.NewRecorder()
		s.httpServer.Handler.ServeHTTP(rec, req)
		if rec.Code != want {
			t.Errorf("%s status=%d; want %d", path, rec.Code, want)
		}
		if path == "/grafana" && rec.Header().Get("Location") != "/grafana/" {
			t.Errorf("redirect=%q", rec.Header().Get("Location"))
		}
	}
}

func TestProxyDisabledAndInvalidTargets(t *testing.T) {
	s := newTestServer(t, "", true)
	rec := httptest.NewRecorder()
	s.httpServer.Handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/platform/overview", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("unconfigured API status=%d", rec.Code)
	}
	for _, target := range []string{"ftp://backend:8080", "http://user@backend:8080", "http://backend:8080/prefix", "http://backend:8080?x=1", "http://backend:8080#fragment", "://bad"} {
		if _, err := New(Config{BackendURL: target}); err == nil {
			t.Errorf("accepted target %q", target)
		}
	}
}

func TestStaticAndHealthKeepLicenseChecks(t *testing.T) {
	for _, valid := range []bool{true, false} {
		s := newTestServer(t, "", valid)
		for path, status := range map[string]int{"/static/main.js": 200, "/healthz": 200} {
			if !valid {
				if path == "/healthz" {
					status = 503
				} else {
					status = 403
				}
			}
			rec := httptest.NewRecorder()
			s.httpServer.Handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
			if rec.Code != status {
				t.Errorf("valid=%v %s status=%d; want %d", valid, path, rec.Code, status)
			}
			if valid && path == "/static/main.js" && !strings.Contains(rec.Body.String(), "pluginFixture") {
				t.Fatal("embedded frontend was not served")
			}
		}
		if err := s.Shutdown(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
}

func TestProxyUnavailableDoesNotExposeUpstream(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	backend.Close()
	s := newTestServer(t, backend.URL, true)
	rec := httptest.NewRecorder()
	s.httpServer.Handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/platform/overview", nil))
	if rec.Code != http.StatusBadGateway || strings.Contains(rec.Body.String(), backend.URL) {
		t.Fatalf("unexpected failure response: status=%d body=%q", rec.Code, rec.Body.String())
	}
}
