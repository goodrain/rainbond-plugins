package kube

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/nodeprobe"
)

func TestNodeTaskSourceRequiresUniqueMatchingSystemPod(t *testing.T) {
	body := `{"metadata":{"resourceVersion":"1"},"items":[{"metadata":{"name":"chaos","uid":"pod-uid","labels":{"name":"rbd-chaos"}},"spec":{"nodeName":"node"},"status":{"phase":"Running"}}]}`
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/namespaces/rbd-system/pods" || r.URL.Query().Get("labelSelector") != "name=rbd-chaos" || r.URL.Query().Get("fieldSelector") != "spec.nodeName=node" {
			t.Error("unscoped discovery", r.URL.String())
		}
		w.Write([]byte(body))
	}))
	defer server.Close()
	token := filepath.Join(t.TempDir(), "credential")
	os.WriteFile(token, []byte("isolated-fixture"), 0600)
	p := &Provider{region: "region", endpoint: server.URL, tokenFile: token, client: server.Client()}
	resource := cleanup.Resource{Cluster: "region", Node: "node", NodeUID: "node-uid"}
	selected, err := p.nodeTaskSource(context.Background(), resource)
	if err != nil || selected.Pod != "chaos" || selected.PodUID != "pod-uid" {
		t.Fatal(selected, err)
	}
	for _, invalid := range []string{
		`{"items":[]}`,
		`{"metadata":{"resourceVersion":"1","continue":"next"},"items":[]}`,
		`{"metadata":{"resourceVersion":"1"},"items":[{},{}]}`,
		`{"metadata":{"resourceVersion":"1"},"items":[{"metadata":{"name":"chaos","uid":"pod-uid","labels":{"name":"rbd-chaos"}},"spec":{"nodeName":"different"},"status":{"phase":"Running"}}]}`,
	} {
		body = invalid
		if _, err := p.nodeTaskSource(context.Background(), resource); err == nil {
			t.Fatal("ambiguous or changed source accepted")
		}
	}
}

func TestNodeDeleteRefusesCollectingSourceBeforeAdmission(t *testing.T) {
	volume := "volume-uid"
	sum := sha256.Sum256([]byte("managed-build-cache\x00" + volume))
	storageID := hex.EncodeToString(sum[:])
	root := t.TempDir()
	os.WriteFile(filepath.Join(root, "entry"), []byte("owned"), 0600)
	report, err := nodeprobe.Collect(context.Background(), nodeprobe.Config{Region: "region", Node: "node", NodeUID: "node-uid", Roots: []nodeprobe.Root{{Kind: "cache", StorageID: storageID, Path: root}}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	resource := report.Resources[0]
	resource.Decision = "direct"
	resource.Protection = ""
	prepared := 0
	mode := "collecting"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/namespaces/rbd-system/pods" {
			w.Write([]byte(`{"metadata":{"resourceVersion":"1"},"items":[{"metadata":{"name":"chaos","uid":"pod-uid","labels":{"name":"rbd-chaos"}},"spec":{"nodeName":"node"},"status":{"phase":"Running"}}]}`))
			return
		}
		if r.URL.Path != "/v2/cleanup/managed-cache/prepare" {
			t.Error("native admission attempted before readiness", r.URL.Path)
			w.WriteHeader(500)
			return
		}
		prepared++
		registration := nodeprobe.CacheRegistration{StorageID: storageID, Generation: "one", VolumeUID: volume, RootPath: "/cache/build"}
		raw, _ := json.Marshal(registration)
		fp := sha256.Sum256(raw)
		json.NewEncoder(w).Encode(map[string]interface{}{"bean": map[string]interface{}{"protocol": 1, "quiescent": true, "registration": registration, "node_uid": "node-uid", "node_name": "node", "storage": map[string]interface{}{"storage_id": storageID, "generation": "one", "mode": mode, "revision": 1, "registration_fingerprint": hex.EncodeToString(fp[:])}}})
	}))
	defer server.Close()
	token := filepath.Join(t.TempDir(), "credential")
	os.WriteFile(token, []byte("isolated-fixture"), 0600)
	client, err := nodeprobe.NewNodeCoordinator(nodeprobe.NodeCoordinatorConfig{Endpoint: server.URL, Token: "isolated-fixture", AllowHTTP: true})
	if err != nil {
		t.Fatal(err)
	}
	store, err := nodeprobe.NewDispatchStore(t.TempDir(), client)
	if err != nil {
		t.Fatal(err)
	}
	p := &Provider{region: "region", endpoint: server.URL, tokenFile: token, client: server.Client(), nodeTasks: store}
	result, err := p.deleteNodeResource(context.Background(), "task", resource)
	if err != nil || result.State != "failed" || prepared != 1 {
		t.Fatal("unready store not rejected before mutation", result, err)
	}
	if _, err := store.Load("task", resource); !os.IsNotExist(err) {
		t.Fatal("created dispatch for unready source", err)
	}
	resource.Protection = "reference_unknown"
	rows, coverage := p.observeNodeCandidates(context.Background(), []cleanup.Resource{resource}, []cleanup.SourceReport{{Source: "node_build_cache", Status: "ready"}}, time.Now().UTC())
	if rows[0].Protection == "" || coverage.Status != "partial" || p.CheckOperation(context.Background(), "region", "nodeResources", cleanup.OperationDelete) == nil {
		t.Fatal("unready source enabled candidate")
	}
	mode = "ready"
	rows, coverage = p.observeNodeCandidates(context.Background(), []cleanup.Resource{resource}, []cleanup.SourceReport{{Source: "node_build_cache", Status: "ready"}}, time.Now().UTC())
	if rows[0].Protection != "" || rows[0].UnusedSince != nil || coverage.Status != "ready" || p.CheckOperation(context.Background(), "region", "nodeResources", cleanup.OperationDelete) != nil {
		t.Fatal("verified candidate unavailable or invented idle time")
	}
	data, err := os.ReadFile(filepath.Join(root, "entry"))
	if err != nil || string(data) != "owned" {
		t.Fatal("source changed", err)
	}
}
