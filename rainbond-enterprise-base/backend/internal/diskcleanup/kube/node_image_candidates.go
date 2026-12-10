package kube

import (
	"context"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/nodeprobe"
)

func (p *Provider) observeNodeImageCandidates(ctx context.Context, rows []cleanup.Resource, now time.Time) ([]cleanup.Resource, cleanup.SourceReport) {
	report := cleanup.SourceReport{Source: "node_image_coordination", Category: "nodeResources", Status: "not_configured", Reason: "node_image_executor_required", ObservedAt: now}
	if p.nodeTasks == nil {
		return rows, report
	}
	report.Status, report.Reason = "ready", ""
	count := 0
	refs := map[string][]string{}
	checked := map[string]bool{}
	for i := range rows {
		r := &rows[i]
		if r.ResourceType != "images" || r.Source != "cri_images" || r.ManagedTarget == nil {
			continue
		}
		eligible := r.Protection == "reference_unknown" && len(r.References) == 0 && r.ObservedAt != nil && !r.ObservedAt.After(now) && now.Sub(*r.ObservedAt) <= 5*time.Minute
		p.registryMu.Lock()
		complete := p.nodeCRIComplete[r.NodeUID]
		p.registryMu.Unlock()
		eligible = eligible && complete
		key := r.NodeUID + "\x00" + r.ManagedTarget.StorageID
		if eligible && !checked[key] {
			checked[key] = true
			source, err := p.nodeTaskSource(ctx, *r)
			if err == nil {
				var observation nodeprobe.CacheSource
				observation, _, err = p.nodeTasks.Resolve(ctx, *r, source)
				if err == nil {
					refs[key], err = p.nodeTasks.ImageReferences(ctx, observation)
				}
			}
			if err != nil {
				report.Status, report.Reason = "partial", "node_image_references_unavailable"
			}
		}
		if eligible && refs[key] == nil {
			eligible = false
		}
		if eligible && nodeprobe.NodeImageReferenced(*r, refs[key]) {
			eligible = false
			r.Protection = "referenced"
			r.UsageStatus = "referenced"
		}
		at, err := p.nodeTasks.ObserveImage(*r, now, eligible)
		if err != nil {
			report.Status, report.Reason = "partial", "node_image_observation_unavailable"
			continue
		}
		if eligible && at != nil {
			r.UnusedSince = at
			r.Protection = ""
			r.UsageStatus = "unreferenced"
			count++
		}
	}
	report.Count = &count
	if count > 0 {
		p.registryMu.Lock()
		p.nodeReady = true
		p.registryMu.Unlock()
	}
	return rows, report
}
