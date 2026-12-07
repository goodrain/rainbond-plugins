package httpapi

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/goodrain/rainbond-security-center/backend/internal/database"
)

func TestDatabaseUpdatesVerifyOriginalUserAcrossRegionProxy(t *testing.T) {
	var consoleCalls atomic.Int32
	console := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		consoleCalls.Add(1)
		if r.URL.Path != "/console/users/details" || r.Method != http.MethodGet {
			t.Error("user credentials sent outside fixed Console identity endpoint")
		}
		if r.Header.Get("X-Original-Authorization") != "" || r.Header.Get("X-User-IsAdmin") != "" {
			t.Error("untrusted identity assertions forwarded to Console")
		}
		admin, enterprise := false, "fixture-enterprise"
		switch r.Header.Get("Authorization") {
		case "GRJWT admin-fixture":
			admin = true
		case "GRJWT member-fixture":
		case "GRJWT other-enterprise-fixture":
			admin = true
			enterprise = "other-enterprise"
		default:
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		json.NewEncoder(w).Encode(map[string]interface{}{"code": 200, "data": map[string]interface{}{"bean": map[string]interface{}{"is_enterprise_admin": admin, "enterprise_id": enterprise}}})
	}))
	defer console.Close()
	manager, err := database.NewManager(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer manager.Close()
	plugin := httptest.NewServer(NewDatabaseUpdateHandler(manager, console.URL, "fixture-enterprise"))
	defer plugin.Close()
	tests := []struct {
		name, authorization, original string
		want                          int
		calls                         int32
	}{
		{"region proxy administrator", "region-fixture", "GRJWT admin-fixture", 200, 1},
		{"original user only", "", "GRJWT admin-fixture", 200, 1},
		{"direct user compatibility", "GRJWT admin-fixture", "", 200, 1},
		{"whitespace original", "region-fixture", "  GRJWT admin-fixture  ", 200, 1},
		{"member through region", "region-fixture", "GRJWT member-fixture", 403, 1},
		{"other enterprise through region", "region-fixture", "GRJWT other-enterprise-fixture", 403, 1},
		{"forged original", "region-fixture", "GRJWT forged-fixture", 403, 1},
		{"no fallback after rejected original", "GRJWT admin-fixture", "GRJWT forged-fixture", 403, 1},
		{"only region credential", "region-fixture", "", 403, 1},
		{"only identity claims", "", "", 403, 0},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			before := consoleCalls.Load()
			req, err := http.NewRequest(http.MethodPost, plugin.URL+"/api/v1/database-updates/uploads", nil)
			if err != nil {
				t.Fatal(err)
			}
			if test.authorization != "" {
				req.Header.Set("Authorization", test.authorization)
			}
			if test.original != "" {
				req.Header.Set("X-Original-Authorization", test.original)
			}
			req.Header.Set("X-User-IsAdmin", "true")
			req.Header.Set("X-User-Enterprise-ID", "fixture-enterprise")
			response, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			io.Copy(io.Discard, response.Body)
			response.Body.Close()
			if response.StatusCode != test.want {
				t.Fatalf("unexpected status %d, want %d", response.StatusCode, test.want)
			}
			if consoleCalls.Load()-before != test.calls {
				t.Fatal("credentials were not re-verified exactly once")
			}
			if test.want == 200 {
				if manager.State().Phase != "uploading" {
					t.Fatal("verified administrator could not create upload")
				}
				if err = manager.CancelUpload(); err != nil {
					t.Fatal(err)
				}
			} else if manager.State().Phase != "idle" {
				t.Fatal("unverified identity started an upload")
			}
		})
	}
}

type uploadDeadlineRecorder struct {
	*httptest.ResponseRecorder
	read, write time.Time
}

func (w *uploadDeadlineRecorder) SetReadDeadline(value time.Time) error  { w.read = value; return nil }
func (w *uploadDeadlineRecorder) SetWriteDeadline(value time.Time) error { w.write = value; return nil }
func TestUploadTimeoutExtensionRequiresVerifiedIdentityAndKeepsSizeLimit(t *testing.T) {
	console := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "GRJWT admin-fixture" {
			w.WriteHeader(401)
			return
		}
		w.Write([]byte(`{"code":200,"data":{"bean":{"is_enterprise_admin":true,"enterprise_id":"fixture-enterprise"}}}`))
	}))
	defer console.Close()
	manager, err := database.NewManager(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer manager.Close()
	id, err := manager.BeginUpload()
	if err != nil {
		t.Fatal(err)
	}
	handler := NewDatabaseUpdateHandler(manager, console.URL, "fixture-enterprise")
	for _, authorized := range []bool{false, true} {
		credential := "GRJWT forged-fixture"
		if authorized {
			credential = "GRJWT admin-fixture"
		}
		request := httptest.NewRequest(http.MethodPut, "/api/v1/database-updates/uploads/"+id+"?offset=0", bytes.NewReader(make([]byte, database.ChunkBytes+1)))
		request.Header.Set("Authorization", "region-fixture")
		request.Header.Set("X-Original-Authorization", credential)
		w := &uploadDeadlineRecorder{ResponseRecorder: httptest.NewRecorder()}
		handler.ServeHTTP(w, request)
		if !authorized {
			if w.Code != 403 || !w.read.IsZero() || !w.write.IsZero() {
				t.Fatal("unverified caller extended connection deadlines")
			}
		} else {
			if w.Code != 409 || w.read.Before(time.Now().Add(30*time.Second)) || w.write.Before(time.Now().Add(30*time.Second)) {
				t.Fatal("authorized transfer deadlines or per-chunk limit incorrect")
			}
		}
	}
	if manager.State().Offset != 0 {
		t.Fatal("oversized body wrote upload data")
	}
}
