package runtime

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/coretransport"
)

func TestLegacyRuntimeReportsReadinessWithoutManagedBootstrap(t *testing.T) {
	runtime, err := New(Config{Mode: "fixture", Addr: "127.0.0.1:8096", StateFile: filepath.Join(t.TempDir(), "state.json"), ScanOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("GET", "http://localhost/api/v1/installation", nil)
	r.RemoteAddr = "127.0.0.1:1234"
	w := httptest.NewRecorder()
	runtime.ServeHTTP(w, r)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"phase":"ready"`) {
		t.Fatal("legacy runtime was confused with an unsupported platform", w.Code)
	}
}

func TestManagedInstallationInitializesThroughSignedConsoleAndUnlocksWhenReady(t *testing.T) {
	phase := "initializing"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/console/cleanup/internal/coordination/enterprise/region" || r.Header.Get("X-Cleanup-Coordination-Signature") == "" {
			t.Error("installation did not use scoped Console transport")
		}
		var body struct{ Path, Body string }
		json.NewDecoder(r.Body).Decode(&body)
		if body.Path != "/v2/cleanup/installations/reconcile" || body.Body != "{}" {
			t.Error("installation allowed runtime overrides")
		}
		json.NewEncoder(w).Encode(map[string]any{"bean": map[string]any{"protocol": 1, "phase": phase}})
	}))
	defer server.Close()
	monitor, err := newInstallationMonitor(server.URL, coretransport.Console{Enterprise: "enterprise", Region: "region", Key: []byte(strings.Repeat("fixture", 8))}, true)
	if err != nil {
		t.Fatal(err)
	}
	called := false
	guarded := monitor.guard(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { called = true; w.WriteHeader(204) }), func(r *http.Request) bool { return r.Header.Get("X-Test-User") == "administrator" })
	request := httptest.NewRequest("POST", "/api/v1/clusters/region/scans", strings.NewReader("{}"))
	request.Header.Set("X-Test-User", "administrator")
	response := httptest.NewRecorder()
	guarded.ServeHTTP(response, request)
	if response.Code != 503 || called {
		t.Fatal("scan started before installation was ready")
	}
	monitor.poll(context.Background())
	if monitor.snapshot().Phase != "initializing" {
		t.Fatal("missing initialization state")
	}
	phase = "ready"
	monitor.poll(context.Background())
	response = httptest.NewRecorder()
	guarded.ServeHTTP(response, request)
	if response.Code != 204 || !called {
		t.Fatal("ready installation did not unlock")
	}
	response = httptest.NewRecorder()
	guarded.ServeHTTP(response, httptest.NewRequest("GET", "/api/v1/installation", nil))
	if response.Code != 403 {
		t.Fatal("installation status exposed without authorization")
	}
}
