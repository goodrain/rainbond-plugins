package httpapi

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/goodrain/rainbond-security-center/backend/internal/model"
	"github.com/goodrain/rainbond-security-center/backend/internal/service"
)

type exportSnapshotContextKey struct{}
type snapshotAwareService struct {
	service.SecurityService
	pinned bool
}

func (s *snapshotAwareService) SnapshotContext(ctx context.Context) (context.Context, error) {
	s.pinned = true
	return context.WithValue(ctx, exportSnapshotContextKey{}, true), nil
}
func (s *snapshotAwareService) GetPlatformReport(ctx context.Context) (model.PlatformReport, error) {
	report, err := s.SecurityService.GetPlatformReport(ctx)
	report.ScanTrust.SnapshotID = "snapshot-test"
	return report, err
}
func (s *snapshotAwareService) ListTeamSummaries(ctx context.Context) (model.TeamSummaryList, error) {
	if ctx.Value(exportSnapshotContextKey{}) != true {
		panic("team read not pinned")
	}
	return s.SecurityService.ListTeamSummaries(ctx)
}
func (s *snapshotAwareService) ListIssues(ctx context.Context, q model.IssueQuery) (model.IssueList, error) {
	if ctx.Value(exportSnapshotContextKey{}) != true {
		panic("page read not pinned")
	}
	return s.SecurityService.ListIssues(ctx, q)
}
func TestTrustExportPinsContextAndRejectsChangedPageSnapshot(t *testing.T) {
	svc := &snapshotAwareService{SecurityService: service.NewMockSecurityService()}
	h := New(svc)
	for _, test := range []struct {
		id     string
		status int
	}{{"snapshot-test", 200}, {"old-snapshot", 409}} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/security-reports/export?snapshot_id="+test.id, nil))
		if rec.Code != test.status || !svc.pinned {
			t.Fatalf("snapshot check: status=%d pinned=%v", rec.Code, svc.pinned)
		}
		if rec.Code == 200 && !strings.Contains(rec.Body.String(), "报告快照：snapshot-test") {
			t.Fatal("snapshot not present in exported artifact")
		}
	}
}
