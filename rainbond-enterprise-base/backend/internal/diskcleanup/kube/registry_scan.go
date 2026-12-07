package kube

import (
	"context"
	"slices"
	"sort"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/registry"
)

// Scan evidence only starts the idle clock. Eligible applies the user's rules;
// execution still acquires admission and audits references again before DELETE.
func (p *Provider) observeRegistryCandidates(ctx context.Context, rows []cleanup.Resource, workloads cleanup.SourceReport) ([]cleanup.Resource, cleanup.SourceReport) {
	report := cleanup.SourceReport{Source: "registry_reference_evidence", Category: "registry_unreferenced", Status: "not_configured", Reason: "business_reference_unverified", ObservedAt: time.Now().UTC()}
	if p.business == nil {
		return rows, report
	}
	scope := p.registryObservationScope
	if scope == "" {
		scope = "unconfigured"
	}
	complete := p.registryCoordination != nil && p.registry != nil && p.registry.HasStorageInventory() && workloads.Status == "ready"
	if p.registryCoordination == nil {
		report.Reason = "registry_coordination_unready"
	} else if p.registry == nil || !p.registry.HasStorageInventory() {
		report.Reason = "registry_storage_unverified"
	} else if workloads.Status != "ready" {
		report.Reason = "workload_reference_incomplete"
	}
	evidence := append([]cleanup.Resource(nil), rows...)
	if complete {
		images, err := p.registryCoordination.ReferenceImages(ctx)
		if err != nil {
			complete = false
			report.Reason = "registry_coordination_unready"
		} else {
			evidence = append(evidence, cleanup.Resource{ID: "region-retained-references", Category: "rollbacks", Images: images})
		}
	}
	if complete {
		for _, kind := range []string{"templates", "snapshots", "components"} {
			result, err := p.business.ReferenceInventory(ctx, kind)
			if err != nil || !result.ReferencesComplete || result.CoreUpgradeRequired || len(result.FailedScopes) > 0 {
				complete = false
				report.Reason = "business_reference_unverified"
				break
			}
			evidence = append(evidence, result.Resources...)
		}
	}
	if complete {
		graph, err := p.registry.Graph(ctx)
		roots, graphErr := graph.ScanRoots()
		if err != nil || graphErr != nil {
			complete = false
			report.Reason = "registry_graph_unverified"
		} else {
			tagsByManifest := map[registry.ManifestKey][]string{}
			for _, node := range graph.Manifests {
				tags := append([]string{}, node.Tags...)
				sort.Strings(tags)
				tagsByManifest[registry.ManifestKey{Repository: node.Repository, Digest: node.Digest}] = tags
			}
			for n := range evidence[:len(rows)] {
				r := &evidence[n]
				if r.Category != "registry_unreferenced" {
					continue
				}
				if r.Locator == nil || r.Locator.StorageID != graph.StorageID {
					complete = false
					report.Reason = "registry_graph_unverified"
					break
				}
				key := registry.ManifestKey{Repository: r.Locator.Repository, Digest: r.Locator.Digest}
				tags := append([]string{}, r.Tags...)
				sort.Strings(tags)
				current, exists := tagsByManifest[key]
				if !roots[key] || !exists || !slices.Equal(tags, current) {
					// Changes during collection and retained parent manifests
					// cannot be certified as unreferenced scan candidates.
					r.Protection = "registry_graph_unverified"
				}
			}
		}
	}
	if complete {
		linkKnownReferences(evidence, p.RegistryAliases)
	}
	observed, err := p.business.ObserveRegistryUnused(evidence[:len(rows)], scope, complete)
	if err != nil {
		// A failed persistence write must not expose partially certified candidates.
		for n := range rows {
			if rows[n].Category == "registry_unreferenced" {
				rows[n].UnusedSince = nil
				rows[n].Protection = "reference_unknown"
			}
		}
		report.Status = "unavailable"
		report.Reason = "source_read_failed"
		return rows, report
	}
	if p.registryCoordination != nil {
		report.Status = "partial"
	}
	if complete {
		report.Status = "ready"
		report.Reason = ""
	}
	return observed, report
}
