package kube

import "github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"

// applyUploadPackageReferences propagates positive business evidence to every
// measured node replica and returns exact events whose complete business audit
// proved no reference. The returned set is still not deletion readiness.
func applyUploadPackageReferences(rows []cleanup.Resource, complete bool) map[string]bool {
	referenced := map[string]bool{}
	unreferenced := map[string]bool{}
	for _, row := range rows {
		if row.Category == "uploads" && row.ResourceType == "upload_package" && row.ArtifactID != "" {
			if row.Protection == "referenced" && row.UsageStatus == "referenced" {
				referenced[row.ArtifactID] = true
			} else if complete {
				unreferenced[row.ArtifactID] = true
			}
		}
	}
	for artifact := range referenced {
		delete(unreferenced, artifact)
	}
	for index := range rows {
		row := &rows[index]
		if row.Category != "uploads" || row.ResourceType != "node_upload_package" || !referenced[row.ArtifactID] {
			continue
		}
		row.Protection = "referenced"
		row.UsageStatus = "referenced"
		row.Decision = "protected"
		row.Reason = "referenced"
	}
	return unreferenced
}
