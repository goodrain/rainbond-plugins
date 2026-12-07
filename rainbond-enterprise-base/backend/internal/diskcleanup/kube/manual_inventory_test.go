package kube

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/nodeprobe"
)

type ownedCacheCollector struct {
	dir   string
	fail  bool
	calls int
}

func (c *ownedCacheCollector) PrepareCache(context.Context, nodeprobe.NodeExecutorLocator) (nodeprobe.CacheSource, error) {
	return nodeprobe.CacheSource{Registration: nodeprobe.CacheRegistration{StorageID: strings.Repeat("a", 64), Generation: "one", RootPath: "/cache/build"}, NodeName: "node", NodeUID: "node-uid"}, nil
}
func (c *ownedCacheCollector) CollectCache(ctx context.Context, l nodeprobe.NodeExecutorLocator, id string, src nodeprobe.CacheSource) (nodeprobe.CacheInventoryJob, error) {
	c.calls++
	if c.fail {
		return nodeprobe.CacheInventoryJob{State: "failed"}, nil
	}
	n := 0
	report := nodeprobe.Report{ScanID: id, Version: 1, Region: "region", Node: "node", NodeUID: "node-uid", ObservedAt: time.Now().UTC(), Sources: []cleanup.SourceReport{{Source: "node_build_cache", Status: "ready", Count: &n}}}
	return nodeprobe.CacheInventoryJob{State: "succeeded", Report: &report}, nil
}

func TestManualInventoryRequiresCurrentReportAndPreservesPartialSources(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/nodes" {
			w.Write([]byte(`{"metadata":{"resourceVersion":"1"},"items":[{"metadata":{"name":"node","uid":"node-uid"}}]}`))
			return
		}
		w.Write([]byte(`{"metadata":{"resourceVersion":"1"},"items":[{"metadata":{"name":"chaos","uid":"pod-uid","labels":{"name":"rbd-chaos"}},"spec":{"nodeName":"node"},"status":{"phase":"Running"}}]}`))
	}))
	defer server.Close()
	token := filepath.Join(t.TempDir(), "token")
	os.WriteFile(token, []byte("isolated-fixture"), 0600)
	p := &Provider{region: "region", endpoint: server.URL, client: server.Client(), tokenFile: token, NodeReportDir: t.TempDir()}
	c := &ownedCacheCollector{dir: p.NodeReportDir}
	p.ConfigureNodeCollector(c)
	if err := p.RefreshInventory(context.Background(), "region", "scan"); err != nil || c.calls != 1 || p.nodeCollectionFailed {
		t.Fatal("current report not collected", err, c.calls)
	}
	if freshCacheReport(p.NodeReportDir, strings.Repeat("a", 64), "other-scan", "region", "node", "node-uid") {
		t.Fatal("old report reused for new scan")
	}
	c.fail = true
	if err := p.RefreshInventory(context.Background(), "region", "scan2"); err != nil || !p.nodeCollectionFailed {
		t.Fatal("one source failure erased entire scan or reused old report", err)
	}
	sources := []cleanup.SourceReport{{Source: "node_build_cache", Status: "ready"}, {Source: "cri_images", Status: "ready"}}
	p.applyManualCollectionStatus(sources)
	if sources[0].Status == "ready" || sources[1].Status != "ready" {
		t.Fatal("wrong source marked incomplete", sources)
	}
}
