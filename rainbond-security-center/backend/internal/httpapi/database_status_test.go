package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/goodrain/rainbond-security-center/backend/internal/model"
	"github.com/goodrain/rainbond-security-center/backend/internal/service"
)

type databaseStatusService struct {
	service.SecurityService
	status model.DatabaseStatus
}

func (s databaseStatusService) GetDatabaseStatus(context.Context) model.DatabaseStatus {
	return s.status
}

func TestDatabaseStatusEndpoint(t *testing.T) {
	updated := time.Date(2026, 12, 4, 6, 0, 0, 0, time.UTC)
	h := New(databaseStatusService{SecurityService: service.NewMockSecurityService(), status: model.DatabaseStatus{Status: "available", UpdatedAt: &updated}})
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/database-status", nil))
	if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("unexpected response: %d %v", rec.Code, rec.Header())
	}
	var status model.DatabaseStatus
	if err := json.Unmarshal(decodeEnvelope(t, rec).Data, &status); err != nil {
		t.Fatal(err)
	}
	if status.UpdatedAt == nil || !status.UpdatedAt.Equal(updated) || status.Status != "available" {
		t.Fatalf("unexpected metadata: %+v", status)
	}
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/v1/database-status", nil))
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("expected read-only endpoint, got %d", rec.Code)
	}
}

func TestDatabaseStatusUnavailableDoesNotInventTime(t *testing.T) {
	h := New(databaseStatusService{SecurityService: service.NewMockSecurityService(), status: model.DatabaseStatus{Status: "unavailable", Message: "暂时无法读取漏洞库信息"}})
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/database-status", nil))
	var payload map[string]interface{}
	if err := json.Unmarshal(decodeEnvelope(t, rec).Data, &payload); err != nil {
		t.Fatal(err)
	}
	if _, exists := payload["updated_at"]; exists {
		t.Fatalf("must not invent update time: %v", payload)
	}
	if payload["status"] != "unavailable" {
		t.Fatalf("unexpected status: %v", payload)
	}
}
