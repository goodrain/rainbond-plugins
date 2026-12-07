package nodeprobe

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestProbeReadsCRIAndCacheMetadataWithoutDeletion(t *testing.T) {
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "build-1"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "build-1", "entry"), make([]byte, 123), 0600); err != nil {
		t.Fatal(err)
	}
	id := "sha256:" + strings.Repeat("a", 64)
	calls := []string{}
	run := func(_ context.Context, args ...string) ([]byte, error) {
		command := strings.Join(args, " ")
		calls = append(calls, command)
		if strings.Contains(command, "images") {
			return []byte(`{"images":[{"id":"` + id + `","repoTags":["app:v1"],"size":"456"}]}`), nil
		}
		if strings.Contains(command, "ps") {
			return []byte(`{"containers":[{"imageRef":"` + id + `","state":"CONTAINER_RUNNING","metadata":{"name":"app"},"labels":{"io.kubernetes.pod.namespace":"rbd-system","io.kubernetes.pod.name":"api"}}]}`), nil
		}
		t.Fatalf("unexpected runtime command: %s", command)
		return nil, nil
	}
	report, err := Collect(context.Background(), Config{ScanID: "manual-scan", Region: "r", Node: "n", NodeUID: "uid", RuntimeEndpoint: "unix:///runtime.sock", Roots: []Root{{Kind: "cache", StorageID: "cache-pvc", Path: root}}}, run)
	if err != nil || len(report.Resources) != 2 || report.ScanID != "manual-scan" {
		t.Fatal(len(report.Resources), err)
	}
	for _, r := range report.Resources {
		if r.Selectable() || r.UnusedSince != nil {
			t.Fatal("scanner inferred deletion/idle permission")
		}
		if r.ResourceType == "images" && (r.SizeBytes != 456 || r.Protection != "system" || r.UsageStatus != "running") {
			t.Fatal("runtime metadata lost")
		}
		if r.ResourceType == "cache" && (r.SizeBytes != 123 || r.ManagedTarget == nil || r.ManagedTarget.NodeUID != "uid" || r.ManagedTarget.StorageID != "cache-pvc" || r.ManagedTarget.Entry != "build-1" || len(r.ManagedTarget.Fingerprint) != 64) {
			t.Fatal("cache metadata not measured")
		}
	}
	if len(calls) != 2 {
		t.Fatal("unexpected runtime operations")
	}
	if _, err := os.Stat(filepath.Join(root, "build-1", "entry")); err != nil {
		t.Fatal("scan changed cache")
	}
}

func TestProbeNeverFollowsSymlinksOutsideManagedRoot(t *testing.T) {
	root, outside := t.TempDir(), t.TempDir()
	os.WriteFile(filepath.Join(outside, "outside"), make([]byte, 4096), 0600)
	if err := os.Symlink(outside, filepath.Join(root, "link")); err != nil {
		t.Fatal(err)
	}
	report, err := Collect(context.Background(), Config{Region: "r", Node: "n", NodeUID: "u", Roots: []Root{{Kind: "cache", StorageID: "s", Path: root}}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(report.Resources) != 0 {
		t.Fatal("followed external symlink")
	}
	found := false
	for _, s := range report.Sources {
		if s.Source == "node_build_cache" {
			found = true
			if s.Status != "partial" {
				t.Fatal("skipped paths hidden")
			}
		}
	}
	if !found {
		t.Fatal("missing coverage status")
	}
}
