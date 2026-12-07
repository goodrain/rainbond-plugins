package service

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/goodrain/rainbond-security-center/backend/internal/model"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
)

var vulnerabilityReportGVR = schema.GroupVersionResource{
	Group:    "aquasecurity.github.io",
	Version:  "v1alpha1",
	Resource: "vulnerabilityreports",
}

var ErrInvalidNetworkPolicy = errors.New("invalid network policy")

var configAuditReportGVR = schema.GroupVersionResource{
	Group:    "aquasecurity.github.io",
	Version:  "v1alpha1",
	Resource: "configauditreports",
}

var exposedSecretReportGVR = schema.GroupVersionResource{
	Group:    "aquasecurity.github.io",
	Version:  "v1alpha1",
	Resource: "exposedsecretreports",
}

var rbacAssessmentReportGVR = schema.GroupVersionResource{
	Group:    "aquasecurity.github.io",
	Version:  "v1alpha1",
	Resource: "rbacassessmentreports",
}

var infraAssessmentReportGVR = schema.GroupVersionResource{
	Group:    "aquasecurity.github.io",
	Version:  "v1alpha1",
	Resource: "infraassessmentreports",
}

var clusterVulnerabilityReportGVR = schema.GroupVersionResource{
	Group:    "aquasecurity.github.io",
	Version:  "v1alpha1",
	Resource: "clustervulnerabilityreports",
}

var clusterConfigAuditReportGVR = schema.GroupVersionResource{
	Group:    "aquasecurity.github.io",
	Version:  "v1alpha1",
	Resource: "clusterconfigauditreports",
}

var clusterRBACAssessmentReportGVR = schema.GroupVersionResource{
	Group:    "aquasecurity.github.io",
	Version:  "v1alpha1",
	Resource: "clusterrbacassessmentreports",
}

var clusterInfraAssessmentReportGVR = schema.GroupVersionResource{
	Group:    "aquasecurity.github.io",
	Version:  "v1alpha1",
	Resource: "clusterinfraassessmentreports",
}

var podGVR = schema.GroupVersionResource{
	Group:    "",
	Version:  "v1",
	Resource: "pods",
}

var serviceGVR = schema.GroupVersionResource{
	Group:    "",
	Version:  "v1",
	Resource: "services",
}

var serviceAccountGVR = schema.GroupVersionResource{
	Group:    "",
	Version:  "v1",
	Resource: "serviceaccounts",
}

var limitRangeGVR = schema.GroupVersionResource{
	Group:    "",
	Version:  "v1",
	Resource: "limitranges",
}

var resourceQuotaGVR = schema.GroupVersionResource{
	Group:    "",
	Version:  "v1",
	Resource: "resourcequotas",
}

var persistentVolumeGVR = schema.GroupVersionResource{
	Group:    "",
	Version:  "v1",
	Resource: "persistentvolumes",
}

var persistentVolumeClaimGVR = schema.GroupVersionResource{
	Group:    "",
	Version:  "v1",
	Resource: "persistentvolumeclaims",
}

var deploymentGVR = schema.GroupVersionResource{
	Group:    "apps",
	Version:  "v1",
	Resource: "deployments",
}

var replicaSetGVR = schema.GroupVersionResource{
	Group:    "apps",
	Version:  "v1",
	Resource: "replicasets",
}

var statefulSetGVR = schema.GroupVersionResource{
	Group:    "apps",
	Version:  "v1",
	Resource: "statefulsets",
}

var daemonSetGVR = schema.GroupVersionResource{
	Group:    "apps",
	Version:  "v1",
	Resource: "daemonsets",
}

var jobGVR = schema.GroupVersionResource{
	Group:    "batch",
	Version:  "v1",
	Resource: "jobs",
}

var cronJobGVR = schema.GroupVersionResource{
	Group:    "batch",
	Version:  "v1",
	Resource: "cronjobs",
}

var ingressGVR = schema.GroupVersionResource{
	Group:    "networking.k8s.io",
	Version:  "v1",
	Resource: "ingresses",
}

var networkPolicyGVR = schema.GroupVersionResource{
	Group:    "networking.k8s.io",
	Version:  "v1",
	Resource: "networkpolicies",
}

var roleGVR = schema.GroupVersionResource{
	Group:    "rbac.authorization.k8s.io",
	Version:  "v1",
	Resource: "roles",
}

var roleBindingGVR = schema.GroupVersionResource{
	Group:    "rbac.authorization.k8s.io",
	Version:  "v1",
	Resource: "rolebindings",
}

var clusterRoleGVR = schema.GroupVersionResource{
	Group:    "rbac.authorization.k8s.io",
	Version:  "v1",
	Resource: "clusterroles",
}

var clusterRoleBindingGVR = schema.GroupVersionResource{
	Group:    "rbac.authorization.k8s.io",
	Version:  "v1",
	Resource: "clusterrolebindings",
}

var workloadIdentitySources = []resourceIdentitySource{
	{gvr: deploymentGVR, kind: "Deployment"},
	{gvr: replicaSetGVR, kind: "ReplicaSet"},
	{gvr: statefulSetGVR, kind: "StatefulSet"},
	{gvr: daemonSetGVR, kind: "DaemonSet"},
	{gvr: jobGVR, kind: "Job"},
	{gvr: cronJobGVR, kind: "CronJob"},
}

var resourceIdentitySources = []resourceIdentitySource{
	{gvr: serviceGVR, kind: "Service"},
	{gvr: serviceAccountGVR, kind: "ServiceAccount"},
	{gvr: limitRangeGVR, kind: "LimitRange"},
	{gvr: resourceQuotaGVR, kind: "ResourceQuota"},
	{gvr: persistentVolumeGVR, kind: "PersistentVolume"},
	{gvr: persistentVolumeClaimGVR, kind: "PersistentVolumeClaim"},
	{gvr: ingressGVR, kind: "Ingress"},
	{gvr: networkPolicyGVR, kind: "NetworkPolicy"},
	{gvr: roleGVR, kind: "Role"},
	{gvr: roleBindingGVR, kind: "RoleBinding"},
	{gvr: clusterRoleGVR, kind: "ClusterRole"},
	{gvr: clusterRoleBindingGVR, kind: "ClusterRoleBinding"},
}

type TrivyServiceOptions struct {
	DatabaseStatusReader DatabaseStatusReader
	RegionName           string
	HistoryStore         ScanHistoryStore
	ConfigStore          SecurityConfigStore
	NetworkPolicyEnabled *bool
	HistoryLimit         int
	HistorySource        string
}

type TrivySecurityService struct {
	client              dynamic.Interface
	opts                TrivyServiceOptions
	store               ScanHistoryStore
	config              SecurityConfigStore
	scanMonitorInterval time.Duration
	reportCache         trivyReportCache
	reportLoad          *trivyReportLoad
	cacheEpoch          uint64
	cacheMu             sync.Mutex
	scanMu              sync.Mutex
	activeScan          *trivyScanState
	scanFailure         string
}

type trivyReport struct {
	resourceStatus       string
	namespace            string
	teamName             string
	teamDisplayName      string
	name                 string
	resourceName         string
	resourceKind         string
	k8sResourceName      string
	component            string
	componentDisplayName string
	appID                string
	serviceID            string
	image                string
	imageDigest          string
	imageVerification    *model.ImageVerification
	reportType           string
	updatedAt            time.Time
	summary              model.SeveritySummary
	findings             []trivyFinding
}

type trivyFinding struct {
	id               string
	category         string
	target           string
	severity         string
	title            string
	description      string
	installedVersion string
	fixedVersion     string
	primaryURL       string
	suggestion       string
}

type podIdentity struct {
	phase                string
	namespace            string
	name                 string
	resourceKind         string
	teamName             string
	component            string
	componentDisplayName string
	appID                string
	serviceID            string
	images               map[string]struct{}
	containerImages      []podContainerImage
}

type podContainerImage struct {
	name           string
	specImage      string
	runtimeImage   string
	runtimeImageID string
}

type resourceIdentitySource struct {
	gvr  schema.GroupVersionResource
	kind string
}

type trivyReportCache struct {
	reports   []trivyReport
	expiresAt time.Time
}

type trivyReportLoad struct {
	done       chan struct{}
	reports    []trivyReport
	err        error
	cacheEpoch uint64
}

type trivyScanState struct {
	scanID               string
	startedAt            time.Time
	previousReports      []trivyReport
	candidateSignature   string
	candidateStableCount int
	candidateReports     []trivyReport
}

const (
	platformTeamName       = "平台级"
	platformComponentName  = "集群"
	trivyReportResetTTL    = 2 * time.Minute
	trivyReportCacheTTL    = 90 * time.Second
	trivyReportStableHits  = 3
	trivyScanMonitorPeriod = 10 * time.Second
	trivyScanTimeout       = 30 * time.Minute
	trivyScanLabelSelector = "app.kubernetes.io/managed-by=trivy-operator"
	maxIssuePageSize       = 5000
	issueTypeImage         = "image"
	issueTypeRuntime       = "runtime"
	displayTimeLayout      = "2006-01-02 15:04"
	networkPolicyManaged   = "rainbond-security-center.rainbond.io/managed"
	networkPolicyRuleMeta  = "rainbond-security-center.rainbond.io/rule-meta"
	networkPolicyManual    = "手动新增"
	networkPolicyAutomatic = "依赖自动生成"
	networkPolicyNameBase  = "rbd-security"
)

type networkPolicyRuleMetadata struct {
	Origin    string `json:"origin,omitempty"`
	Removable *bool  `json:"removable,omitempty"`
}

func NewTrivySecurityService(client dynamic.Interface, opts TrivyServiceOptions) *TrivySecurityService {
	store := opts.HistoryStore
	if store == nil {
		store = NewMemoryScanHistoryStore(opts.HistoryLimit)
	}
	configStore := opts.ConfigStore
	if configStore == nil {
		configStore = NewMemorySecurityConfigStore()
	}
	return &TrivySecurityService{
		client:              client,
		opts:                opts,
		store:               store,
		config:              configStore,
		scanMonitorInterval: trivyScanMonitorPeriod,
	}
}

func (s *TrivySecurityService) GetPlatformReport(ctx context.Context) (model.PlatformReport, error) {
	issues, reports, err := s.listIssueData(ctx)
	if err != nil {
		return model.PlatformReport{}, err
	}
	report, err := s.buildPlatformReport(ctx, issues, reports)
	if err != nil {
		return model.PlatformReport{}, err
	}
	if s.scanInProgress() {
		report.ScanTrust.Status = "扫描中"
		report.ScanTrust.Source = "全局扫描"
		report.ScanTrust.SyncText = "正在生成最新报告"
	}
	s.scanMu.Lock()
	failure := s.scanFailure
	s.scanMu.Unlock()
	if failure != "" {
		report.ScanTrust.Status = "扫描失败"
		report.ScanTrust.SyncText = failure
	}
	return report, nil
}

func (s *TrivySecurityService) buildPlatformReport(ctx context.Context, issues []model.SecurityIssue, reports []trivyReport) (model.PlatformReport, error) {
	networkPolicies, networkErr := s.countNetworkPolicies(ctx)
	if networkErr != nil {
		return model.PlatformReport{}, networkErr
	}
	summary := summarizeIssues(issues)
	imageSummary := summarizeIssuesByType(issues, issueTypeImage)
	runtimeSummary := summarizeIssuesByType(issues, issueTypeRuntime)
	images := uniqueImages(reports)
	services := uniqueComponents(reports)
	runtimeRiskComponents := uniqueIssueComponentsByType(issues, issueTypeRuntime)
	teams := uniqueTeams(issues)
	runtimeTeams := uniqueTeamsByType(issues, issueTypeRuntime)
	config, err := s.config.Get(ctx)
	if err != nil {
		return model.PlatformReport{}, err
	}
	score, scoreDetail := calculateScoreWithDetail(summary, len(images), len(services))
	scoreLabel := scoreLevel(score)
	domains := buildDomains(imageSummary, runtimeSummary, len(images), len(services), len(runtimeRiskComponents), networkPolicies, s.networkPolicyEnabled(), len(runtimeTeams), config)
	imageScanned, runtimeScanned := componentScanCoverage(reports)
	if !imageScanned {
		domains[0].Status = "无报告"
	}
	if !runtimeScanned {
		domains[1].Status = "无报告"
	}
	if len(reports) == 0 {
		score = 0
		scoreLabel = "未知"
		scoreDetail = model.ScoreDetail{Description: "尚无扫描报告，无法评分"}
	}

	return model.PlatformReport{
		Score:           score,
		ScoreLevel:      scoreLabel,
		ScoreDetail:     scoreDetail,
		Summary:         summary,
		ImageSummary:    imageSummary,
		RuntimeSummary:  runtimeSummary,
		CoveredImages:   len(images),
		CoveredServices: len(services),
		NetworkPolicies: networkPolicies,
		AffectedTeams:   len(teams),
		Domains:         domains,
		ScanTrust:       buildScanTrust(reports),
	}, nil
}

func (s *TrivySecurityService) ListTeamSummaries(ctx context.Context) (model.TeamSummaryList, error) {
	issues, reports, err := s.listIssueData(ctx)
	if err != nil {
		return model.TeamSummaryList{}, err
	}

	byTeam := make(map[string]*model.TeamSummary)
	teamImages := make(map[string]map[string]struct{})
	teamServices := make(map[string]map[string]struct{})
	for _, report := range reports {
		teamName := fallback(report.teamName, report.namespace)
		if teamName == "" {
			continue
		}
		item, ok := byTeam[teamName]
		if !ok {
			item = &model.TeamSummary{TeamName: teamName, TeamDisplayName: fallbackTeamDisplayName(report.teamDisplayName, teamName), RegionName: s.regionName()}
			byTeam[teamName] = item
		}
		item.TeamDisplayName = fallback(item.TeamDisplayName, fallbackTeamDisplayName(report.teamDisplayName, teamName))
		if _, ok := teamImages[teamName]; !ok {
			teamImages[teamName] = make(map[string]struct{})
		}
		if _, ok := teamServices[teamName]; !ok {
			teamServices[teamName] = make(map[string]struct{})
		}
		if report.image != "" {
			teamImages[teamName][report.image] = struct{}{}
		}
		if report.component != "" {
			teamServices[teamName][report.component] = struct{}{}
		}
	}
	for _, issue := range issues {
		item, ok := byTeam[issue.TeamName]
		if !ok {
			item = &model.TeamSummary{TeamName: issue.TeamName, TeamDisplayName: fallbackTeamDisplayName(issue.TeamDisplayName, issue.TeamName), RegionName: issue.RegionName}
			byTeam[issue.TeamName] = item
		}
		item.TeamDisplayName = fallback(item.TeamDisplayName, fallbackTeamDisplayName(issue.TeamDisplayName, issue.TeamName))
		addIssueToSummary(&item.Summary, issue)
		item.Total = item.Summary.Total
	}

	items := make([]model.TeamSummary, 0, len(byTeam))
	for team, item := range byTeam {
		item.CoveredImages = len(teamImages[team])
		item.CoveredServices = len(teamServices[team])
		items = append(items, *item)
	}
	sort.SliceStable(items, func(i, j int) bool {
		return items[i].Total > items[j].Total
	})
	for index := range items {
		items[index].Rank = index + 1
	}
	return model.TeamSummaryList{Items: items, SnapshotID: buildScanTrust(reports).SnapshotID}, nil
}

func (s *TrivySecurityService) ListIssues(ctx context.Context, query model.IssueQuery) (model.IssueList, error) {
	issues, reports, err := s.listIssueData(ctx)
	if err != nil {
		return model.IssueList{}, err
	}

	filtered := make([]model.SecurityIssue, 0, len(issues))
	componentQuery := strings.ToLower(strings.TrimSpace(query.Component))
	keywordQuery := strings.ToLower(strings.TrimSpace(query.Keyword))
	severityQuery := normalizeSeverity(query.Severity)
	issueTypeQuery := normalizeIssueType(query.IssueType)
	for _, issue := range issues {
		if query.TeamName != "" && issue.TeamName != query.TeamName {
			continue
		}
		if issueTypeQuery != "" && issue.IssueType != issueTypeQuery {
			continue
		}
		componentText := strings.ToLower(strings.Join([]string{issue.Component, issue.ComponentDisplayName, issue.ResourceName}, " "))
		if componentQuery != "" && !strings.Contains(componentText, componentQuery) {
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
	grouped := groupIssuesByProblemType(filtered)
	sortIssues(grouped)
	result := paginateIssues(grouped, query.Page, query.PageSize)
	result.SnapshotID = buildScanTrust(reports).SnapshotID
	return result, nil
}

func (s *TrivySecurityService) GetComponentReport(ctx context.Context, query model.ComponentReportQuery) (model.ComponentReport, error) {
	_, reports, err := s.listIssueData(ctx)
	if err != nil {
		return model.ComponentReport{}, err
	}

	matchingReports := filterComponentReports(reports, query)
	usedAliasFallback := false
	if len(matchingReports) == 0 {
		fallbackQuery := componentAliasFallbackQuery(query)
		if fallbackQuery.ServiceAlias != "" {
			matchingReports = filterComponentReports(reports, fallbackQuery)
			usedAliasFallback = len(matchingReports) > 0
		}
	} else {
		matchingReports = appendMissingServiceIDAliasReports(matchingReports, reports, query)
	}
	filtered := s.issuesFromReports(matchingReports)
	sortIssues(filtered)
	summary := summarizeIssues(filtered)
	imageScanned, runtimeScanned := componentScanCoverage(matchingReports)

	component := query.ServiceAlias
	if component == "" && len(filtered) > 0 {
		component = filtered[0].Component
	}
	serviceID := query.ServiceID
	if serviceID == "" && len(filtered) > 0 {
		serviceID = filtered[0].ServiceID
	}
	teamName := query.TeamName
	if teamName == "" && len(filtered) > 0 {
		teamName = filtered[0].TeamName
	}
	regionName := fallback(query.RegionName, s.regionName())
	if len(filtered) > 0 && query.RegionName == "" {
		regionName = filtered[0].RegionName
	}
	if len(matchingReports) > 0 {
		firstReport := matchingReports[0]
		component = fallback(component, firstReport.component)
		if usedAliasFallback {
			serviceID = firstReport.serviceID
		} else {
			serviceID = fallback(serviceID, firstReport.serviceID)
		}
		teamName = fallback(teamName, firstReport.teamName)
		regionName = fallback(regionName, s.regionName())
	}

	trust := buildScanTrust(matchingReports)
	if s.scanInProgress() {
		trust.Status = "扫描中"
		trust.SyncText = "正在生成本轮报告，当前显示上次已读取报告"
	}
	return model.ComponentReport{
		TeamName:       teamName,
		RegionName:     regionName,
		ServiceAlias:   component,
		ServiceID:      serviceID,
		Component:      component,
		Summary:        summary,
		Issues:         filtered,
		ImageScanned:   imageScanned,
		RuntimeScanned: runtimeScanned,
		ScanTrust:      trust,
	}, nil
}

func (s *TrivySecurityService) GetComponentNetworkPolicy(ctx context.Context, query model.ComponentNetworkPolicyQuery) (model.ComponentNetworkPolicy, error) {
	component, ok, err := s.resolveComponentIdentity(ctx, query)
	if err != nil {
		return model.ComponentNetworkPolicy{}, err
	}
	if !ok {
		return emptyComponentNetworkPolicy(query), nil
	}
	return s.readComponentNetworkPolicy(ctx, query, component)
}

func (s *TrivySecurityService) UpdateComponentNetworkPolicy(ctx context.Context, update model.ComponentNetworkPolicyUpdate) (model.ComponentNetworkPolicy, error) {
	component, ok, err := s.resolveComponentIdentity(ctx, update.Query)
	if err != nil {
		return model.ComponentNetworkPolicy{}, err
	}
	if !ok {
		return model.ComponentNetworkPolicy{}, fmt.Errorf("component pod not found for network policy")
	}

	policyName := managedNetworkPolicyName(component)
	resource := s.client.Resource(networkPolicyGVR).Namespace(component.namespace)
	if !update.Enabled {
		if err := resource.Delete(ctx, policyName, metav1.DeleteOptions{}); err != nil && !apierrors.IsNotFound(err) {
			return model.ComponentNetworkPolicy{}, fmt.Errorf("delete component network policy: %w", err)
		}
		return componentNetworkPolicyResponse(update.Query, component, policyName, false, nil, nil), nil
	}
	if err := validateNetworkPolicyRules(update.InboundRules, update.OutboundRules); err != nil {
		return model.ComponentNetworkPolicy{}, fmt.Errorf("%w: %v", ErrInvalidNetworkPolicy, err)
	}

	policy := buildComponentNetworkPolicy(update.Query, component, policyName, update.InboundRules, update.OutboundRules)
	existing, err := resource.Get(ctx, policyName, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		if _, err := resource.Create(ctx, policy, metav1.CreateOptions{}); err != nil {
			return model.ComponentNetworkPolicy{}, fmt.Errorf("create component network policy: %w", err)
		}
		return s.readComponentNetworkPolicy(ctx, update.Query, component)
	}
	if err != nil {
		return model.ComponentNetworkPolicy{}, fmt.Errorf("get component network policy: %w", err)
	}
	policy.SetResourceVersion(existing.GetResourceVersion())
	if _, err := resource.Update(ctx, policy, metav1.UpdateOptions{}); err != nil {
		return model.ComponentNetworkPolicy{}, fmt.Errorf("update component network policy: %w", err)
	}
	return s.readComponentNetworkPolicy(ctx, update.Query, component)
}

func (s *TrivySecurityService) SyncComponentNetworkPolicyDependencies(ctx context.Context, sync model.ComponentNetworkPolicyDependencySync) (model.ComponentNetworkPolicy, error) {
	component, ok, err := s.resolveComponentIdentity(ctx, sync.Query)
	if err != nil {
		return model.ComponentNetworkPolicy{}, err
	}
	if !ok {
		return emptyComponentNetworkPolicy(sync.Query), nil
	}

	policyName := managedNetworkPolicyName(component)
	resource := s.client.Resource(networkPolicyGVR).Namespace(component.namespace)
	existing, err := resource.Get(ctx, policyName, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		return componentNetworkPolicyResponse(sync.Query, component, policyName, false, nil, nil), nil
	}
	if err != nil {
		return model.ComponentNetworkPolicy{}, fmt.Errorf("get component network policy: %w", err)
	}

	currentInbound, currentOutbound := parseManagedNetworkPolicyRules(existing)
	inbound := mergeDependencyNetworkPolicyRules(currentInbound, sync.InboundRules, "in")
	outbound := mergeDependencyNetworkPolicyRules(currentOutbound, sync.OutboundRules, "out")
	if err := validateNetworkPolicyRules(inbound, outbound); err != nil {
		return model.ComponentNetworkPolicy{}, fmt.Errorf("%w: %v", ErrInvalidNetworkPolicy, err)
	}

	policy := buildComponentNetworkPolicy(sync.Query, component, policyName, inbound, outbound)
	policy.SetResourceVersion(existing.GetResourceVersion())
	if _, err := resource.Update(ctx, policy, metav1.UpdateOptions{}); err != nil {
		return model.ComponentNetworkPolicy{}, fmt.Errorf("sync component network policy dependencies: %w", err)
	}
	return s.readComponentNetworkPolicy(ctx, sync.Query, component)
}

func appendMissingServiceIDAliasReports(current, all []trivyReport, query model.ComponentReportQuery) []trivyReport {
	fallbackQuery, ok := missingServiceIDAliasFallbackQuery(query)
	if !ok {
		return current
	}
	seen := make(map[string]struct{}, len(current))
	for _, report := range current {
		seen[trivyReportKey(report)] = struct{}{}
	}
	for _, report := range filterComponentReports(all, fallbackQuery) {
		if strings.TrimSpace(report.serviceID) != "" {
			continue
		}
		key := trivyReportKey(report)
		if _, exists := seen[key]; exists {
			continue
		}
		current = append(current, report)
		seen[key] = struct{}{}
	}
	return current
}

func missingServiceIDAliasFallbackQuery(query model.ComponentReportQuery) (model.ComponentReportQuery, bool) {
	if strings.TrimSpace(query.ServiceID) == "" {
		return model.ComponentReportQuery{}, false
	}
	fallbackQuery := componentAliasFallbackQuery(query)
	return fallbackQuery, fallbackQuery.ServiceAlias != ""
}

func trivyReportKey(report trivyReport) string {
	return strings.Join([]string{report.namespace, report.name, report.image, report.component}, "\x00")
}

func componentAliasFallbackQuery(query model.ComponentReportQuery) model.ComponentReportQuery {
	serviceAlias := strings.TrimSpace(query.ServiceAlias)
	if serviceAlias == "" {
		serviceAlias = strings.TrimSpace(query.ServiceID)
	}
	query.ServiceAlias = serviceAlias
	query.ServiceID = ""
	return query
}

func (s *TrivySecurityService) resolveComponentIdentity(ctx context.Context, query model.ComponentNetworkPolicyQuery) (podIdentity, bool, error) {
	podsByNamespace, err := s.listPodIdentities(ctx)
	if err != nil {
		return podIdentity{}, false, err
	}
	serviceIDQuery := strings.TrimSpace(query.ServiceID)
	aliasQuery := strings.TrimSpace(query.ServiceAlias)
	teamQuery := strings.TrimSpace(query.TeamName)
	var aliasMatch *podIdentity
	var serviceIDFallback *podIdentity
	var aliasFallback *podIdentity
	for namespace := range podsByNamespace {
		for i := range podsByNamespace[namespace] {
			pod := podsByNamespace[namespace][i]
			teamMatch := teamMatchesPod(pod, teamQuery)
			if serviceIDQuery != "" && pod.serviceID == serviceIDQuery {
				if teamMatch {
					return pod, true, nil
				}
				copy := pod
				serviceIDFallback = &copy
			}
			if aliasQuery != "" && pod.component == aliasQuery {
				copy := pod
				if teamMatch {
					aliasMatch = &copy
				} else {
					aliasFallback = &copy
				}
			}
		}
	}
	if aliasMatch != nil {
		return *aliasMatch, true, nil
	}
	if serviceIDFallback != nil {
		return *serviceIDFallback, true, nil
	}
	if aliasFallback != nil {
		return *aliasFallback, true, nil
	}
	return podIdentity{}, false, nil
}

func teamMatchesPod(pod podIdentity, teamQuery string) bool {
	teamQuery = strings.TrimSpace(teamQuery)
	if teamQuery == "" {
		return true
	}
	return pod.teamName == teamQuery || pod.namespace == teamQuery
}

func (s *TrivySecurityService) readComponentNetworkPolicy(ctx context.Context, query model.ComponentNetworkPolicyQuery, component podIdentity) (model.ComponentNetworkPolicy, error) {
	policyName := managedNetworkPolicyName(component)
	policy, err := s.client.Resource(networkPolicyGVR).Namespace(component.namespace).Get(ctx, policyName, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		return componentNetworkPolicyResponse(query, component, policyName, false, nil, nil), nil
	}
	if err != nil {
		return model.ComponentNetworkPolicy{}, fmt.Errorf("get component network policy: %w", err)
	}
	inbound, outbound := parseManagedNetworkPolicyRules(policy)
	return componentNetworkPolicyResponse(query, component, policyName, true, inbound, outbound), nil
}

func emptyComponentNetworkPolicy(query model.ComponentNetworkPolicyQuery) model.ComponentNetworkPolicy {
	component := strings.TrimSpace(query.ServiceAlias)
	if component == "" {
		component = strings.TrimSpace(query.ServiceID)
	}
	return model.ComponentNetworkPolicy{
		TeamName:      query.TeamName,
		RegionName:    query.RegionName,
		ServiceAlias:  query.ServiceAlias,
		ServiceID:     query.ServiceID,
		Component:     component,
		Enabled:       false,
		InboundRules:  []model.NetworkPolicyRule{},
		OutboundRules: []model.NetworkPolicyRule{},
	}
}

func componentNetworkPolicyResponse(query model.ComponentNetworkPolicyQuery, component podIdentity, policyName string, enabled bool, inbound, outbound []model.NetworkPolicyRule) model.ComponentNetworkPolicy {
	return model.ComponentNetworkPolicy{
		TeamName:      fallback(query.TeamName, component.teamName),
		RegionName:    query.RegionName,
		ServiceAlias:  fallback(query.ServiceAlias, component.component),
		ServiceID:     fallback(component.serviceID, query.ServiceID),
		Component:     firstNonEmpty(component.component, query.ServiceAlias, query.ServiceID),
		Namespace:     component.namespace,
		PolicyName:    policyName,
		Enabled:       enabled,
		InboundRules:  normalizePolicyRules(inbound, "in"),
		OutboundRules: normalizePolicyRules(outbound, "out"),
	}
}

func managedNetworkPolicyName(component podIdentity) string {
	name := sanitizeKubernetesName(firstNonEmpty(component.serviceID, component.component, component.name))
	if name == "" {
		name = "component"
	}
	return networkPolicyNameBase + "-" + name
}

func buildComponentNetworkPolicy(query model.ComponentNetworkPolicyQuery, component podIdentity, policyName string, inbound, outbound []model.NetworkPolicyRule) *unstructured.Unstructured {
	labels := map[string]any{
		networkPolicyManaged: "true",
	}
	setStringIfNotEmpty(labels, "service_alias", component.component)
	setStringIfNotEmpty(labels, "service_id", component.serviceID)
	setStringIfNotEmpty(labels, "tenant_name", component.teamName)
	annotations := map[string]any{
		"rainbond-security-center.rainbond.io/team":          fallback(query.TeamName, component.teamName),
		"rainbond-security-center.rainbond.io/region":        query.RegionName,
		"rainbond-security-center.rainbond.io/service-alias": fallback(query.ServiceAlias, component.component),
		"rainbond-security-center.rainbond.io/service-id":    fallback(component.serviceID, query.ServiceID),
	}
	if rawRuleMeta := encodeNetworkPolicyRuleMetadata(inbound, outbound); rawRuleMeta != "" {
		annotations[networkPolicyRuleMeta] = rawRuleMeta
	}
	spec := map[string]any{
		"podSelector": podSelectorForComponent(component),
		"policyTypes": []any{"Ingress", "Egress"},
		"ingress":     buildNetworkPolicyPeers(inbound, "in"),
		"egress":      buildNetworkPolicyPeers(outbound, "out"),
	}
	return &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "networking.k8s.io/v1",
		"kind":       "NetworkPolicy",
		"metadata": map[string]any{
			"name":        policyName,
			"namespace":   component.namespace,
			"labels":      labels,
			"annotations": annotations,
		},
		"spec": spec,
	}}
}

func podSelectorForComponent(component podIdentity) map[string]any {
	switch {
	case component.serviceID != "":
		return map[string]any{"matchLabels": map[string]any{"service_id": component.serviceID}}
	case component.component != "":
		return map[string]any{"matchLabels": map[string]any{"service_alias": component.component}}
	default:
		return map[string]any{"matchLabels": map[string]any{"name": component.name}}
	}
}

func buildNetworkPolicyPeers(rules []model.NetworkPolicyRule, direction string) []any {
	items := make([]any, 0, len(rules))
	for _, rule := range normalizePolicyRules(rules, direction) {
		item := map[string]any{
			"ports": []any{map[string]any{"protocol": "TCP", "port": int64(rule.Port)}},
		}
		peers := []any{
			map[string]any{"podSelector": map[string]any{"matchLabels": map[string]any{"service_id": rule.Peer}}},
			map[string]any{"podSelector": map[string]any{"matchLabels": map[string]any{"service_alias": rule.Peer}}},
			map[string]any{"podSelector": map[string]any{"matchLabels": map[string]any{"component_alias": rule.Peer}}},
			map[string]any{"podSelector": map[string]any{"matchLabels": map[string]any{"name": rule.Peer}}},
			map[string]any{"podSelector": map[string]any{"matchLabels": map[string]any{"app.kubernetes.io/name": rule.Peer}}},
		}
		if direction == "in" {
			item["from"] = peers
		} else {
			item["to"] = peers
		}
		items = append(items, item)
	}
	return items
}

func parseManagedNetworkPolicyRules(policy *unstructured.Unstructured) ([]model.NetworkPolicyRule, []model.NetworkPolicyRule) {
	ingress, _, _ := unstructured.NestedSlice(policy.Object, "spec", "ingress")
	egress, _, _ := unstructured.NestedSlice(policy.Object, "spec", "egress")
	meta := decodeNetworkPolicyRuleMetadata(policy)
	return parseNetworkPolicyRuleItems(ingress, "in", meta), parseNetworkPolicyRuleItems(egress, "out", meta)
}

func parseNetworkPolicyRuleItems(items []any, direction string, meta map[string]networkPolicyRuleMetadata) []model.NetworkPolicyRule {
	rules := make([]model.NetworkPolicyRule, 0, len(items))
	for _, raw := range items {
		item, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		peer := extractNetworkPolicyPeer(item, direction)
		if peer == "" {
			continue
		}
		port := extractNetworkPolicyPort(item)
		key := networkPolicyRuleKey(direction, peer, port)
		rule := model.NetworkPolicyRule{
			ID:        key,
			Peer:      peer,
			Port:      port,
			Origin:    networkPolicyManual,
			Removable: true,
		}
		if itemMeta, ok := meta[key]; ok {
			if itemMeta.Origin != "" {
				rule.Origin = itemMeta.Origin
			}
			if itemMeta.Removable != nil {
				rule.Removable = *itemMeta.Removable
			}
		}
		rules = append(rules, rule)
	}
	return rules
}

func encodeNetworkPolicyRuleMetadata(inbound, outbound []model.NetworkPolicyRule) string {
	meta := map[string]networkPolicyRuleMetadata{}
	appendRuleMetadata(meta, "in", inbound)
	appendRuleMetadata(meta, "out", outbound)
	if len(meta) == 0 {
		return ""
	}
	raw, err := json.Marshal(meta)
	if err != nil {
		return ""
	}
	return string(raw)
}

func appendRuleMetadata(meta map[string]networkPolicyRuleMetadata, direction string, rules []model.NetworkPolicyRule) {
	for _, rule := range normalizePolicyRules(rules, direction) {
		removable := rule.Removable
		meta[networkPolicyRuleKey(direction, rule.Peer, rule.Port)] = networkPolicyRuleMetadata{
			Origin:    rule.Origin,
			Removable: &removable,
		}
	}
}

func decodeNetworkPolicyRuleMetadata(policy *unstructured.Unstructured) map[string]networkPolicyRuleMetadata {
	meta := map[string]networkPolicyRuleMetadata{}
	raw := policy.GetAnnotations()[networkPolicyRuleMeta]
	if raw == "" {
		return meta
	}
	if err := json.Unmarshal([]byte(raw), &meta); err != nil {
		return map[string]networkPolicyRuleMetadata{}
	}
	return meta
}

func networkPolicyRuleKey(direction, peer string, port int) string {
	return direction + "-" + sanitizeKubernetesName(peer) + "-" + fmt.Sprint(port)
}

func extractNetworkPolicyPeer(item map[string]any, direction string) string {
	field := "to"
	if direction == "in" {
		field = "from"
	}
	rawPeers, _ := item[field].([]any)
	for _, rawPeer := range rawPeers {
		peer, ok := rawPeer.(map[string]any)
		if !ok {
			continue
		}
		labels, _, _ := unstructured.NestedStringMap(peer, "podSelector", "matchLabels")
		for _, key := range []string{"service_id", "service_alias", "component_alias", "name", "app.kubernetes.io/name"} {
			if labels[key] != "" {
				return labels[key]
			}
		}
		expressions, _, _ := unstructured.NestedSlice(peer, "podSelector", "matchExpressions")
		for _, rawExpression := range expressions {
			expression, ok := rawExpression.(map[string]any)
			if !ok {
				continue
			}
			values, _ := expression["values"].([]any)
			if len(values) > 0 {
				if value, ok := values[0].(string); ok && value != "" {
					return value
				}
			}
		}
	}
	return ""
}

func extractNetworkPolicyPort(item map[string]any) int {
	rawPorts, _ := item["ports"].([]any)
	if len(rawPorts) == 0 {
		return 0
	}
	portItem, ok := rawPorts[0].(map[string]any)
	if !ok {
		return 0
	}
	switch value := portItem["port"].(type) {
	case int64:
		return int(value)
	case int:
		return value
	case float64:
		return int(value)
	default:
		return 0
	}
}

func validateNetworkPolicyRules(ruleSets ...[]model.NetworkPolicyRule) error {
	for _, rules := range ruleSets {
		for _, rule := range rules {
			if !validNetworkPolicyPeer(rule.Peer) {
				return fmt.Errorf("invalid network policy peer %q", rule.Peer)
			}
			if rule.Port <= 0 || rule.Port > 65535 {
				return fmt.Errorf("invalid network policy port %d", rule.Port)
			}
		}
	}
	return nil
}

func normalizePolicyRules(rules []model.NetworkPolicyRule, direction string) []model.NetworkPolicyRule {
	normalized := make([]model.NetworkPolicyRule, 0, len(rules))
	for _, rule := range rules {
		rule.Peer = strings.TrimSpace(rule.Peer)
		if rule.Peer == "" || rule.Port <= 0 {
			continue
		}
		if rule.ID == "" {
			rule.ID = networkPolicyRuleKey(direction, rule.Peer, rule.Port)
		}
		if rule.Origin == "" {
			rule.Origin = networkPolicyManual
			rule.Removable = true
		} else if rule.Origin == networkPolicyManual {
			rule.Removable = true
		}
		normalized = append(normalized, rule)
	}
	return normalized
}

func mergeDependencyNetworkPolicyRules(current, dependencies []model.NetworkPolicyRule, direction string) []model.NetworkPolicyRule {
	merged := make([]model.NetworkPolicyRule, 0, len(current)+len(dependencies))
	seen := make(map[string]struct{}, len(current)+len(dependencies))
	for _, rule := range normalizeDependencyNetworkPolicyRules(dependencies, direction) {
		key := networkPolicyRuleKey(direction, rule.Peer, rule.Port)
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		merged = append(merged, rule)
	}
	for _, rule := range normalizePolicyRules(current, direction) {
		if isDependencyNetworkPolicyRule(rule) {
			continue
		}
		key := networkPolicyRuleKey(direction, rule.Peer, rule.Port)
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		merged = append(merged, rule)
	}
	return merged
}

func normalizeDependencyNetworkPolicyRules(rules []model.NetworkPolicyRule, direction string) []model.NetworkPolicyRule {
	dependencies := make([]model.NetworkPolicyRule, 0, len(rules))
	for _, rule := range rules {
		rule.Origin = networkPolicyAutomatic
		rule.Removable = false
		dependencies = append(dependencies, rule)
	}
	return normalizePolicyRules(dependencies, direction)
}

func isDependencyNetworkPolicyRule(rule model.NetworkPolicyRule) bool {
	return strings.TrimSpace(rule.Origin) == networkPolicyAutomatic
}

func validNetworkPolicyPeer(peer string) bool {
	peer = strings.TrimSpace(peer)
	if peer == "" || len(peer) > 63 {
		return false
	}
	for _, char := range peer {
		if (char >= 'a' && char <= 'z') || (char >= '0' && char <= '9') || char == '-' || char == '.' || char == '_' {
			continue
		}
		return false
	}
	return isLowerAlphaNumeric(peer[0]) && isLowerAlphaNumeric(peer[len(peer)-1])
}

func isLowerAlphaNumeric(value byte) bool {
	return (value >= 'a' && value <= 'z') || (value >= '0' && value <= '9')
}

func sanitizeKubernetesName(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	var builder strings.Builder
	lastDash := false
	for _, char := range value {
		valid := (char >= 'a' && char <= 'z') || (char >= '0' && char <= '9')
		if valid {
			builder.WriteRune(char)
			lastDash = false
			continue
		}
		if !lastDash {
			builder.WriteRune('-')
			lastDash = true
		}
	}
	name := strings.Trim(builder.String(), "-")
	if len(name) > 50 {
		name = strings.Trim(name[:50], "-")
	}
	return name
}

func (s *TrivySecurityService) StartScan(ctx context.Context, req model.ScanRequest) (model.ScanTask, error) {
	select {
	case <-ctx.Done():
		return model.ScanTask{}, ctx.Err()
	default:
	}
	scope := strings.TrimSpace(req.Scope)
	if scope == "" {
		scope = "global"
	}
	startedAt := time.Now().Format("2006-01-02 15:04:05")
	if scope == "component" {
		query := model.ComponentReportQuery{
			TeamName:     strings.TrimSpace(req.TeamName),
			Namespace:    strings.TrimSpace(req.Namespace),
			RegionName:   strings.TrimSpace(req.RegionName),
			ServiceAlias: strings.TrimSpace(req.ServiceAlias),
			ServiceID:    strings.TrimSpace(req.ServiceID),
		}
		if query.ServiceAlias == "" && query.ServiceID == "" {
			return model.ScanTask{}, fmt.Errorf("component scan requires service_alias or service_id")
		}
		s.clearReportCache()
		s.startComponentTrivyReportReset(query)
		componentID := sanitizeKubernetesName(firstNonEmpty(query.ServiceID, query.ServiceAlias, query.TeamName))
		if componentID == "" {
			componentID = "component"
		}
		return model.ScanTask{
			ScanID:    "trivy-component-" + componentID + "-" + time.Now().Format("20060102150405"),
			Scope:     scope,
			Status:    "triggered",
			StartedAt: startedAt,
		}, nil
	}
	if scanID, ok := s.activeScanID(); ok {
		return model.ScanTask{
			ScanID:    scanID,
			Scope:     scope,
			Status:    "running",
			StartedAt: startedAt,
		}, nil
	}
	reports, err := s.listVulnerabilityReportsFresh(ctx)
	if err != nil {
		return model.ScanTask{}, err
	}
	scanID := "trivy-sync-" + time.Now().Format("20060102150405")
	s.beginGlobalScan(scanID, reports)
	s.clearReportCache()
	s.startTrivyReportReset(scanResetContext(ctx), scanID)
	return model.ScanTask{
		ScanID:    scanID,
		Scope:     scope,
		Status:    "triggered",
		StartedAt: startedAt,
	}, nil
}

func scanResetContext(ctx context.Context) context.Context {
	resetCtx := context.Background()
	if scope, ok := TeamScopeFromContext(ctx); ok {
		resetCtx = WithTeamScope(resetCtx, scope)
	}
	return resetCtx
}

func (s *TrivySecurityService) startTrivyReportReset(parentCtx context.Context, scanID string) {
	go func() {
		if parentCtx == nil {
			parentCtx = context.Background()
		}
		ctx, cancel := context.WithTimeout(parentCtx, trivyReportResetTTL)
		defer cancel()
		if err := s.resetTrivyReports(ctx); err != nil {
			log.Printf("reset trivy reports for rescan failed: %v", err)
			previous := s.activeScanSnapshot()
			s.failGlobalScan(scanID, "重扫提交失败，保留上次报告；请检查扫描服务后重试")
			if previous != nil {
				s.storeCachedReports(previous.previousReports)
			}
			return
		}
		s.clearReportCache()
		s.monitorGlobalScan(parentCtx, scanID)
	}()
}

func (s *TrivySecurityService) monitorGlobalScan(ctx context.Context, scanID string) {
	interval := s.scanMonitorInterval
	if interval <= 0 {
		interval = trivyScanMonitorPeriod
	}
	for {
		timer := time.NewTimer(interval)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}

		activeScanID, active := s.activeScanID()
		if !active || activeScanID != scanID {
			return
		}
		if _, err := s.GetPlatformReport(WithReportRefresh(ctx)); err != nil {
			log.Printf("monitor global Trivy scan %s: %v", scanID, err)
		}
	}
}

func (s *TrivySecurityService) startComponentTrivyReportReset(query model.ComponentReportQuery) {
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), trivyReportResetTTL)
		defer cancel()
		if err := s.resetComponentTrivyReports(ctx, query); err != nil {
			log.Printf("reset component trivy reports for rescan failed: %v", err)
		}
		s.clearReportCache()
	}()
}

func (s *TrivySecurityService) ListScanHistory(ctx context.Context) (model.ScanHistory, error) {
	items, err := s.store.List(ctx)
	if err != nil {
		return model.ScanHistory{}, err
	}
	report, err := s.GetPlatformReport(ctx)
	if err != nil {
		if len(items) > 0 {
			return model.ScanHistory{Items: items}, nil
		}
		return model.ScanHistory{}, err
	}
	return model.ScanHistory{Items: mergeLatestObservedScan(items, report, s.opts.HistoryLimit)}, nil
}

func (s *TrivySecurityService) GetConfig(ctx context.Context) (model.SecurityConfig, error) {
	return s.config.Get(ctx)
}

func (s *TrivySecurityService) UpdateConfig(ctx context.Context, config model.SecurityConfig) (model.SecurityConfig, error) {
	return s.config.Update(ctx, config)
}

type reportSnapshotKey struct{}

// SnapshotContext pins the report set for every read and page in one export.
func (s *TrivySecurityService) SnapshotContext(ctx context.Context) (context.Context, error) {
	reports, err := s.listVulnerabilityReports(ctx)
	if err != nil {
		return nil, err
	}
	return context.WithValue(ctx, reportSnapshotKey{}, cloneTrivyReports(reports)), nil
}

func excludedSecurityNamespace(namespace string) bool {
	switch namespace {
	case "rbd-plugins", "rbd-system", "kube-system", "kube-public", "kube-node-lease":
		return true
	}
	return false
}

func (s *TrivySecurityService) listIssueData(ctx context.Context) ([]model.SecurityIssue, []trivyReport, error) {
	reports, pinned := ctx.Value(reportSnapshotKey{}).([]trivyReport)
	var err error
	if !pinned {
		reports, err = s.listVulnerabilityReports(ctx)
	}
	if err != nil {
		return nil, nil, err
	}
	if scope, ok := TeamScopeFromContext(ctx); ok {
		reports = applyTeamScope(reports, scope)
	}
	scoped := make([]trivyReport, 0, len(reports))
	for _, report := range reports {
		if !excludedSecurityNamespace(report.namespace) {
			scoped = append(scoped, report)
		}
	}
	return s.issuesFromReports(scoped), scoped, nil
}

func (s *TrivySecurityService) issuesFromReports(reports []trivyReport) []model.SecurityIssue {
	issues := make([]model.SecurityIssue, 0)
	for _, report := range reports {
		reportTime := ""
		if !report.updatedAt.IsZero() {
			reportTime = report.updatedAt.UTC().Format(time.RFC3339Nano)
		}
		for _, finding := range report.findings {
			severity := normalizeSeverity(finding.severity)
			if severity == "" {
				continue
			}
			issues = append(issues, model.SecurityIssue{
				Evidence:             []model.ReportEvidence{{Namespace: report.namespace, ReportName: report.name, ReportType: report.reportType, UpdatedAt: reportTime, ImageDigest: report.imageDigest, ResourceStatus: fallback(report.resourceStatus, "未确认"), InstalledVersion: finding.installedVersion, FixedVersion: finding.fixedVersion}},
				ID:                   stableIssueID(report, finding),
				CVE:                  fallback(finding.id, finding.title),
				PackageName:          finding.category,
				IssueType:            issueTypeForCategory(finding.category),
				Image:                report.image,
				TeamName:             report.teamName,
				TeamDisplayName:      fallbackTeamDisplayName(report.teamDisplayName, report.teamName),
				RegionName:           s.regionName(),
				Severity:             severity,
				Count:                1,
				Component:            report.component,
				ComponentDisplayName: fallback(report.componentDisplayName, report.component),
				ResourceName:         fallback(report.resourceName, report.component),
				ResourceKind:         report.resourceKind,
				K8sResourceName:      report.k8sResourceName,
				AppID:                report.appID,
				ServiceID:            report.serviceID,
				Title:                finding.title,
				Description:          finding.description,
				InstalledVersion:     finding.installedVersion,
				FixedVersion:         finding.fixedVersion,
				PrimaryURL:           finding.primaryURL,
				Suggestion:           finding.suggestion,
				ImageVerification:    cloneImageVerification(report.imageVerification),
			})
		}
	}
	return mergeSecurityIssues(issues)
}

func filterComponentReports(reports []trivyReport, query model.ComponentReportQuery) []trivyReport {
	matched := make([]trivyReport, 0)
	componentQuery := strings.ToLower(strings.TrimSpace(query.ServiceAlias))
	serviceIDQuery := strings.TrimSpace(query.ServiceID)
	for _, report := range reports {
		if !componentReportScopeMatches(report, query) {
			continue
		}
		if serviceIDQuery != "" && report.serviceID != serviceIDQuery {
			continue
		}
		if serviceIDQuery == "" && componentQuery != "" && !reportMatchesComponentAlias(report, componentQuery) {
			continue
		}
		matched = append(matched, report)
	}
	return matched
}

func componentReportScopeMatches(report trivyReport, query model.ComponentReportQuery) bool {
	teamName := strings.TrimSpace(query.TeamName)
	namespace := strings.TrimSpace(query.Namespace)
	if namespace != "" {
		return report.namespace == namespace
	}
	return teamName == "" || report.teamName == teamName
}

func componentScanCoverage(reports []trivyReport) (bool, bool) {
	imageScanned := false
	runtimeScanned := false
	for _, report := range reports {
		switch report.reportType {
		case issueTypeImage:
			imageScanned = true
		case issueTypeRuntime:
			runtimeScanned = true
		}
	}
	return imageScanned, runtimeScanned
}

func applyTeamScope(reports []trivyReport, scope model.TeamScope) []trivyReport {
	scope = normalizeTeamScope(scope)
	if len(scope.Teams) == 0 {
		if scope.Strict {
			return nil
		}
		return reports
	}
	byNamespace := make(map[string]model.TeamIdentity, len(scope.Teams))
	for _, team := range scope.Teams {
		byNamespace[team.Namespace] = team
	}
	filtered := make([]trivyReport, 0, len(reports))
	for _, report := range reports {
		if strings.TrimSpace(report.namespace) == "" {
			continue
		}
		team, ok := byNamespace[report.namespace]
		if !ok {
			continue
		}
		report.teamName = team.TeamName
		report.teamDisplayName = teamDisplayName(team)
		filtered = append(filtered, report)
	}
	return filtered
}

func filterComponentScanReports(reports []trivyReport, query model.ComponentReportQuery) []trivyReport {
	if strings.TrimSpace(query.ServiceID) != "" {
		matched := filterComponentReports(reports, query)
		if len(matched) > 0 {
			return matched
		}
	}
	fallbackQuery := componentAliasFallbackQuery(query)
	return filterComponentReports(reports, fallbackQuery)
}

type namespacedTrivyReportParser struct {
	gvr   schema.GroupVersionResource
	parse func(*unstructured.Unstructured, string) trivyReport
}

func (s *TrivySecurityService) resetTrivyReports(ctx context.Context) error {
	scopedNamespaces := teamScopeNamespaces(ctx)
	for _, gvr := range []schema.GroupVersionResource{
		vulnerabilityReportGVR,
		configAuditReportGVR,
		exposedSecretReportGVR,
		rbacAssessmentReportGVR,
		infraAssessmentReportGVR,
		clusterVulnerabilityReportGVR,
		clusterConfigAuditReportGVR,
		clusterRBACAssessmentReportGVR,
		clusterInfraAssessmentReportGVR,
	} {
		list, err := s.client.Resource(gvr).Namespace(metav1.NamespaceAll).List(ctx, metav1.ListOptions{})
		if apierrors.IsNotFound(err) {
			continue
		}
		if err != nil {
			return fmt.Errorf("list trivy reports for rescan %s: %w", gvr.Resource, err)
		}
		for i := range list.Items {
			item := &list.Items[i]
			if item.GetName() == "" {
				continue
			}
			if !trivyReportInScope(item, scopedNamespaces) {
				continue
			}
			var err error
			if item.GetNamespace() != "" {
				err = s.client.Resource(gvr).Namespace(item.GetNamespace()).Delete(ctx, item.GetName(), metav1.DeleteOptions{})
			} else {
				err = s.client.Resource(gvr).Delete(ctx, item.GetName(), metav1.DeleteOptions{})
			}
			if err != nil && !apierrors.IsNotFound(err) {
				return fmt.Errorf("delete trivy report %s/%s %s: %w", item.GetNamespace(), item.GetName(), gvr.Resource, err)
			}
		}
	}
	return nil
}

func teamScopeNamespaces(ctx context.Context) map[string]struct{} {
	scope, ok := TeamScopeFromContext(ctx)
	if !ok {
		return nil
	}
	namespaces := make(map[string]struct{}, len(scope.Teams))
	for _, team := range normalizeTeamScope(scope).Teams {
		namespaces[team.Namespace] = struct{}{}
	}
	return namespaces
}

func trivyReportInScope(item *unstructured.Unstructured, namespaces map[string]struct{}) bool {
	if excludedSecurityNamespace(item.GetNamespace()) {
		return false
	}
	if namespaces == nil {
		return true
	}
	namespace := strings.TrimSpace(item.GetNamespace())
	if namespace == "" {
		return false
	}
	_, ok := namespaces[namespace]
	return ok
}

func (s *TrivySecurityService) resetComponentTrivyReports(ctx context.Context, query model.ComponentReportQuery) error {
	identitiesByNamespace := s.listReportIdentities(ctx)
	for _, parser := range []namespacedTrivyReportParser{
		{gvr: vulnerabilityReportGVR, parse: parseVulnerabilityReport},
		{gvr: configAuditReportGVR, parse: parseConfigAuditReport},
		{gvr: exposedSecretReportGVR, parse: parseExposedSecretReport},
		{gvr: rbacAssessmentReportGVR, parse: parseRBACAssessmentReport},
		{gvr: infraAssessmentReportGVR, parse: parseInfraAssessmentReport},
	} {
		list, err := s.client.Resource(parser.gvr).Namespace(metav1.NamespaceAll).List(ctx, metav1.ListOptions{})
		if apierrors.IsNotFound(err) {
			continue
		}
		if err != nil {
			return fmt.Errorf("list trivy reports for component rescan %s: %w", parser.gvr.Resource, err)
		}
		reports := make([]trivyReport, 0, len(list.Items))
		for i := range list.Items {
			report := parser.parse(&list.Items[i], s.regionName())
			if report.name == "" {
				continue
			}
			enrichReportFromPods(&report, identitiesByNamespace[report.namespace])
			reports = append(reports, report)
		}
		for _, report := range filterComponentScanReports(reports, query) {
			var err error
			if report.namespace != "" {
				err = s.client.Resource(parser.gvr).Namespace(report.namespace).Delete(ctx, report.name, metav1.DeleteOptions{})
			} else {
				err = s.client.Resource(parser.gvr).Delete(ctx, report.name, metav1.DeleteOptions{})
			}
			if err != nil && !apierrors.IsNotFound(err) {
				return fmt.Errorf("delete component trivy report %s/%s %s: %w", report.namespace, report.name, parser.gvr.Resource, err)
			}
		}
	}
	return nil
}

func (s *TrivySecurityService) listVulnerabilityReports(ctx context.Context) ([]trivyReport, error) {
	if reports, handled, err := s.reportsForActiveScan(ctx); handled || err != nil {
		return reports, err
	}
	if reportRefreshFromContext(ctx) {
		return s.loadFreshReports(ctx, true)
	}
	if reports, ok, fresh := s.cachedReports(); ok && fresh {
		return reports, nil
	}
	return s.loadFreshReports(ctx, false)
}

func (s *TrivySecurityService) loadFreshReports(ctx context.Context, force bool) ([]trivyReport, error) {
	s.cacheMu.Lock()
	if !force && !s.reportCache.expiresAt.IsZero() && time.Now().Before(s.reportCache.expiresAt) {
		reports := cloneTrivyReports(s.reportCache.reports)
		s.cacheMu.Unlock()
		return reports, nil
	}
	if load := s.reportLoad; load != nil {
		s.cacheMu.Unlock()
		select {
		case <-load.done:
			return cloneTrivyReports(load.reports), load.err
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	load := &trivyReportLoad{
		done:       make(chan struct{}),
		cacheEpoch: s.cacheEpoch,
	}
	s.reportLoad = load
	s.cacheMu.Unlock()

	loadCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
	go func() {
		defer cancel()
		reports, err := s.listVulnerabilityReportsFresh(loadCtx)
		s.finishReportLoad(load, reports, err)
	}()
	select {
	case <-load.done:
		return cloneTrivyReports(load.reports), load.err
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (s *TrivySecurityService) finishReportLoad(load *trivyReportLoad, reports []trivyReport, err error) {
	s.cacheMu.Lock()
	defer s.cacheMu.Unlock()
	load.err = err
	if err == nil {
		load.reports = cloneTrivyReports(reports)
	}
	if err == nil && load.cacheEpoch == s.cacheEpoch {
		s.reportCache = trivyReportCache{
			reports:   cloneTrivyReports(reports),
			expiresAt: time.Now().Add(trivyReportCacheTTL),
		}
	}
	if s.reportLoad == load {
		s.reportLoad = nil
	}
	close(load.done)
}

func (s *TrivySecurityService) beginGlobalScan(scanID string, previousReports []trivyReport) {
	s.scanMu.Lock()
	defer s.scanMu.Unlock()
	s.scanFailure = ""
	s.activeScan = &trivyScanState{
		scanID:          scanID,
		startedAt:       time.Now(),
		previousReports: cloneTrivyReports(previousReports),
	}
}

func (s *TrivySecurityService) activeScanID() (string, bool) {
	s.scanMu.Lock()
	defer s.scanMu.Unlock()
	if s.activeScan == nil {
		return "", false
	}
	return s.activeScan.scanID, true
}

func (s *TrivySecurityService) scanInProgress() bool {
	s.scanMu.Lock()
	defer s.scanMu.Unlock()
	return s.activeScan != nil
}

func (s *TrivySecurityService) reportsForActiveScan(ctx context.Context) ([]trivyReport, bool, error) {
	state := s.activeScanSnapshot()
	if state == nil {
		return nil, false, nil
	}
	if time.Since(state.startedAt) > trivyScanTimeout {
		s.failGlobalScan(state.scanID, "本轮扫描超时，保留上次报告；请检查扫描任务后重试")
		s.storeCachedReports(state.previousReports)
		return cloneTrivyReports(state.previousReports), true, nil
	}
	if !reportRefreshFromContext(ctx) {
		return cloneTrivyReports(state.previousReports), true, nil
	}

	reports, err := s.listVulnerabilityReportsFresh(ctx)
	if err != nil {
		return nil, true, err
	}
	scanWorkActive, err := s.hasActiveTrivyScanWork(ctx)
	if err != nil {
		return nil, true, err
	}
	stabilityReports := reportsForTeamScope(ctx, reports)
	reports, complete := s.updateActiveScanCandidateWithSignature(
		reports,
		trivyReportsSignature(stabilityReports),
		scanWorkActive,
	)
	if complete {
		s.storeCachedReports(reports)
		s.recordStableScanHistory(ctx, reports)
		return reports, true, nil
	}
	return reports, true, nil
}

func (s *TrivySecurityService) failGlobalScan(scanID, message string) {
	s.scanMu.Lock()
	defer s.scanMu.Unlock()
	if s.activeScan != nil && s.activeScan.scanID == scanID {
		s.activeScan = nil
		s.scanFailure = message
	}
}

func (s *TrivySecurityService) activeScanSnapshot() *trivyScanState {
	s.scanMu.Lock()
	defer s.scanMu.Unlock()
	if s.activeScan == nil {
		return nil
	}
	state := *s.activeScan
	state.previousReports = cloneTrivyReports(s.activeScan.previousReports)
	state.candidateReports = cloneTrivyReports(s.activeScan.candidateReports)
	return &state
}

func (s *TrivySecurityService) updateActiveScanCandidate(candidate []trivyReport, scanWorkActive bool) ([]trivyReport, bool) {
	return s.updateActiveScanCandidateWithSignature(candidate, trivyReportsSignature(candidate), scanWorkActive)
}

func (s *TrivySecurityService) updateActiveScanCandidateWithSignature(candidate []trivyReport, signature string, scanWorkActive bool) ([]trivyReport, bool) {
	s.scanMu.Lock()
	defer s.scanMu.Unlock()
	if s.activeScan == nil {
		return cloneTrivyReports(candidate), true
	}

	state := s.activeScan
	if scanWorkActive {
		if state.candidateSignature != signature {
			state.candidateSignature = signature
			state.candidateStableCount = 0
		}
		state.candidateReports = cloneTrivyReports(candidate)
		return cloneTrivyReports(state.previousReports), false
	}

	if state.candidateSignature == signature {
		state.candidateStableCount++
	} else {
		state.candidateSignature = signature
		state.candidateStableCount = 1
	}
	state.candidateReports = cloneTrivyReports(candidate)
	if state.candidateStableCount < trivyReportStableHits {
		return cloneTrivyReports(state.previousReports), false
	}

	finalReports := cloneTrivyReports(state.candidateReports)
	if len(finalReports) == 0 {
		// Silence can mean scheduling or download failure. Keep the previous snapshot
		// visibly in progress; empty observations do not establish scan completion.
		return cloneTrivyReports(state.previousReports), false
	}
	s.activeScan = nil
	return finalReports, true
}

func (s *TrivySecurityService) hasActiveTrivyScanWork(ctx context.Context) (bool, error) {
	scopedNamespaces := teamScopeNamespaces(ctx)
	jobs, err := s.client.Resource(jobGVR).Namespace(metav1.NamespaceAll).List(ctx, metav1.ListOptions{
		LabelSelector: trivyScanLabelSelector,
	})
	if err != nil && !apierrors.IsNotFound(err) {
		return false, fmt.Errorf("list Trivy scan jobs: %w", err)
	}
	if err == nil {
		for index := range jobs.Items {
			if trivyScanWorkInScope(&jobs.Items[index], scopedNamespaces) && trivyScanJobActive(&jobs.Items[index]) {
				return true, nil
			}
		}
	}

	pods, err := s.client.Resource(podGVR).Namespace(metav1.NamespaceAll).List(ctx, metav1.ListOptions{
		LabelSelector: trivyScanLabelSelector,
	})
	if err != nil && !apierrors.IsNotFound(err) {
		return false, fmt.Errorf("list Trivy scan pods: %w", err)
	}
	if err == nil {
		for index := range pods.Items {
			if trivyScanWorkInScope(&pods.Items[index], scopedNamespaces) && trivyScanPodActive(&pods.Items[index]) {
				return true, nil
			}
		}
	}
	return false, nil
}

func reportsForTeamScope(ctx context.Context, reports []trivyReport) []trivyReport {
	if scope, ok := TeamScopeFromContext(ctx); ok {
		return applyTeamScope(reports, scope)
	}
	return reports
}

func trivyScanWorkInScope(item *unstructured.Unstructured, namespaces map[string]struct{}) bool {
	if namespaces == nil {
		return true
	}
	targetNamespace := strings.TrimSpace(item.GetLabels()["trivy-operator.resource.namespace"])
	_, ok := namespaces[targetNamespace]
	return ok
}

func trivyScanJobActive(job *unstructured.Unstructured) bool {
	if job == nil || job.GetDeletionTimestamp() != nil {
		return false
	}
	active, _, _ := unstructured.NestedInt64(job.Object, "status", "active")
	if active > 0 {
		return true
	}
	succeeded, _, _ := unstructured.NestedInt64(job.Object, "status", "succeeded")
	failed, _, _ := unstructured.NestedInt64(job.Object, "status", "failed")
	return succeeded == 0 && failed == 0
}

func trivyScanPodActive(pod *unstructured.Unstructured) bool {
	if pod == nil || pod.GetDeletionTimestamp() != nil {
		return false
	}
	phase, _, _ := unstructured.NestedString(pod.Object, "status", "phase")
	switch strings.ToLower(strings.TrimSpace(phase)) {
	case "succeeded", "failed":
		return false
	default:
		return true
	}
}

func (s *TrivySecurityService) recordStableScanHistory(ctx context.Context, reports []trivyReport) {
	scopedReports := reports
	if scope, ok := TeamScopeFromContext(ctx); ok {
		scopedReports = applyTeamScope(scopedReports, scope)
	}
	issues := s.issuesFromReports(scopedReports)
	report, err := s.buildPlatformReport(ctx, issues, scopedReports)
	if err != nil {
		return
	}
	_ = s.recordScanHistory(ctx, report)
}

func (s *TrivySecurityService) listVulnerabilityReportsFresh(ctx context.Context) ([]trivyReport, error) {
	identitiesByNamespace := s.listReportIdentities(ctx)
	parsers := []namespacedTrivyReportParser{
		{gvr: vulnerabilityReportGVR, parse: parseVulnerabilityReport},
		{gvr: configAuditReportGVR, parse: parseConfigAuditReport},
		{gvr: exposedSecretReportGVR, parse: parseExposedSecretReport},
		{gvr: rbacAssessmentReportGVR, parse: parseRBACAssessmentReport},
		{gvr: infraAssessmentReportGVR, parse: parseInfraAssessmentReport},
		{gvr: clusterVulnerabilityReportGVR, parse: parseClusterVulnerabilityReport},
		{gvr: clusterConfigAuditReportGVR, parse: parseClusterConfigAuditReport},
		{gvr: clusterRBACAssessmentReportGVR, parse: parseClusterRBACAssessmentReport},
		{gvr: clusterInfraAssessmentReportGVR, parse: parseClusterInfraAssessmentReport},
	}
	results := make([][]trivyReport, len(parsers))
	errs := make([]error, len(parsers))
	var waitGroup sync.WaitGroup
	for index, parser := range parsers {
		waitGroup.Add(1)
		go func(index int, parser namespacedTrivyReportParser) {
			defer waitGroup.Done()
			results[index], errs[index] = s.listTypedReports(ctx, parser.gvr, parser.parse, identitiesByNamespace)
		}(index, parser)
	}
	waitGroup.Wait()

	reports := make([]trivyReport, 0)
	for index := range parsers {
		if errs[index] != nil {
			return nil, errs[index]
		}
		reports = append(reports, results[index]...)
	}
	return reports, nil
}

func (s *TrivySecurityService) cachedReports() ([]trivyReport, bool, bool) {
	s.cacheMu.Lock()
	defer s.cacheMu.Unlock()
	if s.reportCache.expiresAt.IsZero() {
		return nil, false, false
	}
	return cloneTrivyReports(s.reportCache.reports), true, time.Now().Before(s.reportCache.expiresAt)
}

func (s *TrivySecurityService) storeCachedReports(reports []trivyReport) {
	s.cacheMu.Lock()
	defer s.cacheMu.Unlock()
	s.reportCache = trivyReportCache{
		reports:   cloneTrivyReports(reports),
		expiresAt: time.Now().Add(trivyReportCacheTTL),
	}
}

func (s *TrivySecurityService) clearReportCache() {
	s.cacheMu.Lock()
	defer s.cacheMu.Unlock()
	s.cacheEpoch++
	s.reportCache = trivyReportCache{}
	s.reportLoad = nil
}

func cloneTrivyReports(reports []trivyReport) []trivyReport {
	cloned := make([]trivyReport, len(reports))
	for index, report := range reports {
		cloned[index] = report
		if len(report.findings) > 0 {
			cloned[index].findings = append([]trivyFinding(nil), report.findings...)
		}
	}
	return cloned
}

func trivyReportsSignature(reports []trivyReport) string {
	if len(reports) == 0 {
		return ""
	}
	parts := make([]string, 0, len(reports))
	for _, report := range reports {
		parts = append(parts, strings.Join([]string{
			report.namespace,
			report.name,
			report.resourceName,
			report.component,
			report.serviceID,
			report.image,
			report.updatedAt.UTC().Format(time.RFC3339Nano),
			fmt.Sprint(report.summary.Critical),
			fmt.Sprint(report.summary.High),
			fmt.Sprint(report.summary.Medium),
			fmt.Sprint(report.summary.Low),
			fmt.Sprint(len(report.findings)),
			report.imageDigest,
			report.resourceStatus,
			fmt.Sprintf("%+v", report.findings),
			fmt.Sprintf("%+v", report.imageVerification),
		}, "\x1f"))
	}
	sort.Strings(parts)
	return strings.Join(parts, "\x1e")
}

func (s *TrivySecurityService) listTypedReports(ctx context.Context, gvr schema.GroupVersionResource, parser func(*unstructured.Unstructured, string) trivyReport, identitiesByNamespace map[string][]podIdentity) ([]trivyReport, error) {
	list, err := s.client.Resource(gvr).Namespace(metav1.NamespaceAll).List(ctx, metav1.ListOptions{})
	if apierrors.IsNotFound(err) {
		return []trivyReport{}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("list trivy %s: %w", gvr.Resource, err)
	}
	reports := make([]trivyReport, 0, len(list.Items))
	for i := range list.Items {
		report := parser(&list.Items[i], s.regionName())
		enrichReportFromPods(&report, identitiesByNamespace[report.namespace])
		report.resourceStatus = "未确认（可能为历史资源或读取受限）"
		for _, identity := range identitiesByNamespace[report.namespace] {
			if identity.name == report.resourceName && strings.EqualFold(identity.resourceKind, report.resourceKind) {
				report.resourceStatus = fallback(identity.phase, "资源存在（状态未知）")
				break
			}
		}
		reports = append(reports, report)
	}
	return reports, nil
}

func (s *TrivySecurityService) listReportIdentities(ctx context.Context) map[string][]podIdentity {
	var podsByNamespace map[string][]podIdentity
	var workloadsByNamespace map[string][]podIdentity
	var resourcesByNamespace map[string][]podIdentity
	var waitGroup sync.WaitGroup
	waitGroup.Add(3)
	go func() {
		defer waitGroup.Done()
		podsByNamespace, _ = s.listPodIdentities(ctx)
	}()
	go func() {
		defer waitGroup.Done()
		workloadsByNamespace, _ = s.listWorkloadIdentities(ctx)
	}()
	go func() {
		defer waitGroup.Done()
		resourcesByNamespace, _ = s.listResourceIdentities(ctx)
	}()
	waitGroup.Wait()
	return mergePodIdentities(podsByNamespace, workloadsByNamespace, resourcesByNamespace)
}

func (s *TrivySecurityService) listPodIdentities(ctx context.Context) (map[string][]podIdentity, error) {
	list, err := s.client.Resource(podGVR).Namespace(metav1.NamespaceAll).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, fmt.Errorf("list pods for rainbond metadata: %w", err)
	}

	result := make(map[string][]podIdentity)
	for i := range list.Items {
		item := parsePodIdentity(&list.Items[i])
		if len(item.images) == 0 {
			continue
		}
		result[item.namespace] = append(result[item.namespace], item)
	}
	return result, nil
}

func (s *TrivySecurityService) listWorkloadIdentities(ctx context.Context) (map[string][]podIdentity, error) {
	return s.listIdentitiesFromSources(ctx, workloadIdentitySources, parseWorkloadIdentity)
}

func (s *TrivySecurityService) listResourceIdentities(ctx context.Context) (map[string][]podIdentity, error) {
	return s.listIdentitiesFromSources(ctx, resourceIdentitySources, parseResourceIdentity)
}

func (s *TrivySecurityService) listIdentitiesFromSources(ctx context.Context, sources []resourceIdentitySource, parser func(*unstructured.Unstructured, string) podIdentity) (map[string][]podIdentity, error) {
	result := make(map[string][]podIdentity)
	type identityResult struct {
		items []podIdentity
		err   error
	}
	results := make([]identityResult, len(sources))
	var waitGroup sync.WaitGroup
	for index, source := range sources {
		waitGroup.Add(1)
		go func(index int, source resourceIdentitySource) {
			defer waitGroup.Done()
			list, err := s.client.Resource(source.gvr).Namespace(metav1.NamespaceAll).List(ctx, metav1.ListOptions{})
			if apierrors.IsNotFound(err) {
				return
			}
			if err != nil {
				results[index].err = fmt.Errorf("list %s for rainbond metadata: %w", source.gvr.Resource, err)
				return
			}
			items := make([]podIdentity, 0, len(list.Items))
			for itemIndex := range list.Items {
				item := parser(&list.Items[itemIndex], source.kind)
				if item.name != "" {
					items = append(items, item)
				}
			}
			results[index].items = items
		}(index, source)
	}
	waitGroup.Wait()

	var firstErr error
	for _, sourceResult := range results {
		if sourceResult.err != nil {
			if firstErr == nil {
				firstErr = sourceResult.err
			}
			continue
		}
		for _, item := range sourceResult.items {
			result[item.namespace] = append(result[item.namespace], item)
		}
	}
	return result, firstErr
}

func mergePodIdentities(groups ...map[string][]podIdentity) map[string][]podIdentity {
	result := make(map[string][]podIdentity)
	for _, group := range groups {
		for namespace, identities := range group {
			result[namespace] = append(result[namespace], identities...)
		}
	}
	return result
}

func (s *TrivySecurityService) countNetworkPolicies(ctx context.Context) (int, error) {
	list, err := s.client.Resource(networkPolicyGVR).Namespace(metav1.NamespaceAll).List(ctx, metav1.ListOptions{})
	if err != nil {
		return 0, fmt.Errorf("list network policies: %w", err)
	}
	namespaces := teamScopeNamespaces(ctx)
	count := 0
	for _, item := range list.Items {
		if excludedSecurityNamespace(item.GetNamespace()) {
			continue
		}
		if namespaces != nil {
			if _, ok := namespaces[item.GetNamespace()]; !ok {
				continue
			}
		}
		count++
	}
	return count, nil
}

func parseVulnerabilityReport(item *unstructured.Unstructured, regionName string) trivyReport {
	labels := item.GetLabels()
	annotations := item.GetAnnotations()
	repository, _, _ := unstructured.NestedString(item.Object, "report", "artifact", "repository")
	tag, _, _ := unstructured.NestedString(item.Object, "report", "artifact", "tag")
	digest, _, _ := unstructured.NestedString(item.Object, "report", "artifact", "digest")
	image := repository
	if tag != "" {
		image = repository + ":" + tag
	}

	component := firstNonEmpty(
		labels["service_alias"],
		labels["service_id"],
		labels["app.kubernetes.io/name"],
		labels["trivy-operator.resource.name"],
		componentFromReportName(item.GetName()),
		componentFromImage(repository),
	)

	report := trivyReport{
		namespace:    item.GetNamespace(),
		resourceName: labels["trivy-operator.resource.name"],
		resourceKind: labels["trivy-operator.resource.kind"],
		teamName: firstNonEmpty(
			labels["tenant_name"],
			labels["team_name"],
			labels["tenant_alias"],
			labels["tenant_id"],
			item.GetNamespace(),
		),
		name:      item.GetName(),
		component: component,
		componentDisplayName: componentDisplayNameFromMetadata(labels, annotations,
			component,
		),
		appID:       appIDFromLabels(labels),
		serviceID:   labels["service_id"],
		image:       image,
		imageDigest: digest,
		reportType:  issueTypeImage,
		updatedAt:   parseReportTime(item),
		summary: model.SeveritySummary{
			Critical: int64Nested(item, "report", "summary", "criticalCount"),
			High:     int64Nested(item, "report", "summary", "highCount"),
			Medium:   int64Nested(item, "report", "summary", "mediumCount"),
			Low:      int64Nested(item, "report", "summary", "lowCount"),
		},
	}
	report.summary.Total = report.summary.Critical + report.summary.High + report.summary.Medium + report.summary.Low

	rawVulns, _, _ := unstructured.NestedSlice(item.Object, "report", "vulnerabilities")
	for _, raw := range rawVulns {
		vulnMap, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		pkgName := firstNonEmpty(stringFromMap(vulnMap, "pkgName"), stringFromMap(vulnMap, "resource"))
		report.findings = append(report.findings, trivyFinding{
			id:               stringFromMap(vulnMap, "vulnerabilityID"),
			category:         pkgName,
			target:           pkgName,
			severity:         stringFromMap(vulnMap, "severity"),
			title:            stringFromMap(vulnMap, "title"),
			description:      stringFromMap(vulnMap, "description"),
			installedVersion: stringFromMap(vulnMap, "installedVersion"),
			fixedVersion:     stringFromMap(vulnMap, "fixedVersion"),
			primaryURL:       stringFromMap(vulnMap, "primaryLink"),
			suggestion:       buildVulnerabilitySuggestion(pkgName, stringFromMap(vulnMap, "fixedVersion")),
		})
	}
	return report
}

func parseClusterVulnerabilityReport(item *unstructured.Unstructured, regionName string) trivyReport {
	report := parseVulnerabilityReport(item, regionName)
	normalizeClusterScopedReport(&report)
	return report
}

func parseConfigAuditReport(item *unstructured.Unstructured, regionName string) trivyReport {
	return parseCheckReport(item, "配置审计", "按配置审计建议调整工作负载配置")
}

func parseRBACAssessmentReport(item *unstructured.Unstructured, regionName string) trivyReport {
	return parseCheckReport(item, "权限评估", "按权限评估建议收敛访问控制配置")
}

func parseInfraAssessmentReport(item *unstructured.Unstructured, regionName string) trivyReport {
	return parseCheckReport(item, "基础设施评估", "按基础设施评估建议调整资源暴露与运行配置")
}

func parseClusterConfigAuditReport(item *unstructured.Unstructured, regionName string) trivyReport {
	report := parseConfigAuditReport(item, regionName)
	normalizeClusterScopedReport(&report)
	return report
}

func parseClusterRBACAssessmentReport(item *unstructured.Unstructured, regionName string) trivyReport {
	report := parseRBACAssessmentReport(item, regionName)
	normalizeClusterScopedReport(&report)
	return report
}

func parseClusterInfraAssessmentReport(item *unstructured.Unstructured, regionName string) trivyReport {
	report := parseInfraAssessmentReport(item, regionName)
	normalizeClusterScopedReport(&report)
	return report
}

var runtimeSuggestionTranslations = map[string]string{
	"KSV1":    "将 containers[].securityContext.allowPrivilegeEscalation 设置为 false",
	"KSV2":    "为容器配置 RuntimeDefault 或 localhost 类型的 AppArmor 配置",
	"KSV3":    "在 containers[].securityContext.capabilities.drop 中加入 ALL，仅按需添加必要 capability",
	"KSV4":    "在 containers[].securityContext.capabilities.drop 中移除不需要的默认 capability，建议优先使用 ALL",
	"KSV5":    "从 containers[].securityContext.capabilities.add 中移除 SYS_ADMIN",
	"KSV6":    "移除对宿主机 docker.sock 的 hostPath 挂载",
	"KSV7":    "避免由容器直接管理 /etc/hosts；请使用 Pod hostAliases 或集群 DNS 配置",
	"KSV8":    "将 spec.hostIPC 设置为 false，禁止容器共享宿主机 IPC 命名空间",
	"KSV9":    "将 spec.hostNetwork 设置为 false，禁止容器共享宿主机网络命名空间",
	"KSV10":   "将 spec.hostPID 设置为 false，禁止容器共享宿主机 PID 命名空间",
	"KSV11":   "为容器配置合理的 resources.limits.cpu",
	"KSV12":   "将 containers[].securityContext.runAsNonRoot 设置为 true，并确认镜像使用非 root 用户",
	"KSV13":   "不要使用 latest 镜像标签；请固定明确版本或镜像摘要",
	"KSV14":   "将 containers[].securityContext.readOnlyRootFilesystem 设置为 true，并为需要写入的目录挂载独立存储",
	"KSV15":   "为容器配置合理的 resources.requests.cpu",
	"KSV16":   "为容器配置合理的 resources.requests.memory",
	"KSV17":   "将 containers[].securityContext.privileged 设置为 false",
	"KSV18":   "为容器配置合理的 resources.limits.memory",
	"KSV20":   "将 containers[].securityContext.runAsUser 设置为大于 10000 的非 root UID",
	"KSV21":   "将 containers[].securityContext.runAsGroup 设置为大于 10000 的非 root GID",
	"KSV22":   "从 containers[].securityContext.capabilities.add 中移除非必要 capability",
	"KSV23":   "避免使用 hostPath；请改用平台管理的持久化存储或临时卷",
	"KSV24":   "避免使用 hostPort；如确有需要，请限制为经过批准的端口",
	"KSV25":   "删除自定义 SELinux 选项，或仅使用平台允许的 SELinux 类型",
	"KSV26":   "从 spec.securityContext.sysctls 中移除不安全的 sysctl 配置",
	"KSV27":   "使用默认 procMount 配置，不要关闭 Kubernetes 默认的 /proc 掩码保护",
	"KSV28":   "仅使用 Pod Security Standards 允许的卷类型",
	"KSV30":   "将 spec.securityContext.seccompProfile.type 设置为 RuntimeDefault",
	"KSV32":   "改用经过批准的 Azure Container Registry 镜像地址",
	"KSV33":   "改用经过批准的 Google Container Registry 镜像地址",
	"KSV34":   "改用经过批准的私有镜像仓库，并限制公共仓库镜像",
	"KSV35":   "改用经过批准的 Amazon ECR 镜像地址",
	"KSV36":   "非必要时将 automountServiceAccountToken 设置为 false；需要访问集群时使用最小权限 ServiceAccount",
	"KSV37":   "将业务资源迁出 kube-system，使用独立命名空间进行隔离",
	"KSV38":   "为 NetworkPolicy 配置明确的 podSelector 或 namespaceSelector，限制入站和出站流量",
	"KSV39":   "为命名空间配置 LimitRange，约束容器默认和最大资源用量",
	"KSV40":   "为命名空间配置 ResourceQuota，限制资源总用量",
	"KSV41":   "移除对 Secret 的非必要读取、创建、修改或删除权限，按最小权限原则收敛 RBAC",
	"KSV42":   "移除删除 Pod 日志的非必要权限，保留必要的审计记录",
	"KSV43":   "移除 impersonate 权限，禁止模拟高权限用户或用户组",
	"KSV44":   "移除 RBAC 中通配的 verbs 和 resources，改为显式列出必要操作与资源",
	"KSV45":   "移除 RBAC 中通配的 verbs，改为显式列出必要操作",
	"KSV46":   "移除对全部集群资源的管理权限，按资源和操作拆分最小权限角色",
	"KSV47":   "移除对 nodes/proxy 的非必要权限，避免通过节点代理提升权限",
	"KSV48":   "收敛对工作负载和 Pod 的创建、修改及删除权限",
	"KSV49":   "收敛对 ConfigMap 的创建、修改及删除权限",
	"KSV50":   "限制创建和修改 RBAC 资源的权限，避免通过角色配置提升权限",
	"KSV51":   "限制创建 RoleBinding 以及绑定高权限 Role 或 ClusterRole 的权限",
	"KSV52":   "限制创建 ClusterRoleBinding 以及绑定高权限 ClusterRole 的权限",
	"KSV53":   "移除对 pods/exec 的非必要权限，禁止通过远程命令进入容器",
	"KSV54":   "移除对 pods/attach 的非必要权限，禁止附加到容器会话",
	"KSV55":   "限制修改 RoleBinding subjects 的权限，避免自行添加授权主体",
	"KSV56":   "收敛对 Kubernetes 网络资源的创建、修改及删除权限",
	"KSV102":  "移除 Tiller；如仍使用 Helm 2，请迁移到 Helm 3",
	"KSV103":  "将 windowsOptions.hostProcess 设置为 false，禁止 Windows 容器访问宿主机进程",
	"KSV104":  "为 Pod 或容器设置 seccompProfile.type 为 RuntimeDefault",
	"KSV105":  "不要将 runAsUser 设置为 0；请使用明确的非 root UID",
	"KSV106":  "在 capabilities.drop 中加入 ALL；如需开放低位端口，仅在 capabilities.add 中保留 NET_BIND_SERVICE",
	"KSV107":  "将已弃用的 apiVersion 和 kind 升级为当前 Kubernetes 支持的版本",
	"KSV108":  "移除 Service externalIPs；如需外部访问，请使用受控的 Ingress 或 LoadBalancer",
	"KSV109":  "不要在 ConfigMap 中保存密钥；请改用 Secret 或外部密钥管理服务",
	"KSV110":  "不要在 default 命名空间部署业务工作负载；请使用独立命名空间",
	"KSV111":  "移除不必要的 cluster-admin 授权，按最小权限原则拆分角色",
	"KSV112":  "移除命名空间内全部资源的通配管理权限，改为显式授权",
	"KSV113":  "收敛对命名空间 Secret 的访问和管理权限",
	"KSV114":  "限制对 ValidatingWebhookConfiguration 和 MutatingWebhookConfiguration 的管理权限",
	"KSV115":  "限制对 EKS aws-auth ConfigMap 的管理权限",
	"KSV116":  "为 runAsGroup、fsGroup 和 supplementalGroups 配置非 root GID",
	"KSV117":  "避免绑定 1024 以下的特权端口；改用非特权端口或仅添加 NET_BIND_SERVICE capability",
	"KSV118":  "显式配置非 root 运行、禁止权限提升、只读根文件系统、最小 capabilities 和 RuntimeDefault Seccomp",
	"KSV119":  "从 containers[].securityContext.capabilities.add 中移除 NET_RAW",
	"KSV120":  "从 containers[].securityContext.capabilities.add 中移除 SYS_MODULE",
	"KSV121":  "移除策略不允许的卷类型，改用平台批准的存储方式",
	"KSV122":  "移除 system:anonymous 用户的 RoleBinding 或 ClusterRoleBinding",
	"KSV123":  "移除 system:masters 用户组的额外绑定，避免绕过常规授权控制",
	"KSV124":  "收紧 Gatekeeper 镜像仓库前缀匹配规则，使用明确且无歧义的仓库范围",
	"KSV125":  "仅使用平台批准的受信任镜像仓库",
	"KSV1010": "不要在 ConfigMap 中保存用户名、邮箱等敏感信息；请使用适合的安全存储",
	"KSV1011": "移除 system:authenticated 用户组的过度 RoleBinding 或 ClusterRoleBinding",
}

func localizeRuntimeSuggestion(checkID, remediation, fallbackSuggestion string) string {
	remediation = strings.TrimSpace(remediation)
	if containsChineseText(remediation) {
		return remediation
	}
	if suggestion := runtimeSuggestionTranslations[normalizeRuntimeCheckID(checkID)]; suggestion != "" {
		return suggestion
	}
	return fallback(fallbackSuggestion, "按检查项建议调整 Kubernetes 配置、权限或资源限制")
}

func normalizeRuntimeCheckID(value string) string {
	value = strings.ToUpper(strings.TrimSpace(value))
	value = strings.TrimPrefix(value, "AVD-")
	var digits string
	switch {
	case strings.HasPrefix(value, "KSV-"):
		digits = strings.TrimPrefix(value, "KSV-")
	case strings.HasPrefix(value, "KSV"):
		digits = strings.TrimPrefix(value, "KSV")
	default:
		return value
	}
	for _, char := range digits {
		if char < '0' || char > '9' {
			return value
		}
	}
	digits = strings.TrimLeft(digits, "0")
	if digits == "" {
		digits = "0"
	}
	return "KSV" + digits
}

func containsChineseText(value string) bool {
	for _, char := range value {
		if (char >= '\u3400' && char <= '\u4dbf') ||
			(char >= '\u4e00' && char <= '\u9fff') ||
			(char >= '\uf900' && char <= '\ufaff') {
			return true
		}
	}
	return false
}

func parseCheckReport(item *unstructured.Unstructured, category, fallbackSuggestion string) trivyReport {
	report := parseBaseReport(item, "", "")
	report.reportType = issueTypeRuntime
	rawChecks, _, _ := unstructured.NestedSlice(item.Object, "report", "checks")
	for _, raw := range rawChecks {
		checkMap, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		if success, ok := checkMap["success"].(bool); ok && success {
			continue
		}
		checkID := stringFromMap(checkMap, "checkID")
		target := firstNonEmpty(nestedStringFromMap(checkMap, "scope", "value"), stringFromMap(checkMap, "category"))
		description := firstNonEmpty(stringFromMap(checkMap, "description"), stringFromMap(checkMap, "title"), target)
		report.findings = append(report.findings, trivyFinding{
			id:          checkID,
			category:    category,
			target:      target,
			severity:    stringFromMap(checkMap, "severity"),
			title:       firstNonEmpty(stringFromMap(checkMap, "title"), description),
			description: description,
			suggestion:  localizeRuntimeSuggestion(checkID, stringFromMap(checkMap, "remediation"), fallbackSuggestion),
		})
	}
	return report
}

func normalizeClusterScopedReport(report *trivyReport) {
	if strings.TrimSpace(report.teamName) == "" {
		report.teamName = platformTeamName
	}
	report.teamDisplayName = fallbackTeamDisplayName(report.teamDisplayName, report.teamName)
	if strings.TrimSpace(report.component) == "" {
		report.component = platformComponentName
	}
	report.componentDisplayName = fallback(report.componentDisplayName, report.component)
}

func parseExposedSecretReport(item *unstructured.Unstructured, regionName string) trivyReport {
	repository, _, _ := unstructured.NestedString(item.Object, "report", "artifact", "repository")
	tag, _, _ := unstructured.NestedString(item.Object, "report", "artifact", "tag")
	report := parseBaseReport(item, repository, tag)
	report.reportType = issueTypeImage
	rawSecrets, _, _ := unstructured.NestedSlice(item.Object, "report", "secrets")
	for _, raw := range rawSecrets {
		secretMap, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		target := stringFromMap(secretMap, "target")
		report.findings = append(report.findings, trivyFinding{
			id:         stringFromMap(secretMap, "ruleID"),
			category:   "敏感信息",
			target:     target,
			severity:   stringFromMap(secretMap, "severity"),
			title:      stringFromMap(secretMap, "title"),
			suggestion: fmt.Sprintf("移除镜像中的敏感信息%s，并重新构建镜像", formatTarget(target)),
		})
	}
	return report
}

func parseBaseReport(item *unstructured.Unstructured, repository, tag string) trivyReport {
	labels := item.GetLabels()
	annotations := item.GetAnnotations()
	image := repository
	if tag != "" {
		image = repository + ":" + tag
	}
	component := firstNonEmpty(
		labels["service_alias"],
		labels["service_id"],
		labels["app.kubernetes.io/name"],
		labels["trivy-operator.resource.name"],
		componentFromReportName(item.GetName()),
		componentFromImage(repository),
	)
	report := trivyReport{
		namespace:    item.GetNamespace(),
		resourceName: labels["trivy-operator.resource.name"],
		resourceKind: labels["trivy-operator.resource.kind"],
		teamName: firstNonEmpty(
			labels["tenant_name"],
			labels["team_name"],
			labels["tenant_alias"],
			labels["tenant_id"],
			item.GetNamespace(),
		),
		name:      item.GetName(),
		component: component,
		componentDisplayName: componentDisplayNameFromMetadata(labels, annotations,
			component,
		),
		appID:     appIDFromLabels(labels),
		serviceID: labels["service_id"],
		image:     image,
		updatedAt: parseReportTime(item),
		summary: model.SeveritySummary{
			Critical: int64Nested(item, "report", "summary", "criticalCount"),
			High:     int64Nested(item, "report", "summary", "highCount"),
			Medium:   int64Nested(item, "report", "summary", "mediumCount"),
			Low:      int64Nested(item, "report", "summary", "lowCount"),
		},
	}
	report.summary.Total = report.summary.Critical + report.summary.High + report.summary.Medium + report.summary.Low
	return report
}

func parsePodIdentity(item *unstructured.Unstructured) podIdentity {
	labels := item.GetLabels()
	annotations := item.GetAnnotations()
	component := firstNonEmpty(
		labels["service_alias"],
		labels["component_alias"],
		labels["app.kubernetes.io/name"],
		labels["name"],
		labels["service_id"],
		item.GetName(),
	)
	identity := podIdentity{
		namespace:    item.GetNamespace(),
		name:         item.GetName(),
		resourceKind: "Pod",
		phase:        nestedStringFromMap(item.Object, "status", "phase"),
		teamName: firstNonEmpty(
			labels["tenant_name"],
			labels["team_name"],
			labels["tenant_alias"],
			labels["tenant_id"],
			item.GetNamespace(),
		),
		component:            component,
		componentDisplayName: componentDisplayNameFromMetadata(labels, annotations, component, item.GetName()),
		appID:                appIDFromLabels(labels),
		serviceID:            labels["service_id"],
		images:               make(map[string]struct{}),
	}
	addPodContainerImages(&identity, item, "containers", "containerStatuses")
	addPodContainerImages(&identity, item, "initContainers", "initContainerStatuses")
	return identity
}

func workloadEvidenceStatus(item *unstructured.Unstructured, kind string) string {
	if kind == "Job" {
		if int64Nested(item, "status", "succeeded") > 0 {
			return "Succeeded"
		}
		if int64Nested(item, "status", "failed") > 0 {
			return "Failed"
		}
	}
	return "资源存在（不代表当前运行）"
}

func parseWorkloadIdentity(item *unstructured.Unstructured, kind string) podIdentity {
	labels := mergedWorkloadMetadata(item, "labels")
	annotations := mergedWorkloadMetadata(item, "annotations")
	component := firstNonEmpty(
		labels["service_alias"],
		labels["component_alias"],
		labels["app.kubernetes.io/name"],
		labels["name"],
		labels["service_id"],
		item.GetName(),
	)
	identity := podIdentity{
		namespace:    item.GetNamespace(),
		name:         item.GetName(),
		resourceKind: fallback(kind, item.GetKind()),
		phase:        workloadEvidenceStatus(item, kind),
		teamName: firstNonEmpty(
			labels["tenant_name"],
			labels["team_name"],
			labels["tenant_alias"],
			labels["tenant_id"],
			item.GetNamespace(),
		),
		component:            component,
		componentDisplayName: componentDisplayNameFromMetadata(labels, annotations, component, item.GetName()),
		appID:                appIDFromLabels(labels),
		serviceID:            labels["service_id"],
		images:               make(map[string]struct{}),
	}
	addContainerImages(identity.images, item, "spec", "template", "spec", "containers")
	addContainerImages(identity.images, item, "spec", "template", "spec", "initContainers")
	addContainerImages(identity.images, item, "spec", "jobTemplate", "spec", "template", "spec", "containers")
	addContainerImages(identity.images, item, "spec", "jobTemplate", "spec", "template", "spec", "initContainers")
	return identity
}

func parseResourceIdentity(item *unstructured.Unstructured, kind string) podIdentity {
	labels := item.GetLabels()
	annotations := item.GetAnnotations()
	component := firstNonEmpty(
		labels["service_alias"],
		labels["component_alias"],
		labels["app.kubernetes.io/name"],
		labels["name"],
		labels["service_id"],
		item.GetName(),
	)
	return podIdentity{
		namespace: item.GetNamespace(),
		name:      item.GetName(),
		resourceKind: firstNonEmpty(
			kind,
			item.GetKind(),
		),
		teamName: firstNonEmpty(
			labels["tenant_name"],
			labels["team_name"],
			labels["tenant_alias"],
			labels["tenant_id"],
			item.GetNamespace(),
		),
		component:            component,
		componentDisplayName: componentDisplayNameFromMetadata(labels, annotations, component, item.GetName()),
		appID:                appIDFromLabels(labels),
		serviceID:            labels["service_id"],
		images:               make(map[string]struct{}),
	}
}

func mergedWorkloadMetadata(item *unstructured.Unstructured, field string) map[string]string {
	merged := mergeStringMaps(nil, item.GetLabels())
	if field == "annotations" {
		merged = mergeStringMaps(nil, item.GetAnnotations())
	}
	template, _, _ := unstructured.NestedStringMap(item.Object, "spec", "template", "metadata", field)
	jobTemplate, _, _ := unstructured.NestedStringMap(item.Object, "spec", "jobTemplate", "spec", "template", "metadata", field)
	return mergeStringMaps(merged, template, jobTemplate)
}

func mergeStringMaps(base map[string]string, sources ...map[string]string) map[string]string {
	if base == nil {
		base = make(map[string]string)
	}
	for _, source := range sources {
		for key, value := range source {
			if strings.TrimSpace(base[key]) == "" {
				base[key] = value
			}
		}
	}
	return base
}

func appIDFromLabels(labels map[string]string) string {
	return firstNonEmpty(
		labels["group_id"],
		labels["app_id"],
		labels["appID"],
		labels["groupID"],
		labels["rainbond.io/group_id"],
		labels["rainbond.io/app_id"],
	)
}

func addContainerImages(images map[string]struct{}, item *unstructured.Unstructured, fields ...string) {
	containers, _, _ := unstructured.NestedSlice(item.Object, fields...)
	for _, raw := range containers {
		container, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		image := strings.TrimSpace(stringFromMap(container, "image"))
		if image != "" {
			images[image] = struct{}{}
		}
	}
}

func addPodContainerImages(identity *podIdentity, item *unstructured.Unstructured, specField, statusField string) {
	containers, _, _ := unstructured.NestedSlice(item.Object, "spec", specField)
	statuses, _, _ := unstructured.NestedSlice(item.Object, "status", statusField)
	statusByName := make(map[string]map[string]any, len(statuses))
	for _, raw := range statuses {
		status, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		name := strings.TrimSpace(stringFromMap(status, "name"))
		if name != "" {
			statusByName[name] = status
		}
	}
	for _, raw := range containers {
		container, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		name := strings.TrimSpace(stringFromMap(container, "name"))
		specImage := strings.TrimSpace(stringFromMap(container, "image"))
		if specImage == "" {
			continue
		}
		identity.images[specImage] = struct{}{}
		entry := podContainerImage{name: name, specImage: specImage}
		if status := statusByName[name]; status != nil {
			entry.runtimeImage = strings.TrimSpace(stringFromMap(status, "image"))
			entry.runtimeImageID = strings.TrimSpace(stringFromMap(status, "imageID"))
		}
		identity.containerImages = append(identity.containerImages, entry)
	}
}

func enrichReportFromPods(report *trivyReport, pods []podIdentity) {
	bestIndex := -1
	bestScore := 0
	for index := range pods {
		score := podReportMatchScore(pods[index], *report)
		if score > bestScore {
			bestIndex = index
			bestScore = score
		}
	}
	if bestIndex < 0 {
		return
	}
	pod := pods[bestIndex]
	reportHadServiceID := report.serviceID != ""
	originalComponent := report.component
	if pod.name != "" && pod.resourceKind != "" &&
		(report.resourceKind == "" || strings.EqualFold(report.resourceKind, pod.resourceKind)) {
		report.k8sResourceName = pod.name
	}
	if reportNeedsResourceIdentity(*report) {
		if report.resourceName == "" {
			report.resourceName = pod.name
		}
		if report.resourceKind == "" {
			report.resourceKind = pod.resourceKind
		}
	}
	if report.teamName == "" || report.teamName == report.namespace {
		report.teamName = fallback(pod.teamName, report.teamName)
	}
	if !reportHadServiceID || isWeakComponentName(report.component, *report) {
		report.component = fallback(pod.component, report.component)
	}
	report.componentDisplayName = preferredComponentDisplayName(
		report.componentDisplayName,
		pod.componentDisplayName,
		componentDisplayReferences(*report, pod, originalComponent)...,
	)
	report.componentDisplayName = fallback(report.componentDisplayName, fallback(pod.componentDisplayName, report.component))
	if report.appID == "" {
		report.appID = pod.appID
	}
	if report.serviceID == "" {
		report.serviceID = pod.serviceID
	}
	report.imageVerification = verifyReportImageFromPods(*report, pods)
}

func reportNeedsResourceIdentity(report trivyReport) bool {
	if strings.TrimSpace(report.resourceName) != "" || strings.TrimSpace(report.resourceKind) != "" {
		return true
	}
	for _, finding := range report.findings {
		if issueTypeForCategory(finding.category) == issueTypeRuntime {
			return true
		}
	}
	return false
}

func componentDisplayNameFromMetadata(labels, annotations map[string]string, fallbacks ...string) string {
	displayKeys := []string{
		"service_cname",
		"component_cname",
		"component_display_name",
		"display_name",
		"rainbond.io/service_cname",
		"rainbond.io/service-cname",
		"rainbond.io/component_cname",
		"rainbond.io/component-cname",
		"goodrain.com/service_cname",
		"goodrain.com/component_cname",
	}
	if value := metadataFirstNonEmpty(labels, annotations, displayKeys...); value != "" {
		return value
	}
	nameKeys := []string{
		"service_name",
		"component_name",
		"rainbond.io/service_name",
		"rainbond.io/service-name",
		"rainbond.io/component_name",
		"rainbond.io/component-name",
		"goodrain.com/service_name",
		"goodrain.com/component_name",
	}
	if value := metadataFirstNonEmpty(labels, annotations, nameKeys...); value != "" {
		return value
	}
	return firstNonEmpty(fallbacks...)
}

func metadataFirstNonEmpty(labels, annotations map[string]string, keys ...string) string {
	for _, key := range keys {
		if value := strings.TrimSpace(annotations[key]); value != "" {
			return value
		}
		if value := strings.TrimSpace(labels[key]); value != "" {
			return value
		}
	}
	return ""
}

func componentDisplayReferences(report trivyReport, pod podIdentity, extra ...string) []string {
	values := []string{
		report.component,
		report.resourceName,
		report.name,
		componentFromReportName(report.resourceName),
		componentFromReportName(report.name),
		componentFromImage(imageRepository(report.image)),
		pod.name,
		pod.component,
		pod.serviceID,
	}
	values = append(values, extra...)
	return values
}

func preferredComponentDisplayName(current, candidate string, references ...string) string {
	current = strings.TrimSpace(current)
	candidate = strings.TrimSpace(candidate)
	if candidate == "" {
		return current
	}
	if current == "" {
		return candidate
	}
	if current == candidate {
		return current
	}
	currentQuality := componentDisplayNameQuality(current, references...)
	candidateQuality := componentDisplayNameQuality(candidate, references...)
	if candidateQuality > currentQuality {
		return candidate
	}
	if candidateQuality == currentQuality && looksGeneratedComponentName(current) && !looksGeneratedComponentName(candidate) {
		return candidate
	}
	return current
}

func componentDisplayNameQuality(value string, references ...string) int {
	value = strings.TrimSpace(value)
	if value == "" {
		return 0
	}
	if looksGeneratedComponentName(value) {
		return 1
	}
	for _, reference := range references {
		reference = strings.TrimSpace(reference)
		if reference == "" {
			continue
		}
		if value == reference ||
			value == componentFromReportName(reference) ||
			componentFromReportName(value) == reference ||
			strings.HasPrefix(reference, value+"-") ||
			strings.HasPrefix(value, reference+"-") {
			return 2
		}
	}
	return 3
}

func looksGeneratedComponentName(value string) bool {
	value = strings.TrimSpace(strings.ToLower(value))
	if value == "" {
		return false
	}
	for _, prefix := range []string{"replicaset-", "deployment-", "statefulset-", "daemonset-", "job-", "cronjob-", "pod-"} {
		if strings.HasPrefix(value, prefix) {
			return true
		}
	}
	parts := strings.Split(value, "-")
	if len(parts) < 2 {
		return false
	}
	last := parts[len(parts)-1]
	if len(last) < 5 {
		return false
	}
	hasDigit := false
	for _, char := range last {
		if char >= '0' && char <= '9' {
			hasDigit = true
			continue
		}
		if char >= 'a' && char <= 'z' {
			continue
		}
		return false
	}
	return hasDigit
}

func podMatchesReport(pod podIdentity, report trivyReport) bool {
	return podReportMatchScore(pod, report) > 0
}

func podReportMatchScore(pod podIdentity, report trivyReport) int {
	score := 0
	if report.serviceID != "" && pod.serviceID == report.serviceID {
		score += 100
	}
	if report.component != "" && componentIdentityMatches(pod.component, report.component) {
		score += 60
	}
	if podMatchesReportResource(pod, report) {
		score += 20
		if report.resourceKind != "" && strings.EqualFold(pod.resourceKind, report.resourceKind) {
			score += 60
		}
	}
	if podMatchesExactImage(pod, report.image) {
		score += 40
	} else if podMatchesImage(pod, report.image) {
		score += 5
	}
	return score
}

func podMatchesExactImage(pod podIdentity, image string) bool {
	if image == "" {
		return false
	}
	for podImage := range pod.images {
		if imageReferencesMatch(podImage, image) {
			return true
		}
	}
	return false
}

func podMatchesImage(pod podIdentity, image string) bool {
	if image == "" {
		return false
	}
	for podImage := range pod.images {
		if imagesEquivalent(podImage, image) {
			return true
		}
	}
	return false
}

func podMatchesReportResource(pod podIdentity, report trivyReport) bool {
	for _, resourceName := range []string{
		report.resourceName,
		report.component,
		componentFromReportName(report.resourceName),
		componentFromReportName(report.name),
		report.name,
	} {
		if podMatchesResourceName(pod, resourceName) {
			return true
		}
	}
	return false
}

func podMatchesResourceName(pod podIdentity, resourceName string) bool {
	resourceName = strings.TrimSpace(resourceName)
	if resourceName == "" {
		return false
	}
	if pod.name == resourceName || strings.HasPrefix(pod.name, resourceName+"-") {
		return true
	}
	if pod.component != "" && (pod.component == resourceName || strings.HasPrefix(resourceName, pod.component+"-")) {
		return true
	}
	return false
}

func componentIdentityMatches(value, query string) bool {
	value = strings.ToLower(strings.TrimSpace(value))
	query = strings.ToLower(strings.TrimSpace(query))
	if value == "" || query == "" {
		return false
	}
	if value == query {
		return true
	}
	return strings.HasPrefix(value, query+"-") ||
		strings.HasSuffix(value, "-"+query) ||
		strings.Contains(value, "-"+query+"-")
}

func reportMatchesComponentAlias(report trivyReport, query string) bool {
	if componentIdentityMatches(report.component, query) {
		return true
	}
	if report.component != "" && !isWeakComponentName(report.component, report) {
		return false
	}
	for _, value := range []string{
		report.resourceName,
		componentFromReportName(report.resourceName),
		componentFromReportName(report.name),
	} {
		if componentIdentityMatches(value, query) {
			return true
		}
	}
	return false
}

func imageReferencesMatch(left, right string) bool {
	left = normalizedImageReference(left)
	right = normalizedImageReference(right)
	return left != "" && left == right
}

func normalizedImageReference(image string) string {
	image = strings.TrimSpace(image)
	parts := strings.Split(image, "/")
	if len(parts) > 1 && (strings.Contains(parts[0], ".") || strings.Contains(parts[0], ":") || parts[0] == "localhost") {
		// Only Docker Hub's documented aliases identify the same registry.
		if parts[0] == "index.docker.io" || parts[0] == "registry-1.docker.io" {
			parts[0] = "docker.io"
		}
	} else {
		parts = append([]string{"docker.io"}, parts...)
	}
	if len(parts) == 2 && parts[0] == "docker.io" {
		parts = append(parts[:1], "library", parts[1])
	}
	return strings.Join(parts, "/")
}

func verifyReportImage(report trivyReport, pod podIdentity) *model.ImageVerification {
	var result *model.ImageVerification
	if report.image == "" {
		return nil
	}
	for _, container := range pod.containerImages {
		if !imageReferencesMatch(container.specImage, report.image) {
			continue
		}
		verification := &model.ImageVerification{
			Status:         "unknown",
			ScanImage:      report.image,
			ScanDigest:     report.imageDigest,
			SpecImage:      container.specImage,
			RuntimeImage:   container.runtimeImage,
			RuntimeImageID: container.runtimeImageID,
		}
		scanDigest := normalizedImageDigest(report.imageDigest)
		runtimeDigest := normalizedImageDigest(container.runtimeImageID)
		switch {
		case scanDigest != "" && runtimeDigest != "" && scanDigest == runtimeDigest:
			verification.Status = "verified"
		case scanDigest != "" && runtimeDigest != "" && scanDigest != runtimeDigest:
			verification.Status = "mismatch"
		case container.runtimeImage != "" && imageReferencesMatch(report.image, container.runtimeImage):
			verification.Status = "reference_match"
		case container.runtimeImage != "" && normalizedImageDigest(container.runtimeImage) == "":
			verification.Status = "mismatch"
		}
		if result == nil || verification.Status == "mismatch" || (result.Status == "verified" && verification.Status != "verified") {
			result = verification
		}
		if result.Status == "mismatch" {
			return result
		}
	}
	return result
}

func verifyReportImageFromPods(report trivyReport, identities []podIdentity) *model.ImageVerification {
	var result *model.ImageVerification
	for _, identity := range identities {
		// Image equality alone is never evidence of resource ownership.
		related := (report.serviceID != "" && report.serviceID == identity.serviceID) ||
			(report.component != "" && componentIdentityMatches(identity.component, report.component)) || podMatchesReportResource(identity, report)
		if strings.EqualFold(report.resourceKind, "Pod") && report.resourceName != "" && identity.name != report.resourceName {
			related = false
		}
		if !related || len(identity.containerImages) == 0 {
			continue
		}
		verification := verifyReportImage(report, identity)
		if verification == nil {
			continue
		}
		if result == nil || verification.Status == "mismatch" ||
			(result.Status == "verified" && verification.Status != "verified") {
			result = verification
		}
		if result.Status == "mismatch" {
			return result
		}
	}
	return result
}

func normalizedImageDigest(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	if index := strings.Index(value, "://"); index >= 0 {
		value = value[index+3:]
	}
	if index := strings.LastIndex(value, "@"); index >= 0 {
		value = value[index+1:]
	}
	if strings.HasPrefix(value, "sha256:") {
		return value
	}
	return ""
}

func cloneImageVerification(value *model.ImageVerification) *model.ImageVerification {
	if value == nil {
		return nil
	}
	clone := *value
	return &clone
}

func imagesEquivalent(left, right string) bool {
	left = strings.TrimSpace(left)
	right = strings.TrimSpace(right)
	if left == "" || right == "" {
		return false
	}
	if left == right {
		return true
	}
	return imageRepository(left) == imageRepository(right)
}

func imageRepository(image string) string {
	image = strings.TrimSpace(strings.Split(image, "@")[0])
	lastSlash := strings.LastIndex(image, "/")
	lastColon := strings.LastIndex(image, ":")
	if lastColon > lastSlash {
		return image[:lastColon]
	}
	return image
}

func isWeakComponentName(component string, report trivyReport) bool {
	component = strings.TrimSpace(component)
	if component == "" {
		return true
	}
	if report.resourceName != "" && (component == report.resourceName || component == componentFromReportName(report.resourceName)) {
		return true
	}
	return component == componentFromReportName(report.name) || component == componentFromImage(imageRepository(report.image))
}

func parseReportTime(item *unstructured.Unstructured) time.Time {
	raw, _, _ := unstructured.NestedString(item.Object, "report", "updateTimestamp")
	if raw != "" {
		if parsed, err := time.Parse(time.RFC3339, raw); err == nil {
			return parsed
		}
	}
	return item.GetCreationTimestamp().Time
}

func buildDomains(imageSummary, runtimeSummary model.SeveritySummary, images, services, runtimeRiskComponents, networkPolicies int, networkPolicyEnabled bool, runtimeAffectedTeams int, config model.SecurityConfig) []model.SecurityDomain {
	imageHighPriority := imageSummary.Critical + imageSummary.High
	runtimeHighPriority := runtimeSummary.Critical + runtimeSummary.High
	accessStatus, accessPrimary, accessSecondary, accessFooter := accessDomainMetrics(config)
	runtimeStatus := "持续巡检"
	if runtimeSummary.Critical > 0 {
		runtimeStatus = "存在严重风险"
	} else if runtimeSummary.High > 0 {
		runtimeStatus = "存在高危风险"
	}
	return []model.SecurityDomain{
		{
			Key:         "image",
			Title:       "镜像安全",
			Description: "基础镜像与业务镜像依赖巡检",
			Status:      domainStatus(imageHighPriority),
			Primary:     model.Metric{Label: "总问题数", Value: fmt.Sprintf("%d", imageSummary.Total)},
			Secondary:   model.Metric{Label: "严重+高危问题", Value: fmt.Sprintf("%d", imageHighPriority)},
			Footer:      fmt.Sprintf("覆盖镜像 %d / 严重 %d / 高危 %d / 中危 %d / 低危 %d", images, imageSummary.Critical, imageSummary.High, imageSummary.Medium, imageSummary.Low),
			Color:       "orange",
		},
		{
			Key:         "runtime",
			Title:       "运行安全",
			Description: "运行资源、服务依赖与暴露面识别",
			Status:      runtimeStatus,
			Primary:     model.Metric{Label: "总问题数", Value: fmt.Sprintf("%d", runtimeSummary.Total)},
			Secondary:   model.Metric{Label: "严重+高危问题", Value: fmt.Sprintf("%d", runtimeHighPriority)},
			Footer:      fmt.Sprintf("覆盖资源 %d / 严重 %d / 高危 %d / 中危 %d / 影响团队 %d", services, runtimeSummary.Critical, runtimeSummary.High, runtimeSummary.Medium, runtimeAffectedTeams),
			Color:       "purple",
		},
		{
			Key:         "network",
			Title:       "网络安全",
			Description: "网络隔离策略、访问边界与流量控制",
			Status:      networkStatus(networkPolicies, networkPolicyEnabled),
			Primary:     networkPrimaryMetric(networkPolicyEnabled, networkPolicies),
			Secondary:   networkSecondaryMetric(networkPolicyEnabled),
			Footer:      networkFooter(networkPolicyEnabled),
			Color:       networkColor(networkPolicyEnabled),
		},
		{
			Key:         "access",
			Title:       "访问配置",
			Description: "登录验证码与失败锁定状态",
			Status:      accessStatus,
			Primary:     accessPrimary,
			Secondary:   accessSecondary,
			Footer:      accessFooter,
			Color:       "blue",
		},
	}
}

func accessDomainMetrics(config model.SecurityConfig) (string, model.Metric, model.Metric, string) {
	captchaEnabled := boolCount(config.LoginCaptchaEnabled)
	loginLimitEnabled := boolCount(config.LoginLimitEnabled)
	enabled := captchaEnabled + loginLimitEnabled
	total := 2
	rate := enabled * 100 / total

	status := "部分启用"
	switch enabled {
	case 0:
		status = "未启用"
	case total:
		status = "已启用"
	}
	return status,
		model.Metric{Label: "基础配置", Value: fmt.Sprintf("%d/%d", enabled, total)},
		model.Metric{Label: "启用率", Value: fmt.Sprintf("%d%%", rate)},
		fmt.Sprintf("登录验证码 %d/1 / 失败锁定 %d/1", captchaEnabled, loginLimitEnabled)
}

func boolCount(values ...bool) int {
	count := 0
	for _, value := range values {
		if value {
			count++
		}
	}
	return count
}

func (s *TrivySecurityService) networkPolicyEnabled() bool {
	if s.opts.NetworkPolicyEnabled == nil {
		return true
	}
	return *s.opts.NetworkPolicyEnabled
}

func networkStatus(count int, enabled bool) string {
	if !enabled {
		return "全局关闭"
	}
	if count > 0 {
		return "已覆盖"
	}
	return "未配置"
}

func networkPrimaryMetric(enabled bool, count int) model.Metric {
	if !enabled {
		return model.Metric{Label: "平台总开关", Value: "未启用"}
	}
	return model.Metric{Label: "隔离策略", Value: fmt.Sprintf("%d", count)}
}

func networkSecondaryMetric(enabled bool) model.Metric {
	if !enabled {
		return model.Metric{Label: "生效状态", Value: "已关闭"}
	}
	return model.Metric{Label: "策略覆盖", Value: "已启用"}
}

func networkFooter(enabled bool) string {
	if !enabled {
		return "平台网络隔离总开关关闭，策略不下发"
	}
	return "基于集群实际网络隔离策略数量统计"
}

func networkColor(enabled bool) string {
	if !enabled {
		return "gray"
	}
	return "green"
}

func buildScanTrust(reports []trivyReport) model.ScanTrust {
	if len(reports) == 0 {
		return model.ScanTrust{Status: "暂无数据", Source: "全局扫描"}
	}
	digest := sha256.Sum256([]byte(trivyReportsSignature(reports)))
	snapshotID := fmt.Sprintf("%x", digest[:])
	latest := reports[0].updatedAt
	for _, report := range reports[1:] {
		if report.updatedAt.After(latest) {
			latest = report.updatedAt
		}
	}
	if latest.IsZero() {
		return model.ScanTrust{Status: "已完成", Source: "Trivy 报告", SnapshotID: snapshotID}
	}
	return model.ScanTrust{
		Status:         "已完成",
		SnapshotID:     snapshotID,
		Coverage:       "仅统计已读取报告；未报告资源、历史任务和当前运行资源须分别核对，不能据此证明全量扫描完成或环境安全。",
		LastFinishedAt: formatDisplayTime(latest),
		Duration:       "-",
		Source:         "全局扫描",
		SyncText:       humanSince(latest),
	}
}

func (s *TrivySecurityService) recordScanHistory(ctx context.Context, report model.PlatformReport) error {
	if report.ScanTrust.LastFinishedAt == "" {
		return nil
	}
	item := scanHistoryItemFromReport(report)
	if item.ScanID == "" {
		return nil
	}
	return s.store.Upsert(ctx, item)
}

func scanHistoryItemFromReport(report model.PlatformReport) model.ScanHistoryItem {
	finishedAt := report.ScanTrust.LastFinishedAt
	if finishedAt == "" {
		return model.ScanHistoryItem{}
	}
	scanID := "trivy-" + strings.NewReplacer(" ", "-", ":", "", "/", "-").Replace(finishedAt)
	if report.ScanTrust.SnapshotID != "" {
		scanID += "-" + report.ScanTrust.SnapshotID
	}
	return model.ScanHistoryItem{
		SnapshotID: report.ScanTrust.SnapshotID,
		ScanID:     scanID,
		FinishedAt: finishedAt,
		Score:      report.Score,
		Summary:    report.Summary,
		Status:     fallback(report.ScanTrust.Status, "已完成"),
		Duration:   report.ScanTrust.Duration,
	}
}

func mergeLatestObservedScan(items []model.ScanHistoryItem, report model.PlatformReport, limit int) []model.ScanHistoryItem {
	merged := append([]model.ScanHistoryItem(nil), items...)
	if report.ScanTrust.Status == "已完成" && report.ScanTrust.LastFinishedAt != "" {
		current := scanHistoryItemFromReport(report)
		replaced := false
		for index := range merged {
			if merged[index].ScanID == current.ScanID {
				merged[index] = current
				replaced = true
				break
			}
		}
		if !replaced {
			merged = append(merged, current)
		}
	}
	sortScanHistory(merged)
	if limit <= 0 {
		limit = 20
	}
	if len(merged) > limit {
		merged = merged[:limit]
	}
	return merged
}

func formatDisplayTime(value time.Time) string {
	if value.IsZero() {
		return ""
	}
	return value.In(displayLocation()).Format(displayTimeLayout)
}

func displayLocation() *time.Location {
	location, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		return time.FixedZone("Asia/Shanghai", 8*60*60)
	}
	return location
}

func addIssueToSummary(summary *model.SeveritySummary, issue model.SecurityIssue) {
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
	summary.Total = summary.Critical + summary.High + summary.Medium + summary.Low
}

func mergeSecurityIssues(issues []model.SecurityIssue) []model.SecurityIssue {
	merged := make([]model.SecurityIssue, 0, len(issues))
	indexByID := make(map[string]int, len(issues))
	for _, issue := range issues {
		if issue.Count <= 0 {
			issue.Count = 1
		}
		if index, ok := indexByID[issue.ID]; ok {
			current := &merged[index]
			current.Count += issue.Count
			current.Evidence = append(current.Evidence, issue.Evidence...)
			current.Image = fallback(current.Image, issue.Image)
			current.PackageName = fallback(current.PackageName, issue.PackageName)
			current.Title = fallback(current.Title, issue.Title)
			current.Description = fallback(current.Description, issue.Description)
			current.InstalledVersion = fallback(current.InstalledVersion, issue.InstalledVersion)
			current.FixedVersion = fallback(current.FixedVersion, issue.FixedVersion)
			current.PrimaryURL = fallback(current.PrimaryURL, issue.PrimaryURL)
			current.Suggestion = fallback(current.Suggestion, issue.Suggestion)
			current.ServiceID = fallback(current.ServiceID, issue.ServiceID)
			current.AppID = fallback(current.AppID, issue.AppID)
			current.ResourceKind = fallback(current.ResourceKind, issue.ResourceKind)
			current.K8sResourceName = fallback(current.K8sResourceName, issue.K8sResourceName)
			current.ImageVerification = mergeImageVerification(current.ImageVerification, issue.ImageVerification)
			current.TeamDisplayName = fallback(current.TeamDisplayName, issue.TeamDisplayName)
			current.ComponentDisplayName = preferredComponentDisplayName(
				current.ComponentDisplayName,
				issue.ComponentDisplayName,
				current.Component,
				issue.Component,
				current.ResourceName,
				issue.ResourceName,
				current.ServiceID,
				issue.ServiceID,
			)
			current.ResourceName = fallback(current.ResourceName, issue.ResourceName)
			continue
		}
		indexByID[issue.ID] = len(merged)
		merged = append(merged, issue)
	}
	return merged
}

type issueGroup struct {
	issue             model.SecurityIssue
	teams             map[string]struct{}
	teamDisplayByName map[string]string
	resourceIndex     map[string]int
}

func groupIssuesByProblemType(issues []model.SecurityIssue) []model.SecurityIssue {
	groups := make([]issueGroup, 0, len(issues))
	indexByKey := make(map[string]int, len(issues))
	for _, issue := range issues {
		if issue.Count <= 0 {
			issue.Count = 1
		}
		key := issueProblemKey(issue)
		index, ok := indexByKey[key]
		if !ok {
			grouped := issue
			grouped.ID = issueProblemID(issue)
			grouped.Count = 0
			grouped.Evidence = nil
			grouped.IssueType = fallback(grouped.IssueType, issueTypeForCategory(grouped.PackageName))
			grouped.TeamName = ""
			grouped.TeamDisplayName = ""
			grouped.TeamNames = nil
			grouped.TeamDisplayNames = nil
			grouped.TeamCount = 0
			grouped.Component = ""
			grouped.ComponentDisplayName = ""
			grouped.ResourceName = ""
			grouped.ResourceKind = ""
			grouped.K8sResourceName = ""
			grouped.ResourceCount = 0
			grouped.Resources = nil
			groups = append(groups, issueGroup{
				issue:             grouped,
				teams:             make(map[string]struct{}),
				teamDisplayByName: make(map[string]string),
				resourceIndex:     make(map[string]int),
			})
			index = len(groups) - 1
			indexByKey[key] = index
		}

		group := &groups[index]
		group.issue.Count += issue.Count
		group.issue.Evidence = append(group.issue.Evidence, issue.Evidence...)
		if issue.TeamName != "" {
			group.teams[issue.TeamName] = struct{}{}
			group.teamDisplayByName[issue.TeamName] = fallbackTeamDisplayName(issue.TeamDisplayName, issue.TeamName)
		}
		appendIssueResource(group, issue)
	}

	grouped := make([]model.SecurityIssue, 0, len(groups))
	for _, group := range groups {
		resources := group.issue.Resources
		sort.SliceStable(resources, func(i, j int) bool {
			if resources[i].TeamName != resources[j].TeamName {
				return resources[i].TeamName < resources[j].TeamName
			}
			return resources[i].ResourceName < resources[j].ResourceName
		})
		teamNames := sortedMapKeys(group.teams)
		group.issue.TeamNames = teamNames
		group.issue.TeamDisplayNames = issueTeamDisplayNames(teamNames, group.teamDisplayByName)
		group.issue.TeamCount = len(teamNames)
		group.issue.TeamName = issueTeamDisplayName(teamNames)
		group.issue.TeamDisplayName = issueTeamDisplayName(group.issue.TeamDisplayNames)
		versions := map[string]struct{}{}
		fixes := map[string]struct{}{}
		for _, evidence := range group.issue.Evidence {
			versions[evidence.InstalledVersion] = struct{}{}
			fixes[evidence.FixedVersion] = struct{}{}
		}
		if len(versions) > 1 || len(fixes) > 1 {
			group.issue.InstalledVersion = "多个版本（见扫描证据）"
			group.issue.FixedVersion = "多个修复版本（见扫描证据）"
			group.issue.Suggestion = "影响资源存在不同版本，请在详情中逐条核对修复版本与扫描证据"
		}
		group.issue.ResourceCount = len(resources)
		group.issue.Resources = resources
		group.issue.Component = issueResourceDisplayName(resources)
		group.issue.ResourceName = group.issue.Component
		group.issue.ComponentDisplayName = issueResourceDisplayNameByField(resources, true)
		if len(resources) == 1 {
			group.issue.ServiceID = resources[0].ServiceID
			group.issue.AppID = resources[0].AppID
			group.issue.Image = resources[0].Image
			group.issue.RegionName = resources[0].RegionName
			group.issue.ResourceKind = resources[0].ResourceKind
			group.issue.K8sResourceName = resources[0].K8sResourceName
		}
		grouped = append(grouped, group.issue)
	}
	return grouped
}

func appendIssueResource(group *issueGroup, issue model.SecurityIssue) {
	resourceName := fallback(issue.ResourceName, issue.Component)
	resourceKind := strings.TrimSpace(issue.ResourceKind)
	resourceKey := strings.Join([]string{issue.TeamName, resourceKind, resourceName, issue.K8sResourceName, issue.ServiceID, issue.AppID, issue.Image}, "\x00")
	if index, ok := group.resourceIndex[resourceKey]; ok {
		group.issue.Resources[index].Count += issue.Count
		group.issue.Resources[index].Evidence = append(group.issue.Resources[index].Evidence, issue.Evidence...)
		group.issue.Resources[index].ResourceKind = fallback(group.issue.Resources[index].ResourceKind, resourceKind)
		group.issue.Resources[index].K8sResourceName = fallback(group.issue.Resources[index].K8sResourceName, issue.K8sResourceName)
		group.issue.Resources[index].ComponentDisplayName = preferredComponentDisplayName(
			group.issue.Resources[index].ComponentDisplayName,
			issue.ComponentDisplayName,
			group.issue.Resources[index].Component,
			issue.Component,
			resourceName,
			issue.ServiceID,
		)
		group.issue.Resources[index].ImageVerification = mergeImageVerification(
			group.issue.Resources[index].ImageVerification,
			issue.ImageVerification,
		)
		return
	}
	group.resourceIndex[resourceKey] = len(group.issue.Resources)
	componentDisplayName := preferredComponentDisplayName(
		issue.Component,
		issue.ComponentDisplayName,
		issue.Component,
		resourceName,
		issue.ServiceID,
	)
	group.issue.Resources = append(group.issue.Resources, model.SecurityIssueResource{
		Evidence:             append([]model.ReportEvidence(nil), issue.Evidence...),
		TeamName:             issue.TeamName,
		TeamDisplayName:      fallbackTeamDisplayName(issue.TeamDisplayName, issue.TeamName),
		RegionName:           issue.RegionName,
		ResourceName:         resourceName,
		ResourceKind:         resourceKind,
		K8sResourceName:      issue.K8sResourceName,
		Component:            issue.Component,
		ComponentDisplayName: componentDisplayName,
		Image:                issue.Image,
		AppID:                issue.AppID,
		ServiceID:            issue.ServiceID,
		Count:                issue.Count,
		ImageVerification:    cloneImageVerification(issue.ImageVerification),
	})
}

func mergeImageVerification(current, candidate *model.ImageVerification) *model.ImageVerification {
	if current == nil {
		return cloneImageVerification(candidate)
	}
	if candidate == nil {
		return current
	}
	rank := func(status string) int {
		switch status {
		case "mismatch":
			return 4
		case "verified":
			return 3
		case "reference_match":
			return 2
		default:
			return 1
		}
	}
	if rank(candidate.Status) > rank(current.Status) {
		return cloneImageVerification(candidate)
	}
	return current
}

func issueProblemKey(issue model.SecurityIssue) string {
	return strings.Join([]string{issue.CVE, issue.PackageName, issue.IssueType, issue.Severity}, "\x00")
}

func issueProblemID(issue model.SecurityIssue) string {
	return strings.Join([]string{issue.CVE, issue.PackageName, issue.IssueType, issue.Severity}, ":")
}

func issueTypeForCategory(category string) string {
	switch strings.TrimSpace(category) {
	case "配置审计", "权限评估", "基础设施评估":
		return issueTypeRuntime
	default:
		return issueTypeImage
	}
}

func normalizeIssueType(value string) string {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case issueTypeImage:
		return issueTypeImage
	case issueTypeRuntime:
		return issueTypeRuntime
	default:
		return ""
	}
}

func sortedMapKeys(values map[string]struct{}) []string {
	keys := make([]string, 0, len(values))
	for key := range values {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}

func issueTeamDisplayName(teamNames []string) string {
	if len(teamNames) == 0 {
		return ""
	}
	if len(teamNames) == 1 {
		return teamNames[0]
	}
	return fmt.Sprintf("多团队（%d）", len(teamNames))
}

func issueTeamDisplayNames(teamNames []string, displayByName map[string]string) []string {
	values := make([]string, 0, len(teamNames))
	for _, teamName := range teamNames {
		values = append(values, fallback(displayByName[teamName], teamName))
	}
	return values
}

func issueResourceDisplayName(resources []model.SecurityIssueResource) string {
	return issueResourceDisplayNameByField(resources, false)
}

func issueResourceDisplayNameByField(resources []model.SecurityIssueResource, display bool) string {
	if len(resources) == 0 {
		return ""
	}
	if len(resources) == 1 {
		if display {
			return fallback(resources[0].ComponentDisplayName, resources[0].ResourceName)
		}
		return resources[0].ResourceName
	}
	return fmt.Sprintf("多个资源（%d）", len(resources))
}

func sortIssues(issues []model.SecurityIssue) {
	sort.SliceStable(issues, func(i, j int) bool {
		left := severityWeight(issues[i].Severity)
		right := severityWeight(issues[j].Severity)
		if left != right {
			return left > right
		}
		return issues[i].CVE < issues[j].CVE
	})
}

func paginateIssues(issues []model.SecurityIssue, page, pageSize int) model.IssueList {
	total := len(issues)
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
		return model.IssueList{Total: total, Items: []model.SecurityIssue{}}
	}
	end := start + pageSize
	if end > total {
		end = total
	}
	return model.IssueList{Total: total, Items: issues[start:end]}
}

func uniqueImages(reports []trivyReport) map[string]struct{} {
	images := make(map[string]struct{})
	for _, report := range reports {
		if report.image != "" {
			images[report.image] = struct{}{}
		}
	}
	return images
}

func uniqueComponents(reports []trivyReport) map[string]struct{} {
	components := make(map[string]struct{})
	for _, report := range reports {
		if report.component != "" {
			components[report.teamName+"/"+report.component] = struct{}{}
		}
	}
	return components
}

func uniqueIssueComponents(issues []model.SecurityIssue) map[string]struct{} {
	components := make(map[string]struct{})
	for _, issue := range issues {
		if issue.Component != "" {
			components[issue.TeamName+"/"+issue.Component] = struct{}{}
		}
	}
	return components
}

func uniqueIssueComponentsByType(issues []model.SecurityIssue, issueType string) map[string]struct{} {
	components := make(map[string]struct{})
	for _, issue := range issues {
		if issue.IssueType != issueType || issue.Component == "" {
			continue
		}
		components[issue.TeamName+"/"+issue.Component] = struct{}{}
	}
	return components
}

func uniqueTeams(issues []model.SecurityIssue) map[string]struct{} {
	teams := make(map[string]struct{})
	for _, issue := range issues {
		if issue.TeamName != "" {
			teams[issue.TeamName] = struct{}{}
		}
	}
	return teams
}

func uniqueTeamsByType(issues []model.SecurityIssue, issueType string) map[string]struct{} {
	teams := make(map[string]struct{})
	for _, issue := range issues {
		if issue.IssueType != issueType || issue.TeamName == "" {
			continue
		}
		teams[issue.TeamName] = struct{}{}
	}
	return teams
}

func scoreLevel(score int) string {
	switch {
	case score >= 85:
		return "安全"
	case score >= 70:
		return "风险可控"
	case score >= 55:
		return "风险偏高"
	default:
		return "风险严重"
	}
}

func domainStatus(highPriority int) string {
	if highPriority > 0 {
		return "存在风险"
	}
	return "正常"
}

func stableIssueID(report trivyReport, finding trivyFinding) string {
	return strings.Join([]string{report.namespace, report.teamName, report.component, report.resourceKind, report.resourceName, report.image, report.imageDigest, finding.id, finding.category, finding.target, finding.installedVersion, finding.fixedVersion, normalizeSeverity(finding.severity)}, "\x00")
}

func buildVulnerabilitySuggestion(pkgName, fixedVersion string) string {
	if fixedVersion != "" {
		return fmt.Sprintf("升级 %s 到修复版本 %s", fallback(pkgName, "相关依赖"), fixedVersion)
	}
	return fmt.Sprintf("关注 %s 并等待上游修复版本", fallback(pkgName, "相关依赖"))
}

func normalizeSeverity(value string) string {
	switch strings.ToUpper(strings.TrimSpace(value)) {
	case "CRITICAL":
		return "critical"
	case "HIGH":
		return "high"
	case "MEDIUM":
		return "medium"
	case "LOW":
		return "low"
	default:
		return ""
	}
}

func severityWeight(value string) int {
	switch value {
	case "critical":
		return 4
	case "high":
		return 3
	case "medium":
		return 2
	case "low":
		return 1
	default:
		return 0
	}
}

func componentFromReportName(name string) string {
	if name == "" {
		return ""
	}
	parts := strings.Split(name, "-")
	if len(parts) <= 1 {
		return name
	}
	return strings.Join(parts[:len(parts)-1], "-")
}

func componentFromImage(repository string) string {
	if repository == "" {
		return ""
	}
	parts := strings.Split(repository, "/")
	return parts[len(parts)-1]
}

func int64Nested(item *unstructured.Unstructured, fields ...string) int {
	value, _, _ := unstructured.NestedInt64(item.Object, fields...)
	return int(value)
}

func stringFromMap(data map[string]any, key string) string {
	value, _ := data[key].(string)
	return value
}

func nestedStringFromMap(data map[string]any, fields ...string) string {
	current := data
	for index, field := range fields {
		value, ok := current[field]
		if !ok {
			return ""
		}
		if index == len(fields)-1 {
			text, _ := value.(string)
			return text
		}
		next, ok := value.(map[string]any)
		if !ok {
			return ""
		}
		current = next
	}
	return ""
}

func formatTarget(target string) string {
	target = strings.TrimSpace(target)
	if target == "" {
		return ""
	}
	return "：" + target
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

func setStringIfNotEmpty(target map[string]any, key, value string) {
	value = strings.TrimSpace(value)
	if value != "" {
		target[key] = value
	}
}

func humanSince(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	duration := time.Since(t)
	if duration < time.Minute {
		return "刚刚同步"
	}
	if duration < time.Hour {
		return fmt.Sprintf("%d分钟前同步", int(duration.Minutes()))
	}
	if duration < 24*time.Hour {
		return fmt.Sprintf("%d小时前同步", int(duration.Hours()))
	}
	return fmt.Sprintf("%d天前同步", int(duration.Hours()/24))
}

func (s *TrivySecurityService) regionName() string {
	return fallback(s.opts.RegionName, "默认集群")
}
