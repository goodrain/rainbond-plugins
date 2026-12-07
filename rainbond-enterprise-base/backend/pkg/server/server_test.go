package server

import (
	"embed"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/pkg/license"
)

type testLicense struct{ valid bool }

func (l *testLicense) IsValid() bool                   { return l.valid }
func (l *testLicense) GetResult() *license.CheckResult { return &license.CheckResult{Valid: l.valid} }

func TestCleanupRequiresLicenseAndPreservesSignedRequest(t *testing.T) {
	gate := &testLicense{}
	calls := 0
	cleanup := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.URL.RequestURI() != "/api/v1/clusters/region/policies?kind=registry" {
			t.Fatal("signed target was changed", r.URL)
		}
		if r.Header.Get("X-Cleanup-Context") != "signed-context" {
			t.Fatal("signature context lost")
		}
		w.WriteHeader(http.StatusAccepted)
	})
	srv := New(Config{Checker: gate, StaticFS: embed.FS{}, CleanupHandler: cleanup})
	request := httptest.NewRequest(http.MethodPost, "/api/v1/clusters/region/policies?kind=registry", nil)
	request.Header.Set("X-Cleanup-Context", "signed-context")
	for _, valid := range []bool{false, true, false} {
		gate.valid = valid
		out := httptest.NewRecorder()
		srv.httpServer.Handler.ServeHTTP(out, request)
		want := http.StatusForbidden
		if valid {
			want = http.StatusAccepted
		}
		if out.Code != want {
			t.Fatalf("valid=%v status=%d", valid, out.Code)
		}
	}
	if calls != 1 {
		t.Fatalf("unlicensed request reached cleanup: %d", calls)
	}
}

func TestOrdinaryPluginDoesNotExposeCleanupAPI(t *testing.T) {
	srv := New(Config{Checker: &testLicense{true}})
	out := httptest.NewRecorder()
	srv.httpServer.Handler.ServeHTTP(out, httptest.NewRequest("GET", "/api/v1/clusters", nil))
	if out.Code != http.StatusNotFound {
		t.Fatal(out.Code)
	}
}
