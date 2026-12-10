// Package kube provides a read-only cluster inventory. Destructive adapters are
// intentionally unavailable until business references and authorization are integrated.
package kube

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/business"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/logpolicy"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/nodeprobe"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/objectstore"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/registry"
)

type Provider struct {
	nodeCollector            CacheInventoryCoordinator
	nodeCollectionFailed     bool
	nodeCacheScope           *nodeprobe.CacheReportScope
	nodeCRIComplete          map[string]bool
	nodeReady                bool
	packageReady             bool
	packageCount             int
	NodeSystemNamespace      string
	nodeTasks                *nodeprobe.DispatchStore
	versionCleanup           *versionCleanupStore
	NodeReportDir            string
	RegistryAliases          map[string]string
	business                 *business.Collector
	reports                  []cleanup.SourceReport
	objects                  *objectstore.Collector
	objectCount              *int
	objectFailed             bool
	registry                 *registry.Collector
	registryDeletion         registry.ManifestDeletionFence
	registryCoordination     *registry.CoordinatedDeletionFence
	registryObservationScope string
	objectDeletion           objectstore.ObjectDeletionFence
	registryMu               sync.Mutex
	registryCount            *int
	registryFailed           bool
	logs                     *logpolicy.Adapter
	region                   string
	endpoint                 string
	tokenFile                string
	client                   *http.Client
}

func (p *Provider) versionCleanupReady() bool {
	return p.business != nil && p.versionCleanup != nil && p.registry != nil && p.registryDeletion != nil
}

func NewInCluster(region string) (*Provider, error) {
	host, port := os.Getenv("KUBERNETES_SERVICE_HOST"), os.Getenv("KUBERNETES_SERVICE_PORT_HTTPS")
	if host == "" || region == "" {
		return nil, fmt.Errorf("live mode requires Kubernetes in-cluster configuration and region name")
	}
	if port == "" {
		port = "443"
	}
	ca, err := os.ReadFile("/var/run/secrets/kubernetes.io/serviceaccount/ca.crt")
	if err != nil {
		return nil, err
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(ca) {
		return nil, fmt.Errorf("invalid Kubernetes CA")
	}
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	return &Provider{region: region, endpoint: "https://" + host + ":" + port, tokenFile: "/var/run/secrets/kubernetes.io/serviceaccount/token", client: &http.Client{Timeout: 15 * time.Second, Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}, nil
}
func (p *Provider) get(ctx context.Context, path string, v any) error {
	return p.request(ctx, http.MethodGet, path, nil, v)
}
func (p *Provider) ReadJSON(ctx context.Context, path string, v any) error {
	return p.get(ctx, path, v)
}
func (p *Provider) PatchJSON(ctx context.Context, path string, payload any, v any) error {
	return p.request(ctx, http.MethodPatch, path, payload, v)
}
func (p *Provider) ConfigureObjects(config objectstore.Config) error {
	c, err := objectstore.New(config)
	if err != nil {
		return err
	}
	p.objects = c
	return nil
}

func (p *Provider) ConfigureBusiness(config business.Config) error {
	c, err := business.New(config)
	if err != nil {
		return err
	}
	p.business = c
	return nil
}
func (p *Provider) ConfigureRegistry(config registry.Config) error {
	c, err := registry.New(config)
	if err != nil {
		return err
	}
	p.registry = c
	return nil
}

// ConfigureRegistryDeletion accepts only an in-process trusted reference
// coordinator. There is deliberately no browser or environment-variable bypass.
// The coordinator protects the selected manifest's references, not unrelated
// pushes; offline storage GC is a separate operation.
func (p *Provider) ConfigureRegistryDeletion(fence registry.ManifestDeletionFence) {
	p.registryCoordination = nil
	p.registryObservationScope = ""
	if fence == nil {
		p.registryDeletion = nil
		return
	}
	p.registryDeletion = workloadFence{provider: p, delegate: fence}
}

// ConfigureObjectDeletion requires a trusted coordinator for references and
// active upload sessions. Production startup does not enable it yet.
func (p *Provider) ConfigureObjectDeletion(fence objectstore.ObjectDeletionFence) {
	p.objectDeletion = fence
}

func (p *Provider) ConfigureLogs(c logpolicy.Config) error {
	adapter, err := logpolicy.New(c, p)
	if err != nil {
		return err
	}
	p.logs = adapter
	return nil
}
func (p *Provider) ReadEffectiveRules(ctx context.Context, region string) (cleanup.Rules, error) {
	if region != p.region {
		return nil, cleanup.ErrNotFound
	}
	rules := cleanup.Rules{}
	if p.logs != nil {
		if days, err := p.logs.Read(ctx); err == nil {
			rules["logs"] = cleanup.Rule{RetentionDays: days}
		}
	}
	return rules, nil
}
func (p *Provider) request(ctx context.Context, method, path string, payload any, v any) error {
	var b []byte
	if p.tokenFile != "" {
		var err error
		b, err = os.ReadFile(p.tokenFile)
		if err != nil {
			return err
		}
	}
	var body io.Reader
	if payload != nil {
		encoded, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		body = bytes.NewReader(encoded)
	}
	req, err := http.NewRequestWithContext(ctx, method, p.endpoint+path, body)
	if err != nil {
		return err
	}
	if payload != nil {
		req.Header.Set("Content-Type", "application/merge-patch+json")
		if method == http.MethodPost {
			req.Header.Set("Content-Type", "application/json")
		}
	}
	if len(b) > 0 {
		req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(string(b)))
	}
	resp, err := p.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusConflict {
		return cleanup.ErrConflict
	}
	if resp.StatusCode == http.StatusNotFound {
		return cleanup.ErrNotFound
	}
	if resp.StatusCode != http.StatusOK && !(method == http.MethodPost && resp.StatusCode == http.StatusCreated) {
		return fmt.Errorf("Kubernetes inventory request failed (%d)", resp.StatusCode)
	}
	return json.NewDecoder(io.LimitReader(resp.Body, 16<<20)).Decode(v)
}
func (p *Provider) Clusters(context.Context) ([]cleanup.Cluster, error) {
	return []cleanup.Cluster{{ID: p.region, Name: p.region}}, nil
}
func (p *Provider) Overview(ctx context.Context, region string) (cleanup.Overview, error) {
	if region != p.region {
		return cleanup.Overview{}, cleanup.ErrNotFound
	}
	o := cleanup.Overview{Cluster: region, Status: "partial", ObservedAt: time.Now().UTC()}
	if p.registry != nil {
		storage := p.registry.StorageUsage()
		if storage.Status != "ready" && p.registryCoordination != nil {
			if coordinated, err := p.registryCoordination.StorageObservation(ctx); err == nil {
				storage = coordinated
			}
		}
		o.RegistryStorage = &storage
	}
	for _, cat := range []string{"nodeResources", "templates", "rollbacks", "registry_unreferenced", "logs", "uploads"} {
		o.Capabilities = append(o.Capabilities, cleanup.Capability{Category: cat, Status: "read_only", CanConfigure: cat == "templates", CanConfigureScan: cat != "logs", Reason: "reference and deletion adapters are not enabled"})
	}
	if p.business != nil {
		for n := range o.Capabilities {
			if p.business.CanRetire(o.Capabilities[n].Category) {
				if (o.Capabilities[n].Category == "templates" || o.Capabilities[n].Category == "rollbacks") && !p.versionCleanupReady() {
					continue
				}
				o.Capabilities[n].CanDelete = true
				o.Capabilities[n].Status = "ready"
				o.Capabilities[n].Reason = "record_retirement_only"
				if o.Capabilities[n].Category == "templates" || o.Capabilities[n].Category == "rollbacks" {
					o.Capabilities[n].Reason = "version_manifest_cleanup"
				}
			}
		}
	}
	p.registryMu.Lock()
	o.Sources = append([]cleanup.SourceReport{}, p.reports...)
	if p.nodeReady {
		for i := range o.Capabilities {
			if o.Capabilities[i].Category == "nodeResources" {
				o.Capabilities[i].CanDelete = true
				o.Capabilities[i].Status = "ready"
				o.Capabilities[i].Reason = "managed_node_resources"
			}
		}
	}
	if p.registry != nil {
		for i := range o.Capabilities {
			if o.Capabilities[i].Category == "registry_unreferenced" {
				o.Capabilities[i].DiscoveredCount = p.registryCount
				o.Capabilities[i].Reason = "business reference index is not complete"
				if p.registryDeletion != nil {
					o.Capabilities[i].CanDelete = true
					o.Capabilities[i].Status = "ready"
					o.Capabilities[i].Reason = "manifest_delete_gc_separate"
				}
				if p.registryFailed {
					o.Capabilities[i].Status = "unavailable"
					o.Capabilities[i].CanDelete = false
					o.Capabilities[i].Reason = "registry inventory failed"
				}
			}
		}
	}
	if p.objects != nil {
		for i := range o.Capabilities {
			if o.Capabilities[i].Category == "uploads" {
				o.Capabilities[i].DiscoveredCount = p.objectCount
				o.Capabilities[i].Reason = "object usage and session references need verification"
				if p.objectDeletion != nil {
					o.Capabilities[i].CanDelete = true
					o.Capabilities[i].Status = "ready"
					o.Capabilities[i].Reason = "exact_version_or_upload_only"
				}
				if p.objectFailed {
					o.Capabilities[i].Status = "unavailable"
					o.Capabilities[i].CanDelete = false
					o.Capabilities[i].Reason = "object inventory failed"
				}
			}
		}
	}
	if p.packageReady {
		for i := range o.Capabilities {
			if o.Capabilities[i].Category == "uploads" {
				o.Capabilities[i].CanDelete = true
				o.Capabilities[i].Status = "ready"
				o.Capabilities[i].DiscoveredCount = &p.packageCount
				o.Capabilities[i].Reason = "managed_upload_packages"
			}
		}
	}
	p.registryMu.Unlock()
	if p.logs == nil {
		var plugin struct {
			Metadata struct {
				Name string `json:"name"`
			} `json:"metadata"`
		}
		err := p.get(ctx, "/apis/rainbond.io/v1alpha1/rbdplugins/rainbond-enterprise-logs", &plugin)
		for i := range o.Capabilities {
			if o.Capabilities[i].Category == "logs" {
				o.Capabilities[i].Status = "unsupported"
				o.Capabilities[i].Reason = "log policy adapter is not configured"
				if errors.Is(err, cleanup.ErrNotFound) {
					o.Capabilities[i].Status = "not_installed"
					o.Capabilities[i].Reason = "log plugin is not installed"
				} else if err != nil {
					o.Capabilities[i].Status = "unavailable"
					o.Capabilities[i].Reason = "log plugin discovery failed"
				}
			}
		}
	}
	var list struct {
		Items []struct {
			Metadata struct {
				Name string `json:"name"`
			} `json:"metadata"`
		} `json:"items"`
	}
	if p.logs != nil {
		for i := range o.Capabilities {
			if o.Capabilities[i].Category == "logs" {
				if _, err := p.logs.Read(ctx); err == nil {
					o.Capabilities[i].Status = "ready"
					o.Capabilities[i].CanConfigure = p.logs.CanConfigure()
					o.Capabilities[i].Reason = ""
				} else {
					o.Capabilities[i].Status = "unsupported"
					o.Capabilities[i].Reason = "Loki runtime retention prerequisites are not met"
				}
			}
		}
	}
	if err := p.get(ctx, "/api/v1/nodes", &list); err != nil {
		o.Status = "unknown"
		return o, nil
	}
	o.Nodes = len(list.Items)
	var capacity, used, available uint64
	for _, n := range list.Items {
		var summary struct {
			Node struct {
				FS *struct {
					Capacity  *uint64 `json:"capacityBytes"`
					Used      *uint64 `json:"usedBytes"`
					Available *uint64 `json:"availableBytes"`
				} `json:"fs"`
			} `json:"node"`
		}
		if err := p.get(ctx, "/api/v1/nodes/"+url.PathEscape(n.Metadata.Name)+"/proxy/stats/summary", &summary); err != nil || summary.Node.FS == nil || summary.Node.FS.Capacity == nil || summary.Node.FS.Used == nil || summary.Node.FS.Available == nil {
			o.Status = "unknown"
			return o, nil
		}
		fs := summary.Node.FS
		if *fs.Used > *fs.Capacity || *fs.Available > *fs.Capacity {
			o.Status = "unknown"
			return o, nil
		}
		capacity += *fs.Capacity
		// Match the platform's capacity/available accounting, including reserved blocks.
		used += *fs.Capacity - *fs.Available
		available += *fs.Available
	}
	if len(list.Items) > 0 {
		o.CapacityBytes = &capacity
		o.UsedBytes = used
		o.AvailableBytes = &available
	}
	return o, nil
}
func (p *Provider) Inventory(ctx context.Context, region string) ([]cleanup.Resource, error) {
	p.registryMu.Lock()
	p.nodeReady = false
	p.packageReady = false
	p.packageCount = 0
	p.registryMu.Unlock()
	if region != p.region {
		return nil, cleanup.ErrNotFound
	}
	now := time.Now().UTC()
	rows, nodeReport := p.nodeInventory(ctx)
	reports := []cleanup.SourceReport{nodeReport}
	if p.NodeReportDir != "" {
		nodes, err := readPages[inventoryNode](ctx, p, "/api/v1/nodes")
		expected := map[string]bool{}
		if err == nil {
			for _, node := range nodes {
				if node.Metadata.UID != "" {
					expected[node.Metadata.UID] = true
				}
			}
		}
		probeRows, probeSources, criNodes := nodeprobe.ReadReportsWithCacheScope(ctx, p.NodeReportDir, region, expected, now, p.cacheReportScope())
		p.applyManualCollectionStatus(probeSources)
		probeRows, nodeCoordination := p.observeNodeCandidates(ctx, probeRows, probeSources, now)
		probeSources = append(probeSources, nodeCoordination)
		probeRows, imageCoordination := p.observeNodeImageCandidates(ctx, probeRows, now)
		probeSources = append(probeSources, imageCoordination)
		filtered := []cleanup.Resource{}
		for _, row := range rows {
			if !criNodes[row.NodeUID] {
				filtered = append(filtered, row)
			}
		}
		rows = append(filtered, probeRows...)
		reports = append(reports, probeSources...)
	} else {
		for _, source := range []string{"cri_images", "node_build_cache", "node_dependency_cache", "node_archived_logs"} {
			reports = append(reports, cleanup.SourceReport{Source: source, Category: "nodeResources", Status: "not_configured", Reason: "node_reader_required", ObservedAt: now})
		}
	}
	var snapshotReferences []cleanup.Resource
	uploadReferencesComplete := false
	for _, kind := range []string{"templates", "versions", "snapshots", "uploads"} {
		category := kind
		if kind == "versions" {
			category = "rollbacks"
		}
		if kind == "snapshots" {
			category = "registry_unreferenced"
		}
		report := cleanup.SourceReport{Source: "platform_" + kind, Category: category, Status: "not_configured", Reason: "business_source_required", ObservedAt: now}
		if kind == "snapshots" {
			report.Source = "platform_snapshot_references"
		}
		if p.business != nil {
			result, err := p.business.Inventory(ctx, kind)
			if err != nil {
				report.Status = "unavailable"
				report.Reason = "source_read_failed"
			} else {
				report = businessSourceReport(category, result, now)
				count := len(result.Resources)
				report.Count = &count
				for n := range result.Resources {
					result.Resources[n].ObservedAt = &now
				}
				if kind == "snapshots" {
					snapshotReferences = append(snapshotReferences, result.Resources...)
					if len(result.FailedScopes) == 0 && !result.CoreUpgradeRequired {
						report.Status = "ready"
						report.Reason = "snapshot_reference_snapshot_only"
					}
				} else {
					rows = append(rows, result.Resources...)
				}
				if kind == "uploads" {
					uploadReferencesComplete = result.ReferencesComplete && len(result.FailedScopes) == 0 && !result.CoreUpgradeRequired
				}
			}
		}
		reports = append(reports, report)
	}
	collect := func(source, category string, enabled bool, read func() ([]cleanup.Resource, error)) {
		started := time.Now()
		defer func() {
			log.Printf("disk cleanup collection source=%s elapsed=%s context_expired=%t", source, time.Since(started).Round(time.Millisecond), ctx.Err() != nil)
		}()
		report := cleanup.SourceReport{Source: source, Category: category, Status: "not_configured", Reason: "source_not_configured", ObservedAt: now}
		if enabled {
			resources, err := read()
			partialMultipart := source == "managed_objects" && errors.Is(err, objectstore.ErrMultipartInventory)
			if err != nil && !partialMultipart {
				report.Status = "unavailable"
				report.Reason = "source_read_failed"
			} else {
				count := len(resources)
				report.Count = &count
				report.Status = "ready"
				report.Reason = ""
				if partialMultipart {
					report.Status = "partial"
					report.Reason = "object_multipart_inventory_incomplete"
				}
				if source == "registry_catalog" && !p.registry.HasStorageInventory() {
					report.Status = "partial"
					report.Reason = "registry_tagged_inventory_only"
				}
				for n := range resources {
					known := true
					resources[n].Source = source
					resources[n].ObservedAt = &now
					if resources[n].SizeKnown == nil {
						resources[n].SizeKnown = &known
					}
					resources[n].UsageStatus = "unknown"
				}
				rows = append(rows, resources...)
			}
		}
		reports = append(reports, report)
	}
	collect("registry_catalog", "registry_unreferenced", p.registry != nil, func() ([]cleanup.Resource, error) { return p.registry.Inventory(ctx, region) })
	collect("managed_objects", "uploads", p.objects != nil, func() ([]cleanup.Resource, error) { return p.objects.Inventory(ctx, region) })
	logReport := cleanup.SourceReport{Source: "log_retention", Category: "logs", Status: "not_configured", Reason: "log_adapter_required", ObservedAt: now}
	if p.logs == nil {
		var plugin struct {
			Metadata struct {
				Name string `json:"name"`
			} `json:"metadata"`
		}
		err := p.get(ctx, "/apis/rainbond.io/v1alpha1/rbdplugins/rainbond-enterprise-logs", &plugin)
		if errors.Is(err, cleanup.ErrNotFound) {
			logReport.Status = "not_installed"
			logReport.Reason = "log_plugin_absent"
		} else if err != nil {
			logReport.Status = "unavailable"
			logReport.Reason = "log_discovery_failed"
		} else {
			logReport.Status = "unsupported"
		}
	}
	if p.logs != nil {
		if days, err := p.logs.Read(ctx); err == nil {
			count := 1
			known := false
			logReport.Count = &count
			logReport.Status = "ready"
			logReport.Reason = ""
			name := "Loki"
			if !p.logs.CanConfigure() {
				logReport.Status = "partial"
				name = "Loki 全局默认保留期"
			}
			rows = append(rows, cleanup.Resource{ID: region + ":log-retention", Cluster: region, Category: "logs", ResourceType: "retention_policy", Name: name, Owner: region, PolicyOnly: true, Observed: true, Protection: "pluginExpiry", UsageStatus: "policy", SizeKnown: &known, Source: "log_retention", RetentionDays: &days, ObservedAt: &now})
		} else {
			logReport.Status = "unavailable"
			logReport.Reason = "log_policy_unavailable"
		}
	}
	reports = append(reports, logReport)
	rows = deduplicateUploadPackages(rows)
	unreferencedPackages := applyUploadPackageReferences(rows, uploadReferencesComplete)
	rows, packageReport := p.observeUploadPackageCandidates(ctx, rows, reports, unreferencedPackages, now)
	reports = append(reports, packageReport)
	workloads, workloadReport := p.workloadReferences(ctx)
	reports = append(reports, workloadReport)
	// Workload rows are reference evidence, not extra disk resources. Keep them
	// out of capacity totals and the user's deletion selection.
	linked := make([]cleanup.Resource, 0, len(rows)+len(workloads)+len(snapshotReferences))
	linked = append(linked, rows...)
	linked = append(linked, workloads...)
	linked = append(linked, snapshotReferences...)
	linkKnownReferences(linked, p.RegistryAliases)
	rows = linked[:len(rows)]
	referenceStarted := time.Now()
	rows, referenceReport := p.observeRegistryCandidates(ctx, rows, workloadReport)
	log.Printf("disk cleanup registry references elapsed=%s status=%s reason=%s context_expired=%t", time.Since(referenceStarted).Round(time.Millisecond), referenceReport.Status, referenceReport.Reason, ctx.Err() != nil)
	reports = append(reports, referenceReport)
	rows = bindVersionManifestTargets(rows, referenceReport.Status == "ready")
	p.registryMu.Lock()
	p.reports = reports
	p.registryCount = nil
	p.objectCount = nil
	p.registryFailed = false
	p.objectFailed = false
	for _, report := range reports {
		if report.Source == "registry_catalog" {
			p.registryCount = report.Count
			p.registryFailed = report.Status == "unavailable"
		}
		if report.Source == "managed_objects" {
			p.objectCount = report.Count
			p.objectFailed = report.Status == "unavailable"
		}
	}
	p.registryMu.Unlock()
	return rows, nil
}

func businessSourceReport(category string, result business.Result, now time.Time) cleanup.SourceReport {
	source := "platform_" + category
	switch category {
	case "rollbacks":
		source = "platform_versions"
	case "registry_unreferenced":
		source = "platform_snapshot_references"
	}
	report := cleanup.SourceReport{Source: source, Category: category, Status: "partial", Reason: "business_reference_unverified", ObservedAt: now}
	if result.ReferencesComplete && !result.CoreUpgradeRequired && len(result.FailedScopes) == 0 {
		report.Status = "ready"
		report.Reason = ""
	}
	if len(result.FailedScopes) > 0 {
		report.Status = "partial"
		report.Reason = "business_collection_partial"
		report.FailedScopes = result.FailedScopes
	}
	if result.CoreUpgradeRequired {
		report.Status = "partial"
		report.Reason = "core_cleanup_upgrade_required"
	}
	return report
}
func (p *Provider) CheckOperation(ctx context.Context, region, category, operation string) error {
	if region != p.region {
		return cleanup.ErrNotFound
	}
	if operation == cleanup.OperationDelete && category == "nodeResources" {
		p.registryMu.Lock()
		ready := p.nodeReady
		p.registryMu.Unlock()
		if ready {
			return nil
		}
		return cleanup.ErrUnsupported
	}
	if operation == cleanup.OperationDelete && category == "registry_unreferenced" && p.registry != nil && p.registryDeletion != nil {
		return nil
	}
	if operation == cleanup.OperationDelete && category == "uploads" {
		if p.nodeTasks != nil || (p.objects != nil && p.objectDeletion != nil) || (p.business != nil && p.business.CanRetire(category)) {
			return nil
		}
		return cleanup.ErrUnsupported
	}
	if operation == cleanup.OperationDelete && (category == "templates" || category == "rollbacks") {
		if p.versionCleanupReady() && p.business.CanRetire(category) {
			return nil
		}
		return cleanup.ErrUnsupported
	}
	if operation != cleanup.OperationConfigure {
		return cleanup.ErrUnsupported
	}
	if category == "templates" {
		return nil
	} // Local manual filtering only, never native retirement.
	if category == "logs" && p.logs != nil && p.logs.CanConfigure() {
		_, err := p.logs.Read(ctx)
		return err
	}
	return cleanup.ErrUnsupported
}
func (p *Provider) ApplyPolicy(ctx context.Context, region, category string, rule cleanup.Rule) error {
	if region != p.region {
		return cleanup.ErrNotFound
	}
	if category == "templates" {
		return nil
	}
	if category != "logs" || p.logs == nil {
		return cleanup.ErrUnsupported
	}
	return p.logs.Apply(ctx, rule.RetentionDays)
}

// Delete returns a contiguous receipt prefix; an error stops all later items.
func (*Provider) StopsAfterDeletionError() bool { return true }

func (p *Provider) Delete(ctx context.Context, region string, resources []cleanup.Resource) (cleanup.DeleteResult, error) {
	result := cleanup.DeleteResult{}
	if region != p.region || len(resources) == 0 || cleanup.ExecutionID(ctx) == "" {
		return result, cleanup.ErrUnsupported
	}
	for _, resource := range resources {
		if resource.Cluster != region || !resource.Selectable() {
			return result, cleanup.ErrUnsupported
		}
		if resource.Category == "registry_unreferenced" {
			if p.registry == nil || p.registryDeletion == nil || resource.Retirement != nil || len(resource.Actions) > 0 || resource.Protection != "" {
				return result, cleanup.ErrUnsupported
			}
		} else if resource.Category == "nodeResources" {
			if p.nodeTasks == nil || (resource.ResourceType != "cache" && resource.ResourceType != "images") || resource.ManagedTarget == nil || resource.Protection != "" || resource.Retirement != nil || len(resource.Actions) > 0 {
				return result, cleanup.ErrUnsupported
			}
		} else if resource.Category == "uploads" {
			if resource.ResourceType == "node_upload_package" {
				if p.nodeTasks == nil || resource.ManagedTarget == nil || resource.Protection != "" || resource.Retirement != nil || len(resource.Actions) > 0 {
					return result, cleanup.ErrUnsupported
				}
			} else if resource.Retirement != nil {
				if p.business == nil || !p.business.CanRetire(resource.Category) || resource.Retirement.Kind != "upload_chunks" || resource.ResourceType != "upload_chunks" || resource.Protection != "" {
					return result, cleanup.ErrUnsupported
				}
			} else if p.objects == nil || p.objectDeletion == nil || len(resource.Actions) > 0 || resource.Protection != "" {
				return result, cleanup.ErrUnsupported
			}
		} else if !p.versionCleanupReady() || resource.Retirement == nil || !p.business.CanRetire(resource.Category) || len(resource.ManifestTargets) == 0 {
			return result, cleanup.ErrUnsupported
		}
	}
	released := map[string]bool{}
	for _, resource := range resources {
		if resource.Category == "registry_unreferenced" {
			receipt, err := p.registry.DeleteManifest(ctx, resource, p.registryDeletion)
			result.Items = append(result.Items, receipt)
			if err != nil && (receipt.State != "failed" || errors.Is(err, registry.ErrAuthorization)) {
				return result, err
			}
			continue
		}
		if resource.Category == "nodeResources" {
			receipt, err := p.deleteNodeResource(ctx, cleanup.ExecutionID(ctx), resource)
			result.Items = append(result.Items, receipt)
			if err != nil {
				return result, err
			}
			continue
		}
		if resource.Category == "uploads" {
			if resource.ResourceType == "node_upload_package" {
				receipt, err := p.deleteNodeResource(ctx, cleanup.ExecutionID(ctx), resource)
				result.Items = append(result.Items, receipt)
				if err != nil {
					return result, err
				}
			} else if resource.Retirement != nil {
				err := p.business.Retire(ctx, resource, retirementOperationID(cleanup.ExecutionID(ctx), resource.ID))
				state := "deleted"
				if err != nil {
					state = "unknown"
				}
				result.Items = append(result.Items, cleanup.ItemResult{ResourceID: resource.ID, State: state})
				if err != nil {
					return result, err
				}
				for _, reference := range resource.Actions {
					if !released[reference.Key] {
						result.ReleasedReferences = append(result.ReleasedReferences, reference.Key)
						released[reference.Key] = true
					}
				}
			} else {
				receipt, err := p.objects.DeleteObject(ctx, resource, p.objectDeletion)
				result.Items = append(result.Items, receipt)
				if err != nil && (receipt.State != "failed" || errors.Is(err, objectstore.ErrAuthorization)) {
					return result, err
				}
			}
			continue
		}
		receipt, err := p.versionCleanup.Execute(ctx, cleanup.ExecutionID(ctx), resource, p.versionCleanupActions())
		result.Items = append(result.Items, receipt)
		if err == nil && receipt.State == "pending_gc" {
			for _, reference := range resource.Actions {
				if !released[reference.Key] {
					result.ReleasedReferences = append(result.ReleasedReferences, reference.Key)
					released[reference.Key] = true
				}
			}
		} else if err != nil {
			return result, err
		}
	}
	return result, nil
}

// VerifyResource observes task targets without requiring deletion capability.
func (p *Provider) VerifyResource(ctx context.Context, region string, resource cleanup.Resource) cleanup.ResourceVerification {
	if region != p.region || resource.Cluster != region {
		return cleanup.ResourceVerification{ResourceID: resource.ID, State: "unknown"}
	}
	if resource.Category == "registry_unreferenced" && p.registry != nil {
		return p.registry.VerifyManifest(ctx, resource)
	}
	if resource.Category == "uploads" && resource.Retirement == nil && p.objects != nil {
		return p.objects.VerifyResource(ctx, resource)
	}
	return cleanup.ResourceVerification{ResourceID: resource.ID, State: "unsupported"}
}

func retirementOperationID(taskID, resourceID string) string {
	digest := sha256.Sum256([]byte(taskID + "\x00" + resourceID))
	return hex.EncodeToString(digest[:])
}

func (p *Provider) inspectUploadRetirement(ctx context.Context, region, taskID string, resource cleanup.Resource) string {
	if region != p.region || resource.Cluster != region || p.business == nil || !p.business.CanInspectRetirement(resource) || taskID == "" {
		return "unknown"
	}
	state, err := p.business.InspectRetirement(ctx, resource, retirementOperationID(taskID, resource.ID))
	if err != nil {
		return "unknown"
	}
	return state
}

// VerifyTaskResource performs read-only verification using the immutable
// original task identity. It never submits retirement again.
func (p *Provider) VerifyTaskResource(ctx context.Context, region, taskID string, resource cleanup.Resource) cleanup.ResourceVerification {
	if region == p.region && p.nodeTasks != nil && (resource.Category == "nodeResources" || (resource.Category == "uploads" && resource.ResourceType == "node_upload_package")) {
		return p.nodeTasks.VerifyResource(ctx, region, taskID, resource)
	}
	if resource.Retirement != nil && resource.Retirement.Kind == "upload_chunks" {
		state := p.inspectUploadRetirement(ctx, region, taskID, resource)
		if state == "deleted" {
			state = "absent"
		}
		return cleanup.ResourceVerification{ResourceID: resource.ID, State: state}
	}
	if p.versionCleanupReady() && len(resource.ManifestTargets) > 0 && p.versionCleanup.CanReconcile(taskID, resource) {
		receipt := p.versionCleanup.Reconcile(ctx, taskID, resource, p.versionCleanupActions())
		state := receipt.State
		if state == "pending_gc" {
			state = "absent"
		}
		return cleanup.ResourceVerification{ResourceID: resource.ID, State: state}
	}
	return p.VerifyResource(ctx, region, resource)
}

// ConfigureNodeTasks installs durable original-task recovery. This does not
// enable node deletion or change scan eligibility/readiness.
func (p *Provider) ConfigureNodeTasks(store *nodeprobe.DispatchStore) { p.nodeTasks = store }

func (p *Provider) ConfigureVersionCleanup(directory string) error {
	store, err := newVersionCleanupStore(directory)
	if err != nil {
		return err
	}
	p.versionCleanup = store
	return nil
}

func (p *Provider) versionCleanupActions() versionCleanupActions {
	return versionCleanupActions{
		Retire: func(ctx context.Context, resource cleanup.Resource, operation string) error {
			return p.business.Retire(ctx, resource, operation)
		},
		InspectRecord: func(ctx context.Context, resource cleanup.Resource, operation string) (string, error) {
			return p.business.InspectRetirement(ctx, resource, operation)
		},
		DeleteManifest: func(ctx context.Context, resource cleanup.Resource) (cleanup.ItemResult, error) {
			return p.registry.DeleteManifest(ctx, resource, p.registryDeletion)
		},
		VerifyManifest: func(ctx context.Context, resource cleanup.Resource) cleanup.ResourceVerification {
			return p.registry.VerifyManifest(ctx, resource)
		},
	}
}

// ReconcileResource reads only an existing node dispatch or the exact saved
// upload retirement operation. It never calls a native delete.
func (p *Provider) ReconcileResource(ctx context.Context, region, taskID string, resource cleanup.Resource) cleanup.ItemResult {
	if region != p.region || resource.Cluster != region {
		return cleanup.ItemResult{ResourceID: resource.ID, State: "unknown"}
	}
	if (resource.Category == "nodeResources" || (resource.Category == "uploads" && resource.ResourceType == "node_upload_package")) && p.nodeTasks != nil {
		return p.nodeTasks.ReconcileResource(ctx, region, taskID, resource)
	}
	if resource.Retirement != nil && resource.Retirement.Kind == "upload_chunks" {
		state := p.inspectUploadRetirement(ctx, region, taskID, resource)
		if state == "present" {
			state = "failed"
		}
		return cleanup.ItemResult{ResourceID: resource.ID, State: state}
	}
	if p.versionCleanupReady() && len(resource.ManifestTargets) > 0 {
		return p.versionCleanup.Reconcile(ctx, taskID, resource, p.versionCleanupActions())
	}
	return cleanup.ItemResult{ResourceID: resource.ID, State: "unknown"}
}

// CanReconcileResource requires either the original persisted node dispatch or
// an immutable upload retirement target whose operation key is task-derived.
func (p *Provider) CanReconcileResource(region, taskID string, resource cleanup.Resource) bool {
	if region != p.region || resource.Cluster != region || taskID == "" {
		return false
	}
	if resource.Category == "nodeResources" || (resource.Category == "uploads" && resource.ResourceType == "node_upload_package") {
		return p.nodeTasks != nil && p.nodeTasks.CanReconcileResource(region, taskID, resource)
	}
	if p.versionCleanupReady() && len(resource.ManifestTargets) > 0 {
		return p.versionCleanup.CanReconcile(taskID, resource)
	}
	return p.business != nil && p.business.CanInspectRetirement(resource)
}
