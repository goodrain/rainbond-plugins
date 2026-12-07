package kube

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/nodeprobe"
)

type sharedCacheCollector struct {
	root       string
	calls      []string
	failSecond bool
}

func (c *sharedCacheCollector) PrepareCache(_ context.Context, l nodeprobe.NodeExecutorLocator) (nodeprobe.CacheSource, error) {
	node := strings.TrimPrefix(l.Pod, "chaos-")
	if c.failSecond && node == "b" {
		return nodeprobe.CacheSource{}, errors.New("unverified source")
	}
	return nodeprobe.CacheSource{Registration: nodeprobe.CacheRegistration{StorageID: strings.Repeat("a", 64), Generation: "one", VolumeUID: "shared", RootPath: "/cache/build"}, NodeName: node, NodeUID: node + "-uid"}, nil
}
func (c *sharedCacheCollector) CollectCache(ctx context.Context, l nodeprobe.NodeExecutorLocator, id string, src nodeprobe.CacheSource) (nodeprobe.CacheInventoryJob, error) {
	c.calls = append(c.calls, src.NodeName)
	report, err := nodeprobe.Collect(ctx, nodeprobe.Config{ScanID: id, Region: "region", Node: src.NodeName, NodeUID: src.NodeUID, Roots: []nodeprobe.Root{{Kind: "cache", StorageID: src.Registration.StorageID, Path: c.root}}}, nil)
	return nodeprobe.CacheInventoryJob{State: "succeeded", Report: &report}, err
}

func TestSharedCacheIsCollectedOnceWithoutHidingUnknownNodes(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/nodes" {
			w.Write([]byte(`{"metadata":{"resourceVersion":"1"},"items":[{"metadata":{"name":"b","uid":"b-uid"}},{"metadata":{"name":"a","uid":"a-uid"}}]}`))
			return
		}
		node := strings.TrimPrefix(r.URL.Query().Get("fieldSelector"), "spec.nodeName=")
		w.Write([]byte(`{"metadata":{"resourceVersion":"1"},"items":[{"metadata":{"name":"chaos-` + node + `","uid":"pod-` + node + `","labels":{"name":"rbd-chaos"}},"spec":{"nodeName":"` + node + `"},"status":{"phase":"Running"}}]}`))
	}))
	defer server.Close()
	token := filepath.Join(t.TempDir(), "token")
	os.WriteFile(token, []byte("isolated-fixture"), 0600)
	p := &Provider{region: "region", endpoint: server.URL, client: server.Client(), tokenFile: token, NodeReportDir: t.TempDir()}
	c := &sharedCacheCollector{root: t.TempDir()}
	os.WriteFile(filepath.Join(c.root, "owned-entry"), []byte("owned-data"), 0600)
	p.ConfigureNodeCollector(c)
	if err := p.RefreshInventory(context.Background(), "region", "scan-one"); err != nil || p.nodeCollectionFailed || strings.Join(c.calls, ",") != "a" {
		t.Fatal("shared store duplicated or discovery order changed target", err, c.calls)
	}
	rows, sources, _ := nodeprobe.ReadReportsWithCacheScope(context.Background(), p.NodeReportDir, "region", map[string]bool{"a-uid": true, "b-uid": true}, time.Now(), p.cacheReportScope())
	if len(rows) != 1 {
		t.Fatal("shared resource counted twice", len(rows))
	}
	for _, source := range sources {
		if source.Source == "node_build_cache" && source.Status != "ready" {
			t.Fatal("shared storage coverage lost", source)
		}
		if source.Source == "cri_images" && source.Status == "ready" {
			t.Fatal("missing node runtime hidden")
		}
	}
	c.calls = nil
	c.failSecond = true
	if err := p.RefreshInventory(context.Background(), "region", "scan-two"); err != nil || !p.nodeCollectionFailed {
		t.Fatal("unverified alias accepted", err)
	}
}
