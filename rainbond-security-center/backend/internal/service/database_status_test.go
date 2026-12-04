package service

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestDatabaseStatusUsesTrivyMetadata(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/version" {
			t.Errorf("unexpected upstream request: %s %s", r.Method, r.URL.Path)
		}
		fmt.Fprint(w, `{"Version":"0.71.1","VulnerabilityDB":{"Version":2,"UpdatedAt":"2026-12-04T06:00:00Z","DownloadedAt":"2026-12-04T07:00:00Z","NextUpdate":"2026-12-04T12:00:00Z"}}`)
	}))
	defer server.Close()
	reader := NewTrivyDatabaseStatusReader(server.URL + "/")
	reader.now = func() time.Time { return time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC) }
	status := reader.Read(context.Background())
	if status.Status != "available" || status.ScannerVersion != "0.71.1" {
		t.Fatalf("unexpected status: %+v", status)
	}
	if status.UpdatedAt == nil || status.UpdatedAt.Format(time.RFC3339) != "2026-12-04T06:00:00Z" {
		t.Fatalf("must use database publication time, not download or scan time: %+v", status)
	}
	if status.DownloadedAt == nil || status.DownloadedAt.Format(time.RFC3339) != "2026-12-04T07:00:00Z" {
		t.Fatalf("missing distinct local download time: %+v", status)
	}
}

func TestDatabaseStatusMissingOrExpiredMetadata(t *testing.T) {
	for _, tc := range []struct{ name, body, want string }{
		{"not downloaded", `{"Version":"0.71.1"}`, "unknown"},
		{"zero time", `{"VulnerabilityDB":{"UpdatedAt":"0001-01-01T00:00:00Z"}}`, "unknown"},
		{"download time alone", `{"VulnerabilityDB":{"DownloadedAt":"2026-12-04T07:00:00Z"}}`, "unknown"},
		{"update due", `{"VulnerabilityDB":{"UpdatedAt":"2026-12-04T06:00:00Z","NextUpdate":"2026-12-04T09:00:00Z"}}`, "update_due"},
		{"no next update", `{"VulnerabilityDB":{"UpdatedAt":"2026-12-04T06:00:00Z"}}`, "unknown"},
		{"future publication", `{"VulnerabilityDB":{"UpdatedAt":"2099-01-01T00:00:00Z","NextUpdate":"2099-01-02T00:00:00Z"}}`, "unknown"},
		{"invalid schedule", `{"VulnerabilityDB":{"UpdatedAt":"2026-12-04T06:00:00Z","NextUpdate":"2026-12-03T09:00:00Z"}}`, "unknown"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, tc.body) }))
			defer server.Close()
			reader := NewTrivyDatabaseStatusReader(server.URL)
			reader.now = func() time.Time { return time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC) }
			status := reader.Read(context.Background())
			if status.Status != tc.want {
				t.Fatalf("expected %s, got %+v", tc.want, status)
			}
			if tc.want == "update_due" && strings.Contains(status.Message, "失败") {
				t.Fatalf("update deadline alone must not claim a failed download: %+v", status)
			}
			if tc.name == "download time alone" && status.UpdatedAt != nil {
				t.Fatalf("must not substitute download time for database update time: %+v", status)
			}
		})
	}
}

func TestDatabaseStatusUpstreamErrorsRemainSafe(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		code       int
	}{
		{"invalid json", "not json", http.StatusOK},
		{"invalid time", `{"VulnerabilityDB":{"UpdatedAt":"bad"}}`, http.StatusOK},
		{"upstream error", "private upstream detail", http.StatusServiceUnavailable},
		{"oversized", strings.Repeat(" ", 65537), http.StatusOK},
		{"trailing data", `{"Version":"0.71.1"} {}`, http.StatusOK},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(tc.code); fmt.Fprint(w, tc.body) }))
			defer server.Close()
			status := NewTrivyDatabaseStatusReader(server.URL).Read(context.Background())
			if status.Status != "unavailable" || status.UpdatedAt != nil || strings.Contains(status.Message, "private upstream") {
				t.Fatalf("unsafe or misleading upstream failure status: %+v", status)
			}
		})
	}
}

func TestDatabaseStatusDoesNotFollowRedirects(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { t.Error("redirect must not be followed") }))
	defer target.Close()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, target.URL, http.StatusFound) }))
	defer server.Close()
	if got := NewTrivyDatabaseStatusReader(server.URL).Read(context.Background()); got.Status != "unavailable" {
		t.Fatalf("expected unavailable, got %+v", got)
	}
}

func TestDatabaseStatusRespectsCancellationAndConfiguration(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if got := NewTrivyDatabaseStatusReader("http://127.0.0.1:1").Read(ctx); got.Status != "unavailable" {
		t.Fatalf("expected cancelled read to be unavailable, got %+v", got)
	}
	for _, address := range []string{"", "file:///tmp/metadata.json", "http://", "http://user@localhost", "http://localhost?target=other"} {
		if got := NewTrivyDatabaseStatusReader(address).Read(context.Background()); got.Status != "unknown" || got.UpdatedAt != nil {
			t.Fatalf("invalid configuration must not produce timestamps: %+v", got)
		}
	}
}

func TestDatabaseStatusRequestTimeout(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		<-r.Context().Done()
	}))
	defer server.Close()
	reader := NewTrivyDatabaseStatusReader(server.URL)
	reader.client.Timeout = 30 * time.Millisecond
	if got := reader.Read(context.Background()); got.Status != "unavailable" || got.UpdatedAt != nil {
		t.Fatalf("timed-out metadata must not produce a successful status: %+v", got)
	}
}

func TestDatabaseStatusReaderDelegation(t *testing.T) {
	ctx := context.Background()
	if got := NewMockSecurityService().GetDatabaseStatus(ctx); got.Status != "unknown" || got.UpdatedAt != nil {
		t.Fatalf("mock must not invent update time: %+v", got)
	}
	svc := NewTrivySecurityService(nil, TrivyServiceOptions{})
	if got := svc.GetDatabaseStatus(ctx); got.Status != "unknown" {
		t.Fatalf("expected unknown, got %+v", got)
	}
	svc.opts.DatabaseStatusReader = NewTrivyDatabaseStatusReader("")
	if got := svc.GetDatabaseStatus(ctx); got.Status != "unknown" {
		t.Fatalf("unexpected delegated status: %+v", got)
	}
}
