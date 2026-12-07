package cleanup

import (
	"testing"
	"time"
)

func TestPlanFingerprintIgnoresRefreshTimeButBindsResourceState(t *testing.T) {
	before := time.Now().UTC()
	after := before.Add(time.Minute)
	original := []Resource{{ID: "resource", Cluster: "prod", Category: "templates", Observed: true, ObservedAt: &before, Decision: "conditional", References: []Reference{{Key: "version", Kind: "templates", Rank: 4}}}}
	fresh := clone(original)
	fresh[0].ObservedAt = &after
	if fingerprint(original) != fingerprint(fresh) {
		t.Fatal("observation refresh invalidated stable plan")
	}
	fresh[0].References[0].Rank = 2
	if fingerprint(original) == fingerprint(fresh) {
		t.Fatal("changed retention reference not detected")
	}
	fresh = clone(original)
	fresh[0].Protection = "referenced"
	if fingerprint(original) == fingerprint(fresh) {
		t.Fatal("new protection not detected")
	}
}
