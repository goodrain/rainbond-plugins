package kube

import (
	"context"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

// observeNodeCandidates removes only the provisional cache-reference guard,
// after complete fresh inventory and a verified idle Core storage snapshot.
// The actual deletion repeats source verification and acquires its own fence.
func (p *Provider) observeNodeCandidates(ctx context.Context, rows []cleanup.Resource, sources []cleanup.SourceReport, now time.Time) ([]cleanup.Resource, cleanup.SourceReport) {
	report := cleanup.SourceReport{Source: "node_cache_coordination", Category: "nodeResources", Status: "unavailable", Reason: "node_cache_not_ready", ObservedAt: now}
	complete := false
	for _, source := range sources {
		if source.Source == "node_build_cache" && source.Status == "ready" {
			complete = true
		}
	}
	count := 0
	if p.nodeTasks != nil && complete {
		checked := map[string]bool{}
		ready := map[string]bool{}
		report.Status = "ready"
		report.Reason = ""
		for i := range rows {
			row := &rows[i]
			if row.ResourceType != "cache" || row.ManagedTarget == nil || row.Protection != "reference_unknown" {
				continue
			}
			if row.ObservedAt == nil || row.ObservedAt.After(now) || now.Sub(*row.ObservedAt) > 5*time.Minute || row.LastModified == nil || row.LastModified.After(*row.ObservedAt) || row.SizeKnown == nil || !*row.SizeKnown {
				report.Status = "partial"
				report.Reason = "node_cache_not_ready"
				continue
			}
			key := row.NodeUID + "\x00" + row.ManagedTarget.StorageID
			if !checked[key] {
				checked[key] = true
				source, err := p.nodeTaskSource(ctx, *row)
				if err == nil {
					_, _, err = p.nodeTasks.Resolve(ctx, *row, source)
				}
				ready[key] = err == nil
			}
			if !ready[key] {
				report.Status = "partial"
				report.Reason = "node_cache_not_ready"
				continue
			}
			row.Protection = ""
			row.UsageStatus = "unreferenced"
			// Leave UnusedSince unset: managed-cache rules explicitly use LastModified.
			count++
		}
		report.Count = &count
	}
	p.registryMu.Lock()
	p.nodeReady = count > 0
	p.registryMu.Unlock()
	return rows, report
}
