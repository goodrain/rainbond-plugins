package registry

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// This test owns its registry process and a fresh temporary storage directory.
// It never accepts an existing registry URL or production storage path.
func TestDistributionDeleteThenSeparateGC(t *testing.T) {
	binary := os.Getenv("CLEANUP_TEST_REGISTRY_BINARY")
	if binary == "" {
		t.Skip("set CLEANUP_TEST_REGISTRY_BINARY to a local Distribution registry binary")
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := listener.Addr().String()
	listener.Close()
	storage := t.TempDir()
	testID := filepath.Base(storage)
	config := filepath.Join(t.TempDir(), "registry.yml")
	body := fmt.Sprintf("version: 0.1\nlog:\n  level: error\nstorage:\n  filesystem:\n    rootdirectory: %q\n  delete:\n    enabled: true\nhttp:\n  addr: %q\n  headers:\n    X-Cleanup-Test-ID: [%q]\n", storage, address, testID)
	if err := os.WriteFile(config, []byte(body), 0600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	output, err := os.Create(filepath.Join(t.TempDir(), "registry.log"))
	if err != nil {
		t.Fatal(err)
	}
	defer output.Close()
	command := exec.CommandContext(ctx, binary, "serve", config)
	// Ambient REGISTRY_* settings must never redirect this isolated test.
	command.Env = []string{"PATH=" + os.Getenv("PATH"), "OTEL_TRACES_EXPORTER=none", "OTEL_METRICS_EXPORTER=none"}
	command.Stdout = output
	command.Stderr = output
	if err := command.Start(); err != nil {
		t.Fatal(err)
	}
	exited := make(chan error, 1)
	go func() { exited <- command.Wait() }()
	var once sync.Once
	stop := func() {
		once.Do(func() {
			_ = command.Process.Signal(os.Interrupt)
			select {
			case <-exited:
			case <-time.After(3 * time.Second):
				_ = command.Process.Kill()
				<-exited
			}
		})
	}
	defer stop()
	client := &http.Client{Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	endpoint := "http://" + address
	ready := false
	for deadline := time.Now().Add(15 * time.Second); time.Now().Before(deadline); {
		response, err := client.Get(endpoint + "/v2/")
		if err == nil {
			response.Body.Close()
			if response.StatusCode == 200 && response.Header.Get("X-Cleanup-Test-ID") == testID {
				ready = true
				break
			}
		}
		time.Sleep(50 * time.Millisecond)
	}
	if !ready {
		t.Fatal("isolated registry did not become ready; no external registry was used")
	}
	request := func(method, target, media string, data []byte, want int) http.Header {
		t.Helper()
		req, err := http.NewRequestWithContext(ctx, method, target, bytes.NewReader(data))
		if err != nil {
			t.Fatal(err)
		}
		if media != "" {
			req.Header.Set("Content-Type", media)
		}
		req.Header.Set("Accept", "application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json")
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<20))
		if resp.StatusCode != want {
			t.Fatalf("%s test-registry returned %d, want %d", method, resp.StatusCode, want)
		}
		return resp.Header
	}
	upload := func(repo string, data []byte) string {
		t.Helper()
		headers := request("POST", endpoint+"/v2/"+repo+"/blobs/uploads/", "", nil, 202)
		location, err := url.Parse(headers.Get("Location"))
		if err != nil {
			t.Fatal(err)
		}
		base, _ := url.Parse(endpoint)
		location = base.ResolveReference(location)
		if location.Scheme != base.Scheme || location.Host != base.Host || location.User != nil {
			t.Fatal("registry upload escaped isolated process")
		}
		value := digest(string(data))
		query := location.Query()
		query.Set("digest", value)
		location.RawQuery = query.Encode()
		request("PUT", location.String(), "application/octet-stream", data, 201)
		return value
	}
	layer := func(value string) ([]byte, string) {
		var raw bytes.Buffer
		writer := tar.NewWriter(&raw)
		if err := writer.WriteHeader(&tar.Header{Name: "fixture.txt", Mode: 0600, Size: int64(len(value))}); err != nil {
			t.Fatal(err)
		}
		if _, err := writer.Write([]byte(value)); err != nil {
			t.Fatal(err)
		}
		if err := writer.Close(); err != nil {
			t.Fatal(err)
		}
		var compressed bytes.Buffer
		z := gzip.NewWriter(&compressed)
		_, _ = z.Write(raw.Bytes())
		if err := z.Close(); err != nil {
			t.Fatal(err)
		}
		return compressed.Bytes(), digest(raw.String())
	}
	shared, sharedDiff := layer("shared test layer")
	exclusive, exclusiveDiff := layer("selected test image only")
	manifests := map[string]string{}
	configs := map[string]string{}
	for _, repo := range []string{"selected", "retained"} {
		sharedDigest := upload(repo, shared)
		diffs := []string{sharedDiff}
		layers := []map[string]any{{"mediaType": "application/vnd.oci.image.layer.v1.tar+gzip", "digest": sharedDigest, "size": len(shared)}}
		if repo == "selected" {
			exclusiveDigest := upload(repo, exclusive)
			diffs = append(diffs, exclusiveDiff)
			layers = append(layers, map[string]any{"mediaType": "application/vnd.oci.image.layer.v1.tar+gzip", "digest": exclusiveDigest, "size": len(exclusive)})
		}
		configData, _ := json.Marshal(map[string]any{"architecture": "amd64", "os": "linux", "rootfs": map[string]any{"type": "layers", "diff_ids": diffs}, "config": map[string]any{"Labels": map[string]string{"fixture": repo}}})
		configDigest := upload(repo, configData)
		configs[repo] = configDigest
		manifestData, _ := json.Marshal(map[string]any{"schemaVersion": 2, "mediaType": "application/vnd.oci.image.manifest.v1+json", "config": map[string]any{"mediaType": "application/vnd.oci.image.config.v1+json", "digest": configDigest, "size": len(configData)}, "layers": layers})
		request("PUT", endpoint+"/v2/"+repo+"/manifests/v1", "application/vnd.oci.image.manifest.v1+json", manifestData, 201)
		manifests[repo] = digest(string(manifestData))
	}
	collector, err := New(Config{URL: endpoint, AllowHTTP: true, StorageRoot: filepath.Join(storage, "docker", "registry", "v2")})
	if err != nil {
		t.Fatal(err)
	}
	rows, err := collector.Inventory(ctx, "isolated-test")
	if err != nil || len(rows) != 2 {
		t.Fatalf("inventory: count=%d error=%v", len(rows), err)
	}
	found := false
	for _, row := range rows {
		if row.Locator.Repository != "selected" {
			continue
		}
		found = true
		if observed := collector.VerifyManifest(ctx, row); observed.State != "present" {
			t.Fatal("real manifest not recognized", observed)
		}
		// All users/writers of this test-owned registry are held by this test. This
		// fixture fence is NOT a production reference coordinator.
		receipt, err := collector.DeleteManifest(ctx, row, &testDeletionFence{})
		if err != nil || receipt.State != "pending_gc" {
			t.Fatalf("delete receipt=%+v error=%v", receipt, err)
		}
		if observed := collector.VerifyManifest(ctx, row); observed.State != "absent" {
			t.Fatal("real absence not verified", observed)
		}
	}
	if !found {
		t.Fatal("selected resource missing")
	}
	request("GET", endpoint+"/v2/selected/manifests/"+manifests["selected"], "", nil, 404)
	request("GET", endpoint+"/v2/retained/manifests/"+manifests["retained"], "", nil, 200)
	acceptance, err := collector.CreateAcceptanceFixture(ctx, filepath.Join(t.TempDir(), "owned-fixture.json"))
	if err != nil {
		t.Fatal("real registry rejected acceptance samples", err)
	}
	for _, image := range acceptance.Images {
		request("GET", endpoint+"/v2/"+image.Repository+"/manifests/"+image.Digest, "", nil, 200)
	}
	blobPath := func(d string) string {
		hex := strings.TrimPrefix(d, "sha256:")
		return filepath.Join(storage, "docker", "registry", "v2", "blobs", "sha256", hex[:2], hex, "data")
	}
	exclusiveDigest := digest(string(exclusive))
	sharedDigest := digest(string(shared))
	for _, d := range []string{exclusiveDigest, sharedDigest, configs["selected"], configs["retained"]} {
		if _, err := os.Stat(blobPath(d)); err != nil {
			t.Fatal("DELETE incorrectly treated as physical GC", err)
		}
	}
	t.Log("selected manifest removed; unselected manifest readable; layers still present before GC")
	stop()
	gc := exec.CommandContext(ctx, binary, "garbage-collect", config)
	gc.Env = command.Env
	gc.Stdout = output
	gc.Stderr = output
	if err := gc.Run(); err != nil {
		t.Fatal("isolated offline GC failed", err)
	}
	for _, d := range []string{exclusiveDigest, configs["selected"], manifests["selected"]} {
		if _, err := os.Stat(blobPath(d)); !os.IsNotExist(err) {
			t.Fatal("selected-only data was not reclaimed")
		}
	}
	for _, d := range []string{sharedDigest, configs["retained"], manifests["retained"]} {
		if _, err := os.Stat(blobPath(d)); err != nil {
			t.Fatal("GC damaged retained image", err)
		}
	}
	for _, image := range acceptance.Images {
		for _, d := range append(append([]string{}, image.Layers...), image.ConfigDigest, image.Digest) {
			if _, err := os.Stat(blobPath(d)); err != nil {
				t.Fatal("GC removed unselected acceptance fixture content", err)
			}
		}
	}
	t.Log("separate offline GC removed selected-only blobs and preserved shared/retained content")
}
