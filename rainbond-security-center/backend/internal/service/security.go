package service

import (
	"context"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/goodrain/rainbond-security-center/backend/internal/model"
)

type SecurityService interface {
	GetPlatformReport(context.Context) (model.PlatformReport, error)
	ListTeamSummaries(context.Context) (model.TeamSummaryList, error)
	ListIssues(context.Context, model.IssueQuery) (model.IssueList, error)
	GetComponentReport(context.Context, model.ComponentReportQuery) (model.ComponentReport, error)
	GetComponentNetworkPolicy(context.Context, model.ComponentNetworkPolicyQuery) (model.ComponentNetworkPolicy, error)
	UpdateComponentNetworkPolicy(context.Context, model.ComponentNetworkPolicyUpdate) (model.ComponentNetworkPolicy, error)
	SyncComponentNetworkPolicyDependencies(context.Context, model.ComponentNetworkPolicyDependencySync) (model.ComponentNetworkPolicy, error)
	StartScan(context.Context, model.ScanRequest) (model.ScanTask, error)
	ListScanHistory(context.Context) (model.ScanHistory, error)
	GetConfig(context.Context) (model.SecurityConfig, error)
	UpdateConfig(context.Context, model.SecurityConfig) (model.SecurityConfig, error)
}

type MockSecurityService struct {
	config model.SecurityConfig
}

func NewMockSecurityService() *MockSecurityService {
	return &MockSecurityService{
		config: model.SecurityConfig{
			LoginCaptchaEnabled:    true,
			RegisterCaptchaEnabled: true,
			ResetCaptchaEnabled:    true,
			LoginLimitEnabled:      true,
		},
	}
}

func (s *MockSecurityService) GetPlatformReport(ctx context.Context) (model.PlatformReport, error) {
	select {
	case <-ctx.Done():
		return model.PlatformReport{}, ctx.Err()
	default:
	}

	summary := model.SeveritySummary{Critical: 10, High: 49, Medium: 112, Low: 67}
	summary.Total = summary.Critical + summary.High + summary.Medium + summary.Low
	score, scoreDetail := calculateScoreWithDetail(summary, 94, 142)
	accessStatus, accessPrimary, accessSecondary, accessFooter := accessDomainMetrics(s.config)
	return model.PlatformReport{
		Score:           score,
		ScoreLevel:      "风险偏高",
		ScoreDetail:     scoreDetail,
		Summary:         summary,
		ImageSummary:    model.SeveritySummary{Total: 126, Critical: 10, High: 49, Medium: 0, Low: 67},
		RuntimeSummary:  model.SeveritySummary{Total: 112, Medium: 112},
		CoveredImages:   94,
		CoveredServices: 142,
		NetworkPolicies: 142,
		AffectedTeams:   5,
		Domains: []model.SecurityDomain{
			{
				Key:         "image",
				Title:       "镜像安全",
				Description: "基础镜像与业务镜像依赖巡检",
				Status:      "存在风险",
				Primary:     model.Metric{Label: "总问题数", Value: "126"},
				Secondary:   model.Metric{Label: "严重+高危问题", Value: "59"},
				Footer:      "覆盖镜像 94 / 严重 10 / 高危 49 / 中危 0 / 低危 67",
				Color:       "orange",
			},
			{
				Key:         "runtime",
				Title:       "运行安全",
				Description: "运行资源、服务依赖与暴露面识别",
				Status:      "持续巡检",
				Primary:     model.Metric{Label: "总问题数", Value: "112"},
				Secondary:   model.Metric{Label: "严重+高危问题", Value: "0"},
				Footer:      "覆盖资源 142 / 严重 0 / 高危 0 / 中危 112 / 影响团队 5",
				Color:       "purple",
			},
			{
				Key:         "network",
				Title:       "网络安全",
				Description: "网络隔离策略、访问边界与流量控制",
				Status:      "全局关闭",
				Primary:     model.Metric{Label: "平台总开关", Value: "未启用"},
				Secondary:   model.Metric{Label: "生效状态", Value: "已关闭"},
				Footer:      "基础配置关闭 / 策略不下发 / 隔离不生效",
				Color:       "gray",
			},
			{
				Key:         "access",
				Title:       "访问配置",
				Description: "验证码与登录限制状态",
				Status:      accessStatus,
				Primary:     accessPrimary,
				Secondary:   accessSecondary,
				Footer:      accessFooter,
				Color:       "blue",
			},
		},
		ScanTrust: scanTrust(),
	}, nil
}

func (s *MockSecurityService) ListTeamSummaries(ctx context.Context) (model.TeamSummaryList, error) {
	select {
	case <-ctx.Done():
		return model.TeamSummaryList{}, ctx.Err()
	default:
	}

	items := teamSummaries()
	sort.SliceStable(items, func(i, j int) bool {
		return items[i].Total > items[j].Total
	})
	for index := range items {
		items[index].Rank = index + 1
	}
	return model.TeamSummaryList{Items: items}, nil
}

func (s *MockSecurityService) ListIssues(ctx context.Context, query model.IssueQuery) (model.IssueList, error) {
	select {
	case <-ctx.Done():
		return model.IssueList{}, ctx.Err()
	default:
	}

	filtered := make([]model.SecurityIssue, 0)
	componentQuery := strings.ToLower(strings.TrimSpace(query.Component))
	keywordQuery := strings.ToLower(strings.TrimSpace(query.Keyword))
	severityQuery := normalizeSeverity(query.Severity)
	issueTypeQuery := normalizeIssueType(query.IssueType)
	for _, issue := range securityIssues() {
		if issue.IssueType == "" {
			issue.IssueType = issueTypeForCategory(issue.PackageName)
		}
		if query.TeamName != "" && issue.TeamName != query.TeamName {
			continue
		}
		if issueTypeQuery != "" && issue.IssueType != issueTypeQuery {
			continue
		}
		if componentQuery != "" && !strings.Contains(strings.ToLower(issue.Component), componentQuery) {
			continue
		}
		if keywordQuery != "" && !issueMatchesKeyword(issue, keywordQuery) {
			continue
		}
		if severityQuery != "" && issue.Severity != severityQuery {
			continue
		}
		filtered = append(filtered, issue)
	}
	filtered = groupIssuesByProblemType(filtered)

	total := len(filtered)
	page := query.Page
	pageSize := query.PageSize
	if page <= 0 {
		page = 1
	}
	if pageSize <= 0 {
		pageSize = 20
	}
	if pageSize > maxIssuePageSize {
		pageSize = maxIssuePageSize
	}
	start := (page - 1) * pageSize
	if start >= total {
		return model.IssueList{Total: total, Items: []model.SecurityIssue{}}, nil
	}
	end := start + pageSize
	if end > total {
		end = total
	}
	return model.IssueList{Total: total, Items: filtered[start:end]}, nil
}

func issueMatchesKeyword(issue model.SecurityIssue, keyword string) bool {
	if keyword == "" {
		return true
	}
	return strings.Contains(strings.ToLower(issueKeywordText(issue)), keyword)
}

func issueKeywordText(issue model.SecurityIssue) string {
	return strings.Join([]string{
		issue.CVE,
		issue.Title,
		issue.PackageName,
		issue.IssueType,
		issue.Severity,
		issue.Description,
		issue.InstalledVersion,
		issue.FixedVersion,
		issue.Suggestion,
		issue.PrimaryURL,
	}, " ")
}

func (s *MockSecurityService) GetComponentReport(ctx context.Context, query model.ComponentReportQuery) (model.ComponentReport, error) {
	select {
	case <-ctx.Done():
		return model.ComponentReport{}, ctx.Err()
	default:
	}

	issues := make([]model.SecurityIssue, 0)
	for _, issue := range securityIssues() {
		if query.TeamName != "" && issue.TeamName != query.TeamName {
			continue
		}
		if query.ServiceID != "" && issue.ServiceID != query.ServiceID {
			continue
		}
		if query.ServiceID == "" && query.ServiceAlias != "" && !strings.Contains(strings.ToLower(issue.Component), strings.ToLower(query.ServiceAlias)) {
			continue
		}
		issues = append(issues, issue)
	}
	if len(issues) == 0 {
		issues = securityIssues()[:3]
	}
	summary := summarizeIssues(issues)
	return model.ComponentReport{
		TeamName:     fallback(query.TeamName, issues[0].TeamName),
		RegionName:   fallback(query.RegionName, issues[0].RegionName),
		ServiceAlias: fallback(query.ServiceAlias, issues[0].Component),
		ServiceID:    fallback(query.ServiceID, issues[0].ServiceID),
		Component:    issues[0].Component,
		Summary:      summary,
		Issues:       issues,
		ScanTrust:    scanTrust(),
	}, nil
}

func (s *MockSecurityService) GetComponentNetworkPolicy(ctx context.Context, query model.ComponentNetworkPolicyQuery) (model.ComponentNetworkPolicy, error) {
	select {
	case <-ctx.Done():
		return model.ComponentNetworkPolicy{}, ctx.Err()
	default:
	}

	return model.ComponentNetworkPolicy{
		TeamName:      query.TeamName,
		RegionName:    query.RegionName,
		ServiceAlias:  query.ServiceAlias,
		ServiceID:     query.ServiceID,
		Component:     query.ServiceAlias,
		Enabled:       false,
		InboundRules:  []model.NetworkPolicyRule{},
		OutboundRules: []model.NetworkPolicyRule{},
	}, nil
}

func (s *MockSecurityService) UpdateComponentNetworkPolicy(ctx context.Context, update model.ComponentNetworkPolicyUpdate) (model.ComponentNetworkPolicy, error) {
	select {
	case <-ctx.Done():
		return model.ComponentNetworkPolicy{}, ctx.Err()
	default:
	}

	return model.ComponentNetworkPolicy{
		TeamName:      update.Query.TeamName,
		RegionName:    update.Query.RegionName,
		ServiceAlias:  update.Query.ServiceAlias,
		ServiceID:     update.Query.ServiceID,
		Component:     update.Query.ServiceAlias,
		Enabled:       update.Enabled,
		InboundRules:  update.InboundRules,
		OutboundRules: update.OutboundRules,
	}, nil
}

func (s *MockSecurityService) SyncComponentNetworkPolicyDependencies(ctx context.Context, sync model.ComponentNetworkPolicyDependencySync) (model.ComponentNetworkPolicy, error) {
	select {
	case <-ctx.Done():
		return model.ComponentNetworkPolicy{}, ctx.Err()
	default:
	}

	return model.ComponentNetworkPolicy{
		TeamName:      sync.Query.TeamName,
		RegionName:    sync.Query.RegionName,
		ServiceAlias:  sync.Query.ServiceAlias,
		ServiceID:     sync.Query.ServiceID,
		Component:     sync.Query.ServiceAlias,
		Enabled:       true,
		InboundRules:  sync.InboundRules,
		OutboundRules: sync.OutboundRules,
	}, nil
}

func (s *MockSecurityService) StartScan(ctx context.Context, req model.ScanRequest) (model.ScanTask, error) {
	select {
	case <-ctx.Done():
		return model.ScanTask{}, ctx.Err()
	default:
	}

	scope := strings.TrimSpace(req.Scope)
	if scope == "" {
		scope = "global"
	}
	return model.ScanTask{
		ScanID:    "scan-20260701-001",
		Scope:     scope,
		Status:    "triggered",
		StartedAt: time.Now().Format("2006-01-02 15:04:05"),
	}, nil
}

func (s *MockSecurityService) ListScanHistory(ctx context.Context) (model.ScanHistory, error) {
	select {
	case <-ctx.Done():
		return model.ScanHistory{}, ctx.Err()
	default:
	}

	return model.ScanHistory{Items: []model.ScanHistoryItem{
		{ScanID: "scan-20260630-1820", FinishedAt: "2026-06-30 18:20", Score: 67, Summary: model.SeveritySummary{Total: 238, Critical: 10, High: 49, Medium: 112, Low: 67}, Status: "已完成", Duration: "3分12秒"},
		{ScanID: "scan-20260629-1820", FinishedAt: "2026-06-29 18:20", Score: 64, Summary: model.SeveritySummary{Total: 259, Critical: 13, High: 55, Medium: 119, Low: 72}, Status: "已完成", Duration: "3分35秒"},
		{ScanID: "scan-20260628-1820", FinishedAt: "2026-06-28 18:20", Score: 63, Summary: model.SeveritySummary{Total: 266, Critical: 14, High: 57, Medium: 122, Low: 73}, Status: "已完成", Duration: "3分41秒"},
	}}, nil
}

func (s *MockSecurityService) GetConfig(ctx context.Context) (model.SecurityConfig, error) {
	select {
	case <-ctx.Done():
		return model.SecurityConfig{}, ctx.Err()
	default:
	}
	return s.config, nil
}

func (s *MockSecurityService) UpdateConfig(ctx context.Context, config model.SecurityConfig) (model.SecurityConfig, error) {
	select {
	case <-ctx.Done():
		return model.SecurityConfig{}, ctx.Err()
	default:
	}
	s.config = config
	return s.config, nil
}

func scanTrust() model.ScanTrust {
	return model.ScanTrust{
		Status:         "已完成",
		LastFinishedAt: "2026-06-30 18:20",
		Duration:       "3分12秒",
		Source:         "全局扫描",
		SyncText:       "1分钟前同步",
	}
}

func calculateScore(summary model.SeveritySummary, images, services int) int {
	score, _ := calculateScoreWithDetail(summary, images, services)
	return score
}

func calculateScoreWithDetail(summary model.SeveritySummary, images, services int) (int, model.ScoreDetail) {
	assetCount := images + services
	if assetCount <= 0 {
		assetCount = 1
	}
	weightedRisk := summary.Critical*2 + summary.High
	riskDensity := float64(weightedRisk) / float64(assetCount)
	deductionFactor := 10
	deduction := 0
	if weightedRisk > 0 {
		deduction = int(math.Ceil(riskDensity * float64(deductionFactor)))
	}
	if deduction > 100 {
		deduction = 100
	}
	score := 100 - deduction
	if score < 0 {
		score = 0
	}
	if score > 100 {
		score = 100
	}
	return score, model.ScoreDetail{
		Formula:         "满分 100；仅严重和高危参与扣分。风险点数 = 严重×2 + 高危×1；扣分 = 风险点数 ÷ 资产数 × 10，向上取整；最终分 = 100 - 扣分，并限制在 0-100 分",
		BaseScore:       100,
		MinScore:        0,
		MaxScore:        100,
		AssetCount:      assetCount,
		WeightedRisk:    weightedRisk,
		DeductionFactor: deductionFactor,
		Deduction:       deduction,
		RiskDensity:     float64(int(riskDensity*100)) / 100,
		SeverityWeights: model.SeverityWeights{
			Critical: 2,
			High:     1,
			Medium:   0,
			Low:      0,
		},
		Description: "评分只关注严重和高危问题，中危和低危只进入问题统计，不参与扣分。",
	}
}

func summarizeIssues(issues []model.SecurityIssue) model.SeveritySummary {
	var summary model.SeveritySummary
	for _, issue := range issues {
		switch issue.Severity {
		case "critical":
			summary.Critical += issue.Count
		case "high":
			summary.High += issue.Count
		case "medium":
			summary.Medium += issue.Count
		case "low":
			summary.Low += issue.Count
		}
	}
	summary.Total = summary.Critical + summary.High + summary.Medium + summary.Low
	return summary
}

func summarizeIssuesByType(issues []model.SecurityIssue, issueType string) model.SeveritySummary {
	filtered := make([]model.SecurityIssue, 0, len(issues))
	for _, issue := range issues {
		if issue.IssueType == issueType {
			filtered = append(filtered, issue)
		}
	}
	return summarizeIssues(filtered)
}

func fallback(value, replacement string) string {
	if strings.TrimSpace(value) != "" {
		return value
	}
	return replacement
}

func teamSummaries() []model.TeamSummary {
	return []model.TeamSummary{
		{TeamName: "zq", RegionName: "默认集群", Total: 79, CoveredImages: 31, CoveredServices: 46, Summary: model.SeveritySummary{Total: 79, Critical: 6, High: 18, Medium: 34, Low: 21}},
		{TeamName: "ttt", RegionName: "默认集群", Total: 62, CoveredImages: 24, CoveredServices: 35, Summary: model.SeveritySummary{Total: 62, Critical: 3, High: 15, Medium: 28, Low: 16}},
		{TeamName: "e2e-bot", RegionName: "默认集群", Total: 46, CoveredImages: 18, CoveredServices: 29, Summary: model.SeveritySummary{Total: 46, Critical: 1, High: 9, Medium: 24, Low: 12}},
		{TeamName: "平台插件", RegionName: "默认集群", Total: 32, CoveredImages: 12, CoveredServices: 18, Summary: model.SeveritySummary{Total: 32, Critical: 0, High: 5, Medium: 17, Low: 10}},
		{TeamName: "admin 工作空间", RegionName: "默认集群", Total: 19, CoveredImages: 9, CoveredServices: 14, Summary: model.SeveritySummary{Total: 19, Critical: 0, High: 2, Medium: 9, Low: 8}},
	}
}

func securityIssues() []model.SecurityIssue {
	return []model.SecurityIssue{
		{ID: "issue-001", CVE: "CVE-2026-12841", PackageName: "openssl", Image: "registry/base/nginx:1.21", TeamName: "zq", RegionName: "默认集群", Severity: "critical", Count: 6, Component: "网关服务", ServiceID: "svc-gateway", Suggestion: "升级基础镜像并修复 openssl 依赖"},
		{ID: "issue-002", CVE: "CVE-2026-09317", PackageName: "glibc", Image: "registry/app/payment-api:2026.06", TeamName: "ttt", RegionName: "默认集群", Severity: "critical", Count: 3, Component: "支付接口", ServiceID: "svc-payment-api", Suggestion: "优先升级运行中的支付接口镜像"},
		{ID: "issue-003", CVE: "CVE-2025-77802", PackageName: "curl", Image: "registry/base/python:3.9", TeamName: "e2e-bot", RegionName: "默认集群", Severity: "critical", Count: 1, Component: "数据采集", ServiceID: "svc-collector", Suggestion: "升级公共 Python 基础镜像"},
		{ID: "issue-004", CVE: "CVE-2026-10432", PackageName: "glibc", Image: "registry/base/nginx:1.21", TeamName: "zq", RegionName: "默认集群", Severity: "high", Count: 18, Component: "网关服务", ServiceID: "svc-gateway", Suggestion: "替换受影响运行时镜像"},
		{ID: "issue-005", CVE: "CVE-2026-07192", PackageName: "openssl", Image: "registry/app/payment-worker:2026.06", TeamName: "ttt", RegionName: "默认集群", Severity: "high", Count: 15, Component: "支付任务", ServiceID: "svc-payment-worker", Suggestion: "升级 openssl 并重新发布相关资源"},
		{ID: "issue-006", CVE: "CVE-2025-64107", PackageName: "openssl", Image: "registry/base/python:3.9", TeamName: "e2e-bot", RegionName: "默认集群", Severity: "high", Count: 9, Component: "数据处理", ServiceID: "svc-data-processor", Suggestion: "统一重建依赖该基础镜像的资源"},
		{ID: "issue-007", CVE: "CVE-2025-91324", PackageName: "libxml2", Image: "registry/app/web-console:2026.06", TeamName: "zq", RegionName: "默认集群", Severity: "medium", Count: 34, Component: "控制台服务", ServiceID: "svc-console", Suggestion: "升级系统依赖包后重新构建镜像"},
		{ID: "issue-008", CVE: "CVE-2025-44819", PackageName: "busybox", Image: "registry/tool/busybox:1.33", TeamName: "平台插件", RegionName: "默认集群", Severity: "high", Count: 5, Component: "运维任务", ServiceID: "svc-ops-job", Suggestion: "升级 busybox 镜像版本"},
		{ID: "issue-009", CVE: "CVE-2025-68241", PackageName: "openssl", Image: "registry/app/demo:latest", TeamName: "admin 工作空间", RegionName: "默认集群", Severity: "high", Count: 2, Component: "演示服务", ServiceID: "svc-demo", Suggestion: "固定镜像版本并升级 openssl"},
	}
}
