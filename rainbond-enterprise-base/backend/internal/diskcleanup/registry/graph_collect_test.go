package registry

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

func writeManifestBlob(t *testing.T, root, digest, raw string) {
	t.Helper()
	value := strings.TrimPrefix(digest, "sha256:")
	manifest := filepath.Join(root, "blobs", "sha256", value[:2], value, "data")
	if err := os.MkdirAll(filepath.Dir(manifest), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(manifest, []byte(raw), 0600); err != nil {
		t.Fatal(err)
	}
}

func TestGraphReadsUntaggedRevisionsAndTracksTagAliases(t *testing.T) {
	config := digest("config")
	raw := `{"schemaVersion":2,"config":{"digest":"` + config + `","size":10},"layers":[]}`
	d := digest(raw)
	root := t.TempDir()
	path := filepath.Join(root, "repositories", "app", "_manifests", "revisions", "sha256", strings.TrimPrefix(d, "sha256:"))
	if err := os.MkdirAll(path, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(path, "link"), []byte(d), 0600); err != nil {
		t.Fatal(err)
	}
	writeManifestBlob(t, root, d, raw)
	tags := `{"tags":[]}`
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" {
			t.Error("graph attempted mutation")
			w.WriteHeader(500)
			return
		}
		if r.URL.Path == "/v2/_catalog" {
			fmt.Fprint(w, `{"repositories":["app"]}`)
			return
		}
		if strings.HasSuffix(r.URL.Path, "/tags/list") {
			fmt.Fprint(w, tags)
			return
		}
		fmt.Fprint(w, raw)
	}))
	defer server.Close()
	c, _ := New(Config{URL: server.URL, AllowHTTP: true, StorageRoot: root})
	g, err := c.Graph(context.Background())
	if err != nil || !g.Complete || len(g.Manifests) != 1 {
		t.Fatal(g, err)
	}
	p, err := g.PlanRemoval([]ManifestKey{{Repository: "app", Digest: d}})
	if err != nil || !p.SizeKnown || len(p.Blobs) != 2 {
		t.Fatal(p, err)
	}
	tags = `{"tags":["v1","latest"]}`
	writeTagLink(t, root, "app", "v1", d)
	writeTagLink(t, root, "app", "latest", d)
	g2, err := c.Graph(context.Background())
	if err != nil || len(g2.Manifests[0].Tags) != 2 {
		t.Fatal(g2, err)
	}
	p2, err := g2.PlanRemoval([]ManifestKey{{Repository: "app", Digest: d}})
	if err != nil || p.Revision == p2.Revision {
		t.Fatal("tag changes did not invalidate plan", err)
	}
	if err := os.WriteFile(filepath.Join(path, "link"), []byte("invalid"), 0600); err != nil {
		t.Fatal(err)
	}
	if g, err := c.Graph(context.Background()); err == nil || g.Complete {
		t.Fatal("corrupt revision link trusted")
	}
	withoutMount, _ := New(Config{URL: server.URL, AllowHTTP: true})
	if g, err := withoutMount.Graph(context.Background()); err == nil || g.Complete {
		t.Fatal("catalog-only coverage authorized GC")
	}
}

func TestGraphIgnoresUntaggedRevisionWhoseManifestBlobIsAlreadyAbsent(t *testing.T) {
	raw := `{"schemaVersion":2,"config":{"digest":"` + digest("config") + `","size":10},"layers":[]}`
	valid := digest(raw)
	orphan := digest("already-absent")
	root := t.TempDir()
	for _, current := range []string{valid, orphan} {
		path := filepath.Join(root, "repositories", "app", "_manifests", "revisions", "sha256", strings.TrimPrefix(current, "sha256:"))
		if err := os.MkdirAll(path, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(path, "link"), []byte(current), 0600); err != nil {
			t.Fatal(err)
		}
	}
	writeManifestBlob(t, root, valid, raw)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v2/_catalog":
			fmt.Fprint(w, `{"repositories":["app"]}`)
		case "/v2/app/tags/list":
			fmt.Fprint(w, `{"tags":[]}`)
		case "/v2/app/manifests/" + valid:
			fmt.Fprint(w, raw)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	c, _ := New(Config{URL: server.URL, AllowHTTP: true, StorageRoot: root})
	graph, err := c.Graph(context.Background())
	if err != nil || !graph.Complete || len(graph.Manifests) != 1 || graph.Manifests[0].Digest != valid {
		t.Fatal(graph, err)
	}
}

func TestDeletionRechecksGraphBeforeSendingDelete(t *testing.T) {
	raw := `{"schemaVersion":2,"config":{"digest":"` + digest("config") + `","size":10},"layers":[]}`
	child := digest(raw)
	parentRaw := fmt.Sprintf(`{"schemaVersion":2,"manifests":[{"digest":%q,"size":%d}]}`, child, len(raw))
	parent := digest(parentRaw)
	root := t.TempDir()
	for _, d := range []string{child, parent} {
		path := filepath.Join(root, "repositories", "app", "_manifests", "revisions", "sha256", strings.TrimPrefix(d, "sha256:"))
		if err := os.MkdirAll(path, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(path, "link"), []byte(d), 0600); err != nil {
			t.Fatal(err)
		}
	}
	writeManifestBlob(t, root, child, raw)
	writeManifestBlob(t, root, parent, parentRaw)
	deletes := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "DELETE" {
			deletes++
			w.WriteHeader(202)
			return
		}
		switch r.URL.Path {
		case "/v2/_catalog":
			fmt.Fprint(w, `{"repositories":["app"]}`)
		case "/v2/app/tags/list":
			fmt.Fprint(w, `{"tags":[]}`)
		case "/v2/app/manifests/" + parent:
			fmt.Fprint(w, parentRaw)
		default:
			fmt.Fprint(w, raw)
		}
	}))
	defer server.Close()
	c, _ := New(Config{URL: server.URL, AllowHTTP: true, StorageRoot: root})
	loc := cleanup.ResourceLocator{Kind: "registry_manifest", StorageID: server.URL, Repository: "app", Digest: child}
	id, _ := loc.ResourceID("r")
	artifact, _ := loc.ArtifactID()
	receipt, err := c.DeleteManifest(context.Background(), cleanup.Resource{ID: id, ArtifactID: artifact, Cluster: "r", Category: "registry_unreferenced", Locator: &loc}, &testDeletionFence{})
	if err == nil || receipt.State != "failed" || deletes != 0 {
		t.Fatal("retained parent index was broken", receipt, err, deletes)
	}
	if err := os.Remove(filepath.Join(root, "repositories", "app", "_manifests", "revisions", "sha256", strings.TrimPrefix(parent, "sha256:"), "link")); err != nil {
		t.Fatal(err)
	}
	receipt, err = c.DeleteManifest(context.Background(), cleanup.Resource{ID: id, ArtifactID: artifact, Cluster: "r", Category: "registry_unreferenced", Locator: &loc, Tags: []string{"changed-tag"}}, &testDeletionFence{})
	if err == nil || receipt.State != "failed" || deletes != 0 {
		t.Fatal("changed aliases were not rejected", receipt, err, deletes)
	}
}

func TestGraphIncludesSchemaOneBlobClosure(t *testing.T) {
	layer := "sha256:" + strings.Repeat("b", 64)
	raw := `{"schemaVersion":1,"fsLayers":[{"blobSum":"` + layer + `"}],"history":[{"v1Compatibility":"{}"}]}`
	d := digest(raw)
	root := t.TempDir()
	path := filepath.Join(root, "repositories", "legacy", "_manifests", "revisions", "sha256", strings.TrimPrefix(d, "sha256:"))
	if err := os.MkdirAll(path, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(path, "link"), []byte(d), 0600); err != nil {
		t.Fatal(err)
	}
	writeManifestBlob(t, root, d, raw)
	writeManifestBlob(t, root, layer, strings.Repeat("b", 321))
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v2/_catalog":
			fmt.Fprint(w, `{"repositories":["legacy"]}`)
		case "/v2/legacy/tags/list":
			fmt.Fprint(w, `{"tags":[]}`)
		case "/v2/legacy/manifests/" + d:
			w.Header().Set("Docker-Content-Digest", d)
			fmt.Fprint(w, raw)
		case "/v2/legacy/blobs/" + layer:
			if r.Method != http.MethodHead {
				t.Fatalf("blob size probe used %s", r.Method)
			}
			w.Header().Set("Content-Length", "321")
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	c, _ := New(Config{URL: server.URL, AllowHTTP: true, StorageRoot: root})
	graph, err := c.Graph(context.Background())
	if err != nil || !graph.Complete || len(graph.Manifests) != 1 || graph.Manifests[0].Blobs[layer] != 321 {
		t.Fatal(graph, err)
	}
	plan, err := graph.PlanRemoval([]ManifestKey{{Repository: "legacy", Digest: d}})
	if err != nil || !plan.SizeKnown || plan.Blobs[layer] != 321 {
		t.Fatal(plan, err)
	}
}
