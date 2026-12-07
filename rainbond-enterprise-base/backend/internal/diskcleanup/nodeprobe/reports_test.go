package nodeprobe

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

func TestReportsRequireFreshScopeAndDeduplicateSharedStorage(t *testing.T) {
	dir := t.TempDir()
	now := time.Now().UTC()
	count := 1
	for _, node := range []string{"a", "b"} {
		report := Report{Version: 1, Region: "r", Node: node, NodeUID: node, ObservedAt: now, Resources: []cleanup.Resource{{ID: "shared", Cluster: "r", Node: node, NodeUID: node, Category: "nodeResources", Source: "node_build_cache", SizeBytes: 123, ObservedAt: &now}}, Sources: []cleanup.SourceReport{{Source: "node_build_cache", Status: "ready", Count: &count}}}
		data, _ := json.Marshal(report)
		if err := os.WriteFile(filepath.Join(dir, node+".json"), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	rows, sources, _ := ReadReports(context.Background(), dir, "r", map[string]bool{"a": true, "b": true}, now)
	if len(rows) != 1 || rows[0].SizeBytes != 123 {
		t.Fatal("shared cache counted twice")
	}
	for _, source := range sources {
		if source.Source == "node_build_cache" && (source.Count == nil || *source.Count != 1 || source.Status != "ready") {
			t.Fatal(source)
		}
	}
	rows, sources, _ = ReadReports(context.Background(), dir, "r", map[string]bool{"a": true, "b": true}, now.Add(6*time.Minute))
	if len(rows) != 0 {
		t.Fatal("stale reports returned as current inventory")
	}
	for _, source := range sources {
		if source.Count != nil {
			t.Fatal("missing report reported zero items")
		}
	}
}

func TestCurrentCacheScopePreservesIndependentRuntimeCoverage(t *testing.T) {
	dir := t.TempDir()
	now := time.Now().UTC()
	one := 1
	save := func(name string, report Report) {
		raw, _ := json.Marshal(report)
		if err := os.WriteFile(filepath.Join(dir, name+".json"), raw, 0600); err != nil {
			t.Fatal(err)
		}
	}
	save("cache", Report{Version: 1, ScanID: "current", Region: "r", Node: "a", NodeUID: "a", ObservedAt: now, Sources: []cleanup.SourceReport{{Source: "node_build_cache", Status: "ready", Count: &one}, {Source: "cri_images", Status: "not_configured"}}, Resources: []cleanup.Resource{{ID: "cache", Cluster: "r", Node: "a", NodeUID: "a", Category: "nodeResources", Source: "node_build_cache", SizeBytes: 123}}})
	for _, node := range []string{"a", "b"} {
		save("runtime-"+node, Report{Version: 1, Region: "r", Node: node, NodeUID: node, ObservedAt: now, Sources: []cleanup.SourceReport{{Source: "cri_images", Status: "ready", Count: &one}}, Resources: []cleanup.Resource{{ID: "image-" + node, Cluster: "r", Node: node, NodeUID: node, Category: "nodeResources", Source: "cri_images", SizeBytes: 456}}})
	}
	save("obsolete-cache", Report{Version: 1, ScanID: "previous", Region: "r", Node: "removed", NodeUID: "removed", ObservedAt: now.Add(-time.Hour), Sources: []cleanup.SourceReport{{Source: "node_build_cache", Status: "ready", Count: &one}}})
	rows, sources, cri := ReadReportsWithCacheScope(context.Background(), dir, "r", map[string]bool{"a": true, "b": true}, now, &CacheReportScope{ScanID: "current", Nodes: map[string]bool{"a": true}})
	if len(rows) != 3 || len(cri) != 2 {
		t.Fatal("independent reports lost", len(rows), cri)
	}
	for _, source := range sources {
		if (source.Source == "node_build_cache" || source.Source == "cri_images") && source.Status != "ready" {
			t.Fatal("unrelated obsolete cache or unconfigured source overwrote current report", source)
		}
	}
}
