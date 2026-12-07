package kube

import (
	"testing"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/nodeprobe"
)

func packageReplica(id, node, fingerprint string, size uint64) cleanup.Resource {
	known := true
	return cleanup.Resource{ManagedTarget: &nodeprobe.ManagedTarget{NodeUID: node, StorageID: "shared", Entry: "event", Fingerprint: fingerprint}, ID: id, Cluster: "r", Category: "uploads", ResourceType: "node_upload_package", NodeUID: node, SizeKnown: &known, SizeBytes: size, Protection: "reference_unknown", Decision: "protected"}
}

func TestSharedPackageReplicasAreCollapsedOnlyWhenIdentical(t *testing.T) {
	rows := deduplicateUploadPackages([]cleanup.Resource{packageReplica("b", "node-b", "same", 10), packageReplica("a", "node-a", "same", 10), {ID: "other", Category: "templates"}})
	if len(rows) != 2 || rows[0].ID != "a" || rows[1].ID != "other" {
		t.Fatal("identical shared package was not deterministically collapsed", rows)
	}
	rows = deduplicateUploadPackages([]cleanup.Resource{packageReplica("a", "node-a", "one", 10), packageReplica("b", "node-b", "two", 11)})
	if len(rows) != 2 || rows[0].Protection != "inventory_conflict" || rows[1].Protection != "inventory_conflict" {
		t.Fatal("conflicting shared observations became candidates", rows)
	}
}
