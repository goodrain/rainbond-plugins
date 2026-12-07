package kube

import (
	"testing"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

func TestPositiveUploadPackageReferenceProtectsEveryNodeReplica(t *testing.T) {
	rows := []cleanup.Resource{
		{ID: "business", Cluster: "r", Category: "uploads", ResourceType: "upload_package", ArtifactID: "upload-event:r:owned", Protection: "referenced", UsageStatus: "referenced"},
		{ID: "business-other", Cluster: "r", Category: "uploads", ResourceType: "upload_package", ArtifactID: "upload-event:r:other", Protection: "reference_unknown", UsageStatus: "unknown"},
		{ID: "temporary", Cluster: "r", Category: "uploads", ResourceType: "node_upload_package", ArtifactID: "upload-event:r:owned", Protection: "reference_unknown", UsageStatus: "unknown"},
		{ID: "retained", Cluster: "r", Category: "uploads", ResourceType: "node_upload_package", ArtifactID: "upload-event:r:owned", Protection: "reference_unknown", UsageStatus: "unknown"},
		{ID: "unmatched", Cluster: "r", Category: "uploads", ResourceType: "node_upload_package", ArtifactID: "upload-event:r:other", Protection: "reference_unknown", UsageStatus: "unknown"},
	}
	unreferenced := applyUploadPackageReferences(rows, true)
	for _, index := range []int{2, 3} {
		if rows[index].Protection != "referenced" || rows[index].UsageStatus != "referenced" || rows[index].Decision != "protected" || rows[index].Reason != "referenced" {
			t.Fatal("positive business reference did not protect node replica", rows[index])
		}
	}
	if rows[4].Protection != "reference_unknown" || rows[4].UsageStatus != "unknown" {
		t.Fatal("absence of positive evidence was treated as unreferenced", rows[4])
	}
	if unreferenced["upload-event:r:owned"] || !unreferenced["upload-event:r:other"] {
		t.Fatal("complete reference result did not preserve exact unused events", unreferenced)
	}
}
