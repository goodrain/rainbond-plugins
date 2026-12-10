package kube

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"sort"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/nodeprobe"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/statefile"
)

// CacheInventoryCoordinator is the internal, authenticated observational API.
type CacheInventoryCoordinator interface {
	PrepareCache(context.Context, nodeprobe.NodeExecutorLocator) (nodeprobe.CacheSource, error)
	CollectCache(context.Context, nodeprobe.NodeExecutorLocator, string, nodeprobe.CacheSource) (nodeprobe.CacheInventoryJob, error)
}

// ConfigureNodeCollector enables manual collection only; it never enables writes.
func (p *Provider) ConfigureNodeCollector(client CacheInventoryCoordinator) {
	p.nodeCollector = client
	p.nodeCollectionFailed = client != nil
}

// RefreshInventory runs for explicit scans and managed execution revalidation. Source failures remain partial
// inventory; they must not erase successfully collected unrelated resource types.
func (p *Provider) RefreshInventory(ctx context.Context, cluster, scanID string) error {
	if cluster != p.region {
		return cleanup.ErrNotFound
	}
	if p.nodeCollector == nil {
		return nil
	}
	failed := false
	scope := &nodeprobe.CacheReportScope{ScanID: scanID, Nodes: map[string]bool{}}
	criComplete := map[string]bool{}
	defer func() {
		p.registryMu.Lock()
		p.nodeCollectionFailed = failed
		p.nodeCacheScope = scope
		p.nodeCRIComplete = criComplete
		p.registryMu.Unlock()
	}()
	if p.NodeReportDir == "" {
		failed = true
		return nil
	}
	bounded, cancel := context.WithTimeout(ctx, 210*time.Second)
	defer cancel()
	nodes, err := readPages[inventoryNode](bounded, p, "/api/v1/nodes")
	if err != nil || len(nodes) == 0 || len(nodes) > 64 {
		failed = true
		return ctx.Err()
	}
	type observation struct {
		source  nodeprobe.CacheSource
		locator nodeprobe.NodeExecutorLocator
		job     nodeprobe.CacheInventoryJob
	}
	pending := []observation{}
	sort.Slice(nodes, func(i, j int) bool { return nodes[i].Metadata.Name < nodes[j].Metadata.Name })
	stores := map[string]nodeprobe.CacheRegistration{}
	for _, node := range nodes {
		source, err := p.nodeTaskSource(bounded, cleanup.Resource{Cluster: cluster, Node: node.Metadata.Name, NodeUID: node.Metadata.UID})
		if err != nil {
			failed = true
			continue
		}
		observed, err := p.nodeCollector.PrepareCache(bounded, source)
		if err != nil || observed.NodeUID != node.Metadata.UID || observed.NodeName != node.Metadata.Name {
			failed = true
			continue
		}
		if previous, exists := stores[observed.Registration.StorageID]; exists {
			if previous != observed.Registration {
				failed = true
			}
			if previous != observed.Registration {
				continue
			}
		}
		stores[observed.Registration.StorageID] = observed.Registration
		scope.Nodes[observed.NodeUID] = true
		job, err := p.nodeCollector.CollectCache(bounded, source, scanID, observed)
		if err != nil || job.State == "failed" {
			failed = true
			continue
		}
		pending = append(pending, observation{observed, source, job})
	}
	for len(pending) > 0 {
		remaining := pending[:0]
		for _, observation := range pending {
			job := observation.job
			if job.State != "succeeded" {
				current, err := p.nodeCollector.CollectCache(bounded, observation.locator, scanID, observation.source)
				if err != nil || current.JobUID != job.JobUID || current.State == "failed" {
					failed = true
					continue
				}
				job = current
				observation.job = current
			}
			if job.State == "succeeded" {
				if job.Report != nil {
					for _, source := range job.Report.Sources {
						if source.Source == "cri_images" && source.Status == "ready" {
							criComplete[observation.source.NodeUID] = true
						}
					}
				}
				if !p.persistCacheReport(job.Report, observation.source, scanID) {
					failed = true
				}
			} else {
				remaining = append(remaining, observation)
			}
		}

		pending = remaining
		if len(pending) == 0 {
			break
		}
		timer := time.NewTimer(2 * time.Second)
		select {
		case <-bounded.Done():
			timer.Stop()
			failed = true
			return ctx.Err()
		case <-timer.C:
		}
	}

	if ctx.Err() != nil {
		failed = true
	}
	return ctx.Err()
}

func freshCacheReport(directory, storageID, scanID, region, node, uid string) bool {
	// Storage IDs are derived/validated by the Core client, not caller paths.
	if len(storageID) != 64 || scanID == "" {
		return false
	}
	for _, c := range storageID {
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return false
		}
	}
	root, err := os.OpenRoot(directory)
	if err != nil {
		return false
	}
	defer root.Close()
	info, err := root.Lstat(cacheReportFilename(storageID, uid))
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	file, err := root.Open(cacheReportFilename(storageID, uid))
	if err != nil {
		return false
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, (32<<20)+1))
	if err != nil || len(data) > 32<<20 {
		return false
	}
	var report nodeprobe.Report
	if json.Unmarshal(data, &report) != nil || report.Version != 1 || report.ScanID != scanID || report.Region != region || report.Node != node || report.NodeUID != uid || report.ObservedAt.IsZero() {
		return false
	}
	// A completed report can describe partial filesystem access; the normal report
	// validator retains that source status and prevents candidate admission.
	return true
}

func (p *Provider) applyManualCollectionStatus(sources []cleanup.SourceReport) {
	p.registryMu.Lock()
	failed := p.nodeCollector != nil && p.nodeCollectionFailed
	p.registryMu.Unlock()
	if !failed {
		return
	}
	for i := range sources {
		if sources[i].Source == "node_build_cache" {
			sources[i].Status = "partial"
			sources[i].Reason = "node_inventory_unavailable"
		}
	}
}

func (p *Provider) persistCacheReport(report *nodeprobe.Report, source nodeprobe.CacheSource, scanID string) bool {
	if report == nil || report.Version != 1 || report.ScanID != scanID || report.Region != p.region || report.Node != source.NodeName || report.NodeUID != source.NodeUID {
		return false
	}
	id := source.Registration.StorageID
	if len(id) != 64 {
		return false
	}
	for _, c := range id {
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return false
		}
	}
	raw, err := json.Marshal(report)
	if err != nil || len(raw) > 32<<20 {
		return false
	}
	if err := statefile.Write(filepath.Join(p.NodeReportDir, cacheReportFilename(id, source.NodeUID)), raw); err != nil {
		return false
	}
	return freshCacheReport(p.NodeReportDir, id, scanID, p.region, source.NodeName, source.NodeUID)
}

func (p *Provider) cacheReportScope() *nodeprobe.CacheReportScope {
	p.registryMu.Lock()
	defer p.registryMu.Unlock()
	if p.nodeCollector == nil {
		return nil
	}
	result := &nodeprobe.CacheReportScope{Nodes: map[string]bool{}}
	if p.nodeCacheScope != nil {
		result.ScanID = p.nodeCacheScope.ScanID
		for id, expected := range p.nodeCacheScope.Nodes {
			result.Nodes[id] = expected
		}
	}
	return result
}

func cacheReportFilename(storageID, nodeUID string) string {
	sum := sha256.Sum256([]byte(storageID + "\x00" + nodeUID))
	return hex.EncodeToString(sum[:]) + ".json"
}
