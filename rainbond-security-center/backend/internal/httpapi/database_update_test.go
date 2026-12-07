package httpapi

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/goodrain/rainbond-security-center/backend/internal/database"
)

func TestDatabaseManagementRequiresVerifiedAdministrator(t *testing.T) {
	for _, admin := range []bool{false, true} {
		console := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/console/users/details" || r.Header.Get("Authorization") != "GRJWT test-session" {
				t.Error("authorization not forwarded correctly")
			}
			if admin {
				w.Write([]byte(`{"code":200,"data":{"bean":{"is_enterprise_admin":true,"enterprise_id":"fixture-enterprise"}}}`))
			} else {
				w.Write([]byte(`{"code":200,"data":{"bean":{"is_enterprise_admin":false,"enterprise_id":"fixture-enterprise"}}}`))
			}
		}))
		defer console.Close()
		m, e := database.NewManager(t.TempDir(), nil)
		if e != nil {
			t.Fatal(e)
		}
		defer m.Close()
		h := NewDatabaseUpdateHandler(m, console.URL, "fixture-enterprise")
		r := httptest.NewRequest(http.MethodGet, "/api/v1/database-updates", nil)
		r.Header.Set("Authorization", "GRJWT test-session")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		want := http.StatusForbidden
		if admin {
			want = 200
		}
		if w.Code != want {
			t.Fatalf("admin=%v got %d", admin, w.Code)
		}
	}
}
func TestDatabaseManagementFailsClosedWithoutSession(t *testing.T) {
	m, _ := database.NewManager(t.TempDir(), nil)
	defer m.Close()
	h := NewDatabaseUpdateHandler(m, "http://127.0.0.1:1", "")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/database-updates/online", nil))
	if w.Code != 403 {
		t.Fatal(w.Code)
	}
}

func TestDatabaseManagementRejectsAnotherEnterpriseAndMissingScope(t *testing.T) {
	console := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"code":200,"data":{"bean":{"is_enterprise_admin":true,"enterprise_id":"another-enterprise"}}}`))
	}))
	defer console.Close()
	m, err := database.NewManager(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	for scope, want := range map[string]int{"owner-enterprise": 403, "": 503} {
		h := NewDatabaseUpdateHandler(m, console.URL, scope)
		w := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodPost, "/api/v1/database-updates/uploads", nil)
		r.Header.Set("Authorization", "GRJWT local-fixture")
		h.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("scope %q: %d", scope, w.Code)
		}
	}
	if m.State().Phase != "idle" {
		t.Fatal("unauthorized request started an upload")
	}
}

func TestDatabaseManagementErrorsAndCancellation(t *testing.T) {
	console := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"code":200,"data":{"bean":{"is_enterprise_admin":true,"enterprise_id":"fixture-enterprise"}}}`))
	}))
	defer console.Close()
	m, err := database.NewManager(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	h := NewDatabaseUpdateHandler(m, console.URL, "fixture-enterprise")
	for _, test := range []struct {
		method, path string
		want         int
	}{{"GET", "/package", 404}, {"POST", "/apply", 409}, {"POST", "/initialize", 409}, {"DELETE", "/uploads", 409}, {"GET", "/uploads", 405}, {"GET", "/unknown", 405}, {"PUT", "/uploads/unknown?offset=0", 409}, {"POST", "/uploads/unknown/complete", 409}, {"GET", "/uploads/unknown/extra", 405}, {"POST", "/uploads", 200}, {"DELETE", "/uploads", 200}} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest(test.method, "/api/v1/database-updates"+test.path, nil)
		r.Header.Set("Authorization", "GRJWT local-fixture")
		h.ServeHTTP(w, r)
		if w.Code != test.want {
			t.Fatalf("%s %s: %d", test.method, test.path, w.Code)
		}
	}
	w := httptest.NewRecorder()
	NewDatabaseUpdateHandler(nil, console.URL, "fixture-enterprise").ServeHTTP(w, httptest.NewRequest("GET", "/api/v1/database-updates", nil))
	if w.Code != 503 {
		t.Fatal("disabled feature not explicit")
	}
}

func TestDatabaseManagementCanUseOnlyVerifiedEnterpriseFallback(t *testing.T) {
	console := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"code":200,"data":{"bean":{"is_enterprise_admin":true,"enterprise_id":"verified-enterprise"}}}`))
	}))
	defer console.Close()
	manager, err := database.NewManager(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer manager.Close()
	for _, test := range []struct {
		identity string
		want     int
	}{{"verified-enterprise", 200}, {"", 503}, {"another-enterprise", 403}} {
		h := NewDatabaseUpdateHandler(manager, console.URL, "", func() string { return test.identity })
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "/api/v1/database-updates", nil)
		r.Header.Set("Authorization", "GRJWT local-fixture")
		h.ServeHTTP(w, r)
		if w.Code != test.want {
			t.Fatalf("identity %q: %d", test.identity, w.Code)
		}
	}
}

func TestFirstInitializationRequiresSameVerifiedAdministrator(t *testing.T) {
	m, err := database.NewManager(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	for _, admin := range []bool{false, true} {
		console := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if admin {
				w.Write([]byte(`{"code":200,"data":{"bean":{"is_enterprise_admin":true,"enterprise_id":"owner"}}}`))
			} else {
				w.Write([]byte(`{"code":200,"data":{"bean":{"is_enterprise_admin":false,"enterprise_id":"owner"}}}`))
			}
		}))
		h := NewDatabaseUpdateHandler(m, console.URL, "owner")
		r := httptest.NewRequest("POST", "/api/v1/database-updates/initialize", nil)
		r.Header.Set("Authorization", "GRJWT local-fixture")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		want := 403
		if admin {
			want = 409
		}
		if w.Code != want {
			t.Fatalf("admin=%v got=%d", admin, w.Code)
		}
		console.Close()
	}
	if m.State().Phase != "idle" {
		t.Fatal("unauthorized or package-less initialization mutated state")
	}
}
