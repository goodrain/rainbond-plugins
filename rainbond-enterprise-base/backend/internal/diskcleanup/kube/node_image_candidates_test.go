package kube

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/nodeprobe"
)

func TestNodeImageCandidatesRequireCompleteReferencesAndTrackRealIdleTime(t *testing.T) {
	domain := sha256.Sum256([]byte("managed-build-cache\x00volume"))
	storageID := hex.EncodeToString(domain[:])
	registration := nodeprobe.CacheRegistration{StorageID: storageID, Generation: "generation", VolumeUID: "volume", RootPath: "/cache/build"}
	config := nodeprobe.Config{Region: "r", Node: "node", NodeUID: "node-uid", RuntimeEndpoint: "unix:///runtime/containerd.sock", Roots: []nodeprobe.Root{{Kind: "cache", StorageID: storageID, Path: t.TempDir()}}}
	command := func(_ context.Context, args ...string) ([]byte, error) {
		if args[4] == "images" {
			return []byte(`{"images":[{"id":"sha256:` + strings.Repeat("a", 64) + `","repoTags":["example/selected:old"],"size":9},{"id":"sha256:` + strings.Repeat("b", 64) + `","repoTags":["example/retained:old"],"size":2}]}`), nil
		}
		return []byte(`{"containers":[]}`), nil
	}
	report, err := nodeprobe.Collect(context.Background(), config, command)
	if err != nil {
		t.Fatal(err)
	}
	inventory := report.Resources
	complete := true
	protocol := 1
	references := []string{}
	referenceReads := 0
	coreTransport := packageTaskRoundTrip(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path == "/v2/cleanup/managed-cache/prepare" {
			raw, _ := json.Marshal(registration)
			fingerprint := sha256.Sum256(raw)
			return packageTaskResponse(map[string]any{"bean": map[string]any{"protocol": 1, "quiescent": true, "registration": registration, "storage": map[string]any{"storage_id": storageID, "generation": "generation", "registration_fingerprint": hex.EncodeToString(fingerprint[:]), "mode": "ready", "revision": 1}, "node_name": "node", "node_uid": "node-uid", "node_image_protocol": protocol}}), nil
		}
		if strings.HasSuffix(r.URL.Path, "/reference-inventory") {
			referenceReads++
			return packageTaskResponse(map[string]any{"bean": map[string]any{"protocol": 1, "storage_id": storageID, "generation": "generation", "region_records_complete": complete, "images": references}}), nil
		}
		t.Fatalf("unexpected coordination call %s", r.URL.Path)
		return nil, nil
	})
	coordinator, err := nodeprobe.NewNodeCoordinator(nodeprobe.NodeCoordinatorConfig{Endpoint: "http://core.invalid", Token: "isolated-fixture-placeholder", AllowHTTP: true, Transport: coreTransport})
	if err != nil {
		t.Fatal(err)
	}
	directory := t.TempDir()
	dispatch, err := nodeprobe.NewDispatchStore(directory, coordinator)
	if err != nil {
		t.Fatal(err)
	}
	kubeTransport := packageTaskRoundTrip(func(*http.Request) (*http.Response, error) {
		return packageTaskResponse(map[string]any{"metadata": map[string]any{"resourceVersion": "1"}, "items": []any{map[string]any{"metadata": map[string]any{"name": "builder", "uid": "builder-uid", "labels": map[string]string{"name": "rbd-chaos"}}, "spec": map[string]string{"nodeName": "node"}, "status": map[string]string{"phase": "Running"}}}}), nil
	})
	token := filepath.Join(t.TempDir(), "fixture")
	if err := os.WriteFile(token, []byte("isolated-fixture-placeholder"), 0600); err != nil {
		t.Fatal(err)
	}
	p := &Provider{region: "r", endpoint: "http://kube.invalid", client: &http.Client{Transport: kubeTransport}, tokenFile: token, nodeTasks: dispatch, nodeCRIComplete: map[string]bool{"node-uid": true}}
	now := time.Now().UTC()
	rows, source := p.observeNodeImageCandidates(context.Background(), append([]cleanup.Resource(nil), inventory...), now)
	if source.Status != "ready" || source.Count == nil || *source.Count != 2 || !p.nodeReady || referenceReads != 1 {
		t.Fatal("complete image inventory was not admitted", source, referenceReads)
	}
	for _, row := range rows {
		if row.Protection != "" || row.UnusedSince == nil || !row.UnusedSince.Equal(now) {
			t.Fatal("first unused observation was invented or not persisted", row.Protection, row.UnusedSince)
		}
	}
	references = []string{"docker.io/example/selected:old"}
	rows, source = p.observeNodeImageCandidates(context.Background(), append([]cleanup.Resource(nil), inventory...), now.Add(time.Second))
	if source.Count == nil || *source.Count != 1 {
		t.Fatal("desired workload reference ignored", source)
	}
	for _, row := range rows {
		if strings.Contains(row.Name, "selected") && (row.Protection != "referenced" || row.UnusedSince != nil) {
			t.Fatal("referenced image stayed selectable")
		}
	}
	complete = false
	rows, source = p.observeNodeImageCandidates(context.Background(), append([]cleanup.Resource(nil), inventory...), now.Add(2*time.Second))
	if source.Status != "partial" || *source.Count != 0 {
		t.Fatal("incomplete evidence accepted as no references", source)
	}
	complete = true
	references = []string{}
	rows, source = p.observeNodeImageCandidates(context.Background(), append([]cleanup.Resource(nil), inventory...), now.Add(3*time.Second))
	for _, row := range rows {
		if row.UnusedSince == nil || !row.UnusedSince.Equal(now.Add(3*time.Second)) {
			t.Fatal("unknown interval reused old idle evidence")
		}
	}
	protocol = 0
	_, source = p.observeNodeImageCandidates(context.Background(), append([]cleanup.Resource(nil), inventory...), now.Add(4*time.Second))
	if source.Status != "partial" || *source.Count != 0 {
		t.Fatal("old Core advertised image deletion", source)
	}
	protocol = 1
	p.nodeCRIComplete["node-uid"] = false
	_, source = p.observeNodeImageCandidates(context.Background(), append([]cleanup.Resource(nil), inventory...), now.Add(5*time.Second))
	if *source.Count != 0 {
		t.Fatal("partial CRI inventory admitted")
	}
}
