package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/goodrain/rainbond-security-center/backend/internal/model"
	"github.com/goodrain/rainbond-security-center/backend/internal/service"
)

type apiResponse struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    any    `json:"data,omitempty"`
}

type handler struct {
	security service.SecurityService
}

const (
	exportIssuePageSize = 5000
	teamContextHeader   = "X-Rainbond-Team-Context"
)

func New(securitySvc service.SecurityService) http.Handler {
	h := handler{security: securitySvc}
	mux := http.NewServeMux()
	mux.HandleFunc("/api/v1/database-status", h.handleDatabaseStatus)
	mux.HandleFunc("/api/v1/security-reports/platform", h.handlePlatformReport)
	mux.HandleFunc("/api/v1/security-reports/teams", h.handleTeamSummaries)
	mux.HandleFunc("/api/v1/security-reports/component", h.handleComponentReport)
	mux.HandleFunc("/api/v1/security-reports/component/network-policy/sync-dependencies", h.handleComponentNetworkPolicyDependencySync)
	mux.HandleFunc("/api/v1/security-reports/component/network-policy", h.handleComponentNetworkPolicy)
	mux.HandleFunc("/api/v1/security-reports/export", h.handleExportReport)
	mux.HandleFunc("/api/v1/security-issues", h.handleIssues)
	mux.HandleFunc("/api/v1/scans", h.handleScans)
	mux.HandleFunc("/api/v1/config", h.handleConfig)
	return mux
}

func (h handler) handleDatabaseStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, apiResponse{Code: http.StatusOK, Message: "success", Data: h.security.GetDatabaseStatus(r.Context())})
}

func (h handler) handlePlatformReport(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	ctx := securityRequestContext(r)
	report, err := h.security.GetPlatformReport(ctx)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, apiResponse{Code: http.StatusOK, Message: "success", Data: report})
}

func (h handler) handleExportReport(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	ctx := securityRequestContext(r)
	report, err := h.security.GetPlatformReport(ctx)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	teams, err := h.security.ListTeamSummaries(ctx)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	issues, err := h.listAllIssues(ctx)
	if err != nil {
		writeAPIError(w, err)
		return
	}

	w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="rainbond-security-report-%s.md"`, time.Now().Format("20060102150405")))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(renderMarkdownReport(report, teams, issues)))
}

func (h handler) listAllIssues(ctx context.Context) (model.IssueList, error) {
	allItems := make([]model.SecurityIssue, 0)
	total := 0
	for page := 1; ; page++ {
		issues, err := h.security.ListIssues(ctx, model.IssueQuery{Page: page, PageSize: exportIssuePageSize})
		if err != nil {
			return model.IssueList{}, err
		}
		total = issues.Total
		allItems = append(allItems, issues.Items...)
		if len(issues.Items) == 0 || len(allItems) >= issues.Total {
			return model.IssueList{Total: total, Items: allItems}, nil
		}
	}
}

func (h handler) handleTeamSummaries(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	ctx := securityRequestContext(r)
	report, err := h.security.ListTeamSummaries(ctx)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, apiResponse{Code: http.StatusOK, Message: "success", Data: report})
}

func (h handler) handleComponentReport(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	query := r.URL.Query()
	report, err := h.security.GetComponentReport(r.Context(), model.ComponentReportQuery{
		TeamName:     query.Get("team_name"),
		Namespace:    query.Get("namespace"),
		RegionName:   query.Get("region_name"),
		ServiceAlias: query.Get("service_alias"),
		ServiceID:    query.Get("service_id"),
	})
	if err != nil {
		writeAPIError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, apiResponse{Code: http.StatusOK, Message: "success", Data: report})
}

func (h handler) handleComponentNetworkPolicy(w http.ResponseWriter, r *http.Request) {
	query := componentNetworkPolicyQueryFromRequest(r)
	switch r.Method {
	case http.MethodGet:
		policy, err := h.security.GetComponentNetworkPolicy(r.Context(), query)
		if err != nil {
			writeAPIError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, apiResponse{Code: http.StatusOK, Message: "success", Data: policy})
	case http.MethodPut:
		var req model.ComponentNetworkPolicyUpdate
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid request body")
			return
		}
		req.Query = query
		policy, err := h.security.UpdateComponentNetworkPolicy(r.Context(), req)
		if err != nil {
			writeAPIError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, apiResponse{Code: http.StatusOK, Message: "success", Data: policy})
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func (h handler) handleComponentNetworkPolicyDependencySync(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	var req model.ComponentNetworkPolicyDependencySync
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	req.Query = componentNetworkPolicyQueryFromRequest(r)
	policy, err := h.security.SyncComponentNetworkPolicyDependencies(r.Context(), req)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, apiResponse{Code: http.StatusOK, Message: "success", Data: policy})
}

func componentNetworkPolicyQueryFromRequest(r *http.Request) model.ComponentNetworkPolicyQuery {
	query := r.URL.Query()
	return model.ComponentNetworkPolicyQuery{
		TeamName:     query.Get("team_name"),
		RegionName:   query.Get("region_name"),
		ServiceAlias: query.Get("service_alias"),
		ServiceID:    query.Get("service_id"),
	}
}

func (h handler) handleIssues(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	query := r.URL.Query()
	ctx := securityRequestContext(r)
	issues, err := h.security.ListIssues(ctx, model.IssueQuery{
		TeamName:  query.Get("team"),
		Component: query.Get("component"),
		Keyword:   query.Get("keyword"),
		Severity:  query.Get("severity"),
		IssueType: query.Get("type"),
		Page:      parsePositiveInt(query.Get("page"), 1),
		PageSize:  parsePositiveInt(query.Get("page_size"), 20),
	})
	if err != nil {
		writeAPIError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, apiResponse{Code: http.StatusOK, Message: "success", Data: issues})
}

func securityRequestContext(r *http.Request) context.Context {
	ctx := r.Context()
	if isTruthy(r.URL.Query().Get("refresh")) {
		ctx = service.WithReportRefresh(ctx)
	}
	if scope, ok := teamScopeFromRequest(r); ok {
		ctx = service.WithTeamScope(ctx, scope)
	}
	return ctx
}

func teamScopeFromRequest(r *http.Request) (model.TeamScope, bool) {
	raw := strings.TrimSpace(r.Header.Get(teamContextHeader))
	if raw == "" {
		return model.TeamScope{}, false
	}
	if decoded, err := url.QueryUnescape(raw); err == nil {
		raw = decoded
	}
	var scope model.TeamScope
	if err := json.Unmarshal([]byte(raw), &scope); err != nil {
		return model.TeamScope{}, false
	}
	return scope, scope.Strict || len(scope.Teams) > 0
}

func isTruthy(value string) bool {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "1", "true", "yes":
		return true
	default:
		return false
	}
}

func (h handler) handleScans(w http.ResponseWriter, r *http.Request) {
	ctx := securityRequestContext(r)
	switch r.Method {
	case http.MethodGet:
		history, err := h.security.ListScanHistory(ctx)
		if err != nil {
			writeAPIError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, apiResponse{Code: http.StatusOK, Message: "success", Data: history})
	case http.MethodPost:
		var req model.ScanRequest
		if r.Body != nil {
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				if errors.Is(err, io.EOF) {
					req = model.ScanRequest{}
				} else {
					writeError(w, http.StatusBadRequest, "invalid request body")
					return
				}
			}
		}
		task, err := h.security.StartScan(ctx, req)
		if err != nil {
			writeAPIError(w, err)
			return
		}
		writeJSON(w, http.StatusAccepted, apiResponse{Code: http.StatusAccepted, Message: "accepted", Data: task})
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func (h handler) handleConfig(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		config, err := h.security.GetConfig(r.Context())
		if err != nil {
			writeAPIError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, apiResponse{Code: http.StatusOK, Message: "success", Data: config})
	case http.MethodPut:
		var req model.SecurityConfig
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid request body")
			return
		}
		config, err := h.security.UpdateConfig(r.Context(), req)
		if err != nil {
			writeAPIError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, apiResponse{Code: http.StatusOK, Message: "success", Data: config})
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func parsePositiveInt(raw string, fallback int) int {
	if raw == "" {
		return fallback
	}
	value, err := strconv.Atoi(raw)
	if err != nil || value <= 0 {
		return fallback
	}
	return value
}

func writeAPIError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, context.Canceled):
		writeError(w, http.StatusRequestTimeout, "request canceled")
	case errors.Is(err, service.ErrInvalidNetworkPolicy):
		writeError(w, http.StatusBadRequest, "invalid network policy")
	default:
		writeError(w, http.StatusInternalServerError, "internal server error")
	}
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, apiResponse{Code: status, Message: message})
}

func writeJSON(w http.ResponseWriter, status int, payload apiResponse) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func renderMarkdownReport(report model.PlatformReport, teams model.TeamSummaryList, issues model.IssueList) string {
	var builder strings.Builder
	builder.WriteString("# 安全中心报告\n\n")
	builder.WriteString(fmt.Sprintf("- 安全评分：%d 分（%s）\n", report.Score, report.ScoreLevel))
	builder.WriteString(fmt.Sprintf("- 问题总数：%d\n", report.Summary.Total))
	builder.WriteString(fmt.Sprintf("- 严重：%d，高危：%d，中危：%d，低危：%d\n", report.Summary.Critical, report.Summary.High, report.Summary.Medium, report.Summary.Low))
	builder.WriteString(fmt.Sprintf("- 覆盖镜像：%d，覆盖资源：%d，网络隔离策略：%d\n", report.CoveredImages, report.CoveredServices, report.NetworkPolicies))
	builder.WriteString(fmt.Sprintf("- 最近扫描：%s，数据来源：%s\n\n", fallbackText(report.ScanTrust.LastFinishedAt, "-"), fallbackText(report.ScanTrust.Source, "-")))

	builder.WriteString("## 安全域概览\n\n")
	builder.WriteString("| 安全域 | 状态 | 主要指标 | 次要指标 |\n")
	builder.WriteString("| --- | --- | --- | --- |\n")
	for _, domain := range report.Domains {
		builder.WriteString(fmt.Sprintf("| %s | %s | %s %s | %s %s |\n",
			escapeMarkdownTable(domain.Title),
			escapeMarkdownTable(domain.Status),
			escapeMarkdownTable(domain.Primary.Label),
			escapeMarkdownTable(domain.Primary.Value),
			escapeMarkdownTable(domain.Secondary.Label),
			escapeMarkdownTable(domain.Secondary.Value),
		))
	}

	builder.WriteString("\n## 团队安全汇总\n\n")
	builder.WriteString("| 排名 | 团队 | 问题总数 | 影响资源 | 级别分布 |\n")
	builder.WriteString("| --- | --- | --- | --- | --- |\n")
	for _, team := range teams.Items {
		builder.WriteString(fmt.Sprintf("| %d | %s | %d | %d 镜像 / %d 资源 | 严重 %d / 高危 %d / 中危 %d / 低危 %d |\n",
			team.Rank,
			escapeMarkdownTable(fallbackText(team.TeamDisplayName, team.TeamName)),
			team.Total,
			team.CoveredImages,
			team.CoveredServices,
			team.Summary.Critical,
			team.Summary.High,
			team.Summary.Medium,
			team.Summary.Low,
		))
	}

	builder.WriteString("\n## 安全问题清单\n\n")
	builder.WriteString("| 问题 | 团队 | 等级 | 影响数量 | 受影响资源 | 建议 |\n")
	builder.WriteString("| --- | --- | --- | --- | --- | --- |\n")
	for _, issue := range issues.Items {
		builder.WriteString(fmt.Sprintf("| %s | %s | %s | %d | %d | %s |\n",
			escapeMarkdownTable(issue.CVE),
			escapeMarkdownTable(fallbackText(issue.TeamDisplayName, issue.TeamName)),
			escapeMarkdownTable(severityLabel(issue.Severity)),
			issue.Count,
			issueResourceCount(issue),
			escapeMarkdownTable(issue.Suggestion),
		))
	}
	return builder.String()
}

func issueResourceCount(issue model.SecurityIssue) int {
	if issue.ResourceCount > 0 {
		return issue.ResourceCount
	}
	if len(issue.Resources) > 0 {
		return len(issue.Resources)
	}
	if strings.TrimSpace(issue.ResourceName) != "" || strings.TrimSpace(issue.Component) != "" {
		return 1
	}
	return 0
}

func severityLabel(severity string) string {
	switch severity {
	case "critical":
		return "严重"
	case "high":
		return "高危"
	case "medium":
		return "中危"
	case "low":
		return "低危"
	default:
		return severity
	}
}

func escapeMarkdownTable(value string) string {
	value = strings.ReplaceAll(value, "\n", " ")
	return strings.ReplaceAll(value, "|", "\\|")
}

func fallbackText(value, replacement string) string {
	if strings.TrimSpace(value) != "" {
		return value
	}
	return replacement
}
