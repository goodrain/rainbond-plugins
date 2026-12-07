package kube

import (
	"sort"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

func bindVersionManifestTargets(rows []cleanup.Resource, referencesComplete bool) []cleanup.Resource {
	registryRows := map[string]cleanup.Resource{}
	for _, row := range rows {
		if row.Category == "registry_unreferenced" {
			registryRows[row.ID] = row
		}
	}
	for n := range rows {
		row := &rows[n]
		if row.Retirement == nil || !((row.Category == "rollbacks" && row.Retirement.Kind == "build_version") || (row.Category == "templates" && row.Retirement.Kind == "template_version")) {
			continue
		}
		row.ManifestTargets = nil
		if row.Protection != "" {
			continue
		}
		if !referencesComplete {
			row.Protection = "manifest_references_incomplete"
			continue
		}
		if row.SizeKnown == nil || !*row.SizeKnown || len(row.Related) == 0 {
			row.Protection = "manifest_inventory_incomplete"
			continue
		}
		targets := []cleanup.ManifestTarget{}
		seen := map[string]bool{}
		failure := ""
		for _, related := range row.Related {
			if related.Kind != "registry_manifest" || seen[related.Key] {
				continue
			}
			seen[related.Key] = true
			manifest, exists := registryRows[related.Key]
			if !exists || manifest.Locator == nil || !manifest.Observed || manifest.SizeKnown == nil || !*manifest.SizeKnown {
				failure = "manifest_inventory_incomplete"
				break
			}
			resourceID, err := manifest.Locator.ResourceID(row.Cluster)
			artifactID, artifactErr := manifest.Locator.ArtifactID()
			if err != nil || artifactErr != nil || resourceID != manifest.ID || artifactID != manifest.ArtifactID {
				failure = "manifest_inventory_incomplete"
				break
			}
			self := map[string]bool{row.ID: true}
			for _, key := range row.RetirementSelfReferences {
				self[key] = true
			}
			owned, shared := false, false
			for _, ref := range manifest.References {
				if ref.Key == row.ID {
					owned = true
				}
				if !self[ref.Key] {
					shared = true
				}
			}
			if !owned || shared {
				failure = "manifest_shared"
				break
			}
			targets = append(targets, cleanup.ManifestTarget{ResourceID: manifest.ID, ArtifactID: manifest.ArtifactID, Locator: *manifest.Locator, Tags: append([]string(nil), manifest.Tags...), SizeBytes: manifest.SizeBytes})
		}
		if failure != "" || len(targets) == 0 {
			if failure == "" {
				failure = "manifest_inventory_incomplete"
			}
			row.Protection = failure
			continue
		}
		sort.Slice(targets, func(i, j int) bool {
			if targets[i].Locator.Repository == targets[j].Locator.Repository {
				return targets[i].Locator.Digest < targets[j].Locator.Digest
			}
			return targets[i].Locator.Repository < targets[j].Locator.Repository
		})
		row.ManifestTargets = targets
	}
	return rows
}
