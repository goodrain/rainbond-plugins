package service

import (
	"context"
	"sort"
	"strings"
	"sync"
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
		LoginCaptchaEnabled:    true,
		RegisterCaptchaEnabled: false,
		ResetCaptchaEnabled:    true,
		LoginLimitEnabled:      false,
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
	if accessDomain.Status != "部分启用" || accessDomain.Primary.Value != "2/4" || accessDomain.Secondary.Value != "50%" {
		t.Fatalf("expected access domain to reflect actual config, got %+v", *accessDomain)
	}
	if accessDomain.Footer != "验证码 2/3 / 登录限制 0/1" {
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
	if runtimeDomain.Primary.Value != "2" || runtimeDomain.Secondary.Value != "1" {
		t.Fatalf("expected runtime domain to show 2 covered resources and 1 risk resource, got %+v", *runtimeDomain)
	}
	if runtimeDomain.Footer != "风险资源 1 / 中危 0 / 影响团队 1" {
		t.Fatalf("expected runtime footer to show real affected teams, got %q", runtimeDomain.Footer)
	}
}

func TestTrivySecurityServiceIncludesConfigAuditAndExposedSecretReports(t *testing.T) {
	svc := newTestTrivySecurityService(
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "HIGH"},
		}),
		trivyConfigAuditReport("team-a", "gateway-config", "gateway", "svc-gateway", []map[string]string{
			{"id": "KSV001", "severity": "CRITICAL", "title": "容器以特权模式运行", "remediation": "关闭 privileged 配置"},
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
		if issue.CVE == "KSV001" && issue.PackageName == "配置审计" && issue.Suggestion == "关闭 privileged 配置" {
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

func TestTrivySecurityServicePersistsScanHistorySnapshots(t *testing.T) {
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

	history, err := svc.ListScanHistory(context.Background())
	if err != nil {
		t.Fatalf("list scan history: %v", err)
	}
	if len(history.Items) != 1 {
		t.Fatalf("expected one persisted snapshot after duplicate polling, got %+v", history.Items)
	}
	item := history.Items[0]
	if item.ScanID == "" || item.FinishedAt == "" || item.Status != "已完成" {
		t.Fatalf("expected persisted scan metadata, got %+v", item)
	}
	if item.Summary.Total != 2 || item.Summary.Critical != 1 || item.Summary.High != 1 {
		t.Fatalf("expected persisted summary from platform report, got %+v", item.Summary)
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

func TestTrivySecurityServiceStartScanRecordsCurrentSnapshot(t *testing.T) {
	store := NewMemoryScanHistoryStore(20)
	svc := newTestTrivySecurityServiceWithStore(store,
		trivyVulnerabilityReport("team-a", "gateway-report", "gateway", "registry.example.com/base/nginx", "1.21", "svc-gateway", []map[string]string{
			{"id": "CVE-2026-0001", "pkg": "openssl", "severity": "CRITICAL"},
		}),
	)

	task, err := svc.StartScan(context.Background(), model.ScanRequest{Scope: "global"})
	if err != nil {
		t.Fatalf("start scan: %v", err)
	}
	if task.ScanID == "" || task.Scope != "global" || task.Status != "triggered" {
		t.Fatalf("expected scan to record a snapshot and trigger rescan, got %+v", task)
	}

	history, err := svc.ListScanHistory(context.Background())
	if err != nil {
		t.Fatalf("list scan history: %v", err)
	}
	if len(history.Items) != 1 || history.Items[0].Summary.Critical != 1 {
		t.Fatalf("expected scan snapshot persisted in history, got %+v", history.Items)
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
		networkPolicyGVR:                "NetworkPolicyList",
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
			"description": check["title"],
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
			"description": check["title"],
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

func rainbondPod(namespace, name, image string, labels map[string]string) *unstructured.Unstructured {
	labelMap := make(map[string]any, len(labels))
	for key, value := range labels {
		labelMap[key] = value
	}
	return &unstructured.Unstructured{
		Object: map[string]any{
			"apiVersion": "v1",
			"kind":       "Pod",
			"metadata": map[string]any{
				"name":      name,
				"namespace": namespace,
				"labels":    labelMap,
			},
			"spec": map[string]any{
				"containers": []any{
					map[string]any{"name": "main", "image": image},
				},
			},
		},
	}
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
