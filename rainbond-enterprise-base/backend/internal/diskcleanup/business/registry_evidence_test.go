package business

import (
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

func TestRegistryUnusedEvidencePersistsAndResetsAfterUnknownSource(t *testing.T) {
	now := time.Now().UTC()
	config := Config{URL: "http://console.invalid", Enterprise: "e", Region: "r", AllowHTTP: true, Key: make([]byte, 32), ObservationFile: filepath.Join(t.TempDir(), "observations.json"), Now: func() time.Time { return now }}
	collector, err := New(config)
	if err != nil {
		t.Fatal(err)
	}
	locator := cleanup.ResourceLocator{Kind: "registry_manifest", StorageID: "http://registry.invalid", Repository: "app", Digest: "sha256:" + strings.Repeat("a", 64)}
	id, _ := locator.ResourceID("r")
	artifact, _ := locator.ArtifactID()
	acceptanceCreatedAt := now.Add(-8 * 24 * time.Hour)
	rows := []cleanup.Resource{{ID: id, ArtifactID: artifact, Cluster: "r", Category: "registry_unreferenced", Observed: true, Protection: "reference_unknown", Reason: "reference_unknown", Locator: &locator, Tags: []string{"v1"}, UnusedSince: &acceptanceCreatedAt}}
	observed, err := collector.ObserveRegistryUnused(rows, "owned-generation", true)
	if err != nil || observed[0].UnusedSince == nil || !observed[0].UnusedSince.Equal(acceptanceCreatedAt) || observed[0].Protection != "" || observed[0].Reason != "" || observed[0].Selectable() {
		t.Fatal("invalid initial evidence", err)
	}
	referenced := rows[0]
	referenced.References = []cleanup.Reference{{Key: "deployment", Kind: "workload", Name: "deployment"}}
	referencedConfig := config
	referencedConfig.ObservationFile = filepath.Join(t.TempDir(), "observations.json")
	referencedCollector, err := New(referencedConfig)
	if err != nil {
		t.Fatal(err)
	}
	observed, err = referencedCollector.ObserveRegistryUnused([]cleanup.Resource{referenced}, "owned-generation", true)
	if err != nil || observed[0].UnusedSince != nil || observed[0].Protection != "referenced" || observed[0].Reason != "referenced" || observed[0].UsageStatus != "referenced" {
		t.Fatal("known reference remained unknown", err, observed[0])
	}
	initial := acceptanceCreatedAt
	now = now.Add(9 * 24 * time.Hour)
	restarted, err := New(config)
	if err != nil {
		t.Fatal(err)
	}
	observed, err = restarted.ObserveRegistryUnused(rows, "owned-generation", true)
	if err != nil || !observed[0].UnusedSince.Equal(initial) {
		t.Fatal("unused clock lost on restart", err)
	}
	observed, err = restarted.ObserveRegistryUnused(rows, "owned-generation", false)
	if err != nil || observed[0].UnusedSince != nil || observed[0].Protection == "" {
		t.Fatal("unknown source enabled deletion", err)
	}
	now = now.Add(time.Hour)
	observed, err = restarted.ObserveRegistryUnused(rows, "owned-generation", true)
	if err != nil || !observed[0].UnusedSince.Equal(acceptanceCreatedAt) {
		t.Fatal("unknown interval counted as unused", err)
	}
	now = now.Add(time.Hour)
	observed, err = restarted.ObserveRegistryUnused(rows, "replaced-generation", true)
	if err != nil || !observed[0].UnusedSince.Equal(acceptanceCreatedAt) {
		t.Fatal("replacement reused old idle history", err)
	}
}
