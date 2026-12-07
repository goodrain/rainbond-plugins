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

func New(securitySvc service.SecurityService, databaseUpdates ...http.Handler) http.Handler {
	h := handler{security: securitySvc}
	mux := http.NewServeMux()
	if len(databaseUpdates) > 0 && databaseUpdates[0] != nil {
		mux.Handle("/api/v1/database-updates", databaseUpdates[0])
		mux.Handle("/api/v1/database-updates/", databaseUpdates[0])
	}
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
	// Bind every summary and issue page to a single immutable report set.
	if source, ok := h.security.(interface {
		SnapshotContext(context.Context) (context.Context, error)
	}); ok {
		snapshotCtx, err := source.SnapshotContext(ctx)
		if err != nil {
			writeAPIError(w, err)
			return
		}
		ctx = snapshotCtx
	}
	report, err := h.security.GetPlatformReport(ctx)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	if expected := r.URL.Query().Get("snapshot_id"); expected != "" && expected != report.ScanTrust.SnapshotID {
		writeError(w, http.StatusConflict, "报告快照已变化，请刷新页面后重新导出")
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
	if expected := query.Get("snapshot_id"); expected != "" && expected != issues.SnapshotID {
		writeError(w, http.StatusConflict, "报告快照已变化，请刷新报告")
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
	builder.WriteString(fmt.Sprintf("- 报告快照：%s\n", fallbackText(report.ScanTrust.SnapshotID, "未知")))
	builder.WriteString(fmt.Sprintf("- 报告状态：%s\n", report.ScanTrust.Status))
	builder.WriteString("- 统计口径：摘要为严重/高危/中危/低危资源命中次数，清单按问题聚合；仅覆盖已读取报告，不代表全部资产或当前漏洞库下已完成扫描。\n")
	builder.WriteString("- 覆盖口径：镜像按报告中的镜像引用去重，组件按团队/组件标识去重；不等于运行 Pod 数或镜像 digest 数。\n")
	builder.WriteString("- 默认排除命名空间：rbd-plugins、rbd-system、kube-system、kube-public、kube-node-lease。\n")
	if report.ScanTrust.Status == "暂无数据" {
		builder.WriteString("- 安全评分：未知（尚无报告）\n")
	} else {
		builder.WriteString(fmt.Sprintf("- 安全评分：%d 分（%s，仅基于已有报告）\n", report.Score, report.ScoreLevel))
	}
	builder.WriteString(fmt.Sprintf("- 问题总数：%d\n", report.Summary.Total))
	builder.WriteString(fmt.Sprintf("- 严重：%d，高危：%d，中危：%d，低危：%d\n", report.Summary.Critical, report.Summary.High, report.Summary.Medium, report.Summary.Low))
	builder.WriteString(fmt.Sprintf("- 覆盖镜像引用：%d，覆盖组件标识：%d，网络隔离策略：%d\n", report.CoveredImages, report.CoveredServices, report.NetworkPolicies))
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
		builder.WriteString(fmt.Sprintf("| %d | %s | %d | %d 镜像引用 / %d 组件标识 | 严重 %d / 高危 %d / 中危 %d / 低危 %d |\n",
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
	builder.WriteString("\n## 扫描证据与资源明细\n\n")
	builder.WriteString("| 问题 | 包 | 团队 | 资源 | 报告命名空间/名称 | 报告时间 UTC | 扫描 digest | 资源状态 | 当前版本 | 修复版本 |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n")
	for _, issue := range issues.Items {
		for _, resource := range issue.Resources {
			for _, evidence := range resource.Evidence {
				fields := []string{issue.CVE, issue.PackageName, resource.TeamName, resource.ResourceKind + "/" + resource.ResourceName, evidence.Namespace + "/" + evidence.ReportName, evidence.UpdatedAt, evidence.ImageDigest, evidence.ResourceStatus, evidence.InstalledVersion, evidence.FixedVersion}
				for i := range fields {
					fields[i] = escapeMarkdownTable(fields[i])
				}
				builder.WriteString("| " + strings.Join(fields, " | ") + " |\n")
			}
		}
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
