package service

import (
	"context"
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
	RegionName           string
	HistoryStore         ScanHistoryStore
	ConfigStore          SecurityConfigStore
	NetworkPolicyEnabled *bool
	HistoryLimit         int
	HistorySource        string
}

type TrivySecurityService struct {
	client      dynamic.Interface
	opts        TrivyServiceOptions
	store       ScanHistoryStore
	config      SecurityConfigStore
	reportCache trivyReportCache
	reportLoad  *trivyReportLoad
	cacheEpoch  uint64
	cacheMu     sync.Mutex
	scanMu      sync.Mutex
	activeScan  *trivyScanState
}

type trivyReport struct {
	namespace            string
	teamName             string
	teamDisplayName      string
	name                 string
	resourceName         string
	resourceKind         string
	component            string
	componentDisplayName string
	appID                string
	serviceID            string
	image                string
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
	namespace            string
	name                 string
	resourceKind         string
	teamName             string
	component            string
	componentDisplayName string
	appID                string
	serviceID            string
	images               map[string]struct{}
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
	previousSignature    string
	previousReportCount  int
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
	trivyScanMaxHold       = 10 * time.Minute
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
		client: client,
		opts:   opts,
		store:  store,
		config: configStore,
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
	return report, nil
}

func (s *TrivySecurityService) buildPlatformReport(ctx context.Context, issues []model.SecurityIssue, reports []trivyReport) (model.PlatformReport, error) {
	networkPolicies := s.countNetworkPolicies(ctx)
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

	return model.PlatformReport{
		Score:           score,
		ScoreLevel:      scoreLevel(score),
		ScoreDetail:     scoreDetail,
		Summary:         summary,
		ImageSummary:    imageSummary,
		RuntimeSummary:  runtimeSummary,
		CoveredImages:   len(images),
		CoveredServices: len(services),
		NetworkPolicies: networkPolicies,
		AffectedTeams:   len(teams),
		Domains:         buildDomains(imageSummary, runtimeSummary, len(images), len(services), len(runtimeRiskComponents), networkPolicies, s.networkPolicyEnabled(), len(runtimeTeams), config),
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
	return model.TeamSummaryList{Items: items}, nil
}

func (s *TrivySecurityService) ListIssues(ctx context.Context, query model.IssueQuery) (model.IssueList, error) {
	issues, _, err := s.listIssueData(ctx)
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
	return paginateIssues(grouped, query.Page, query.PageSize), nil
}

func (s *TrivySecurityService) GetComponentReport(ctx context.Context, query model.ComponentReportQuery) (model.ComponentReport, error) {
	issues, reports, err := s.listIssueData(ctx)
	if err != nil {
		return model.ComponentReport{}, err
	}

	matchingReports := filterComponentReports(reports, query)
	filtered := filterComponentIssues(issues, query)
	usedAliasFallback := false
	if len(matchingReports) == 0 && len(filtered) == 0 {
		fallbackQuery := componentAliasFallbackQuery(query)
		if fallbackQuery.ServiceAlias != "" {
			matchingReports = filterComponentReports(reports, fallbackQuery)
			filtered = filterComponentIssues(issues, fallbackQuery)
			usedAliasFallback = len(matchingReports) > 0 || len(filtered) > 0
		}
	} else {
		matchingReports = appendMissingServiceIDAliasReports(matchingReports, reports, query)
		filtered = appendMissingServiceIDAliasIssues(filtered, issues, query)
	}
	sortIssues(filtered)
	summary := summarizeIssues(filtered)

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

	return model.ComponentReport{
		TeamName:     teamName,
		RegionName:   regionName,
		ServiceAlias: component,
		ServiceID:    serviceID,
		Component:    component,
		Summary:      summary,
		Issues:       filtered,
		ScanTrust:    buildScanTrust(matchingReports),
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

func filterComponentIssues(issues []model.SecurityIssue, query model.ComponentReportQuery) []model.SecurityIssue {
	filtered := make([]model.SecurityIssue, 0)
	componentQuery := strings.ToLower(strings.TrimSpace(query.ServiceAlias))
	serviceIDQuery := strings.TrimSpace(query.ServiceID)
	for _, issue := range issues {
		if query.TeamName != "" && issue.TeamName != query.TeamName {
			continue
		}
		if serviceIDQuery != "" && issue.ServiceID != serviceIDQuery {
			continue
		}
		if serviceIDQuery == "" && componentQuery != "" && !strings.Contains(strings.ToLower(issue.Component), componentQuery) {
			continue
		}
		filtered = append(filtered, issue)
	}
	return filtered
}

func appendMissingServiceIDAliasIssues(current, all []model.SecurityIssue, query model.ComponentReportQuery) []model.SecurityIssue {
	fallbackQuery, ok := missingServiceIDAliasFallbackQuery(query)
	if !ok {
		return current
	}
	seen := make(map[string]struct{}, len(current))
	for _, issue := range current {
		seen[issue.ID] = struct{}{}
	}
	for _, issue := range filterComponentIssues(all, fallbackQuery) {
		if strings.TrimSpace(issue.ServiceID) != "" {
			continue
		}
		if _, exists := seen[issue.ID]; exists {
			continue
		}
		current = append(current, issue)
		seen[issue.ID] = struct{}{}
	}
	return current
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
	s.startTrivyReportReset(scanResetContext(ctx))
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

func (s *TrivySecurityService) startTrivyReportReset(parentCtx context.Context) {
	go func() {
		if parentCtx == nil {
			parentCtx = context.Background()
		}
		ctx, cancel := context.WithTimeout(parentCtx, trivyReportResetTTL)
		defer cancel()
		if err := s.resetTrivyReports(ctx); err != nil {
			log.Printf("reset trivy reports for rescan failed: %v", err)
		}
		s.clearReportCache()
	}()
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
	if len(items) > 0 {
		return model.ScanHistory{Items: items}, nil
	}

	report, err := s.GetPlatformReport(ctx)
	if err != nil {
		return model.ScanHistory{}, err
	}
	items, err = s.store.List(ctx)
	if err != nil {
		return model.ScanHistory{}, err
	}
	if len(items) == 0 {
		if report.ScanTrust.LastFinishedAt == "" {
			return model.ScanHistory{Items: []model.ScanHistoryItem{}}, nil
		}
		items = []model.ScanHistoryItem{scanHistoryItemFromReport(report)}
	}
	return model.ScanHistory{Items: items}, nil
}

func (s *TrivySecurityService) GetConfig(ctx context.Context) (model.SecurityConfig, error) {
	return s.config.Get(ctx)
}

func (s *TrivySecurityService) UpdateConfig(ctx context.Context, config model.SecurityConfig) (model.SecurityConfig, error) {
	return s.config.Update(ctx, config)
}

func (s *TrivySecurityService) listIssueData(ctx context.Context) ([]model.SecurityIssue, []trivyReport, error) {
	reports, err := s.listVulnerabilityReports(ctx)
	if err != nil {
		return nil, nil, err
	}
	if scope, ok := TeamScopeFromContext(ctx); ok {
		reports = applyTeamScope(reports, scope)
	}
	return s.issuesFromReports(reports), reports, nil
}

func (s *TrivySecurityService) issuesFromReports(reports []trivyReport) []model.SecurityIssue {
	issues := make([]model.SecurityIssue, 0)
	for _, report := range reports {
		for _, finding := range report.findings {
			severity := normalizeSeverity(finding.severity)
			if severity == "" {
				continue
			}
			issues = append(issues, model.SecurityIssue{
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
				AppID:                report.appID,
				ServiceID:            report.serviceID,
				Title:                finding.title,
				Description:          finding.description,
				InstalledVersion:     finding.installedVersion,
				FixedVersion:         finding.fixedVersion,
				PrimaryURL:           finding.primaryURL,
				Suggestion:           finding.suggestion,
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
		if query.TeamName != "" && report.teamName != query.TeamName {
			continue
		}
		if serviceIDQuery != "" && report.serviceID != serviceIDQuery {
			continue
		}
		componentText := strings.ToLower(strings.Join([]string{report.component, report.componentDisplayName, report.resourceName}, " "))
		if serviceIDQuery == "" && componentQuery != "" && !strings.Contains(componentText, componentQuery) {
			continue
		}
		matched = append(matched, report)
	}
	return matched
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
	if reports, ok, fresh := s.cachedReports(); ok {
		if !fresh {
			s.refreshReportsAsync(ctx)
		}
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

func (s *TrivySecurityService) refreshReportsAsync(ctx context.Context) {
	go func() {
		if _, err := s.loadFreshReports(context.WithoutCancel(ctx), false); err != nil {
			log.Printf("refresh cached Trivy reports: %v", err)
		}
	}()
}

func (s *TrivySecurityService) beginGlobalScan(scanID string, previousReports []trivyReport) {
	s.scanMu.Lock()
	defer s.scanMu.Unlock()
	s.activeScan = &trivyScanState{
		scanID:              scanID,
		startedAt:           time.Now(),
		previousReports:     cloneTrivyReports(previousReports),
		previousSignature:   trivyReportsSignature(previousReports),
		previousReportCount: len(previousReports),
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
	if !reportRefreshFromContext(ctx) {
		return cloneTrivyReports(state.previousReports), true, nil
	}

	reports, err := s.listVulnerabilityReportsFresh(ctx)
	if err != nil {
		return cloneTrivyReports(state.previousReports), true, nil
	}
	reports, complete := s.updateActiveScanCandidate(reports)
	if complete {
		s.storeCachedReports(reports)
		s.recordStableScanHistory(ctx, reports)
		return reports, true, nil
	}
	return reports, true, nil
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

func (s *TrivySecurityService) updateActiveScanCandidate(candidate []trivyReport) ([]trivyReport, bool) {
	s.scanMu.Lock()
	defer s.scanMu.Unlock()
	if s.activeScan == nil {
		return cloneTrivyReports(candidate), true
	}

	state := s.activeScan
	signature := trivyReportsSignature(candidate)
	timedOut := time.Since(state.startedAt) >= trivyScanMaxHold
	if timedOut && (signature == "" || signature == state.previousSignature || len(candidate) == 0) {
		finalReports := cloneTrivyReports(state.previousReports)
		if len(candidate) > 0 {
			finalReports = cloneTrivyReports(candidate)
		}
		s.activeScan = nil
		return finalReports, true
	}
	completeEnough := signature != "" &&
		signature != state.previousSignature &&
		len(candidate) > 0 &&
		(len(candidate) >= state.previousReportCount || timedOut)

	if !completeEnough {
		state.candidateSignature = ""
		state.candidateStableCount = 0
		state.candidateReports = nil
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
	s.activeScan = nil
	return finalReports, true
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

func (s *TrivySecurityService) countNetworkPolicies(ctx context.Context) int {
	list, err := s.client.Resource(networkPolicyGVR).Namespace(metav1.NamespaceAll).List(ctx, metav1.ListOptions{})
	if err != nil {
		return 0
	}
	if scope, ok := TeamScopeFromContext(ctx); ok {
		namespaces := make(map[string]struct{}, len(scope.Teams))
		for _, team := range normalizeTeamScope(scope).Teams {
			namespaces[team.Namespace] = struct{}{}
		}
		count := 0
		for i := range list.Items {
			if _, exists := namespaces[list.Items[i].GetNamespace()]; exists {
				count++
			}
		}
		return count
	}
	return len(list.Items)
}

func parseVulnerabilityReport(item *unstructured.Unstructured, regionName string) trivyReport {
	labels := item.GetLabels()
	annotations := item.GetAnnotations()
	repository, _, _ := unstructured.NestedString(item.Object, "report", "artifact", "repository")
	tag, _, _ := unstructured.NestedString(item.Object, "report", "artifact", "tag")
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

func parseCheckReport(item *unstructured.Unstructured, category, fallbackSuggestion string) trivyReport {
	report := parseBaseReport(item, "", "")
	rawChecks, _, _ := unstructured.NestedSlice(item.Object, "report", "checks")
	for _, raw := range rawChecks {
		checkMap, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		if success, ok := checkMap["success"].(bool); ok && success {
			continue
		}
		target := firstNonEmpty(nestedStringFromMap(checkMap, "scope", "value"), stringFromMap(checkMap, "category"))
		description := firstNonEmpty(stringFromMap(checkMap, "description"), stringFromMap(checkMap, "title"), target)
		report.findings = append(report.findings, trivyFinding{
			id:          stringFromMap(checkMap, "checkID"),
			category:    category,
			target:      target,
			severity:    stringFromMap(checkMap, "severity"),
			title:       firstNonEmpty(stringFromMap(checkMap, "title"), description),
			description: description,
			suggestion:  fallback(stringFromMap(checkMap, "remediation"), fallbackSuggestion),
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
	addContainerImages(identity.images, item, "spec", "containers")
	addContainerImages(identity.images, item, "spec", "initContainers")
	return identity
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
	if podMatchesReportResource(pod, report) {
		return 3
	}
	if podMatchesImage(pod, report.image) {
		return 1
	}
	return 0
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
			Description: "验证码与登录限制状态",
			Status:      accessStatus,
			Primary:     accessPrimary,
			Secondary:   accessSecondary,
			Footer:      accessFooter,
			Color:       "blue",
		},
	}
}

func accessDomainMetrics(config model.SecurityConfig) (string, model.Metric, model.Metric, string) {
	captchaEnabled := boolCount(config.LoginCaptchaEnabled, config.RegisterCaptchaEnabled, config.ResetCaptchaEnabled)
	loginLimitEnabled := boolCount(config.LoginLimitEnabled)
	enabled := captchaEnabled + loginLimitEnabled
	total := 4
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
		fmt.Sprintf("验证码 %d/3 / 登录限制 %d/1", captchaEnabled, loginLimitEnabled)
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
	latest := reports[0].updatedAt
	for _, report := range reports[1:] {
		if report.updatedAt.After(latest) {
			latest = report.updatedAt
		}
	}
	if latest.IsZero() {
		return model.ScanTrust{Status: "已完成", Source: "全局扫描"}
	}
	return model.ScanTrust{
		Status:         "已完成",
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
		finishedAt = formatDisplayTime(time.Now())
	}
	return model.ScanHistoryItem{
		ScanID:     "trivy-" + strings.NewReplacer(" ", "-", ":", "", "/", "-").Replace(finishedAt),
		FinishedAt: finishedAt,
		Score:      report.Score,
		Summary:    report.Summary,
		Status:     fallback(report.ScanTrust.Status, "已完成"),
		Duration:   report.ScanTrust.Duration,
	}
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
		}
		grouped = append(grouped, group.issue)
	}
	return grouped
}

func appendIssueResource(group *issueGroup, issue model.SecurityIssue) {
	resourceName := fallback(issue.ResourceName, issue.Component)
	resourceKind := strings.TrimSpace(issue.ResourceKind)
	resourceKey := strings.Join([]string{issue.TeamName, resourceKind, resourceName, issue.ServiceID, issue.AppID, issue.Image}, "\x00")
	if index, ok := group.resourceIndex[resourceKey]; ok {
		group.issue.Resources[index].Count += issue.Count
		group.issue.Resources[index].ResourceKind = fallback(group.issue.Resources[index].ResourceKind, resourceKind)
		group.issue.Resources[index].ComponentDisplayName = preferredComponentDisplayName(
			group.issue.Resources[index].ComponentDisplayName,
			issue.ComponentDisplayName,
			group.issue.Resources[index].Component,
			issue.Component,
			resourceName,
			issue.ServiceID,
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
		TeamName:             issue.TeamName,
		TeamDisplayName:      fallbackTeamDisplayName(issue.TeamDisplayName, issue.TeamName),
		RegionName:           issue.RegionName,
		ResourceName:         resourceName,
		ResourceKind:         resourceKind,
		Component:            issue.Component,
		ComponentDisplayName: componentDisplayName,
		Image:                issue.Image,
		AppID:                issue.AppID,
		ServiceID:            issue.ServiceID,
		Count:                issue.Count,
	})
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
	return strings.Join([]string{report.teamName, report.component, finding.id, finding.category, finding.target}, ":")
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
