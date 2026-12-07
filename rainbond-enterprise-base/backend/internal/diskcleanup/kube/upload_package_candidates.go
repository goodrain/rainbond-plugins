package kube

import (
	"context"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

// observeUploadPackageCandidates removes the provisional guard only when the
// complete business audit says the event is unused, the physical inventory is
// fresh and complete, and Core independently certifies the package store.
func (p *Provider) observeUploadPackageCandidates(ctx context.Context, rows []cleanup.Resource, sources []cleanup.SourceReport, unreferenced map[string]bool, now time.Time) ([]cleanup.Resource, cleanup.SourceReport) {
	report := cleanup.SourceReport{Source: "node_upload_coordination", Category: "uploads", Status: "unavailable", Reason: "node_upload_packages_not_ready", ObservedAt: now}
	readySources := map[string]bool{}
	for _, source := range sources {
		if source.Source == "node_upload_events" || source.Source == "node_upload_components" {
			readySources[source.Source] = source.Status == "ready"
		}
	}
	count := 0
	if p.nodeTasks != nil && len(unreferenced) > 0 {
		checked := map[string]bool{}
		ready := map[string]bool{}
		report.Status = "ready"
		report.Reason = ""
		for index := range rows {
			row := &rows[index]
			if row.Category != "uploads" || row.ResourceType != "node_upload_package" || row.ManagedTarget == nil || row.Protection != "reference_unknown" || !unreferenced[row.ArtifactID] {
				continue
			}
			if !readySources[row.Source] || row.ObservedAt == nil || row.ObservedAt.After(now) || now.Sub(*row.ObservedAt) > 5*time.Minute || row.LastModified == nil || row.LastModified.After(*row.ObservedAt) || row.SizeKnown == nil || !*row.SizeKnown {
				report.Status = "partial"
				report.Reason = "node_upload_packages_not_ready"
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
				report.Reason = "node_upload_packages_not_ready"
				continue
			}
			row.Protection = ""
			row.UsageStatus = "unreferenced"
			unused := *row.LastModified
			row.UnusedSince = &unused
			count++
		}
		report.Count = &count
	}
	p.registryMu.Lock()
	p.packageReady = count > 0
	p.packageCount = count
	p.registryMu.Unlock()
	return rows, report
}
