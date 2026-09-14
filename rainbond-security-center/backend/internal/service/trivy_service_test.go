package service

import (
	"context"
	"errors"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/goodrain/rainbond-security-center/backend/internal/model"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic/fake"
	ktesting "k8s.io/client-go/testing"
)

func TestTrivySecurityServiceBuildsPlatformReportFromVulnerabilityReports(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "CRITICAL", "fixed": "1.1.1w"},
			{"id": "CVE-2026-0002", "pkg": "glibc", "severity": "HIGH", "fixed": "2.39"},
			{"id": "CVE-2026-0003", "pkg": "curl", "severity": "LOW"},
		}),
		trivyVulnerabilityReport("team-b", "payment-report", "payment-api", "registry.example.com/app/payment-api", "2026.06", "svc-payment", []map[string]string{
			{"id": "CVE-2026-0004", "pkg": "busybox", "severity": "MEDIUM", "fixed": "1.36"},
		}),
	)

	report, err := svc.GetPlatformReport(context.Background())
	if err != nil {
		t.Fatalf("get platform report: %v", err)
	}

	if report.Summary.Total != 4 {
		t.Fatalf("expected 4 issues, got %+v", report.Summary)
	}
	if report.Summary.Critical != 1 || report.Summary.High != 1 || report.Summary.Medium != 1 || report.Summary.Low != 1 {
		t.Fatalf("unexpected severity summary: %+v", report.Summary)
	}
	if report.CoveredImages != 2 {
		t.Fatalf("expected 2 covered images, got %d", report.CoveredImages)
	}
	if report.CoveredServices != 2 {
		t.Fatalf("expected 2 covered services, got %d", report.CoveredServices)
	}
	if report.AffectedTeams != 2 {
		t.Fatalf("expected 2 affected teams, got %d", report.AffectedTeams)
	}
	if report.Score <= 0 || report.Score > 100 {
		t.Fatalf("expected score in range, got %d", report.Score)
	}
}

func TestTrivySecurityServiceCountsNetworkPolicies(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "HIGH"},
		}),
		networkPolicy("team-a", "team-a-default"),
		networkPolicy("team-b", "team-b-default"),
	)

	report, err := svc.GetPlatformReport(context.Background())
	if err != nil {
		t.Fatalf("get platform report: %v", err)
	}

	if report.NetworkPolicies != 2 {
		t.Fatalf("expected 2 network policies, got %d", report.NetworkPolicies)
	}
	var networkDomain *model.SecurityDomain
	for index := range report.Domains {
		if report.Domains[index].Key == "network" {
			networkDomain = &report.Domains[index]
			break
		}
	}
	if networkDomain == nil {
		t.Fatalf("expected network security domain in %+v", report.Domains)
	}
	if networkDomain.Primary.Value != "2" || networkDomain.Status != "已覆盖" {
		t.Fatalf("expected network domain to show real policy count, got %+v", *networkDomain)
	}
}

func TestTrivySecurityServiceShowsNetworkPolicyGlobalSwitchDisabled(t *testing.T) {
	disabled := false
	svc := newTestTrivySecurityServiceWithOptions(TrivyServiceOptions{NetworkPolicyEnabled: &disabled},
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "HIGH"},
		}),
		networkPolicy("team-a", "team-a-default"),
	)

	report, err := svc.GetPlatformReport(context.Background())
	if err != nil {
		t.Fatalf("get platform report: %v", err)
	}

	var networkDomain *model.SecurityDomain
	for index := range report.Domains {
		if report.Domains[index].Key == "network" {
			networkDomain = &report.Domains[index]
			break
		}
	}
	if networkDomain == nil {
		t.Fatalf("expected network domain in %+v", report.Domains)
	}
	if networkDomain.Status != "全局关闭" ||
		networkDomain.Primary.Label != "平台总开关" ||
		networkDomain.Primary.Value != "未启用" ||
		networkDomain.Secondary.Label != "生效状态" ||
		networkDomain.Secondary.Value != "已关闭" {
		t.Fatalf("expected network domain to show global switch disabled state, got %+v", *networkDomain)
	}
}

func TestTrivySecurityServiceUsesSecurityConfigInAccessDomain(t *testing.T) {
	configStore := NewMemorySecurityConfigStore()
	_, err := configStore.Update(context.Background(), model.SecurityConfig{
		LoginCaptchaEnabled: true,
		LoginLimitEnabled:   false,
	})
	if err != nil {
		t.Fatalf("update config: %v", err)
	}
	svc := newTestTrivySecurityServiceWithOptions(TrivyServiceOptions{ConfigStore: configStore},
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "HIGH"},
		}),
	)

	report, err := svc.GetPlatformReport(context.Background())
	if err != nil {
		t.Fatalf("get platform report: %v", err)
	}

	var accessDomain *model.SecurityDomain
	for index := range report.Domains {
		if report.Domains[index].Key == "access" {
			accessDomain = &report.Domains[index]
			break
		}
	}
	if accessDomain == nil {
		t.Fatalf("expected access domain in %+v", report.Domains)
	}
	if accessDomain.Status != "部分启用" || accessDomain.Primary.Value != "1/2" || accessDomain.Secondary.Value != "50%" {
		t.Fatalf("expected access domain to reflect actual config, got %+v", *accessDomain)
	}
	if accessDomain.Footer != "登录验证码 1/1 / 失败锁定 0/1" {
		t.Fatalf("unexpected access domain footer: %+v", accessDomain.Footer)
	}
}

func TestTrivySecurityServiceShowsRuntimeDomainRiskComponents(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "HIGH"},
		}),
		trivyVulnerabilityReport("team-a", "healthy-report", "healthy", "registry.example.com/app/healthy", "2026.07", "svc-healthy", nil),
	)

	report, err := svc.GetPlatformReport(context.Background())
	if err != nil {
		t.Fatalf("get platform report: %v", err)
	}

	var runtimeDomain *model.SecurityDomain
	for index := range report.Domains {
		if report.Domains[index].Key == "runtime" {
			runtimeDomain = &report.Domains[index]
			break
		}
	}
	if runtimeDomain == nil {
		t.Fatalf("expected runtime domain in %+v", report.Domains)
	}
	if runtimeDomain.Primary.Label != "总问题数" || runtimeDomain.Primary.Value != "0" || runtimeDomain.Secondary.Label != "严重+高危问题" || runtimeDomain.Secondary.Value != "0" {
		t.Fatalf("expected runtime domain to show total issues and high priority issues, got %+v", *runtimeDomain)
	}
	if runtimeDomain.Footer != "覆盖资源 2 / 严重 0 / 高危 0 / 中危 0 / 影响团队 0" {
		t.Fatalf("expected runtime footer to show real affected teams, got %q", runtimeDomain.Footer)
	}
}

func TestTrivySecurityServiceSplitsImageAndRuntimeDomainSummaries(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "HIGH"},
			{"id": "CVE-2026-0002", "pkg": "curl", "severity": "LOW"},
		}),
		trivyRBACAssessmentReport("team-a", "gateway-rbac", "gateway", "svc-gateway", []map[string]string{
			{"id": "AVD-KSV-0041", "title": "Manage secrets are not allowed", "severity": "CRITICAL"},
		}),
	)

	report, err := svc.GetPlatformReport(context.Background())
	if err != nil {
		t.Fatalf("get platform report: %v", err)
	}
	if report.ImageSummary.High != 1 || report.ImageSummary.Low != 1 || report.ImageSummary.Critical != 0 {
		t.Fatalf("expected image summary to contain only image risks, got %+v", report.ImageSummary)
	}
	if report.RuntimeSummary.Critical != 1 || report.RuntimeSummary.High != 0 {
		t.Fatalf("expected runtime summary to contain only runtime risks, got %+v", report.RuntimeSummary)
	}
	if report.ScoreDetail.Formula == "" || report.ScoreDetail.AssetCount != report.CoveredImages+report.CoveredServices {
		t.Fatalf("expected score detail to explain scoring inputs, got %+v", report.ScoreDetail)
	}

	domains := map[string]model.SecurityDomain{}
	for _, domain := range report.Domains {
		domains[domain.Key] = domain
	}
	if domains["image"].Primary.Label != "总问题数" || domains["image"].Primary.Value != "2" || domains["image"].Secondary.Label != "严重+高危问题" || domains["image"].Secondary.Value != "1" {
		t.Fatalf("expected image domain to use image total and high priority risks only, got %+v", domains["image"])
	}
	if domains["runtime"].Primary.Label != "总问题数" || domains["runtime"].Primary.Value != "1" || domains["runtime"].Secondary.Label != "严重+高危问题" || domains["runtime"].Secondary.Value != "1" {
		t.Fatalf("expected runtime domain to use runtime total and high priority risks only, got %+v", domains["runtime"])
	}
	if domains["runtime"].Status != "存在严重风险" {
		t.Fatalf("expected runtime domain to surface critical runtime risk, got %+v", domains["runtime"])
	}
}

func TestTrivySecurityServiceIncludesConfigAuditAndExposedSecretReports(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "HIGH"},
		}),
		trivyConfigAuditReport("team-a", "gateway-config", "gateway", "svc-gateway", []map[string]string{
			{"id": "KSV001", "severity": "CRITICAL", "title": "容器以特权模式运行", "description": "容器开启 privileged 后会获得宿主机级别权限", "remediation": "关闭 privileged 配置"},
			{"id": "KSV002", "severity": "LOW", "title": "未配置资源限制"},
		}),
		trivyExposedSecretReport("team-a", "gateway-secret", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "aws-access-key", "severity": "HIGH", "title": "发现访问密钥", "target": "/app/.env"},
		}),
	)

	report, err := svc.GetPlatformReport(context.Background())
	if err != nil {
		t.Fatalf("get platform report: %v", err)
	}
	if report.Summary.Total != 4 || report.Summary.Critical != 1 || report.Summary.High != 2 || report.Summary.Low != 1 {
		t.Fatalf("expected vulnerability, config audit and secret issues in platform summary, got %+v", report.Summary)
	}

	summaries, err := svc.ListTeamSummaries(context.Background())
	if err != nil {
		t.Fatalf("list team summaries: %v", err)
	}
	if len(summaries.Items) != 1 || summaries.Items[0].Total != 4 {
		t.Fatalf("expected team summary to include all Trivy report types, got %+v", summaries.Items)
	}

	issues, err := svc.ListIssues(context.Background(), model.IssueQuery{TeamName: "team-a", Component: "gateway", Page: 1, PageSize: 20})
	if err != nil {
		t.Fatalf("list issues: %v", err)
	}
	if issues.Total != 4 {
		t.Fatalf("expected 4 issues from all report types, got %+v", issues)
	}
	foundConfigAudit := false
	foundSecret := false
	for _, issue := range issues.Items {
		if issue.CVE == "KSV001" && issue.PackageName == "配置审计" && issue.Suggestion == "关闭 privileged 配置" && strings.Contains(issue.Description, "宿主机级别权限") {
			foundConfigAudit = true
		}
		if issue.CVE == "aws-access-key" && issue.PackageName == "敏感信息" && strings.Contains(issue.Suggestion, "/app/.env") {
			foundSecret = true
		}
	}
	if !foundConfigAudit || !foundSecret {
		t.Fatalf("expected config audit and secret issues, got %+v", issues.Items)
	}
}

func TestLocalizeRuntimeSuggestion(t *testing.T) {
	tests := []struct {
		name           string
		checkID        string
		remediation    string
		fallback       string
		wantSuggestion string
	}{
		{
			name:           "preserve upstream Chinese remediation",
			checkID:        "KSV001",
			remediation:    "关闭 privileged 配置",
			fallback:       "按配置审计建议调整工作负载配置",
			wantSuggestion: "关闭 privileged 配置",
		},
		{
			name:           "translate read only root filesystem by current id",
			checkID:        "AVD-KSV-0014",
			remediation:    "Change 'containers[].securityContext.readOnlyRootFilesystem' to 'true'.",
			fallback:       "按配置审计建议调整工作负载配置",
			wantSuggestion: "将 containers[].securityContext.readOnlyRootFilesystem 设置为 true，并为需要写入的目录挂载独立存储",
		},
		{
			name:           "translate legacy id",
			checkID:        "KSV001",
			remediation:    "Set containers[].securityContext.allowPrivilegeEscalation to false.",
			fallback:       "按配置审计建议调整工作负载配置",
			wantSuggestion: "将 containers[].securityContext.allowPrivilegeEscalation 设置为 false",
		},
		{
			name:           "translate capability restriction",
			checkID:        "AVD-KSV-0106",
			remediation:    "Set capabilities.drop to 'ALL' and capabilities.add to 'NET_BIND_SERVICE'.",
			fallback:       "按配置审计建议调整工作负载配置",
			wantSuggestion: "在 capabilities.drop 中加入 ALL；如需开放低位端口，仅在 capabilities.add 中保留 NET_BIND_SERVICE",
		},
		{
			name:           "translate rbac secret management",
			checkID:        "AVD-KSV-0041",
			remediation:    "Manage secrets are not allowed.",
			fallback:       "按权限评估建议收敛访问控制配置",
			wantSuggestion: "移除对 Secret 的非必要读取、创建、修改或删除权限，按最小权限原则收敛 RBAC",
		},
		{
			name:           "use Chinese fallback for unknown English check",
			checkID:        "CUSTOM-001",
			remediation:    "Apply the vendor-specific hardening guidance.",
			fallback:       "按基础设施评估建议调整资源暴露与运行配置",
			wantSuggestion: "按基础设施评估建议调整资源暴露与运行配置",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := localizeRuntimeSuggestion(tt.checkID, tt.remediation, tt.fallback); got != tt.wantSuggestion {
				t.Fatalf("localize runtime suggestion: got %q, want %q", got, tt.wantSuggestion)
			}
		})
	}
}

func TestTrivySecurityServiceLocalizesRuntimeSuggestionInIssues(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyConfigAuditReport("team-a", "gateway-config", "gateway", "svc-gateway", []map[string]string{
			{
				"id":          "AVD-KSV-0014",
				"severity":    "HIGH",
				"title":       "Root file system is not read-only",
				"remediation": "Change 'containers[].securityContext.readOnlyRootFilesystem' to 'true'.",
			},
		}),
	)

	issues, err := svc.ListIssues(context.Background(), model.IssueQuery{TeamName: "team-a", Page: 1, PageSize: 20})
	if err != nil {
		t.Fatalf("list localized runtime issues: %v", err)
	}
	if issues.Total != 1 {
		t.Fatalf("expected one localized runtime issue, got %+v", issues)
	}
	want := "将 containers[].securityContext.readOnlyRootFilesystem 设置为 true，并为需要写入的目录挂载独立存储"
	if issues.Items[0].Suggestion != want {
		t.Fatalf("runtime suggestion: got %q, want %q", issues.Items[0].Suggestion, want)
	}
}

func TestTrivySecurityServiceIncludesRbacAndInfraAssessmentReports(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyRBACAssessmentReport("team-a", "gateway-rbac", "gateway", "svc-gateway", []map[string]string{
			{"id": "KSV-RBAC-001", "severity": "HIGH", "title": "RoleBinding 权限范围过大", "remediation": "收敛 RoleBinding 权限"},
		}),
		trivyInfraAssessmentReport("team-a", "gateway-infra", "gateway", "svc-gateway", []map[string]string{
			{"id": "KSV-INFRA-001", "severity": "MEDIUM", "title": "Service 暴露范围过大"},
		}),
	)

	report, err := svc.GetPlatformReport(context.Background())
	if err != nil {
		t.Fatalf("get platform report: %v", err)
	}
	if report.Summary.Total != 2 || report.Summary.High != 1 || report.Summary.Medium != 1 {
		t.Fatalf("expected RBAC and infra assessment issues in platform summary, got %+v", report.Summary)
	}

	issues, err := svc.ListIssues(context.Background(), model.IssueQuery{TeamName: "team-a", Component: "gateway", Page: 1, PageSize: 20})
	if err != nil {
		t.Fatalf("list issues: %v", err)
	}
	if issues.Total != 2 {
		t.Fatalf("expected 2 assessment issues, got %+v", issues)
	}
	foundRBAC := false
	foundInfra := false
	for _, issue := range issues.Items {
		if issue.CVE == "KSV-RBAC-001" && issue.PackageName == "权限评估" && issue.Suggestion == "收敛 RoleBinding 权限" {
			foundRBAC = true
		}
		if issue.CVE == "KSV-INFRA-001" && issue.PackageName == "基础设施评估" && issue.Suggestion == "按基础设施评估建议调整资源暴露与运行配置" {
			foundInfra = true
		}
	}
	if !foundRBAC || !foundInfra {
		t.Fatalf("expected RBAC and infra assessment issues, got %+v", issues.Items)
	}
}

func TestTrivySecurityServiceIncludesClusterScopedReports(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyClusterVulnerabilityReport("cluster-kube-apiserver-report", "registry.k8s.io/kube-apiserver", "v1.30.0", []map[string]string{
			{"id": "CVE-2026-CLUSTER-1", "pkg": "openssl", "severity": "CRITICAL", "fixed": "3.0.14"},
		}),
		trivyClusterConfigAuditReport("cluster-config-report", []map[string]string{
			{"id": "KCV-CONFIG-001", "severity": "HIGH", "title": "API Server 未启用审计"},
		}),
		trivyClusterRBACAssessmentReport("cluster-rbac-report", []map[string]string{
			{"id": "KCV-RBAC-001", "severity": "MEDIUM", "title": "ClusterRole 权限过宽"},
		}),
		trivyClusterInfraAssessmentReport("cluster-infra-report", []map[string]string{
			{"id": "KCV-INFRA-001", "severity": "LOW", "title": "节点组件配置建议优化"},
		}),
	)

	report, err := svc.GetPlatformReport(context.Background())
	if err != nil {
		t.Fatalf("get platform report: %v", err)
	}
	if report.Summary.Total != 4 || report.Summary.Critical != 1 || report.Summary.High != 1 || report.Summary.Medium != 1 || report.Summary.Low != 1 {
		t.Fatalf("expected cluster-scoped reports in platform summary, got %+v", report.Summary)
	}

	issues, err := svc.ListIssues(context.Background(), model.IssueQuery{TeamName: "平台级", Page: 1, PageSize: 20})
	if err != nil {
		t.Fatalf("list platform issues: %v", err)
	}
	if issues.Total != 4 {
		t.Fatalf("expected 4 platform-level issues, got %+v", issues)
	}
	categories := map[string]bool{}
	for _, issue := range issues.Items {
		if issue.TeamName != "平台级" {
			t.Fatalf("expected cluster-scoped issue to use platform team, got %+v", issue)
		}
		if issue.Component == "" {
			t.Fatalf("expected cluster-scoped issue to keep a non-empty component, got %+v", issue)
		}
		categories[issue.PackageName] = true
	}
	for _, category := range []string{"openssl", "配置审计", "权限评估", "基础设施评估"} {
		if !categories[category] {
			t.Fatalf("expected category %s in cluster-scoped issues, got %+v", category, issues.Items)
		}
	}
}

func TestTrivySecurityServiceIgnoresMissingOptionalReportTypes(t *testing.T) {
	client := newTestTrivyDynamicClient(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "HIGH"},
		}),
	)
	client.PrependReactor("list", exposedSecretReportGVR.Resource, func(action ktesting.Action) (bool, runtime.Object, error) {
		return true, nil, apierrors.NewNotFound(exposedSecretReportGVR.GroupResource(), "")
	})
	svc := NewTrivySecurityService(client, TrivyServiceOptions{})

	report, err := svc.GetPlatformReport(context.Background())
	if err != nil {
		t.Fatalf("get platform report with missing optional CRD: %v", err)
	}
	if report.Summary.Total != 1 || report.Summary.High != 1 {
		t.Fatalf("expected platform report to keep available vulnerability data, got %+v", report.Summary)
	}
}

func TestTrivySecurityServiceDoesNotPersistHistoryWhenLoadingDashboard(t *testing.T) {
	store := NewMemoryScanHistoryStore(20)
	svc := newTestTrivySecurityServiceWithStore(store,
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "CRITICAL"},
			{"id": "CVE-2026-0002", "pkg": "glibc", "severity": "HIGH"},
		}),
	)

	if _, err := svc.GetPlatformReport(context.Background()); err != nil {
		t.Fatalf("get platform report: %v", err)
	}
	if _, err := svc.GetPlatformReport(context.Background()); err != nil {
		t.Fatalf("get platform report again: %v", err)
	}

	items, err := store.List(context.Background())
	if err != nil {
		t.Fatalf("list raw scan history: %v", err)
	}
	if len(items) != 0 {
		t.Fatalf("expected dashboard GET not to persist scan history, got %+v", items)
	}
}

func TestTrivySecurityServiceCachesTrivyReportsAcrossDashboardRequests(t *testing.T) {
	client := newTestTrivyDynamicClient(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "CRITICAL"},
		}),
	)
	listCalls := 0
	client.PrependReactor("list", vulnerabilityReportGVR.Resource, func(action ktesting.Action) (bool, runtime.Object, error) {
		listCalls++
		return false, nil, nil
	})
	svc := NewTrivySecurityService(client, TrivyServiceOptions{})

	if _, err := svc.GetPlatformReport(context.Background()); err != nil {
		t.Fatalf("get platform report: %v", err)
	}
	if _, err := svc.ListTeamSummaries(context.Background()); err != nil {
		t.Fatalf("list team summaries: %v", err)
	}
	if _, err := svc.ListIssues(context.Background(), model.IssueQuery{Page: 1, PageSize: 20}); err != nil {
		t.Fatalf("list issues: %v", err)
	}
	if listCalls != 1 {
		t.Fatalf("expected dashboard requests to reuse cached Trivy reports, list calls=%d", listCalls)
	}
}

func TestTrivySecurityServiceCoalescesConcurrentDashboardCacheMisses(t *testing.T) {
	client := newTestTrivyDynamicClient(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "CRITICAL"},
		}),
	)
	var listCalls atomic.Int32
	firstListStarted := make(chan struct{})
	releaseFirstList := make(chan struct{})
	client.PrependReactor("list", vulnerabilityReportGVR.Resource, func(action ktesting.Action) (bool, runtime.Object, error) {
		if listCalls.Add(1) == 1 {
			close(firstListStarted)
			<-releaseFirstList
		}
		return false, nil, nil
	})
	svc := NewTrivySecurityService(client, TrivyServiceOptions{})

	start := make(chan struct{})
	errors := make(chan error, 3)
	go func() {
		<-start
		_, err := svc.GetPlatformReport(context.Background())
		errors <- err
	}()
	go func() {
		<-start
		_, err := svc.ListTeamSummaries(context.Background())
		errors <- err
	}()
	go func() {
		<-start
		_, err := svc.ListIssues(context.Background(), model.IssueQuery{Page: 1, PageSize: 20})
		errors <- err
	}()
	close(start)
	<-firstListStarted
	time.Sleep(100 * time.Millisecond)
	close(releaseFirstList)

	for range 3 {
		if err := <-errors; err != nil {
			t.Fatalf("load dashboard data: %v", err)
		}
	}
	if calls := listCalls.Load(); calls != 1 {
		t.Fatalf("expected concurrent dashboard requests to share one Trivy load, list calls=%d", calls)
	}
}

func TestTrivySecurityServiceReturnsExpiredCacheWhileRefreshing(t *testing.T) {
	client := newTestTrivyDynamicClient(
		trivyVulnerabilityReport("team-a", "fresh-report", "gateway", "registry.example.com/base/nginx", "1.22", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0002", "pkg": "glibc", "severity": "HIGH"},
		}),
	)
	refreshStarted := make(chan struct{})
	releaseRefresh := make(chan struct{})
	client.PrependReactor("list", vulnerabilityReportGVR.Resource, func(action ktesting.Action) (bool, runtime.Object, error) {
		close(refreshStarted)
		<-releaseRefresh
		return false, nil, nil
	})
	svc := NewTrivySecurityService(client, TrivyServiceOptions{})
	svc.reportCache = trivyReportCache{
		reports: []trivyReport{{
			namespace: "team-a",
			teamName:  "team-a",
			name:      "cached-report",
			findings: []trivyFinding{{
				id:       "CVE-2026-0001",
				category: "openssl",
				severity: "CRITICAL",
			}},
		}},
		expiresAt: time.Now().Add(-time.Minute),
	}

	result := make(chan model.IssueList, 1)
	errors := make(chan error, 1)
	go func() {
		issues, err := svc.ListIssues(context.Background(), model.IssueQuery{Page: 1, PageSize: 20})
		result <- issues
		errors <- err
	}()

	select {
	case issues := <-result:
		if issues.Total != 1 || issues.Items[0].CVE != "CVE-2026-0001" {
			t.Fatalf("expected expired cached report while refresh runs, got %+v", issues)
		}
	case <-time.After(250 * time.Millisecond):
		close(releaseRefresh)
		t.Fatal("expected expired cache to return without waiting for Kubernetes")
	}
	if err := <-errors; err != nil {
		t.Fatalf("list cached issues: %v", err)
	}
	<-refreshStarted
	close(releaseRefresh)
	waitForCachedReport(t, svc, "fresh-report")
	issues, err := svc.ListIssues(context.Background(), model.IssueQuery{Page: 1, PageSize: 20})
	if err != nil {
		t.Fatalf("list refreshed issues: %v", err)
	}
	if issues.Total != 1 || issues.Items[0].CVE != "CVE-2026-0002" {
		t.Fatalf("expected refreshed report after background load, got %+v", issues)
	}
}

func TestTrivySecurityServiceKeepsSharedLoadRunningAfterRequestCancellation(t *testing.T) {
	client := newTestTrivyDynamicClient(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "CRITICAL"},
		}),
	)
	loadStarted := make(chan struct{})
	releaseLoad := make(chan struct{})
	var listCalls atomic.Int32
	client.PrependReactor("list", vulnerabilityReportGVR.Resource, func(action ktesting.Action) (bool, runtime.Object, error) {
		if listCalls.Add(1) == 1 {
			close(loadStarted)
			<-releaseLoad
		}
		return false, nil, nil
	})
	svc := NewTrivySecurityService(client, TrivyServiceOptions{})
	ctx, cancel := context.WithCancel(context.Background())
	requestDone := make(chan error, 1)
	go func() {
		_, err := svc.ListIssues(ctx, model.IssueQuery{Page: 1, PageSize: 20})
		requestDone <- err
	}()

	<-loadStarted
	cancel()
	if err := <-requestDone; !errors.Is(err, context.Canceled) {
		t.Fatalf("expected canceled request, got %v", err)
	}
	close(releaseLoad)
	waitForCachedReport(t, svc, "gateway-report")

	issues, err := svc.ListIssues(context.Background(), model.IssueQuery{Page: 1, PageSize: 20})
	if err != nil || issues.Total != 1 {
		t.Fatalf("expected canceled load to finish warming the shared cache, issues=%+v err=%v", issues, err)
	}
	if calls := listCalls.Load(); calls != 1 {
		t.Fatalf("expected warmed cache after request cancellation, list calls=%d", calls)
	}
}

func TestTrivySecurityServiceDiscardsInFlightLoadAfterCacheClear(t *testing.T) {
	client := newTestTrivyDynamicClient(
		trivyVulnerabilityReport("team-a", "old-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "CRITICAL"},
		}),
	)
	loadStarted := make(chan struct{})
	releaseLoad := make(chan struct{})
	client.PrependReactor("list", vulnerabilityReportGVR.Resource, func(action ktesting.Action) (bool, runtime.Object, error) {
		close(loadStarted)
		<-releaseLoad
		return false, nil, nil
	})
	svc := NewTrivySecurityService(client, TrivyServiceOptions{})
	requestDone := make(chan error, 1)
	go func() {
		_, err := svc.ListIssues(context.Background(), model.IssueQuery{Page: 1, PageSize: 20})
		requestDone <- err
	}()

	<-loadStarted
	svc.clearReportCache()
	close(releaseLoad)
	if err := <-requestDone; err != nil {
		t.Fatalf("finish invalidated request: %v", err)
	}
	svc.cacheMu.Lock()
	cacheWasRestored := !svc.reportCache.expiresAt.IsZero()
	svc.cacheMu.Unlock()
	if cacheWasRestored {
		t.Fatal("expected cache clear to reject the older in-flight load")
	}
}

func waitForCachedReport(t *testing.T, svc *TrivySecurityService, reportName string) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for {
		svc.cacheMu.Lock()
		refreshing := svc.reportLoad != nil
		cached := len(svc.reportCache.reports) == 1 && svc.reportCache.reports[0].name == reportName
		svc.cacheMu.Unlock()
		if !refreshing && cached {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("expected report %q to be stored in cache", reportName)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestBuildScanTrustFormatsReportTimeInShanghai(t *testing.T) {
	originalLocal := time.Local
	time.Local = time.UTC
	defer func() {
		time.Local = originalLocal
	}()

	report := buildScanTrust([]trivyReport{{
		updatedAt: time.Date(2026, 7, 3, 8, 30, 0, 0, time.UTC),
	}})

	if report.LastFinishedAt != "2026-07-03 16:30" {
		t.Fatalf("expected UTC report time to be displayed in Asia/Shanghai, got %q", report.LastFinishedAt)
	}

	history := scanHistoryItemFromReport(model.PlatformReport{ScanTrust: report})
	if history.FinishedAt != "2026-07-03 16:30" {
		t.Fatalf("expected persisted history time to match Shanghai display time, got %q", history.FinishedAt)
	}
}

func TestTrivySecurityServiceDoesNotPersistHistoryWithoutReports(t *testing.T) {
	store := NewMemoryScanHistoryStore(20)
	svc := newTestTrivySecurityServiceWithStore(store)

	report, err := svc.GetPlatformReport(context.Background())
	if err != nil {
		t.Fatalf("get platform report: %v", err)
	}
	if report.ScanTrust.Status != "暂无数据" || report.ScanTrust.LastFinishedAt != "" {
		t.Fatalf("expected no-data scan trust without a fake timestamp, got %+v", report.ScanTrust)
	}

	history, err := svc.ListScanHistory(context.Background())
	if err != nil {
		t.Fatalf("list scan history: %v", err)
	}
	if len(history.Items) != 0 {
		t.Fatalf("expected no persisted history when no trivy reports exist, got %+v", history.Items)
	}
}

func TestTrivySecurityServiceScanHistoryIncludesLatestObservedReport(t *testing.T) {
	store := NewMemoryScanHistoryStore(20)
	if err := store.Upsert(context.Background(), model.ScanHistoryItem{
		ScanID:     "trivy-2026-07-16-1849",
		FinishedAt: "2026-07-16 18:49",
		Status:     "已完成",
	}); err != nil {
		t.Fatalf("seed scan history: %v", err)
	}
	current := withReportUpdateTimestamp(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "CRITICAL"},
		}),
		time.Date(2026, 9, 7, 9, 24, 0, 0, time.UTC),
	)
	svc := newTestTrivySecurityServiceWithStore(store, current)

	history, err := svc.ListScanHistory(context.Background())
	if err != nil {
		t.Fatalf("list scan history: %v", err)
	}
	if len(history.Items) != 2 {
		t.Fatalf("expected current report snapshot plus persisted history, got %+v", history.Items)
	}
	if history.Items[0].FinishedAt != "2026-09-07 17:24" || history.Items[0].Summary.Critical != 1 {
		t.Fatalf("expected latest observed report first, got %+v", history.Items)
	}
}

func TestTrivySecurityServiceHoldsStableSnapshotUntilGlobalScanReportsSettle(t *testing.T) {
	store := NewMemoryScanHistoryStore(20)
	svc := newTestTrivySecurityServiceWithStore(store,
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "CRITICAL"},
		}),
		trivyVulnerabilityReport("team-a", "payment-report", "payment", "registry.example.com/app/payment", "2026.07", "svc-payment", []map[string]string{
			{"id": "CVE-2026-0002", "pkg": "glibc", "severity": "HIGH"},
		}),
	)

	beforeScan, err := svc.GetPlatformReport(context.Background())
	if err != nil {
		t.Fatalf("get platform report before scan: %v", err)
	}
	task, err := svc.StartScan(context.Background(), model.ScanRequest{Scope: "global"})
	if err != nil {
		t.Fatalf("start scan: %v", err)
	}
	if task.ScanID == "" || task.Scope != "global" || task.Status != "triggered" {
		t.Fatalf("expected scan to trigger rescan, got %+v", task)
	}

	rawHistory, err := store.List(context.Background())
	if err != nil {
		t.Fatalf("list raw scan history: %v", err)
	}
	if len(rawHistory) != 0 {
		t.Fatalf("expected scan start not to persist an old completed snapshot, got %+v", rawHistory)
	}

	waitForReportNameAbsent(t, svc, vulnerabilityReportGVR, "team-a", "gateway-report")
	waitForReportNameAbsent(t, svc, vulnerabilityReportGVR, "team-a", "payment-report")

	emptyDuringScan, err := svc.GetPlatformReport(WithReportRefresh(context.Background()))
	if err != nil {
		t.Fatalf("get platform report during empty rescan window: %v", err)
	}
	if emptyDuringScan.Score != beforeScan.Score ||
		emptyDuringScan.Summary.Total != beforeScan.Summary.Total ||
		emptyDuringScan.ScanTrust.Status != "扫描中" {
		t.Fatalf("expected scan window to hold previous stable report, before=%+v during=%+v", beforeScan, emptyDuringScan)
	}

	createTrivyObject(t, svc, vulnerabilityReportGVR, "team-a", withReportUpdateTimestamp(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "CRITICAL"},
			{"id": "CVE-2026-0003", "pkg": "curl", "severity": "HIGH"},
		}),
		time.Date(2026, 7, 15, 10, 0, 0, 0, time.UTC),
	))

	partialDuringScan, err := svc.GetPlatformReport(WithReportRefresh(context.Background()))
	if err != nil {
		t.Fatalf("get platform report during partial rescan window: %v", err)
	}
	if partialDuringScan.Summary.Total != beforeScan.Summary.Total || partialDuringScan.ScanTrust.Status != "扫描中" {
		t.Fatalf("expected partial scan report to be hidden, before=%+v partial=%+v", beforeScan, partialDuringScan)
	}

	createTrivyObject(t, svc, vulnerabilityReportGVR, "team-a", withReportUpdateTimestamp(
		trivyVulnerabilityReport("team-a", "payment-report", "payment", "registry.example.com/app/payment", "2026.07", "svc-payment", []map[string]string{
			{"id": "CVE-2026-0002", "pkg": "glibc", "severity": "HIGH"},
			{"id": "CVE-2026-0004", "pkg": "zlib", "severity": "HIGH"},
		}),
		time.Date(2026, 7, 15, 10, 0, 0, 0, time.UTC),
	))

	var settled model.PlatformReport
	for i := 0; i < trivyReportStableHits; i++ {
		settled, err = svc.GetPlatformReport(WithReportRefresh(context.Background()))
		if err != nil {
			t.Fatalf("get settled platform report attempt %d: %v", i+1, err)
		}
	}
	if settled.ScanTrust.Status != "已完成" || settled.Summary.Total != 4 || settled.Score >= beforeScan.Score {
		t.Fatalf("expected settled scan to switch to new completed report, before=%+v settled=%+v", beforeScan, settled)
	}

	scanHistory, err := svc.ListScanHistory(context.Background())
	if err != nil {
		t.Fatalf("list scan history: %v", err)
	}
	if len(scanHistory.Items) != 1 || scanHistory.Items[0].Summary.Total != 4 {
		t.Fatalf("expected only settled scan snapshot persisted in history, got %+v", scanHistory.Items)
	}
}

func TestTrivySecurityServiceKeepsGlobalScanRunningWhileTrivyWorkIsActive(t *testing.T) {
	previous := []trivyReport{{
		namespace:  "team-a",
		name:       "previous-report",
		component:  "gateway",
		serviceID:  "svc-gateway",
		reportType: issueTypeImage,
		updatedAt:  time.Date(2026, 9, 8, 8, 0, 0, 0, time.UTC),
	}}
	candidate := []trivyReport{{
		namespace:  "team-a",
		name:       "new-report",
		component:  "gateway",
		serviceID:  "svc-gateway",
		reportType: issueTypeImage,
		updatedAt:  time.Date(2026, 9, 8, 8, 5, 0, 0, time.UTC),
	}}
	svc := newTestTrivySecurityService()
	svc.beginGlobalScan("scan-active-work", previous)

	for attempt := 0; attempt < trivyReportStableHits+2; attempt++ {
		reports, complete := svc.updateActiveScanCandidate(candidate, true)
		if complete || reports[0].name != "previous-report" {
			t.Fatalf("expected active Trivy work to keep the previous report, got complete=%v reports=%+v", complete, reports)
		}
	}
}

func TestTrivySecurityServiceCompletesGlobalScanAcrossIntermittentFailedRetries(t *testing.T) {
	previous := []trivyReport{{
		namespace: "team-a",
		name:      "previous-report",
		updatedAt: time.Date(2026, 9, 8, 8, 0, 0, 0, time.UTC),
	}}
	candidate := []trivyReport{{
		namespace: "team-a",
		name:      "new-report",
		updatedAt: time.Date(2026, 9, 8, 8, 5, 0, 0, time.UTC),
	}}
	svc := newTestTrivySecurityService()
	svc.beginGlobalScan("scan-intermittent-retries", previous)

	for attempt := 0; attempt < trivyReportStableHits-2; attempt++ {
		reports, complete := svc.updateActiveScanCandidate(candidate, false)
		if complete || reports[0].name != "previous-report" {
			t.Fatalf("expected report settling to keep the previous report, complete=%v reports=%+v", complete, reports)
		}
	}

	reports, complete := svc.updateActiveScanCandidate(candidate, true)
	if complete || reports[0].name != "previous-report" {
		t.Fatalf("expected a running retry to keep the scan active, complete=%v reports=%+v", complete, reports)
	}

	for attempt := trivyReportStableHits - 2; attempt < trivyReportStableHits; attempt++ {
		reports, complete = svc.updateActiveScanCandidate(candidate, false)
	}
	if !complete || len(reports) != 1 || reports[0].name != "new-report" {
		t.Fatalf("expected stable reports to complete across a failed retry, complete=%v reports=%+v", complete, reports)
	}
	if svc.scanInProgress() {
		t.Fatal("expected intermittent failed retries not to hold the scan open indefinitely")
	}
}

func TestTrivySecurityServiceCompletesGlobalScanAfterThreeStableObservations(t *testing.T) {
	previous := []trivyReport{{name: "previous-report"}}
	candidate := []trivyReport{{
		name:      "new-report",
		updatedAt: time.Date(2026, 9, 11, 1, 55, 0, 0, time.UTC),
	}}
	svc := newTestTrivySecurityService()
	svc.beginGlobalScan("scan-three-stable-observations", previous)

	for attempt := 0; attempt < 2; attempt++ {
		reports, complete := svc.updateActiveScanCandidate(candidate, false)
		if complete || reports[0].name != "previous-report" {
			t.Fatalf("expected observation %d to keep the previous report, complete=%v reports=%+v", attempt+1, complete, reports)
		}
	}

	reports, complete := svc.updateActiveScanCandidate(candidate, false)
	if !complete || len(reports) != 1 || reports[0].name != "new-report" {
		t.Fatalf("expected the third stable observation to complete the scan, complete=%v reports=%+v", complete, reports)
	}
}

func TestTrivySecurityServiceResetsStabilityWhenReportsChangeDuringActiveWork(t *testing.T) {
	previous := []trivyReport{{name: "previous-report"}}
	firstCandidate := []trivyReport{{
		name:      "new-report",
		updatedAt: time.Date(2026, 9, 8, 8, 5, 0, 0, time.UTC),
	}}
	changedCandidate := []trivyReport{{
		name:      "new-report",
		updatedAt: time.Date(2026, 9, 8, 8, 6, 0, 0, time.UTC),
	}}
	svc := newTestTrivySecurityService()
	svc.beginGlobalScan("scan-changing-reports", previous)

	for attempt := 0; attempt < trivyReportStableHits-1; attempt++ {
		_, _ = svc.updateActiveScanCandidate(firstCandidate, false)
	}
	_, _ = svc.updateActiveScanCandidate(changedCandidate, true)

	var complete bool
	for attempt := 0; attempt < trivyReportStableHits-1; attempt++ {
		_, complete = svc.updateActiveScanCandidate(changedCandidate, false)
	}
	if complete {
		t.Fatal("expected a report change during active work to restart stability detection")
	}

	reports, complete := svc.updateActiveScanCandidate(changedCandidate, false)
	if !complete || len(reports) != 1 || !reports[0].updatedAt.Equal(changedCandidate[0].updatedAt) {
		t.Fatalf("expected changed reports to complete after a full stable window, complete=%v reports=%+v", complete, reports)
	}
}

func TestTrivySecurityServiceCompletesGlobalScanWithFewerStableReports(t *testing.T) {
	previous := []trivyReport{
		{namespace: "team-a", name: "report-a", updatedAt: time.Date(2026, 9, 8, 8, 0, 0, 0, time.UTC)},
		{namespace: "team-a", name: "report-b", updatedAt: time.Date(2026, 9, 8, 8, 0, 0, 0, time.UTC)},
	}
	candidate := []trivyReport{
		{namespace: "team-a", name: "report-a", updatedAt: time.Date(2026, 9, 8, 8, 5, 0, 0, time.UTC)},
	}
	svc := newTestTrivySecurityService()
	svc.beginGlobalScan("scan-fewer-reports", previous)

	var reports []trivyReport
	var complete bool
	for attempt := 0; attempt < trivyReportStableHits; attempt++ {
		reports, complete = svc.updateActiveScanCandidate(candidate, false)
	}
	if !complete || len(reports) != 1 || reports[0].name != "report-a" {
		t.Fatalf("expected fewer stable reports to complete the scan, complete=%v reports=%+v", complete, reports)
	}
	if svc.scanInProgress() {
		t.Fatal("expected active scan state to be cleared")
	}
}

func TestTrivySecurityServiceCompletesGlobalScanAfterAllReportsFail(t *testing.T) {
	previous := []trivyReport{{
		namespace: "team-a",
		name:      "previous-report",
		updatedAt: time.Date(2026, 9, 8, 8, 0, 0, 0, time.UTC),
	}}
	svc := newTestTrivySecurityService()
	svc.beginGlobalScan("scan-all-failed", previous)

	var reports []trivyReport
	var complete bool
	for attempt := 0; attempt < trivyReportStableHits; attempt++ {
		reports, complete = svc.updateActiveScanCandidate(nil, false)
	}
	if !complete || len(reports) != 1 || reports[0].name != "previous-report" {
		t.Fatalf("expected failed scan to settle on the previous report, complete=%v reports=%+v", complete, reports)
	}
}

func TestTrivySecurityServiceDetectsActiveTrivyJobsAndPods(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyScanJob("rbd-plugins", "scan-vulnerabilityreport-active", 1, 0, 0),
		trivyScanPod("rbd-plugins", "scan-vulnerabilityreport-pending", "Pending"),
	)

	active, err := svc.hasActiveTrivyScanWork(context.Background())
	if err != nil {
		t.Fatalf("detect active Trivy scan work: %v", err)
	}
	if !active {
		t.Fatal("expected active Trivy Job or Pod to keep the scan running")
	}

	completed := newTestTrivySecurityService(
		trivyScanJob("rbd-plugins", "scan-vulnerabilityreport-complete", 0, 1, 0),
		trivyScanPod("rbd-plugins", "scan-vulnerabilityreport-succeeded", "Succeeded"),
	)
	active, err = completed.hasActiveTrivyScanWork(context.Background())
	if err != nil {
		t.Fatalf("detect completed Trivy scan work: %v", err)
	}
	if active {
		t.Fatal("expected completed Trivy Jobs and Pods not to keep the scan running")
	}
}

func TestTrivySecurityServiceIgnoresActiveTrivyWorkOutsideTeamScope(t *testing.T) {
	svc := newTestTrivySecurityService(
		withTrivyTargetNamespace(trivyScanJob("rbd-plugins", "scan-system-job", 1, 0, 0), "rbd-system"),
		withTrivyTargetNamespace(trivyScanPod("rbd-plugins", "scan-kube-pod", "Running"), "kube-system"),
	)
	ctx := WithTeamScope(context.Background(), model.TeamScope{Teams: []model.TeamIdentity{{
		TeamName:  "team-a",
		Namespace: "team-a",
	}}})

	active, err := svc.hasActiveTrivyScanWork(ctx)
	if err != nil {
		t.Fatalf("detect scoped Trivy scan work: %v", err)
	}
	if active {
		t.Fatal("expected system namespace scans not to hold a team-scoped platform scan open")
	}
}

func TestTrivySecurityServiceDetectsActiveTrivyWorkInsideTeamScope(t *testing.T) {
	svc := newTestTrivySecurityService(
		withTrivyTargetNamespace(trivyScanJob("rbd-plugins", "scan-team-job", 1, 0, 0), "team-a"),
	)
	ctx := WithTeamScope(context.Background(), model.TeamScope{Teams: []model.TeamIdentity{{
		TeamName:  "team-a",
		Namespace: "team-a",
	}}})

	active, err := svc.hasActiveTrivyScanWork(ctx)
	if err != nil {
		t.Fatalf("detect scoped Trivy scan work: %v", err)
	}
	if !active {
		t.Fatal("expected a running scan for the selected team to keep the platform scan active")
	}
}

func TestTrivySecurityServiceStartScanIgnoresMissingOptionalReportTypes(t *testing.T) {
	client := newTestTrivyDynamicClient(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "CRITICAL"},
		}),
	)
	client.PrependReactor("list", exposedSecretReportGVR.Resource, func(action ktesting.Action) (bool, runtime.Object, error) {
		return true, nil, apierrors.NewNotFound(exposedSecretReportGVR.GroupResource(), "")
	})
	svc := NewTrivySecurityService(client, TrivyServiceOptions{})

	task, err := svc.StartScan(context.Background(), model.ScanRequest{Scope: "global"})
	if err != nil {
		t.Fatalf("start scan with missing optional CRD: %v", err)
	}
	if task.Status != "triggered" {
		t.Fatalf("expected scan task to be triggered, got %+v", task)
	}
}

func TestTrivySecurityServiceStartScanDeletesExistingTrivyReports(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "CRITICAL"},
		}),
		trivyConfigAuditReport("team-a", "gateway-config", "gateway", "svc-gateway", []map[string]string{
			{"id": "KSV001", "severity": "HIGH", "title": "未配置只读根文件系统"},
		}),
		trivyExposedSecretReport("team-a", "gateway-secret", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "private-key", "severity": "HIGH", "title": "发现私钥", "target": "/app/key.pem"},
		}),
		trivyRBACAssessmentReport("team-a", "gateway-rbac", "gateway", "svc-gateway", []map[string]string{
			{"id": "KSV-RBAC-001", "severity": "HIGH", "title": "RoleBinding 权限范围过大"},
		}),
		trivyInfraAssessmentReport("team-a", "gateway-infra", "gateway", "svc-gateway", []map[string]string{
			{"id": "KSV-INFRA-001", "severity": "MEDIUM", "title": "Service 暴露范围过大"},
		}),
		trivyClusterVulnerabilityReport("cluster-kube-apiserver-report", "registry.k8s.io/kube-apiserver", "v1.30.0", []map[string]string{
			{"id": "CVE-2026-CLUSTER-1", "pkg": "openssl", "severity": "CRITICAL"},
		}),
		trivyClusterConfigAuditReport("cluster-config-report", []map[string]string{
			{"id": "KCV-CONFIG-001", "severity": "HIGH", "title": "API Server 未启用审计"},
		}),
		trivyClusterRBACAssessmentReport("cluster-rbac-report", []map[string]string{
			{"id": "KCV-RBAC-001", "severity": "MEDIUM", "title": "ClusterRole 权限过宽"},
		}),
		trivyClusterInfraAssessmentReport("cluster-infra-report", []map[string]string{
			{"id": "KCV-INFRA-001", "severity": "LOW", "title": "节点组件配置建议优化"},
		}),
	)

	task, err := svc.StartScan(context.Background(), model.ScanRequest{Scope: "global"})
	if err != nil {
		t.Fatalf("start scan: %v", err)
	}
	if task.Status != "triggered" {
		t.Fatalf("expected scan task to be triggered, got %+v", task)
	}

	waitForTrivyReportsDeleted(t, svc)
}

func TestTrivySecurityServiceStartScanWithTeamScopeIgnoresNonRainbondNamespaces(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "CRITICAL"},
		}),
		trivyConfigAuditReport("team-a", "gateway-config", "gateway", "svc-gateway", []map[string]string{
			{"id": "KSV001", "severity": "HIGH", "title": "未配置只读根文件系统"},
		}),
		trivyVulnerabilityReport("kube-system", "kube-proxy-report", "kube-proxy", "registry.k8s.io/kube-proxy", "v1.30.0", "svc-kube-proxy", []map[string]string{
			{"id": "CVE-2026-9999", "pkg": "glibc", "severity": "HIGH"},
		}),
		trivyClusterVulnerabilityReport("cluster-kube-apiserver-report", "registry.k8s.io/kube-apiserver", "v1.30.0", []map[string]string{
			{"id": "CVE-2026-CLUSTER-1", "pkg": "openssl", "severity": "CRITICAL"},
		}),
	)
	ctx := WithTeamScope(context.Background(), model.TeamScope{Teams: []model.TeamIdentity{{
		TeamName:        "team-a",
		TeamAlias:       "team-a",
		TeamDisplayName: "研发团队",
		Namespace:       "team-a",
	}}})

	task, err := svc.StartScan(ctx, model.ScanRequest{Scope: "global"})
	if err != nil {
		t.Fatalf("start scoped scan: %v", err)
	}
	if task.Status != "triggered" {
		t.Fatalf("expected scan task to be triggered, got %+v", task)
	}

	waitForReportNameAbsent(t, svc, vulnerabilityReportGVR, "team-a", "gateway-report")
	waitForReportNameAbsent(t, svc, configAuditReportGVR, "team-a", "gateway-config")
	assertReportNames(t, svc, vulnerabilityReportGVR, "kube-system", []string{"kube-proxy-report"})
	assertReportNames(t, svc, clusterVulnerabilityReportGVR, "", []string{"cluster-kube-apiserver-report"})
}

func TestTrivySecurityServiceScopesStabilityWithoutNarrowingReportCache(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", nil),
		trivyVulnerabilityReport("rbd-system", "platform-report", "rbd-app-ui", "registry.example.com/rainbond", "v6", "", nil),
	)
	ctx := WithTeamScope(context.Background(), model.TeamScope{Teams: []model.TeamIdentity{{
		TeamName:  "team-a",
		Namespace: "team-a",
	}}})

	previousReports, err := svc.listVulnerabilityReportsFresh(context.Background())
	if err != nil {
		t.Fatalf("list previous reports: %v", err)
	}
	svc.beginGlobalScan("scan-team-scope", previousReports)

	var report model.PlatformReport
	for attempt := 0; attempt < trivyReportStableHits; attempt++ {
		report, err = svc.GetPlatformReport(WithReportRefresh(ctx))
		if err != nil {
			t.Fatalf("refresh scoped platform report: %v", err)
		}
	}
	if report.ScanTrust.Status != "已完成" {
		t.Fatalf("expected scoped report stability to complete, got %+v", report.ScanTrust)
	}
	cachedReports, ok, _ := svc.cachedReports()
	if !ok || len(cachedReports) != 2 {
		t.Fatalf("expected the shared report cache to retain all namespaces, got %+v", cachedReports)
	}
}

func TestTrivySecurityServiceStrictEmptyTeamScopeDoesNotResetAllReports(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "CRITICAL"},
		}),
		trivyVulnerabilityReport("kube-system", "kube-proxy-report", "kube-proxy", "registry.k8s.io/kube-proxy", "v1.30.0", "svc-kube-proxy", []map[string]string{
			{"id": "CVE-2026-9999", "pkg": "glibc", "severity": "HIGH"},
		}),
		trivyClusterVulnerabilityReport("cluster-kube-apiserver-report", "registry.k8s.io/kube-apiserver", "v1.30.0", []map[string]string{
			{"id": "CVE-2026-CLUSTER-1", "pkg": "openssl", "severity": "CRITICAL"},
		}),
	)
	ctx := WithTeamScope(context.Background(), model.TeamScope{Strict: true})

	if err := svc.resetTrivyReports(ctx); err != nil {
		t.Fatalf("reset reports with strict empty scope: %v", err)
	}

	assertReportNames(t, svc, vulnerabilityReportGVR, "team-a", []string{"gateway-report"})
	assertReportNames(t, svc, vulnerabilityReportGVR, "kube-system", []string{"kube-proxy-report"})
	assertReportNames(t, svc, clusterVulnerabilityReportGVR, "", []string{"cluster-kube-apiserver-report"})
}

func TestTrivySecurityServiceStartComponentScanDeletesOnlyMatchingReports(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "CRITICAL"},
		}),
		trivyVulnerabilityReport("team-a", "payment-report", "payment-api", "registry.example.com/app/payment-api", "2026.06", "svc-payment", []map[string]string{
			{"id": "CVE-2026-0002", "pkg": "curl", "severity": "HIGH"},
		}),
		trivyConfigAuditReport("team-a", "gateway-config", "gateway", "svc-gateway", []map[string]string{
			{"id": "KSV001", "severity": "HIGH", "title": "未配置只读根文件系统"},
		}),
		trivyConfigAuditReport("team-a", "payment-config", "payment-api", "svc-payment", []map[string]string{
			{"id": "KSV002", "severity": "MEDIUM", "title": "未配置资源限制"},
		}),
		trivyExposedSecretReport("team-a", "gateway-secret", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "private-key", "severity": "HIGH", "title": "发现私钥", "target": "/app/key.pem"},
		}),
		trivyClusterVulnerabilityReport("cluster-kube-apiserver-report", "registry.k8s.io/kube-apiserver", "v1.30.0", []map[string]string{
			{"id": "CVE-2026-CLUSTER-1", "pkg": "openssl", "severity": "CRITICAL"},
		}),
	)

	task, err := svc.StartScan(context.Background(), model.ScanRequest{
		Scope:        "component",
		TeamName:     "team-a",
		ServiceAlias: "gateway",
		ServiceID:    "svc-gateway",
	})
	if err != nil {
		t.Fatalf("start component scan: %v", err)
	}
	if task.Scope != "component" || task.Status != "triggered" {
		t.Fatalf("expected component scan to be triggered, got %+v", task)
	}

	waitForReportNameAbsent(t, svc, vulnerabilityReportGVR, "team-a", "gateway-report")
	waitForReportNameAbsent(t, svc, configAuditReportGVR, "team-a", "gateway-config")
	waitForReportNameAbsent(t, svc, exposedSecretReportGVR, "team-a", "gateway-secret")

	assertReportNames(t, svc, vulnerabilityReportGVR, "team-a", []string{"payment-report"})
	assertReportNames(t, svc, configAuditReportGVR, "team-a", []string{"payment-config"})
	assertReportNames(t, svc, clusterVulnerabilityReportGVR, "", []string{"cluster-kube-apiserver-report"})
}

func TestTrivySecurityServiceStartComponentScanDoesNotCrossNamespace(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/team-a/gateway", "1.0", "", nil),
		trivyVulnerabilityReport("team-b", "gateway-report", "gateway", "registry.example.com/team-b/gateway", "1.0", "", nil),
	)

	_, err := svc.StartScan(context.Background(), model.ScanRequest{
		Scope:        "component",
		TeamName:     "route-team-id",
		Namespace:    "team-a",
		ServiceAlias: "gateway",
	})
	if err != nil {
		t.Fatalf("start namespace-scoped component scan: %v", err)
	}

	waitForReportNameAbsent(t, svc, vulnerabilityReportGVR, "team-a", "gateway-report")
	assertReportNames(t, svc, vulnerabilityReportGVR, "team-b", []string{"gateway-report"})
}

func TestTrivySecurityServiceStartComponentScanFallsBackToAliasWhenServiceIDDoesNotMatch(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("ie0wlhx4", "deployment-gr55fd5f-nginx", "gr55fd5f", "registry.example.com/app/security", "2026.07", "", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "HIGH"},
		}),
		trivyVulnerabilityReport("ie0wlhx4", "deployment-payment-nginx", "payment", "registry.example.com/app/payment", "2026.07", "", []map[string]string{
			{"id": "CVE-2026-0002", "pkg": "curl", "severity": "LOW"},
		}),
	)

	_, err := svc.StartScan(context.Background(), model.ScanRequest{
		Scope:        "component",
		TeamName:     "ie0wlhx4",
		ServiceAlias: "gr55fd5f",
		ServiceID:    "gr55fd5f",
	})
	if err != nil {
		t.Fatalf("start component scan with alias fallback: %v", err)
	}

	waitForReportNameAbsent(t, svc, vulnerabilityReportGVR, "ie0wlhx4", "deployment-gr55fd5f-nginx")
	assertReportNames(t, svc, vulnerabilityReportGVR, "ie0wlhx4", []string{"deployment-payment-nginx"})
}

func TestTrivySecurityServiceStartComponentScanDoesNotAliasMatchWhenServiceIDMatches(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/app/gateway", "2026.07", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "HIGH"},
		}),
		trivyVulnerabilityReport("team-a", "gateway-v2-report", "gateway-v2", "registry.example.com/app/gateway-v2", "2026.07", "svc-gateway-v2", []map[string]string{
			{"id": "CVE-2026-0002", "pkg": "curl", "severity": "LOW"},
		}),
	)

	_, err := svc.StartScan(context.Background(), model.ScanRequest{
		Scope:        "component",
		TeamName:     "team-a",
		ServiceAlias: "gateway",
		ServiceID:    "svc-gateway",
	})
	if err != nil {
		t.Fatalf("start component scan with precise service id: %v", err)
	}

	waitForReportNameAbsent(t, svc, vulnerabilityReportGVR, "team-a", "gateway-report")
	assertReportNames(t, svc, vulnerabilityReportGVR, "team-a", []string{"gateway-v2-report"})
}

func waitForTrivyReportsDeleted(t *testing.T, svc *TrivySecurityService) {
	t.Helper()

	for _, gvr := range []schema.GroupVersionResource{vulnerabilityReportGVR, configAuditReportGVR, exposedSecretReportGVR, rbacAssessmentReportGVR, infraAssessmentReportGVR} {
		waitForResourceDeleted(t, func() (int, error) {
			list, err := svc.client.Resource(gvr).Namespace("team-a").List(context.Background(), metav1.ListOptions{})
			return len(list.Items), err
		}, gvr.Resource)
	}
	for _, gvr := range []schema.GroupVersionResource{clusterVulnerabilityReportGVR, clusterConfigAuditReportGVR, clusterRBACAssessmentReportGVR, clusterInfraAssessmentReportGVR} {
		waitForResourceDeleted(t, func() (int, error) {
			list, err := svc.client.Resource(gvr).List(context.Background(), metav1.ListOptions{})
			return len(list.Items), err
		}, gvr.Resource)
	}
}

func waitForReportNameAbsent(t *testing.T, svc *TrivySecurityService, gvr schema.GroupVersionResource, namespace, name string) {
	t.Helper()

	deadline := time.Now().Add(time.Second)
	for {
		names := resourceNames(t, svc, gvr, namespace)
		if !containsString(names, name) {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("expected %s %s/%s to be deleted for component scan, remaining=%v", gvr.Resource, namespace, name, names)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func assertReportNames(t *testing.T, svc *TrivySecurityService, gvr schema.GroupVersionResource, namespace string, expected []string) {
	t.Helper()

	names := resourceNames(t, svc, gvr, namespace)
	if strings.Join(names, ",") != strings.Join(expected, ",") {
		t.Fatalf("expected %s names %v in namespace %q, got %v", gvr.Resource, expected, namespace, names)
	}
}

func resourceNames(t *testing.T, svc *TrivySecurityService, gvr schema.GroupVersionResource, namespace string) []string {
	t.Helper()

	var list *unstructured.UnstructuredList
	var err error
	if namespace != "" {
		list, err = svc.client.Resource(gvr).Namespace(namespace).List(context.Background(), metav1.ListOptions{})
	} else {
		list, err = svc.client.Resource(gvr).List(context.Background(), metav1.ListOptions{})
	}
	if err != nil {
		t.Fatalf("list %s: %v", gvr.Resource, err)
	}
	names := make([]string, 0, len(list.Items))
	for _, item := range list.Items {
		names = append(names, item.GetName())
	}
	sort.Strings(names)
	return names
}

func containsString(values []string, target string) bool {
	for _, value := range values {
		if value == target {
			return true
		}
	}
	return false
}

func createTrivyObject(t *testing.T, svc *TrivySecurityService, gvr schema.GroupVersionResource, namespace string, object *unstructured.Unstructured) {
	t.Helper()

	var err error
	if namespace != "" {
		_, err = svc.client.Resource(gvr).Namespace(namespace).Create(context.Background(), object, metav1.CreateOptions{})
	} else {
		_, err = svc.client.Resource(gvr).Create(context.Background(), object, metav1.CreateOptions{})
	}
	if err != nil {
		t.Fatalf("create %s %s/%s: %v", gvr.Resource, namespace, object.GetName(), err)
	}
}

func withReportUpdateTimestamp(object *unstructured.Unstructured, value time.Time) *unstructured.Unstructured {
	_ = unstructured.SetNestedField(object.Object, value.Format(time.RFC3339), "report", "updateTimestamp")
	return object
}

func waitForResourceDeleted(t *testing.T, count func() (int, error), resource string) {
	t.Helper()

	deadline := time.Now().Add(time.Second)
	for {
		itemCount, err := count()
		if err != nil {
			t.Fatalf("list %s: %v", resource, err)
		}
		if itemCount == 0 {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("expected %s to be deleted for rescan, got %d", resource, itemCount)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestTrivySecurityServiceStartScanReturnsBeforeReportResetCompletes(t *testing.T) {
	client := newTestTrivyDynamicClient(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "CRITICAL"},
		}),
	)
	resetStarted := make(chan struct{})
	releaseReset := make(chan struct{})
	var once sync.Once
	client.PrependReactor("delete", vulnerabilityReportGVR.Resource, func(action ktesting.Action) (bool, runtime.Object, error) {
		once.Do(func() { close(resetStarted) })
		<-releaseReset
		return true, nil, nil
	})
	defer close(releaseReset)

	svc := NewTrivySecurityService(client, TrivyServiceOptions{})
	result := make(chan error, 1)
	go func() {
		_, err := svc.StartScan(context.Background(), model.ScanRequest{Scope: "global"})
		result <- err
	}()

	select {
	case err := <-result:
		if err != nil {
			t.Fatalf("start scan returned error: %v", err)
		}
	case <-resetStarted:
		select {
		case err := <-result:
			if err != nil {
				t.Fatalf("start scan returned error: %v", err)
			}
		case <-time.After(100 * time.Millisecond):
			t.Fatalf("expected StartScan to return before report reset completes")
		}
	case <-time.After(time.Second):
		t.Fatalf("expected StartScan to return promptly")
	}
}

func TestTrivySecurityServiceCompletesGlobalScanWithoutBrowserRefreshRequests(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "HIGH"},
		}),
	)
	svc.scanMonitorInterval = time.Millisecond
	ctx := WithTeamScope(context.Background(), model.TeamScope{Teams: []model.TeamIdentity{{
		TeamName:  "team-a",
		Namespace: "team-a",
	}}})

	if _, err := svc.StartScan(ctx, model.ScanRequest{Scope: "global"}); err != nil {
		t.Fatalf("start global scan: %v", err)
	}
	deadline := time.Now().Add(time.Second)
	for svc.scanInProgress() && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if svc.scanInProgress() {
		t.Fatal("expected backend monitoring to complete the scan without browser refresh requests")
	}

	report, err := svc.GetPlatformReport(ctx)
	if err != nil {
		t.Fatalf("get completed platform report: %v", err)
	}
	if report.ScanTrust.Status == "扫描中" {
		t.Fatalf("expected completed backend scan state, got %+v", report.ScanTrust)
	}
}

func TestTrivySecurityServiceUsesTenSecondBackgroundScanChecks(t *testing.T) {
	svc := newTestTrivySecurityService()
	if svc.scanMonitorInterval != 10*time.Second {
		t.Fatalf("expected 10-second backend scan checks, got %s", svc.scanMonitorInterval)
	}
}

func TestTrivySecurityServiceListsTeamSummariesSortedByTotal(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-low", "low-report", "console", "registry.example.com/app/console", "latest", "svc-console", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "HIGH"},
		}),
		trivyVulnerabilityReport("team-high", "high-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0002", "pkg": "glibc", "severity": "CRITICAL"},
			{"id": "CVE-2026-0003", "pkg": "curl", "severity": "HIGH"},
			{"id": "CVE-2026-0004", "pkg": "zlib", "severity": "MEDIUM"},
		}),
	)

	summaries, err := svc.ListTeamSummaries(context.Background())
	if err != nil {
		t.Fatalf("list team summaries: %v", err)
	}

	if len(summaries.Items) != 2 {
		t.Fatalf("expected 2 teams, got %+v", summaries.Items)
	}
	if summaries.Items[0].TeamName != "team-high" || summaries.Items[0].Total != 3 || summaries.Items[0].Rank != 1 {
		t.Fatalf("expected team-high first, got %+v", summaries.Items[0])
	}
	if summaries.Items[1].TeamName != "team-low" || summaries.Items[1].Total != 1 || summaries.Items[1].Rank != 2 {
		t.Fatalf("expected team-low second, got %+v", summaries.Items[1])
	}
}

func TestTrivySecurityServiceIncludesScannedTeamsWithoutIssues(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-risk", "risk-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "HIGH"},
		}),
		trivyVulnerabilityReport("team-healthy", "healthy-report", "console", "registry.example.com/app/console", "latest", "svc-console", nil),
	)

	summaries, err := svc.ListTeamSummaries(context.Background())
	if err != nil {
		t.Fatalf("list team summaries: %v", err)
	}

	if len(summaries.Items) != 2 {
		t.Fatalf("expected risk and healthy scanned teams, got %+v", summaries.Items)
	}
	if summaries.Items[0].TeamName != "team-risk" || summaries.Items[0].Total != 1 {
		t.Fatalf("expected risk team first, got %+v", summaries.Items[0])
	}
	if summaries.Items[1].TeamName != "team-healthy" || summaries.Items[1].Total != 0 {
		t.Fatalf("expected healthy team with zero issues after risk teams, got %+v", summaries.Items[1])
	}
	if summaries.Items[1].CoveredImages != 1 || summaries.Items[1].CoveredServices != 1 {
		t.Fatalf("expected healthy team coverage to be preserved, got %+v", summaries.Items[1])
	}
}

func TestTrivySecurityServiceAppliesTeamScopeAndDisplayNames(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "CRITICAL"},
		}),
		trivyVulnerabilityReport("kube-system", "kube-proxy-report", "kube-proxy", "registry.k8s.io/kube-proxy", "v1.30.0", "svc-kube-proxy", []map[string]string{
			{"id": "CVE-2026-9999", "pkg": "glibc", "severity": "HIGH"},
		}),
		trivyClusterVulnerabilityReport("cluster-kube-apiserver-report", "registry.k8s.io/kube-apiserver", "v1.30.0", []map[string]string{
			{"id": "CVE-2026-CLUSTER-1", "pkg": "openssl", "severity": "CRITICAL"},
		}),
	)
	ctx := WithTeamScope(context.Background(), model.TeamScope{Teams: []model.TeamIdentity{{
		TeamName:        "team-a",
		TeamAlias:       "team-a",
		TeamDisplayName: "研发团队",
		Namespace:       "team-a",
	}}})

	report, err := svc.GetPlatformReport(ctx)
	if err != nil {
		t.Fatalf("get scoped platform report: %v", err)
	}
	if report.Summary.Total != 1 || report.AffectedTeams != 1 {
		t.Fatalf("expected scoped report to ignore non-Rainbond namespaces and cluster reports, got %+v", report)
	}

	summaries, err := svc.ListTeamSummaries(ctx)
	if err != nil {
		t.Fatalf("list scoped team summaries: %v", err)
	}
	if len(summaries.Items) != 1 || summaries.Items[0].TeamName != "team-a" || summaries.Items[0].TeamDisplayName != "研发团队" {
		t.Fatalf("expected scoped team summary with Chinese display name, got %+v", summaries.Items)
	}

	issues, err := svc.ListIssues(ctx, model.IssueQuery{Page: 1, PageSize: 20})
	if err != nil {
		t.Fatalf("list scoped issues: %v", err)
	}
	if issues.Total != 1 || len(issues.Items) != 1 {
		t.Fatalf("expected one scoped issue, got %+v", issues)
	}
	issue := issues.Items[0]
	if issue.TeamName != "team-a" || issue.TeamDisplayName != "研发团队" || issue.CVE != "CVE-2026-0001" {
		t.Fatalf("expected issue to preserve internal team and display Chinese alias, got %+v", issue)
	}
	if len(issue.Resources) != 1 || issue.Resources[0].TeamDisplayName != "研发团队" {
		t.Fatalf("expected resource details to carry Chinese team display name, got %+v", issue.Resources)
	}
}

func TestTrivySecurityServiceUsesChineseNamesForBuiltinTeams(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("rbd-system", "system-report", "system-api", "registry.example.com/system/api", "2026.07", "svc-system", []map[string]string{
			{"id": "CVE-2026-1001", "pkg": "openssl", "severity": "CRITICAL"},
		}),
		trivyVulnerabilityReport("rbd-plugins", "plugins-report", "plugin-api", "registry.example.com/plugins/api", "2026.07", "svc-plugin", []map[string]string{
			{"id": "CVE-2026-1002", "pkg": "curl", "severity": "HIGH"},
		}),
		trivyVulnerabilityReport("default", "default-report", "default-api", "registry.example.com/default/api", "2026.07", "svc-default", []map[string]string{
			{"id": "CVE-2026-1003", "pkg": "zlib", "severity": "MEDIUM"},
		}),
	)

	summaries, err := svc.ListTeamSummaries(context.Background())
	if err != nil {
		t.Fatalf("list builtin team summaries: %v", err)
	}
	displayByTeam := map[string]string{}
	for _, item := range summaries.Items {
		displayByTeam[item.TeamName] = item.TeamDisplayName
	}
	expected := map[string]string{
		"rbd-system":  "系统工作空间",
		"rbd-plugins": "平台插件",
		"default":     "默认团队",
	}
	for teamName, displayName := range expected {
		if displayByTeam[teamName] != displayName {
			t.Fatalf("expected %s to display as %s, got summaries=%+v", teamName, displayName, summaries.Items)
		}
	}

	issues, err := svc.ListIssues(context.Background(), model.IssueQuery{Page: 1, PageSize: 20})
	if err != nil {
		t.Fatalf("list builtin team issues: %v", err)
	}
	for _, issue := range issues.Items {
		if expected[issue.TeamName] != "" && issue.TeamDisplayName != expected[issue.TeamName] {
			t.Fatalf("expected issue team %s to display as %s, got %+v", issue.TeamName, expected[issue.TeamName], issue)
		}
	}
}

func TestTrivySecurityServiceStrictEmptyTeamScopeHidesAllTeams(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "CRITICAL"},
		}),
	)
	ctx := WithTeamScope(context.Background(), model.TeamScope{Strict: true})

	report, err := svc.GetPlatformReport(ctx)
	if err != nil {
		t.Fatalf("get strict empty scoped platform report: %v", err)
	}
	if report.Summary.Total != 0 || report.CoveredImages != 0 || report.CoveredServices != 0 {
		t.Fatalf("expected strict empty team scope to hide all reports, got %+v", report)
	}

	summaries, err := svc.ListTeamSummaries(ctx)
	if err != nil {
		t.Fatalf("list strict empty scoped team summaries: %v", err)
	}
	if len(summaries.Items) != 0 {
		t.Fatalf("expected strict empty team scope to hide team summaries, got %+v", summaries.Items)
	}

	issues, err := svc.ListIssues(ctx, model.IssueQuery{Page: 1, PageSize: 20})
	if err != nil {
		t.Fatalf("list strict empty scoped issues: %v", err)
	}
	if issues.Total != 0 || len(issues.Items) != 0 {
		t.Fatalf("expected strict empty team scope to hide issues, got %+v", issues)
	}
}

func TestTrivySecurityServiceListsIssuesWithFilters(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "CRITICAL", "fixed": "1.1.1w"},
			{"id": "CVE-2026-0002", "pkg": "glibc", "severity": "HIGH"},
		}),
		trivyVulnerabilityReport("team-b", "payment-report", "payment-api", "registry.example.com/app/payment-api", "2026.06", "svc-payment", []map[string]string{
			{"id": "CVE-2026-0003", "pkg": "curl", "severity": "MEDIUM"},
		}),
	)

	issues, err := svc.ListIssues(context.Background(), model.IssueQuery{TeamName: "team-a", Component: "gate", Severity: "high", Page: 1, PageSize: 20})
	if err != nil {
		t.Fatalf("list issues: %v", err)
	}

	if issues.Total != 1 || len(issues.Items) != 1 {
		t.Fatalf("expected 1 high severity filtered issue, got %+v", issues)
	}
	for _, issue := range issues.Items {
		if issue.TeamName != "team-a" {
			t.Fatalf("expected team-a issue, got %+v", issue)
		}
		if issue.Component != "gateway" {
			t.Fatalf("expected gateway component, got %+v", issue)
		}
		if issue.Severity != "high" {
			t.Fatalf("expected high severity issue, got %+v", issue)
		}
		if issue.CVE == "" || issue.PackageName == "" || issue.Image == "" || issue.Suggestion == "" {
			t.Fatalf("expected issue fields to be populated, got %+v", issue)
		}
	}

	keywordIssues, err := svc.ListIssues(context.Background(), model.IssueQuery{TeamName: "team-a", Keyword: "glib", Severity: "high", Page: 1, PageSize: 20})
	if err != nil {
		t.Fatalf("list keyword issues: %v", err)
	}
	if keywordIssues.Total != 1 || len(keywordIssues.Items) != 1 {
		t.Fatalf("expected 1 fuzzy keyword issue, got %+v", keywordIssues)
	}
	if keywordIssues.Items[0].PackageName != "glibc" || keywordIssues.Items[0].CVE != "CVE-2026-0002" {
		t.Fatalf("expected keyword to match package/CVE fields, got %+v", keywordIssues.Items[0])
	}

	resourceNameIssues, err := svc.ListIssues(context.Background(), model.IssueQuery{TeamName: "team-a", Keyword: "gateway", Page: 1, PageSize: 20})
	if err != nil {
		t.Fatalf("list resource-name keyword issues: %v", err)
	}
	if resourceNameIssues.Total != 0 {
		t.Fatalf("expected keyword search not to match resource/component names, got %+v", resourceNameIssues)
	}
}

func TestTrivySecurityServiceGroupsIssuesByProblemType(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "HIGH", "fixed": "1.1.1w"},
		}),
		trivyVulnerabilityReport("team-b", "payment-report", "payment-api", "registry.example.com/app/payment-api", "2026.06", "svc-payment", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "HIGH", "fixed": "1.1.1w"},
		}),
		trivyVulnerabilityReport("team-a", "worker-report", "worker", "registry.example.com/app/worker", "2026.06", "svc-worker", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "HIGH", "fixed": "1.1.1w"},
		}),
	)

	issues, err := svc.ListIssues(context.Background(), model.IssueQuery{Page: 1, PageSize: 20})
	if err != nil {
		t.Fatalf("list grouped issues: %v", err)
	}
	if issues.Total != 1 || len(issues.Items) != 1 {
		t.Fatalf("expected one grouped issue row, got %+v", issues)
	}

	issue := issues.Items[0]
	if issue.Count != 3 || issue.TeamCount != 2 || issue.ResourceCount != 3 || len(issue.Resources) != 3 {
		t.Fatalf("expected grouped counts and resource details, got %+v", issue)
	}
	if issue.TeamName != "多团队（2）" {
		t.Fatalf("expected multi-team display name, got %q", issue.TeamName)
	}

	teamAIssues, err := svc.ListIssues(context.Background(), model.IssueQuery{TeamName: "team-a", Page: 1, PageSize: 20})
	if err != nil {
		t.Fatalf("list team-a grouped issues: %v", err)
	}
	if teamAIssues.Total != 1 || teamAIssues.Items[0].Count != 2 || teamAIssues.Items[0].TeamName != "team-a" || teamAIssues.Items[0].ResourceCount != 2 {
		t.Fatalf("expected team filter to group only team-a resources, got %+v", teamAIssues)
	}

	resourceIssues, err := svc.ListIssues(context.Background(), model.IssueQuery{Component: "gate", Page: 1, PageSize: 20})
	if err != nil {
		t.Fatalf("list resource filtered issues: %v", err)
	}
	if resourceIssues.Total != 1 || resourceIssues.Items[0].Count != 1 || resourceIssues.Items[0].Resources[0].ResourceName != "gateway" {
		t.Fatalf("expected resource search to apply before grouping, got %+v", resourceIssues)
	}
}

func TestTrivySecurityServiceGroupsCheckIssuesDespiteRemediationDrift(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyClusterRBACAssessmentReport("clusterrole-report", []map[string]string{
			{
				"id":          "AVD-KSV-0041",
				"title":       "Manage secrets are not allowed",
				"severity":    "CRITICAL",
				"remediation": "Manage secrets are not allowed. Remove resource 'secrets' from cluster role",
			},
		}),
		trivyClusterRBACAssessmentReport("clusterrole-kubevirt-report", []map[string]string{
			{
				"id":          "AVD-KSV-0041",
				"title":       "Manage secrets are not allowed",
				"severity":    "CRITICAL",
				"remediation": "Remove resource 'secrets' from the kubevirt cluster role",
			},
		}),
	)

	issues, err := svc.ListIssues(context.Background(), model.IssueQuery{Page: 1, PageSize: 20})
	if err != nil {
		t.Fatalf("list grouped check issues: %v", err)
	}

	if issues.Total != 1 || len(issues.Items) != 1 {
		t.Fatalf("expected one grouped check issue row, got %+v", issues)
	}
	issue := issues.Items[0]
	if issue.Count != 2 || issue.ResourceCount != 2 || len(issue.Resources) != 2 {
		t.Fatalf("expected grouped check counts and resource details, got %+v", issue)
	}
	if issue.CVE != "AVD-KSV-0041" || issue.PackageName != "权限评估" {
		t.Fatalf("expected rbac check identity to be preserved, got %+v", issue)
	}
}

func TestTrivySecurityServiceKeepsRuntimeResourceKind(t *testing.T) {
	report := trivyRBACAssessmentReport("team-a", "rolebinding-read-secrets", "", "", []map[string]string{
		{"id": "AVD-KSV-0041", "title": "Manage secrets are not allowed", "severity": "HIGH"},
	})
	labels := report.GetLabels()
	labels["trivy-operator.resource.kind"] = "RoleBinding"
	labels["trivy-operator.resource.name"] = "read-secrets"
	report.SetLabels(labels)

	svc := newTestTrivySecurityService(report)
	issues, err := svc.ListIssues(context.Background(), model.IssueQuery{IssueType: "runtime", Page: 1, PageSize: 20})
	if err != nil {
		t.Fatalf("list runtime issues: %v", err)
	}
	if issues.Total != 1 || len(issues.Items[0].Resources) != 1 {
		t.Fatalf("expected one runtime resource, got %+v", issues)
	}

	issue := issues.Items[0]
	resource := issue.Resources[0]
	if issue.ResourceKind != "RoleBinding" || resource.ResourceKind != "RoleBinding" {
		t.Fatalf("expected RoleBinding resource kind on issue and resource, got issue=%+v resource=%+v", issue, resource)
	}
	if resource.ResourceName != "read-secrets" {
		t.Fatalf("expected concrete RBAC resource name to be kept, got %+v", resource)
	}
}

func TestTrivySecurityServiceInfersMissingRuntimeResourceKind(t *testing.T) {
	jobReport := trivyConfigAuditReport("admin", "job-mysql-backup", "", "", []map[string]string{
		{"id": "AVD-KSV-JOB", "title": "Job runs as root", "severity": "HIGH"},
	})
	jobLabels := jobReport.GetLabels()
	jobLabels["trivy-operator.resource.name"] = "247ca484-aaa-9a33-mysql-backup-xtrabackup"
	jobReport.SetLabels(jobLabels)

	serviceReport := trivyConfigAuditReport("rbd-plugins", "service-curl-collector", "", "", []map[string]string{
		{"id": "AVD-KSV-SVC", "title": "Service exposes plain port", "severity": "MEDIUM"},
	})
	serviceLabels := serviceReport.GetLabels()
	serviceLabels["trivy-operator.resource.name"] = "curl-collector-clusterip"
	serviceReport.SetLabels(serviceLabels)

	clusterRoleReport := trivyClusterRBACAssessmentReport("clusterrole-admin", []map[string]string{
		{"id": "AVD-KSV-ROLE", "title": "ClusterRole wildcard permissions", "severity": "HIGH"},
	})
	clusterRoleLabels := clusterRoleReport.GetLabels()
	clusterRoleLabels["trivy-operator.resource.name"] = "admin-wildcard"
	clusterRoleReport.SetLabels(clusterRoleLabels)

	svc := newTestTrivySecurityService(
		jobReport,
		serviceReport,
		clusterRoleReport,
		kubernetesResource("batch/v1", "Job", "admin", "247ca484-aaa-9a33-mysql-backup-xtrabackup", nil),
		kubernetesResource("v1", "Service", "rbd-plugins", "curl-collector-clusterip", nil),
		kubernetesResource("rbac.authorization.k8s.io/v1", "ClusterRole", "", "admin-wildcard", nil),
	)

	issues, err := svc.ListIssues(context.Background(), model.IssueQuery{IssueType: "runtime", Page: 1, PageSize: 20})
	if err != nil {
		t.Fatalf("list runtime issues: %v", err)
	}
	kindsByName := map[string]string{}
	for _, issue := range issues.Items {
		for _, resource := range issue.Resources {
			kindsByName[resource.ResourceName] = resource.ResourceKind
		}
	}
	expected := map[string]string{
		"247ca484-aaa-9a33-mysql-backup-xtrabackup": "Job",
		"curl-collector-clusterip":                  "Service",
		"admin-wildcard":                            "ClusterRole",
	}
	for name, kind := range expected {
		if kindsByName[name] != kind {
			t.Fatalf("expected %s to be inferred as %s, got %q from %+v", name, kind, kindsByName[name], issues.Items)
		}
	}
}

func TestTrivySecurityServiceFiltersIssuesByRemediationType(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "HIGH", "fixed": "1.1.1w"},
		}),
		trivyRBACAssessmentReport("team-a", "gateway-rbac", "gateway", "svc-gateway", []map[string]string{
			{"id": "AVD-KSV-0041", "title": "Manage secrets are not allowed", "severity": "CRITICAL"},
		}),
	)

	imageIssues, err := svc.ListIssues(context.Background(), model.IssueQuery{IssueType: "image", Page: 1, PageSize: 20})
	if err != nil {
		t.Fatalf("list image issues: %v", err)
	}
	if imageIssues.Total != 1 || imageIssues.Items[0].IssueType != "image" || imageIssues.Items[0].CVE != "CVE-2026-0001" {
		t.Fatalf("expected only image remediation issues, got %+v", imageIssues)
	}

	runtimeIssues, err := svc.ListIssues(context.Background(), model.IssueQuery{IssueType: "runtime", Page: 1, PageSize: 20})
	if err != nil {
		t.Fatalf("list runtime issues: %v", err)
	}
	if runtimeIssues.Total != 1 || runtimeIssues.Items[0].IssueType != "runtime" || runtimeIssues.Items[0].CVE != "AVD-KSV-0041" {
		t.Fatalf("expected only runtime remediation issues, got %+v", runtimeIssues)
	}
}

func TestTrivySecurityServiceAggregatesRepeatedIssues(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "gateway-report-a", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "CRITICAL", "fixed": "1.1.1w"},
		}),
		trivyVulnerabilityReport("team-a", "gateway-report-b", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "CRITICAL", "fixed": "1.1.1w"},
		}),
	)

	issues, err := svc.ListIssues(context.Background(), model.IssueQuery{TeamName: "team-a", Component: "gateway", Page: 1, PageSize: 20})
	if err != nil {
		t.Fatalf("list issues: %v", err)
	}

	if issues.Total != 1 || len(issues.Items) != 1 {
		t.Fatalf("expected repeated issues to be merged into one row, got %+v", issues)
	}
	if issues.Items[0].Count != 2 {
		t.Fatalf("expected merged issue count to be 2, got %+v", issues.Items[0])
	}
}

func TestPaginateIssuesAllowsLargeExportPage(t *testing.T) {
	issues := make([]model.SecurityIssue, 0, 126)
	for index := 0; index < 126; index++ {
		issues = append(issues, model.SecurityIssue{ID: "issue"})
	}

	page := paginateIssues(issues, 1, 5000)

	if page.Total != 126 || len(page.Items) != 126 {
		t.Fatalf("expected large page to include all issues, got total=%d items=%d", page.Total, len(page.Items))
	}
}

func TestTrivySecurityServiceBuildsComponentReport(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "CRITICAL"},
			{"id": "CVE-2026-0002", "pkg": "glibc", "severity": "HIGH"},
		}),
		trivyVulnerabilityReport("team-a", "payment-report", "payment-api", "registry.example.com/app/payment-api", "2026.06", "svc-payment", []map[string]string{
			{"id": "CVE-2026-0003", "pkg": "curl", "severity": "LOW"},
		}),
	)

	report, err := svc.GetComponentReport(context.Background(), model.ComponentReportQuery{
		TeamName:     "team-a",
		ServiceAlias: "gateway",
	})
	if err != nil {
		t.Fatalf("get component report: %v", err)
	}

	if report.TeamName != "team-a" || report.Component != "gateway" {
		t.Fatalf("unexpected component report identity: %+v", report)
	}
	if report.Summary.Total != 2 || len(report.Issues) != 2 {
		t.Fatalf("expected 2 gateway issues, got %+v", report)
	}
}

func TestTrivySecurityServiceBuildsComponentReportByNamespaceWhenRouteTeamDiffers(t *testing.T) {
	const actualServiceID = "bcdcbd64a80243bf9be22edc769d7eef"
	reportObject := trivyVulnerabilityReport(
		"zqh",
		"replicaset-demo-2048-grd82167",
		"demo-2048",
		"goodrain.me/zqh-demo-2048-demo-2048",
		"20260831184214",
		actualServiceID,
		[]map[string]string{{"id": "CVE-2025-68121", "pkg": "stdlib", "severity": "CRITICAL"}},
	)
	labels := reportObject.GetLabels()
	labels["trivy-operator.resource.kind"] = "ReplicaSet"
	labels["trivy-operator.resource.name"] = "demo-2048-grd82167"
	reportObject.SetLabels(labels)

	svc := newTestTrivySecurityService(reportObject)
	report, err := svc.GetComponentReport(context.Background(), model.ComponentReportQuery{
		TeamName:     "oyql35ju",
		Namespace:    "zqh",
		ServiceAlias: "grd82167",
		ServiceID:    actualServiceID,
	})
	if err != nil {
		t.Fatalf("get component report across route team and namespace: %v", err)
	}
	if !report.ImageScanned || report.Summary.Total != 1 || len(report.Issues) != 1 {
		t.Fatalf("expected demo-2048 image report to match through namespace and service id, got %+v", report)
	}
	if report.Issues[0].Image != "goodrain.me/zqh-demo-2048-demo-2048:20260831184214" {
		t.Fatalf("expected the running demo-2048 image vulnerability, got %+v", report.Issues[0])
	}
}

func TestTrivySecurityServiceBuildsIssuesFromAliasMatchedReports(t *testing.T) {
	reportObject := trivyVulnerabilityReport(
		"zqh",
		"replicaset-demo-2048-grd82167",
		"demo-2048",
		"goodrain.me/zqh-demo-2048-demo-2048",
		"20260831184214",
		"",
		[]map[string]string{{"id": "CVE-2025-68121", "pkg": "stdlib", "severity": "CRITICAL"}},
	)
	labels := reportObject.GetLabels()
	labels["trivy-operator.resource.kind"] = "ReplicaSet"
	labels["trivy-operator.resource.name"] = "demo-2048-grd82167"
	reportObject.SetLabels(labels)

	svc := newTestTrivySecurityService(reportObject)
	report, err := svc.GetComponentReport(context.Background(), model.ComponentReportQuery{
		TeamName:     "zqh",
		ServiceAlias: "grd82167",
	})
	if err != nil {
		t.Fatalf("get component report through resource alias: %v", err)
	}
	if !report.ImageScanned || report.Summary.Total != 1 || len(report.Issues) != 1 {
		t.Fatalf("expected alias-matched scan reports and findings to stay consistent, got %+v", report)
	}
}

func TestTrivySecurityServiceDoesNotCrossNamespaceWhenNamespaceIsProvided(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport(
			"zqh",
			"replicaset-demo-2048-grd82167",
			"grd82167",
			"goodrain.me/zqh-demo-2048-demo-2048",
			"20260831184214",
			"svc-demo-2048",
			[]map[string]string{{"id": "CVE-2025-68121", "pkg": "stdlib", "severity": "CRITICAL"}},
		),
	)

	report, err := svc.GetComponentReport(context.Background(), model.ComponentReportQuery{
		TeamName:     "zqh",
		Namespace:    "another-team",
		ServiceAlias: "grd82167",
		ServiceID:    "svc-demo-2048",
	})
	if err != nil {
		t.Fatalf("get component report with mismatched namespace: %v", err)
	}
	if report.ImageScanned || report.Summary.Total != 0 || len(report.Issues) != 0 {
		t.Fatalf("expected namespace to remain an exact isolation boundary, got %+v", report)
	}
}

func TestTrivySecurityServiceDistinguishesMissingAndCompletedRuntimeScans(t *testing.T) {
	imageOnly := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "HIGH"},
		}),
	)
	report, err := imageOnly.GetComponentReport(context.Background(), model.ComponentReportQuery{
		TeamName:  "team-a",
		ServiceID: "svc-gateway",
	})
	if err != nil {
		t.Fatalf("get image-only component report: %v", err)
	}
	if !report.ImageScanned || report.RuntimeScanned {
		t.Fatalf("expected image scan without a runtime scan, got %+v", report)
	}

	fullyScanned := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", nil),
		trivyConfigAuditReport("team-a", "gateway-config", "gateway", "svc-gateway", nil),
	)
	report, err = fullyScanned.GetComponentReport(context.Background(), model.ComponentReportQuery{
		TeamName:  "team-a",
		ServiceID: "svc-gateway",
	})
	if err != nil {
		t.Fatalf("get fully scanned component report: %v", err)
	}
	if !report.ImageScanned || !report.RuntimeScanned || report.Summary.Total != 0 {
		t.Fatalf("expected completed zero-finding scans, got %+v", report)
	}
}

func TestTrivySecurityServiceDoesNotSubstringMatchAnotherComponent(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "gateway-report", "grd82167", "registry.example.com/app/gateway", "2026.09", "", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "HIGH"},
		}),
		trivyVulnerabilityReport("team-a", "other-report", "grd821670", "registry.example.com/app/other", "2026.09", "", []map[string]string{
			{"id": "CVE-2026-0002", "pkg": "curl", "severity": "HIGH"},
		}),
	)

	report, err := svc.GetComponentReport(context.Background(), model.ComponentReportQuery{
		TeamName:     "team-a",
		ServiceAlias: "grd82167",
	})
	if err != nil {
		t.Fatalf("get component report: %v", err)
	}
	if len(report.Issues) != 1 || report.Issues[0].Component != "grd82167" {
		t.Fatalf("expected exact component boundary match, got %+v", report.Issues)
	}
}

func TestTrivySecurityServicePrefersPodMatchingReportImageOverAmbiguousResourceName(t *testing.T) {
	reportObject := trivyVulnerabilityReport("team-a", "replicaset-demo-2048", "", "goodrain.me/zqh-demo-2048-gr8a8482", "20260818155942", "", []map[string]string{
		{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "HIGH"},
	})
	labels := reportObject.GetLabels()
	labels["trivy-operator.resource.name"] = "demo-2048"
	reportObject.SetLabels(labels)

	svc := newTestTrivySecurityService(
		reportObject,
		rainbondPod("team-a", "demo-2048-grd82167-7d9c4", "goodrain.me/zqh-demo-2048-demo-2048:20260831184214", map[string]string{
			"service_id":    "svc-app",
			"service_alias": "grd82167",
			"tenant_name":   "team-a",
		}),
		rainbondPod("team-a", "demo-2048-gr8a8482-0", "goodrain.me/zqh-demo-2048-gr8a8482:20260818155942", map[string]string{
			"service_id":    "svc-db",
			"service_alias": "gr8a8482",
			"tenant_name":   "team-a",
		}),
	)

	issues, err := svc.ListIssues(context.Background(), model.IssueQuery{TeamName: "team-a", Page: 1, PageSize: 20})
	if err != nil {
		t.Fatalf("list issues: %v", err)
	}
	if issues.Total != 1 || len(issues.Items) != 1 || len(issues.Items[0].Resources) != 1 {
		t.Fatalf("expected one enriched issue resource, got %+v", issues)
	}
	resource := issues.Items[0].Resources[0]
	if resource.Component != "gr8a8482" || resource.ServiceID != "svc-db" {
		t.Fatalf("expected report to bind to the pod containing the scanned image, got %+v", resource)
	}
}

func TestTrivySecurityServiceMarksRuntimeImageMismatch(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "database-report", "gr8a8482", "goodrain.me/zqh-demo-2048-gr8a8482", "20260818155942", "svc-db", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "HIGH"},
		}),
		rainbondPodWithRuntimeImage(
			"team-a",
			"demo-2048-gr8a8482-0",
			"goodrain.me/zqh-demo-2048-gr8a8482:20260818155942",
			"goodrain.me/zqh-codex-app-gre249d5:20260827152223",
			"goodrain.me/zqh-codex-app-gre249d5@sha256:119ecffb345e201c406e12e203b550aece0dc34671fe19069f00f1825f8d6b98",
			map[string]string{
				"service_id":    "svc-db",
				"service_alias": "gr8a8482",
				"tenant_name":   "team-a",
			},
		),
	)

	report, err := svc.GetComponentReport(context.Background(), model.ComponentReportQuery{
		TeamName:  "team-a",
		ServiceID: "svc-db",
	})
	if err != nil {
		t.Fatalf("get component report: %v", err)
	}
	if len(report.Issues) != 1 || report.Issues[0].ImageVerification == nil {
		t.Fatalf("expected image verification metadata, got %+v", report.Issues)
	}
	verification := report.Issues[0].ImageVerification
	if verification.Status != "mismatch" || verification.RuntimeImage != "goodrain.me/zqh-codex-app-gre249d5:20260827152223" {
		t.Fatalf("expected runtime image mismatch, got %+v", verification)
	}
}

func TestTrivySecurityServiceVerifiesRuntimeImageWhenWorkloadWinsIdentityMatch(t *testing.T) {
	reportObject := trivyVulnerabilityReport("team-a", "database-report", "gr8a8482", "goodrain.me/zqh-demo-2048-gr8a8482", "20260818155942", "svc-db", []map[string]string{
		{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "HIGH"},
	})
	labels := reportObject.GetLabels()
	labels["trivy-operator.resource.kind"] = "Job"
	labels["trivy-operator.resource.name"] = "database-job"
	reportObject.SetLabels(labels)
	identityLabels := map[string]string{
		"service_id":    "svc-db",
		"service_alias": "gr8a8482",
		"tenant_name":   "team-a",
	}

	svc := newTestTrivySecurityService(
		reportObject,
		rainbondJob("team-a", "database-job", "goodrain.me/zqh-demo-2048-gr8a8482:20260818155942", identityLabels),
		rainbondPodWithRuntimeImage(
			"team-a",
			"database-job-x6j9p",
			"goodrain.me/zqh-demo-2048-gr8a8482:20260818155942",
			"goodrain.me/zqh-runtime-image:20260901",
			"goodrain.me/zqh-runtime-image@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
			identityLabels,
		),
	)

	report, err := svc.GetComponentReport(context.Background(), model.ComponentReportQuery{TeamName: "team-a", ServiceID: "svc-db"})
	if err != nil {
		t.Fatalf("get component report: %v", err)
	}
	if len(report.Issues) != 1 || report.Issues[0].ImageVerification == nil || report.Issues[0].ImageVerification.Status != "mismatch" {
		t.Fatalf("expected pod runtime image verification even when workload supplies report identity, got %+v", report.Issues)
	}
}

func TestVerifyReportImageUsesDigestBeforeImageName(t *testing.T) {
	report := trivyReport{
		image:       "registry.example.com/team/scanned:1",
		imageDigest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
	}
	pod := podIdentity{containerImages: []podContainerImage{{
		name:           "main",
		specImage:      "registry.example.com/team/scanned:1",
		runtimeImage:   "registry.example.com/team/runtime-alias:2",
		runtimeImageID: "registry.example.com/team/runtime-alias@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
	}}}

	verification := verifyReportImage(report, pod)
	if verification == nil || verification.Status != "verified" {
		t.Fatalf("expected matching digest to verify aliased runtime image, got %+v", verification)
	}

	report.imageDigest = ""
	pod.containerImages[0].runtimeImage = "registry.example.com/team/scanned:1"
	pod.containerImages[0].runtimeImageID = ""
	verification = verifyReportImage(report, pod)
	if verification == nil || verification.Status != "reference_match" {
		t.Fatalf("expected same reference without digests to remain a reference match, got %+v", verification)
	}
}

func TestTrivySecurityServiceBuildsComponentReportByServiceID(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "gateway-report", "网关服务", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "CRITICAL"},
			{"id": "CVE-2026-0002", "pkg": "glibc", "severity": "HIGH"},
		}),
		trivyVulnerabilityReport("team-a", "payment-report", "支付服务", "registry.example.com/app/payment-api", "2026.06", "svc-payment", []map[string]string{
			{"id": "CVE-2026-0003", "pkg": "curl", "severity": "LOW"},
		}),
	)

	report, err := svc.GetComponentReport(context.Background(), model.ComponentReportQuery{
		TeamName:  "team-a",
		ServiceID: "svc-gateway",
	})
	if err != nil {
		t.Fatalf("get component report by service id: %v", err)
	}

	if report.TeamName != "team-a" || report.ServiceID != "svc-gateway" || report.Component != "网关服务" {
		t.Fatalf("unexpected component report identity: %+v", report)
	}
	if report.Summary.Total != 2 || len(report.Issues) != 2 {
		t.Fatalf("expected 2 gateway issues by service id, got %+v", report)
	}
	for _, issue := range report.Issues {
		if issue.ServiceID != "svc-gateway" || issue.Component != "网关服务" {
			t.Fatalf("expected issue to preserve service id and component alias, got %+v", issue)
		}
	}
}

func TestTrivySecurityServiceFallsBackToComponentAliasWhenServiceIDIsRouteAlias(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("ie0wlhx4", "deployment-gr55fd5f-nginx", "gr55fd5f", "registry.example.com/app/security", "2026.07", "", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "HIGH"},
		}),
	)

	report, err := svc.GetComponentReport(context.Background(), model.ComponentReportQuery{
		TeamName:     "ie0wlhx4",
		ServiceAlias: "gr55fd5f",
		ServiceID:    "gr55fd5f",
	})
	if err != nil {
		t.Fatalf("get component report with route alias as service id: %v", err)
	}

	if report.Summary.Total != 1 || len(report.Issues) != 1 {
		t.Fatalf("expected alias fallback to include report issues, got %+v", report)
	}
	if report.Component != "gr55fd5f" || report.ScanTrust.Status != "已完成" {
		t.Fatalf("expected component identity and scan trust from alias-matched report, got %+v", report)
	}
}

func TestTrivySecurityServiceComponentReportFallsBackImageReportWhenRuntimeMatchesServiceID(t *testing.T) {
	const actualServiceID = "d3906d4b96dbc71cf18e5461e955fd5f"
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("ie0wlhx4", "replicaset-gr55fd5f-security", "gr55fd5f", "registry.example.com/app/security", "2026.07", "", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "HIGH"},
		}),
		trivyConfigAuditReport("ie0wlhx4", "replicaset-gr55fd5f-security-config", "gr55fd5f", actualServiceID, []map[string]string{
			{"id": "AVD-KSV-0014", "severity": "MEDIUM", "title": "Root file system is not read-only"},
		}),
	)

	report, err := svc.GetComponentReport(context.Background(), model.ComponentReportQuery{
		TeamName:     "ie0wlhx4",
		ServiceAlias: "gr55fd5f",
		ServiceID:    actualServiceID,
	})
	if err != nil {
		t.Fatalf("get closed component report: %v", err)
	}

	var imageIssues, runtimeIssues int
	for _, issue := range report.Issues {
		switch issue.IssueType {
		case "image":
			imageIssues++
		case "runtime":
			runtimeIssues++
		}
	}
	if imageIssues != 1 || runtimeIssues != 1 || report.Summary.Total != 2 {
		t.Fatalf("expected image report to be kept alongside runtime report, got image=%d runtime=%d report=%+v", imageIssues, runtimeIssues, report)
	}
}

func TestTrivySecurityServiceIncludesVulnerabilityDetailFields(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "backend-report", "backend", "registry.example.com/app/backend", "2026.07", "svc-backend", []map[string]string{
			{"id": "CVE-2026-50219", "pkg": "libexpat", "severity": "MEDIUM", "fixed": "2.7.1"},
		}),
	)

	report, err := svc.GetComponentReport(context.Background(), model.ComponentReportQuery{
		TeamName:  "team-a",
		ServiceID: "svc-backend",
	})
	if err != nil {
		t.Fatalf("get component report: %v", err)
	}
	if len(report.Issues) != 1 {
		t.Fatalf("expected one issue, got %+v", report.Issues)
	}
	issue := report.Issues[0]
	if issue.Title == "" || issue.InstalledVersion != "1.0.0" || issue.FixedVersion != "2.7.1" {
		t.Fatalf("expected vulnerability detail fields for issue modal, got %+v", issue)
	}
	if issue.Suggestion == "" {
		t.Fatalf("expected remediation suggestion for issue modal, got %+v", issue)
	}
}

func TestTrivySecurityServiceEnrichesCheckReportFromTrivyTargetPod(t *testing.T) {
	configReport := trivyConfigAuditReport("rbd-plugins", "replicaset-aqzx-security-684bb788d9", "", "", []map[string]string{
		{"id": "AVD-KSV-0014", "severity": "HIGH", "title": "Root file system is not read-only"},
	})
	labels := configReport.GetLabels()
	labels["trivy-operator.resource.kind"] = "ReplicaSet"
	labels["trivy-operator.resource.name"] = "aqzx-security-684bb788d9"
	labels["trivy-operator.resource.namespace"] = "rbd-plugins"
	configReport.SetLabels(labels)

	const actualServiceID = "d3906d4b96dbc71cf18e5461e955fd5f"
	svc := newTestTrivySecurityService(
		configReport,
		rainbondPod("rbd-plugins", "aqzx-security-684bb788d9-drgvc", "goodrain.me/rbd-plugins-aqzx-security:20260703172402", map[string]string{
			"service_id":    actualServiceID,
			"service_alias": "gr55fd5f",
			"tenant_name":   "ie0wlhx4",
		}),
	)

	report, err := svc.GetComponentReport(context.Background(), model.ComponentReportQuery{
		TeamName:     "ie0wlhx4",
		ServiceAlias: "gr55fd5f",
		ServiceID:    "gr55fd5f",
	})
	if err != nil {
		t.Fatalf("get component report from trivy target pod: %v", err)
	}

	if report.Summary.Total != 1 || len(report.Issues) != 1 {
		t.Fatalf("expected component report to include enriched config audit issue, got %+v", report)
	}
	if report.Component != "gr55fd5f" || report.ServiceID != actualServiceID || report.ScanTrust.Status != "已完成" {
		t.Fatalf("expected Rainbond identity and scan trust from matching pod, got %+v", report)
	}
	issue := report.Issues[0]
	if issue.TeamName != "ie0wlhx4" || issue.Component != "gr55fd5f" || issue.ServiceID != actualServiceID || issue.PackageName != "配置审计" {
		t.Fatalf("expected enriched config audit issue identity, got %+v", issue)
	}
}

func TestTrivySecurityServiceBuildsHealthyComponentReportFromScannedReport(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "healthy-report", "健康服务", "registry.example.com/app/healthy", "2026.07", "svc-healthy", nil),
		trivyVulnerabilityReport("team-a", "gateway-report", "网关服务", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "CRITICAL"},
		}),
	)

	report, err := svc.GetComponentReport(context.Background(), model.ComponentReportQuery{
		TeamName:  "team-a",
		ServiceID: "svc-healthy",
	})
	if err != nil {
		t.Fatalf("get healthy component report: %v", err)
	}

	if report.TeamName != "team-a" || report.ServiceID != "svc-healthy" || report.Component != "健康服务" {
		t.Fatalf("expected healthy scanned component identity, got %+v", report)
	}
	if report.Summary.Total != 0 || len(report.Issues) != 0 {
		t.Fatalf("expected healthy component without issues, got %+v", report)
	}
	if report.ScanTrust.Status != "已完成" || report.ScanTrust.LastFinishedAt == "" || report.ScanTrust.Source != "全局扫描" {
		t.Fatalf("expected scan trust from scanned report, got %+v", report.ScanTrust)
	}
}

func TestTrivySecurityServiceEnrichesRainbondIdentityFromMatchingPod(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-runtime", "replicaset-nginx", "", "registry.example.com/base/nginx", "1.21", "", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "CRITICAL"},
		}),
		rainbondPod("team-runtime", "gateway-7d9c4", "registry.example.com/base/nginx:1.21", map[string]string{
			"service_id":    "svc-gateway",
			"service_alias": "网关服务",
			"tenant_name":   "zq",
		}),
	)

	issues, err := svc.ListIssues(context.Background(), model.IssueQuery{TeamName: "zq", Component: "网关", Page: 1, PageSize: 20})
	if err != nil {
		t.Fatalf("list issues: %v", err)
	}
	if issues.Total != 1 || len(issues.Items) != 1 {
		t.Fatalf("expected one issue enriched from pod labels, got %+v", issues)
	}
	if issues.Items[0].TeamName != "zq" || issues.Items[0].Component != "网关服务" {
		t.Fatalf("expected Rainbond team/component labels, got %+v", issues.Items[0])
	}

	summaries, err := svc.ListTeamSummaries(context.Background())
	if err != nil {
		t.Fatalf("list team summaries: %v", err)
	}
	if len(summaries.Items) != 1 {
		t.Fatalf("expected one team summary, got %+v", summaries.Items)
	}
	if summaries.Items[0].TeamName != "zq" || summaries.Items[0].CoveredServices != 1 || summaries.Items[0].CoveredImages != 1 {
		t.Fatalf("expected enriched summary for zq, got %+v", summaries.Items[0])
	}
}

func TestTrivySecurityServiceUsesPodComponentDisplayNameAndAppID(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "replicaset-nginx-jar-security", "gr171dbc", "registry.example.com/base/nginx", "1.21", "", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "CRITICAL"},
		}),
		rainbondPod("team-a", "nginx-jar-75b674678d", "registry.example.com/base/nginx:1.21", map[string]string{
			"service_id":    "db9ef504d80b60fde97002f719171dbc",
			"service_alias": "gr171dbc",
			"service_cname": "网关服务",
			"group_id":      "app-171",
			"tenant_name":   "zq",
		}),
	)

	issues, err := svc.ListIssues(context.Background(), model.IssueQuery{TeamName: "zq", Page: 1, PageSize: 20})
	if err != nil {
		t.Fatalf("list issues: %v", err)
	}
	if issues.Total != 1 || len(issues.Items[0].Resources) != 1 {
		t.Fatalf("expected one enriched resource, got %+v", issues)
	}
	resource := issues.Items[0].Resources[0]
	if resource.Component != "gr171dbc" || resource.ComponentDisplayName != "网关服务" || resource.AppID != "app-171" {
		t.Fatalf("expected resource to keep route alias, Chinese display name and app id, got %+v", resource)
	}
}

func TestTrivySecurityServicePrefersPodAnnotationComponentDisplayName(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "replicaset-nginx-jar-75b674678d", "", "registry.example.com/base/nginx", "1.21", "", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "CRITICAL"},
		}),
		rainbondPodWithAnnotations("team-a", "nginx-jar-75b674678d-l9m2p", "registry.example.com/base/nginx:1.21", map[string]string{
			"service_id":    "db9ef504d80b60fde97002f719171dbc",
			"service_alias": "gr171dbc",
			"app_id":        "app-171",
			"tenant_name":   "zq",
		}, map[string]string{
			"service_cname": "网关服务",
		}),
	)

	issues, err := svc.ListIssues(context.Background(), model.IssueQuery{TeamName: "zq", Page: 1, PageSize: 20})
	if err != nil {
		t.Fatalf("list issues: %v", err)
	}
	if issues.Total != 1 || len(issues.Items[0].Resources) != 1 {
		t.Fatalf("expected one enriched resource, got %+v", issues)
	}
	issue := issues.Items[0]
	resource := issue.Resources[0]
	if issue.ComponentDisplayName != "网关服务" || resource.ComponentDisplayName != "网关服务" {
		t.Fatalf("expected generated workload name to be replaced by Chinese component name, got issue=%+v resource=%+v", issue, resource)
	}
	if resource.Component != "gr171dbc" || resource.AppID != "app-171" {
		t.Fatalf("expected route identity to stay on service alias/app id, got %+v", resource)
	}
}

func TestTrivySecurityServiceUsesWorkloadComponentDisplayName(t *testing.T) {
	report := trivyVulnerabilityReport("team-a", "job-247ca484-aaa-9a33-mysql-backup-xtrabackup", "", "apecloud/kubeblocks-tools", "1.0.1", "", []map[string]string{
		{"id": "CVE-2025-68121", "pkg": "stdlib", "severity": "CRITICAL"},
	})
	labels := report.GetLabels()
	labels["trivy-operator.resource.kind"] = "Job"
	labels["trivy-operator.resource.name"] = "247ca484-aaa-9a33-mysql-backup-xtrabackup"
	report.SetLabels(labels)

	svc := newTestTrivySecurityService(
		report,
		rainbondPod("team-a", "unrelated-6c46f", "apecloud/kubeblocks-tools:1.0.1", map[string]string{
			"service_id":    "svc-unrelated",
			"service_alias": "wrong",
			"service_cname": "错误组件",
			"group_id":      "app-wrong",
			"tenant_name":   "admin",
		}),
		rainbondJob("team-a", "247ca484-aaa-9a33-mysql-backup-xtrabackup", "registry.example.com/other/image:2026", map[string]string{
			"service_id":    "svc-security-ui",
			"service_alias": "amc64",
			"service_cname": "security-ui",
			"group_id":      "app-security",
			"tenant_name":   "admin",
		}),
	)

	issues, err := svc.ListIssues(context.Background(), model.IssueQuery{TeamName: "admin", Page: 1, PageSize: 20})
	if err != nil {
		t.Fatalf("list issues: %v", err)
	}
	if issues.Total != 1 || len(issues.Items[0].Resources) != 1 {
		t.Fatalf("expected one issue enriched from workload labels, got %+v", issues)
	}
	issue := issues.Items[0]
	resource := issue.Resources[0]
	if issue.ComponentDisplayName != "security-ui" || resource.ComponentDisplayName != "security-ui" {
		t.Fatalf("expected workload service_cname as display name, got issue=%+v resource=%+v", issue, resource)
	}
	if resource.Component != "amc64" || resource.ServiceID != "svc-security-ui" || resource.AppID != "app-security" {
		t.Fatalf("expected workload route identity to use Rainbond labels, got %+v", resource)
	}
}

func TestTrivySecurityServiceKeepsCanonicalK8sWorkloadNameForFallbackRoutes(t *testing.T) {
	reportObject := trivyVulnerabilityReport("team-a", "statefulset-demo-2048-gr8a8482", "gr8a8482", "goodrain.me/zqh-demo-2048-gr8a8482", "20260818155942", "", []map[string]string{
		{"id": "CVE-2017-12424", "pkg": "login", "severity": "CRITICAL"},
	})
	labels := reportObject.GetLabels()
	labels["trivy-operator.resource.kind"] = "StatefulSet"
	labels["trivy-operator.resource.name"] = "gr8a8482"
	reportObject.SetLabels(labels)

	svc := newTestTrivySecurityService(
		reportObject,
		kubernetesResource("apps/v1", "StatefulSet", "team-a", "demo-2048-gr8a8482", map[string]string{
			"service_alias": "gr8a8482",
			"tenant_name":   "zqh",
		}),
	)

	issues, err := svc.ListIssues(context.Background(), model.IssueQuery{TeamName: "zqh", Page: 1, PageSize: 20})
	if err != nil {
		t.Fatalf("list issues: %v", err)
	}
	if issues.Total != 1 || len(issues.Items) != 1 || len(issues.Items[0].Resources) != 1 {
		t.Fatalf("expected one grouped issue resource, got %+v", issues)
	}
	resource := issues.Items[0].Resources[0]
	if resource.ResourceName != "gr8a8482" || resource.K8sResourceName != "demo-2048-gr8a8482" || resource.ResourceKind != "StatefulSet" {
		t.Fatalf("expected display alias plus canonical K8s workload name, got %+v", resource)
	}
}

func newTestTrivySecurityService(objects ...runtime.Object) *TrivySecurityService {
	return newTestTrivySecurityServiceWithStore(nil, objects...)
}

func newTestTrivySecurityServiceWithStore(store ScanHistoryStore, objects ...runtime.Object) *TrivySecurityService {
	opts := TrivyServiceOptions{HistoryStore: store}
	return newTestTrivySecurityServiceWithOptions(opts, objects...)
}

func newTestTrivySecurityServiceWithOptions(opts TrivyServiceOptions, objects ...runtime.Object) *TrivySecurityService {
	return NewTrivySecurityService(newTestTrivyDynamicClient(objects...), opts)
}

func newTestTrivyDynamicClient(objects ...runtime.Object) *fake.FakeDynamicClient {
	scheme := runtime.NewScheme()
	return fake.NewSimpleDynamicClientWithCustomListKinds(scheme, map[schema.GroupVersionResource]string{
		vulnerabilityReportGVR:          "VulnerabilityReportList",
		configAuditReportGVR:            "ConfigAuditReportList",
		exposedSecretReportGVR:          "ExposedSecretReportList",
		rbacAssessmentReportGVR:         "RbacAssessmentReportList",
		infraAssessmentReportGVR:        "InfraAssessmentReportList",
		clusterVulnerabilityReportGVR:   "ClusterVulnerabilityReportList",
		clusterConfigAuditReportGVR:     "ClusterConfigAuditReportList",
		clusterRBACAssessmentReportGVR:  "ClusterRbacAssessmentReportList",
		clusterInfraAssessmentReportGVR: "ClusterInfraAssessmentReportList",
		podGVR:                          "PodList",
		serviceGVR:                      "ServiceList",
		serviceAccountGVR:               "ServiceAccountList",
		limitRangeGVR:                   "LimitRangeList",
		resourceQuotaGVR:                "ResourceQuotaList",
		persistentVolumeGVR:             "PersistentVolumeList",
		persistentVolumeClaimGVR:        "PersistentVolumeClaimList",
		deploymentGVR:                   "DeploymentList",
		replicaSetGVR:                   "ReplicaSetList",
		statefulSetGVR:                  "StatefulSetList",
		daemonSetGVR:                    "DaemonSetList",
		jobGVR:                          "JobList",
		cronJobGVR:                      "CronJobList",
		ingressGVR:                      "IngressList",
		networkPolicyGVR:                "NetworkPolicyList",
		roleGVR:                         "RoleList",
		roleBindingGVR:                  "RoleBindingList",
		clusterRoleGVR:                  "ClusterRoleList",
		clusterRoleBindingGVR:           "ClusterRoleBindingList",
	}, objects...)
}

func trivyVulnerabilityReport(namespace, name, component, repository, tag, serviceID string, vulnerabilities []map[string]string) *unstructured.Unstructured {
	items := make([]any, 0, len(vulnerabilities))
	for _, vulnerability := range vulnerabilities {
		item := map[string]any{
			"vulnerabilityID":  vulnerability["id"],
			"resource":         vulnerability["pkg"],
			"pkgName":          vulnerability["pkg"],
			"installedVersion": "1.0.0",
			"severity":         vulnerability["severity"],
			"title":            vulnerability["id"] + " in " + vulnerability["pkg"],
		}
		if vulnerability["fixed"] != "" {
			item["fixedVersion"] = vulnerability["fixed"]
		}
		items = append(items, item)
	}

	return &unstructured.Unstructured{
		Object: map[string]any{
			"apiVersion": "aquasecurity.github.io/v1alpha1",
			"kind":       "VulnerabilityReport",
			"metadata": map[string]any{
				"name":              name,
				"namespace":         namespace,
				"creationTimestamp": time.Date(2026, 7, 1, 8, 30, 0, 0, time.UTC).Format(time.RFC3339),
				"labels": map[string]any{
					"resource-spec-hash": "hash-" + name,
					"service_id":         serviceID,
					"service_alias":      component,
				},
			},
			"report": map[string]any{
				"artifact": map[string]any{
					"repository": repository,
					"tag":        tag,
				},
				"summary": map[string]any{
					"criticalCount": countSeverity(vulnerabilities, "CRITICAL"),
					"highCount":     countSeverity(vulnerabilities, "HIGH"),
					"mediumCount":   countSeverity(vulnerabilities, "MEDIUM"),
					"lowCount":      countSeverity(vulnerabilities, "LOW"),
					"unknownCount":  countSeverity(vulnerabilities, "UNKNOWN"),
				},
				"updateTimestamp": time.Date(2026, 7, 1, 8, 30, 0, 0, time.UTC).Format(time.RFC3339),
				"vulnerabilities": items,
			},
		},
	}
}

func trivyClusterVulnerabilityReport(name, repository, tag string, vulnerabilities []map[string]string) *unstructured.Unstructured {
	report := trivyVulnerabilityReport("", name, "", repository, tag, "", vulnerabilities)
	report.Object["kind"] = "ClusterVulnerabilityReport"
	return report
}

func trivyConfigAuditReport(namespace, name, component, serviceID string, checks []map[string]string) *unstructured.Unstructured {
	items := make([]any, 0, len(checks))
	for _, check := range checks {
		item := map[string]any{
			"checkID":     check["id"],
			"severity":    check["severity"],
			"success":     false,
			"title":       check["title"],
			"description": firstNonEmpty(check["description"], check["title"]),
		}
		if check["remediation"] != "" {
			item["remediation"] = check["remediation"]
		}
		items = append(items, item)
	}

	return &unstructured.Unstructured{
		Object: map[string]any{
			"apiVersion": "aquasecurity.github.io/v1alpha1",
			"kind":       "ConfigAuditReport",
			"metadata": map[string]any{
				"name":      name,
				"namespace": namespace,
				"labels": map[string]any{
					"service_id":    serviceID,
					"service_alias": component,
				},
			},
			"report": map[string]any{
				"summary": map[string]any{
					"criticalCount": countSeverity(checks, "CRITICAL"),
					"highCount":     countSeverity(checks, "HIGH"),
					"mediumCount":   countSeverity(checks, "MEDIUM"),
					"lowCount":      countSeverity(checks, "LOW"),
				},
				"updateTimestamp": time.Date(2026, 7, 1, 8, 35, 0, 0, time.UTC).Format(time.RFC3339),
				"checks":          items,
			},
		},
	}
}

func trivyRBACAssessmentReport(namespace, name, component, serviceID string, checks []map[string]string) *unstructured.Unstructured {
	return trivyCheckAssessmentReport("RbacAssessmentReport", namespace, name, component, serviceID, checks)
}

func trivyInfraAssessmentReport(namespace, name, component, serviceID string, checks []map[string]string) *unstructured.Unstructured {
	return trivyCheckAssessmentReport("InfraAssessmentReport", namespace, name, component, serviceID, checks)
}

func trivyClusterConfigAuditReport(name string, checks []map[string]string) *unstructured.Unstructured {
	return trivyCheckAssessmentReport("ClusterConfigAuditReport", "", name, "", "", checks)
}

func trivyClusterRBACAssessmentReport(name string, checks []map[string]string) *unstructured.Unstructured {
	return trivyCheckAssessmentReport("ClusterRbacAssessmentReport", "", name, "", "", checks)
}

func trivyClusterInfraAssessmentReport(name string, checks []map[string]string) *unstructured.Unstructured {
	return trivyCheckAssessmentReport("ClusterInfraAssessmentReport", "", name, "", "", checks)
}

func trivyCheckAssessmentReport(kind, namespace, name, component, serviceID string, checks []map[string]string) *unstructured.Unstructured {
	items := make([]any, 0, len(checks))
	for _, check := range checks {
		item := map[string]any{
			"checkID":     check["id"],
			"severity":    check["severity"],
			"success":     false,
			"title":       check["title"],
			"description": firstNonEmpty(check["description"], check["title"]),
		}
		if check["remediation"] != "" {
			item["remediation"] = check["remediation"]
		}
		items = append(items, item)
	}

	return &unstructured.Unstructured{
		Object: map[string]any{
			"apiVersion": "aquasecurity.github.io/v1alpha1",
			"kind":       kind,
			"metadata": map[string]any{
				"name":      name,
				"namespace": namespace,
				"labels": map[string]any{
					"service_id":    serviceID,
					"service_alias": component,
				},
			},
			"report": map[string]any{
				"summary": map[string]any{
					"criticalCount": countSeverity(checks, "CRITICAL"),
					"highCount":     countSeverity(checks, "HIGH"),
					"mediumCount":   countSeverity(checks, "MEDIUM"),
					"lowCount":      countSeverity(checks, "LOW"),
				},
				"updateTimestamp": time.Date(2026, 7, 1, 8, 45, 0, 0, time.UTC).Format(time.RFC3339),
				"checks":          items,
			},
		},
	}
}

func trivyExposedSecretReport(namespace, name, component, repository, tag, serviceID string, secrets []map[string]string) *unstructured.Unstructured {
	items := make([]any, 0, len(secrets))
	for _, secret := range secrets {
		items = append(items, map[string]any{
			"ruleID":   secret["id"],
			"severity": secret["severity"],
			"title":    secret["title"],
			"target":   secret["target"],
			"category": "secret",
			"match":    "redacted",
		})
	}

	return &unstructured.Unstructured{
		Object: map[string]any{
			"apiVersion": "aquasecurity.github.io/v1alpha1",
			"kind":       "ExposedSecretReport",
			"metadata": map[string]any{
				"name":      name,
				"namespace": namespace,
				"labels": map[string]any{
					"service_id":    serviceID,
					"service_alias": component,
				},
			},
			"report": map[string]any{
				"artifact": map[string]any{
					"repository": repository,
					"tag":        tag,
				},
				"summary": map[string]any{
					"criticalCount": countSeverity(secrets, "CRITICAL"),
					"highCount":     countSeverity(secrets, "HIGH"),
					"mediumCount":   countSeverity(secrets, "MEDIUM"),
					"lowCount":      countSeverity(secrets, "LOW"),
				},
				"updateTimestamp": time.Date(2026, 7, 1, 8, 40, 0, 0, time.UTC).Format(time.RFC3339),
				"secrets":         items,
			},
		},
	}
}

func countSeverity(items []map[string]string, severity string) int64 {
	var count int64
	for _, item := range items {
		if item["severity"] == severity {
			count++
		}
	}
	return count
}

func trivyScanJob(namespace, name string, active, succeeded, failed int64) *unstructured.Unstructured {
	return &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "batch/v1",
		"kind":       "Job",
		"metadata": map[string]any{
			"name":      name,
			"namespace": namespace,
			"labels": map[string]any{
				"app.kubernetes.io/managed-by": "trivy-operator",
			},
		},
		"status": map[string]any{
			"active":    active,
			"succeeded": succeeded,
			"failed":    failed,
		},
	}}
}

func trivyScanPod(namespace, name, phase string) *unstructured.Unstructured {
	return &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "v1",
		"kind":       "Pod",
		"metadata": map[string]any{
			"name":      name,
			"namespace": namespace,
			"labels": map[string]any{
				"app.kubernetes.io/managed-by": "trivy-operator",
			},
		},
		"status": map[string]any{
			"phase": phase,
		},
	}}
}

func withTrivyTargetNamespace(item *unstructured.Unstructured, namespace string) *unstructured.Unstructured {
	labels := item.GetLabels()
	labels["trivy-operator.resource.namespace"] = namespace
	item.SetLabels(labels)
	return item
}

func rainbondPod(namespace, name, image string, labels map[string]string) *unstructured.Unstructured {
	return rainbondPodWithAnnotations(namespace, name, image, labels, nil)
}

func rainbondPodWithRuntimeImage(namespace, name, specImage, runtimeImage, runtimeImageID string, labels map[string]string) *unstructured.Unstructured {
	pod := rainbondPod(namespace, name, specImage, labels)
	pod.Object["status"] = map[string]any{
		"containerStatuses": []any{
			map[string]any{
				"name":    "main",
				"image":   runtimeImage,
				"imageID": runtimeImageID,
			},
		},
	}
	return pod
}

func rainbondPodWithAnnotations(namespace, name, image string, labels, annotations map[string]string) *unstructured.Unstructured {
	labelMap := stringMapToAny(labels)
	annotationMap := stringMapToAny(annotations)
	metadata := map[string]any{
		"name":      name,
		"namespace": namespace,
		"labels":    labelMap,
	}
	if len(annotationMap) > 0 {
		metadata["annotations"] = annotationMap
	}
	return &unstructured.Unstructured{
		Object: map[string]any{
			"apiVersion": "v1",
			"kind":       "Pod",
			"metadata":   metadata,
			"spec": map[string]any{
				"containers": []any{
					map[string]any{"name": "main", "image": image},
				},
			},
		},
	}
}

func rainbondJob(namespace, name, image string, labels map[string]string) *unstructured.Unstructured {
	return &unstructured.Unstructured{
		Object: map[string]any{
			"apiVersion": "batch/v1",
			"kind":       "Job",
			"metadata": map[string]any{
				"name":      name,
				"namespace": namespace,
				"labels":    stringMapToAny(labels),
			},
			"spec": map[string]any{
				"template": map[string]any{
					"spec": map[string]any{
						"containers": []any{
							map[string]any{"name": "main", "image": image},
						},
					},
				},
			},
		},
	}
}

func kubernetesResource(apiVersion, kind, namespace, name string, labels map[string]string) *unstructured.Unstructured {
	metadata := map[string]any{
		"name":   name,
		"labels": stringMapToAny(labels),
	}
	if namespace != "" {
		metadata["namespace"] = namespace
	}
	return &unstructured.Unstructured{
		Object: map[string]any{
			"apiVersion": apiVersion,
			"kind":       kind,
			"metadata":   metadata,
		},
	}
}

func stringMapToAny(source map[string]string) map[string]any {
	result := make(map[string]any, len(source))
	for key, value := range source {
		result[key] = value
	}
	return result
}

func networkPolicy(namespace, name string) *unstructured.Unstructured {
	return &unstructured.Unstructured{
		Object: map[string]any{
			"apiVersion": "networking.k8s.io/v1",
			"kind":       "NetworkPolicy",
			"metadata": map[string]any{
				"name":      name,
				"namespace": namespace,
			},
			"spec": map[string]any{
				"podSelector": map[string]any{},
			},
		},
	}
}

var _ = schema.GroupVersionResource{}
