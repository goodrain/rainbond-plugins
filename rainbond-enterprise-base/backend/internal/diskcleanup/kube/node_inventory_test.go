package kube

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestNodeInventoryKeepsRealImagesAndProtectsRunningAndSystemUsage(t *testing.T) {
	digest := "sha256:" + strings.Repeat("a", 64)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" {
			t.Errorf("scan attempted write %s", r.Method)
			w.WriteHeader(405)
			return
		}
		switch r.URL.Path {
		case "/api/v1/nodes":
			json.NewEncoder(w).Encode(map[string]any{"items": []any{map[string]any{"metadata": map[string]string{"name": "node-1", "uid": "uid-1"}, "status": map[string]any{"nodeInfo": map[string]string{"containerRuntimeVersion": "containerd://1"}, "images": []any{map[string]any{"names": []string{"repo/app@" + digest, "repo/app:v1"}, "sizeBytes": 123}, map[string]any{"names": []string{"repo/unused:v1"}, "sizeBytes": 456}}}}}})
		case "/api/v1/pods":
			json.NewEncoder(w).Encode(map[string]any{"items": []any{map[string]any{"metadata": map[string]string{"name": "api", "namespace": "rbd-system"}, "spec": map[string]any{"nodeName": "node-1", "containers": []any{map[string]string{"name": "app", "image": "repo/app:v1"}}}, "status": map[string]any{"containerStatuses": []any{map[string]any{"name": "app", "image": "repo/app:v1", "imageID": "docker-pullable://repo/app@" + digest, "state": map[string]any{"running": map[string]any{}}}}}}}})
		default:
			w.WriteHeader(404)
		}
	}))
	defer server.Close()
	file := filepath.Join(t.TempDir(), "service-account")
	if err := os.WriteFile(file, []byte("test-only-placeholder"), 0600); err != nil {
		t.Fatal(err)
	}
	p := &Provider{region: "r1", endpoint: server.URL, tokenFile: file, client: server.Client()}
	rows, report := p.nodeInventory(context.Background())
	if len(rows) != 2 || report.Status != "partial" {
		t.Fatal(len(rows), report.Status)
	}
	for _, row := range rows {
		if row.UnusedSince != nil || row.Selectable() {
			t.Fatal("invented idle evidence")
		}
		if row.SizeKnown == nil || !*row.SizeKnown {
			t.Fatal("known image size lost")
		}
		if row.Node != "node-1" || row.NodeUID != "uid-1" {
			t.Fatal("node identity missing")
		}
		if row.SizeBytes == 123 && (row.Protection != "system" || row.UsageStatus != "running" || len(row.References) != 1) {
			t.Fatal("running system image not identified", row.Protection, row.UsageStatus)
		}
		if row.SizeBytes == 456 && row.UsageStatus != "unknown" {
			t.Fatal("unobserved usage reported as unreferenced")
		}
	}
}

func TestNodeInventoryReportsPodFailureWithoutDiscardingImageList(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/nodes" {
			w.Write([]byte(`{"items":[{"metadata":{"name":"n","uid":"u"},"status":{"images":[{"names":["app:v1"]}]}}]}`))
			return
		}
		w.WriteHeader(403)
	}))
	defer server.Close()
	file := filepath.Join(t.TempDir(), "service-account")
	os.WriteFile(file, []byte("test-only-placeholder"), 0600)
	p := &Provider{region: "r1", endpoint: server.URL, tokenFile: file, client: server.Client()}
	rows, report := p.nodeInventory(context.Background())
	if len(rows) != 1 || report.Status != "partial" || report.Reason != "pod_inventory_unavailable" {
		t.Fatal(rows, report)
	}
	if rows[0].SizeKnown == nil || *rows[0].SizeKnown || rows[0].UsageStatus != "unknown" {
		t.Fatal("unknown evidence converted to zero/unused")
	}
}
