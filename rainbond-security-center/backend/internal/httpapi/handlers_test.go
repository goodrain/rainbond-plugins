package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/goodrain/rainbond-security-center/backend/internal/model"
	"github.com/goodrain/rainbond-security-center/backend/internal/service"
)

type responseEnvelope struct {
	Code    int             `json:"code"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data"`
}

func decodeEnvelope(t *testing.T, rec *httptest.ResponseRecorder) responseEnvelope {
	t.Helper()

	var env responseEnvelope
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatalf("decode response: %v; body=%s", err, rec.Body.String())
	}
	return env
}

func TestPlatformReportReturnsSecurityPosture(t *testing.T) {
	handler := New(service.NewMockSecurityService())

	req := httptest.NewRequest(http.MethodGet, "/api/v1/security-reports/platform", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	env := decodeEnvelope(t, rec)
	var data struct {
		Score   int `json:"score"`
		Summary struct {
			Total    int `json:"total"`
			Critical int `json:"critical"`
			High     int `json:"high"`
			Medium   int `json:"medium"`
			Low      int `json:"low"`
		} `json:"summary"`
		Domains []struct {
			Key   string `json:"key"`
			Title string `json:"title"`
		} `json:"domains"`
		ScanTrust struct {
			Status string `json:"status"`
			Source string `json:"source"`
		} `json:"scan_trust"`
	}
	if err := json.Unmarshal(env.Data, &data); err != nil {
		t.Fatalf("decode platform report: %v", err)
	}

	if data.Score <= 0 || data.Score > 100 {
		t.Fatalf("expected score between 1 and 100, got %d", data.Score)
	}
	if data.Summary.Total != data.Summary.Critical+data.Summary.High+data.Summary.Medium+data.Summary.Low {
		t.Fatalf("summary total does not match severity counts: %+v", data.Summary)
	}
	if len(data.Domains) != 4 {
		t.Fatalf("expected 4 security domains, got %d", len(data.Domains))
	}
	if data.ScanTrust.Status == "" || data.ScanTrust.Source == "" {
		t.Fatalf("expected scan trust metadata, got %+v", data.ScanTrust)
	}
}

func TestTeamSummaryIsSortedByProblemTotal(t *testing.T) {
	handler := New(service.NewMockSecurityService())

	req := httptest.NewRequest(http.MethodGet, "/api/v1/security-reports/teams", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	env := decodeEnvelope(t, rec)
	var data struct {
		Items []struct {
			TeamName string `json:"team_name"`
			Total    int    `json:"total"`
		} `json:"items"`
	}
	if err := json.Unmarshal(env.Data, &data); err != nil {
		t.Fatalf("decode team report: %v", err)
	}
	if len(data.Items) < 2 {
		t.Fatalf("expected multiple team summaries, got %d", len(data.Items))
	}
	for i := 1; i < len(data.Items); i++ {
		if data.Items[i-1].Total < data.Items[i].Total {
			t.Fatalf("team summaries are not sorted desc: %+v", data.Items)
		}
	}
}

func TestIssueListSupportsTeamComponentAndSeverityFilters(t *testing.T) {
	handler := New(service.NewMockSecurityService())

	req := httptest.NewRequest(http.MethodGet, "/api/v1/security-issues?team=zq&component=网关&severity=high", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	env := decodeEnvelope(t, rec)
	var data struct {
		Total int `json:"total"`
		Items []struct {
			TeamName  string `json:"team_name"`
			Component string `json:"component"`
			Severity  string `json:"severity"`
		} `json:"items"`
	}
	if err := json.Unmarshal(env.Data, &data); err != nil {
		t.Fatalf("decode issues: %v", err)
	}
	if data.Total == 0 || len(data.Items) == 0 {
		t.Fatalf("expected filtered issues, got %+v", data)
	}
	if data.Total != 1 || len(data.Items) != 1 {
		t.Fatalf("expected exactly one high severity gateway issue, got %+v", data)
	}
	for _, item := range data.Items {
		if item.TeamName != "zq" {
			t.Fatalf("expected team filter to keep zq, got %q", item.TeamName)
		}
		if !strings.Contains(item.Component, "网关") {
			t.Fatalf("expected component search to match 网关, got %q", item.Component)
		}
		if item.Severity != "high" {
			t.Fatalf("expected severity filter to keep high, got %q", item.Severity)
		}
	}
}

func TestIssueListSupportsRemediationTypeFilter(t *testing.T) {
	handler := New(service.NewMockSecurityService())

	req := httptest.NewRequest(http.MethodGet, "/api/v1/security-issues?type=image&page=1&page_size=20", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	env := decodeEnvelope(t, rec)
	var data struct {
		Total int `json:"total"`
		Items []struct {
			IssueType string `json:"issue_type"`
		} `json:"items"`
	}
	if err := json.Unmarshal(env.Data, &data); err != nil {
		t.Fatalf("decode typed issues: %v", err)
	}
	if data.Total == 0 || len(data.Items) == 0 {
		t.Fatalf("expected image issues, got %+v", data)
	}
	for _, item := range data.Items {
		if item.IssueType != "image" {
			t.Fatalf("expected image issue type, got %+v", data)
		}
	}
}

func TestStartScanReturnsAcceptedTask(t *testing.T) {
	handler := New(service.NewMockSecurityService())

	req := httptest.NewRequest(http.MethodPost, "/api/v1/scans", bytes.NewBufferString(`{"scope":"global"}`))
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusAccepted {
		t.Fatalf("expected 202, got %d: %s", rec.Code, rec.Body.String())
	}

	env := decodeEnvelope(t, rec)
	var data struct {
		ScanID string `json:"scan_id"`
		Status string `json:"status"`
		Scope  string `json:"scope"`
	}
	if err := json.Unmarshal(env.Data, &data); err != nil {
		t.Fatalf("decode scan task: %v", err)
	}
	if data.ScanID == "" || data.Status == "" || data.Scope != "global" {
		t.Fatalf("unexpected scan task: %+v", data)
	}
}

func TestStartScanAcceptsEmptyBody(t *testing.T) {
	handler := New(service.NewMockSecurityService())

	req := httptest.NewRequest(http.MethodPost, "/api/v1/scans", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusAccepted {
		t.Fatalf("expected 202 for empty scan body, got %d: %s", rec.Code, rec.Body.String())
	}

	env := decodeEnvelope(t, rec)
	var data struct {
		Status string `json:"status"`
		Scope  string `json:"scope"`
	}
	if err := json.Unmarshal(env.Data, &data); err != nil {
		t.Fatalf("decode scan task: %v", err)
	}
	if data.Status == "" || data.Scope != "global" {
		t.Fatalf("expected empty body to trigger default global scan, got %+v", data)
	}
}

func TestComponentNetworkPolicyGetAndUpdate(t *testing.T) {
	handler := New(service.NewMockSecurityService())

	getReq := httptest.NewRequest(http.MethodGet, "/api/v1/security-reports/component/network-policy?team_name=oyql35ju&region_name=rainbond&service_alias=gr614a46&service_id=gr614a46", nil)
	getRec := httptest.NewRecorder()
	handler.ServeHTTP(getRec, getReq)

	if getRec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", getRec.Code, getRec.Body.String())
	}
	getEnv := decodeEnvelope(t, getRec)
	var getData model.ComponentNetworkPolicy
	if err := json.Unmarshal(getEnv.Data, &getData); err != nil {
		t.Fatalf("decode network policy: %v", err)
	}
	if getData.ServiceAlias != "gr614a46" || getData.Enabled {
		t.Fatalf("expected disabled component network policy response, got %+v", getData)
	}

	updateBody := `{"enabled":true,"inbound_rules":[{"peer":"gr-gateway","port":8080}],"outbound_rules":[{"peer":"gr-redis","port":6379}]}`
	putReq := httptest.NewRequest(http.MethodPut, "/api/v1/security-reports/component/network-policy?team_name=oyql35ju&region_name=rainbond&service_alias=gr614a46&service_id=gr614a46", bytes.NewBufferString(updateBody))
	putRec := httptest.NewRecorder()
	handler.ServeHTTP(putRec, putReq)

	if putRec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", putRec.Code, putRec.Body.String())
	}
	putEnv := decodeEnvelope(t, putRec)
	var putData model.ComponentNetworkPolicy
	if err := json.Unmarshal(putEnv.Data, &putData); err != nil {
		t.Fatalf("decode updated network policy: %v", err)
	}
	if !putData.Enabled || len(putData.InboundRules) != 1 || len(putData.OutboundRules) != 1 {
		t.Fatalf("expected enabled network policy with rules, got %+v", putData)
	}
}

func TestExportReportDownloadsMarkdown(t *testing.T) {
	handler := New(service.NewMockSecurityService())

	req := httptest.NewRequest(http.MethodGet, "/api/v1/security-reports/export", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Content-Type"); !strings.Contains(got, "text/markdown") {
		t.Fatalf("expected markdown content type, got %q", got)
	}
	if got := rec.Header().Get("Content-Disposition"); !strings.Contains(got, "attachment") {
		t.Fatalf("expected attachment content disposition, got %q", got)
	}
	body := rec.Body.String()
	if !strings.Contains(body, "# 安全中心报告") || !strings.Contains(body, "## 团队安全汇总") || !strings.Contains(body, "## 安全问题清单") {
		t.Fatalf("unexpected exported report body: %s", body)
	}
	if strings.Contains(body, "%!(EXTRA") {
		t.Fatalf("exported report contains fmt extra marker: %s", body)
	}
	if !strings.Contains(body, "| 问题 | 团队 | 等级 | 影响数量 | 受影响资源 | 建议 |") {
		t.Fatalf("expected exported report to use resource-oriented issue columns, got: %s", body)
	}
	if !strings.Contains(body, "| CVE-2026-12841 | zq | 严重 | 6 | 1 | 升级基础镜像并修复 openssl 依赖 |") {
		t.Fatalf("expected issue row to keep problem, team, severity, count, resource count and suggestion columns, got: %s", body)
	}
}

func TestExportReportIncludesAllIssuePages(t *testing.T) {
	securitySvc := newPagedExportSecurityService(126)
	handler := New(securitySvc)

	req := httptest.NewRequest(http.MethodGet, "/api/v1/security-reports/export", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	body := rec.Body.String()
	if !strings.Contains(body, "| CVE-126 | team-1 | 高危 | 1 | 1 | 修复 CVE-126 |") {
		t.Fatalf("expected exported report to include the last issue page, got: %s", body)
	}
	if len(securitySvc.issueQueries) != 1 {
		t.Fatalf("expected export to fetch issues in one large page, got queries: %+v", securitySvc.issueQueries)
	}
	for _, query := range securitySvc.issueQueries {
		if query.PageSize != exportIssuePageSize {
			t.Fatalf("expected export page size %d, got queries: %+v", exportIssuePageSize, securitySvc.issueQueries)
		}
	}
}

type pagedExportSecurityService struct {
	issues       []model.SecurityIssue
	issueQueries []model.IssueQuery
}

func newPagedExportSecurityService(total int) *pagedExportSecurityService {
	issues := make([]model.SecurityIssue, 0, total)
	for index := 1; index <= total; index++ {
		issues = append(issues, model.SecurityIssue{
			ID:          fmt.Sprintf("issue-%03d", index),
			CVE:         fmt.Sprintf("CVE-%03d", index),
			PackageName: "openssl",
			Image:       "registry.example.com/app:latest",
			TeamName:    "team-1",
			RegionName:  "rainbond",
			Severity:    "high",
			Count:       1,
			Component:   fmt.Sprintf("component-%d", index),
			Suggestion:  fmt.Sprintf("修复 CVE-%03d", index),
		})
	}
	return &pagedExportSecurityService{issues: issues}
}

func (s *pagedExportSecurityService) GetPlatformReport(context.Context) (model.PlatformReport, error) {
	return model.PlatformReport{
		Score:      80,
		ScoreLevel: "风险可控",
		Summary:    model.SeveritySummary{Total: len(s.issues), High: len(s.issues)},
		ScanTrust:  model.ScanTrust{Status: "已完成", LastFinishedAt: "2026-07-01 12:00", Source: "全局扫描"},
	}, nil
}

func (s *pagedExportSecurityService) ListTeamSummaries(context.Context) (model.TeamSummaryList, error) {
	return model.TeamSummaryList{Items: []model.TeamSummary{{
		Rank:          1,
		TeamName:      "team-1",
		RegionName:    "rainbond",
		Total:         len(s.issues),
		Summary:       model.SeveritySummary{Total: len(s.issues), High: len(s.issues)},
		CoveredImages: 1,
	}}}, nil
}

func (s *pagedExportSecurityService) ListIssues(_ context.Context, query model.IssueQuery) (model.IssueList, error) {
	s.issueQueries = append(s.issueQueries, query)
	page := query.Page
	if page <= 0 {
		page = 1
	}
	pageSize := query.PageSize
	if pageSize <= 0 {
		pageSize = 100
	}
	start := (page - 1) * pageSize
	if start >= len(s.issues) {
		return model.IssueList{Total: len(s.issues), Items: []model.SecurityIssue{}}, nil
	}
	end := start + pageSize
	if end > len(s.issues) {
		end = len(s.issues)
	}
	return model.IssueList{Total: len(s.issues), Items: s.issues[start:end]}, nil
}

func (s *pagedExportSecurityService) GetComponentReport(context.Context, model.ComponentReportQuery) (model.ComponentReport, error) {
	return model.ComponentReport{}, nil
}

func (s *pagedExportSecurityService) GetComponentNetworkPolicy(context.Context, model.ComponentNetworkPolicyQuery) (model.ComponentNetworkPolicy, error) {
	return model.ComponentNetworkPolicy{}, nil
}

func (s *pagedExportSecurityService) UpdateComponentNetworkPolicy(_ context.Context, update model.ComponentNetworkPolicyUpdate) (model.ComponentNetworkPolicy, error) {
	return model.ComponentNetworkPolicy{Enabled: update.Enabled}, nil
}

func (s *pagedExportSecurityService) StartScan(context.Context, model.ScanRequest) (model.ScanTask, error) {
	return model.ScanTask{}, nil
}

func (s *pagedExportSecurityService) ListScanHistory(context.Context) (model.ScanHistory, error) {
	return model.ScanHistory{}, nil
}

func (s *pagedExportSecurityService) GetConfig(context.Context) (model.SecurityConfig, error) {
	return model.SecurityConfig{}, nil
}

func (s *pagedExportSecurityService) UpdateConfig(_ context.Context, config model.SecurityConfig) (model.SecurityConfig, error) {
	return config, nil
}
