package service

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/goodrain/rainbond-security-center/backend/internal/model"
	"k8s.io/apimachinery/pkg/runtime"
	ktesting "k8s.io/client-go/testing"
)

func TestTrustEmptyReportsAreNotSafe(t *testing.T) {
	report, err := newTestTrivySecurityService().GetPlatformReport(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if report.ScoreLevel != "未知" || report.ScanTrust.Status != "暂无数据" {
		t.Fatalf("empty evidence must be unknown: %+v", report)
	}
	for _, domain := range report.Domains[:2] {
		if domain.Status != "无报告" {
			t.Fatalf("unscanned domain: %+v", domain)
		}
	}
}

func TestTrustDefaultNamespaceExclusionsKeepBusinessPlatformImages(t *testing.T) {
	svc := newTestTrivySecurityService()
	for _, namespace := range []string{"rbd-plugins", "rbd-system", "kube-system", "kube-public", "kube-node-lease", "business"} {
		svc.reportCache.reports = append(svc.reportCache.reports, trivyReport{namespace: namespace, teamName: namespace, component: "rbd-api", image: "goodrain/rbd-api:latest", findings: []trivyFinding{{id: "CVE-test", category: "stdlib", severity: "HIGH"}}})
	}
	svc.reportCache.expiresAt = time.Now().Add(time.Minute)
	report, err := svc.GetPlatformReport(context.Background())
	if err != nil || report.Summary.Total != 1 {
		t.Fatalf("want only business namespace: total=%d err=%v", report.Summary.Total, err)
	}
}

func TestTrustExpiredCacheCannotHideReadFailure(t *testing.T) {
	client := newTestTrivyDynamicClient()
	client.PrependReactor("list", vulnerabilityReportGVR.Resource, func(ktesting.Action) (bool, runtime.Object, error) {
		return true, nil, errors.New("kubernetes unavailable")
	})
	svc := NewTrivySecurityService(client, TrivyServiceOptions{})
	svc.reportCache = trivyReportCache{reports: []trivyReport{{name: "old-clean-report"}}, expiresAt: time.Now().Add(-time.Minute)}
	if _, err := svc.GetPlatformReport(context.Background()); err == nil {
		t.Fatal("expired clean cache hid Kubernetes failure")
	}
}

func TestTrustExportContextPinsReportsAcrossRefreshAndPagination(t *testing.T) {
	svc := newTestTrivySecurityService()
	svc.storeCachedReports([]trivyReport{{namespace: "business", teamName: "business", name: "first", component: "api", findings: []trivyFinding{{id: "CVE-first", category: "stdlib", severity: "HIGH"}}}})
	freezer, ok := any(svc).(interface {
		SnapshotContext(context.Context) (context.Context, error)
	})
	if !ok {
		t.Fatal("export cannot pin its report snapshot")
	}
	ctx, err := freezer.SnapshotContext(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	svc.storeCachedReports([]trivyReport{{namespace: "business", teamName: "business", name: "second"}})
	report, err := svc.GetPlatformReport(ctx)
	if err != nil {
		t.Fatal(err)
	}
	teams, err := svc.ListTeamSummaries(ctx)
	if err != nil {
		t.Fatal(err)
	}
	issues, err := svc.ListIssues(ctx, model.IssueQuery{Page: 1, PageSize: 1})
	if err != nil || report.Summary.Total != 1 || teams.Items[0].Total != 1 || issues.Items[0].CVE != "CVE-first" {
		t.Fatalf("mixed export snapshot: %+v %+v %+v %v", report, teams, issues, err)
	}
}

func TestTrustImageVerificationDoesNotBorrowUnrelatedPod(t *testing.T) {
	report := trivyReport{resourceName: "old-job", component: "old-job", image: "registry-a.example/team/image:1", imageDigest: "sha256:abc"}
	unrelated := podIdentity{name: "unrelated-job", component: "unrelated-job", containerImages: []podContainerImage{{specImage: report.image, runtimeImageID: "sha256:abc"}}}
	if verification := verifyReportImageFromPods(report, []podIdentity{unrelated}); verification != nil {
		t.Fatalf("borrowed another object's digest: %+v", verification)
	}
}

func TestTrustImageReferenceDoesNotDiscardRegistry(t *testing.T) {
	if imageReferencesMatch("registry-a.example/team/image:1", "registry-b.example/team/image:1") {
		t.Fatal("different registries cannot prove same reference")
	}
}

func TestTrustImageVerificationChecksAllMatchingReplicas(t *testing.T) {
	report := trivyReport{component: "api", image: "registry.example/team/image:1", imageDigest: "sha256:abc"}
	identities := []podIdentity{
		{name: "api-1", component: "api", containerImages: []podContainerImage{{specImage: report.image, runtimeImageID: "sha256:abc"}}},
		{name: "api-2", component: "api", containerImages: []podContainerImage{{specImage: report.image, runtimeImageID: "sha256:def"}}},
	}
	if verification := verifyReportImageFromPods(report, identities); verification == nil || verification.Status != "mismatch" {
		t.Fatalf("matching replica hid drift: %+v", verification)
	}
}

func TestTrustRuntimeDigestSchemeAndUnverifiableReference(t *testing.T) {
	report := trivyReport{image: "registry.example/team/image:1", imageDigest: "sha256:abc"}
	pod := podIdentity{containerImages: []podContainerImage{{specImage: report.image, runtimeImage: "sha256:abc", runtimeImageID: "containerd://sha256:abc"}}}
	if got := verifyReportImage(report, pod); got.Status != "verified" {
		t.Fatalf("runtime scheme lost digest: %+v", got)
	}
	report.imageDigest = ""
	if got := verifyReportImage(report, pod); got.Status != "unknown" {
		t.Fatalf("digest-only runtime cannot prove reference mismatch: %+v", got)
	}
}

func TestTrustScanWorkReadFailureCannotCompleteScan(t *testing.T) {
	client := newTestTrivyDynamicClient(trivyVulnerabilityReport("business", "report", "api", "registry.example/team/api", "1", "id", nil))
	client.PrependReactor("list", jobGVR.Resource, func(ktesting.Action) (bool, runtime.Object, error) { return true, nil, errors.New("jobs forbidden") })
	svc := NewTrivySecurityService(client, TrivyServiceOptions{})
	svc.beginGlobalScan("scan-test", []trivyReport{{name: "old"}})
	for i := 0; i < 4; i++ {
		if _, err := svc.GetPlatformReport(WithReportRefresh(context.Background())); err == nil {
			t.Fatal("unreadable work queue treated as settled")
		}
	}
	if !svc.scanInProgress() {
		t.Fatal("read failure completed scan")
	}
}

func TestTrustReportEvidencePreservesCompletedResources(t *testing.T) {
	report := trivyVulnerabilityReport("business", "pod-finished-main", "finished", "registry.example/team/image", "1", "", []map[string]string{{"id": "CVE-test", "pkg": "stdlib", "severity": "HIGH"}})
	labels := report.GetLabels()
	labels["trivy-operator.resource.kind"] = "Pod"
	labels["trivy-operator.resource.name"] = "finished"
	report.SetLabels(labels)
	pod := rainbondPod("business", "finished", "registry.example/team/image:1", nil)
	pod.Object["status"] = map[string]any{"phase": "Succeeded"}
	svc := newTestTrivySecurityService(report, pod)
	issues, err := svc.ListIssues(context.Background(), model.IssueQuery{Page: 1, PageSize: 20})
	if err != nil {
		t.Fatal(err)
	}
	if len(issues.Items[0].Resources[0].Evidence) != 1 || issues.Items[0].Resources[0].Evidence[0].ResourceStatus != "Succeeded" {
		t.Fatalf("completed resource evidence missing: %+v", issues)
	}
}

func TestTrustNetworkPolicyReadFailureIsNotZeroPolicies(t *testing.T) {
	client := newTestTrivyDynamicClient()
	client.PrependReactor("list", networkPolicyGVR.Resource, func(ktesting.Action) (bool, runtime.Object, error) { return true, nil, errors.New("forbidden") })
	svc := NewTrivySecurityService(client, TrivyServiceOptions{})
	if _, err := svc.GetPlatformReport(context.Background()); err == nil {
		t.Fatal("network policy read failure reported as zero policies")
	}
}

func TestTrustScanTimeoutKeepsPreviousEvidenceAndSignalsFailure(t *testing.T) {
	svc := newTestTrivySecurityService()
	svc.beginGlobalScan("scan-timeout", []trivyReport{{namespace: "business", name: "previous", reportType: "image", updatedAt: time.Now().Add(-time.Hour)}})
	svc.activeScan.startedAt = time.Now().Add(-31 * time.Minute)
	report, err := svc.GetPlatformReport(WithReportRefresh(context.Background()))
	if err != nil || report.ScanTrust.Status != "扫描失败" || svc.scanInProgress() {
		t.Fatalf("timeout not explicit: %+v %v", report.ScanTrust, err)
	}
}

func TestTrustAggregationPreservesDifferentResourceAndVersionEvidence(t *testing.T) {
	svc := newTestTrivySecurityService()
	reports := []trivyReport{
		{namespace: "business", teamName: "business", component: "api", resourceKind: "Pod", resourceName: "api-old", image: "image:1", findings: []trivyFinding{{id: "CVE-test", category: "stdlib", severity: "HIGH", installedVersion: "1", fixedVersion: "2"}}},
		{namespace: "business", teamName: "business", component: "api", resourceKind: "Job", resourceName: "api-new", image: "image:2", findings: []trivyFinding{{id: "CVE-test", category: "stdlib", severity: "HIGH", installedVersion: "2", fixedVersion: "3"}}},
	}
	svc.storeCachedReports(reports)
	issues, err := svc.ListIssues(context.Background(), model.IssueQuery{Page: 1, PageSize: 20})
	if err != nil || issues.Total != 1 || issues.Items[0].ResourceCount != 2 || issues.Items[0].Count != 2 {
		t.Fatalf("resource identity lost: %+v %v", issues, err)
	}
}

func TestTrustPodReportCannotBorrowSiblingDigest(t *testing.T) {
	report := trivyReport{resourceKind: "Pod", resourceName: "api-old", component: "api", serviceID: "id", image: "registry.example/image:1", imageDigest: "sha256:abc"}
	sibling := podIdentity{name: "api-new", resourceKind: "Pod", component: "api", serviceID: "id", containerImages: []podContainerImage{{specImage: report.image, runtimeImageID: "sha256:abc"}}}
	if got := verifyReportImageFromPods(report, []podIdentity{sibling}); got != nil {
		t.Fatalf("historical pod borrowed sibling identity: %+v", got)
	}
}
func TestTrustImageVerificationDoesNotHideContainerDrift(t *testing.T) {
	report := trivyReport{image: "registry.example/image:1", imageDigest: "sha256:abc"}
	pod := podIdentity{containerImages: []podContainerImage{{name: "one", specImage: report.image, runtimeImageID: "sha256:abc"}, {name: "two", specImage: report.image, runtimeImageID: "sha256:def"}}}
	if got := verifyReportImage(report, pod); got == nil || got.Status != "mismatch" {
		t.Fatalf("second container drift hidden: %+v", got)
	}
}

func TestTrustHistoryDoesNotCollapseDifferentSnapshotsInSameMinute(t *testing.T) {
	a := model.PlatformReport{ScanTrust: model.ScanTrust{Status: "已完成", LastFinishedAt: "2026-12-07 10:00", SnapshotID: "snapshot-a"}}
	b := a
	b.ScanTrust.SnapshotID = "snapshot-b"
	if scanHistoryItemFromReport(a).ScanID == scanHistoryItemFromReport(b).ScanID {
		t.Fatal("different report snapshots collapsed into one history entry")
	}
}
