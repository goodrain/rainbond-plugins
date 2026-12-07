package registry

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

func writeTagLink(t *testing.T, root, repo, tag, digest string) {
	t.Helper()
	path := filepath.Join(root, "repositories", repo, "_manifests", "tags", tag, "current", "link")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(digest), 0600); err != nil {
		t.Fatal(err)
	}
}

func TestMountedRegistryAvoidsManifestRoundTripsAndStillChecksContent(t *testing.T) {
	raw := `{"schemaVersion":2,"config":{"digest":"` + digest("config") + `","size":10},"layers":[]}`
	d := digest(raw)
	root := t.TempDir()
	revision := filepath.Join(root, "repositories", "app", "_manifests", "revisions", "sha256", strings.TrimPrefix(d, "sha256:"), "link")
	if err := os.MkdirAll(filepath.Dir(revision), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(revision, []byte(d), 0600); err != nil {
		t.Fatal(err)
	}
	writeManifestBlob(t, root, d, raw)
	writeTagLink(t, root, "app", "v1", d)
	writeTagLink(t, root, "app", "index", d)
	var manifestReads atomic.Int32
	var discoveryReads atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v2/_catalog":
			discoveryReads.Add(1)
			fmt.Fprint(w, `{"repositories":["app"]}`)
		case "/v2/app/tags/list":
			discoveryReads.Add(1)
			fmt.Fprint(w, `{"tags":["v1"]}`)
		default:
			manifestReads.Add(1)
			w.WriteHeader(http.StatusServiceUnavailable)
		}
	}))
	defer server.Close()
	c, err := New(Config{URL: server.URL, AllowHTTP: true, StorageRoot: root})
	if err != nil {
		t.Fatal(err)
	}
	rows, err := c.Inventory(context.Background(), "r")
	if err != nil || len(rows) != 1 || rows[0].SizeBytes != 10 || len(rows[0].Tags) != 2 {
		t.Fatal(rows, err)
	}
	graph, err := c.Graph(context.Background())
	if err != nil || !graph.Complete || len(graph.Manifests) != 1 || len(graph.Manifests[0].Tags) != 2 {
		t.Fatal(graph, err)
	}
	if manifestReads.Load() != 0 {
		t.Fatal("mounted manifests were fetched over HTTP")
	}
	if discoveryReads.Load() != 0 {
		t.Fatal("mounted catalog and tags were fetched over HTTP")
	}
	writeManifestBlob(t, root, d, "corrupt")
	if _, err := c.Inventory(context.Background(), "r"); err == nil {
		t.Fatal("corrupt mounted manifest was trusted")
	}
	if graph, err := c.Graph(context.Background()); err == nil || graph.Complete {
		t.Fatal("corrupt graph was trusted")
	}
	writeManifestBlob(t, root, d, raw)
	writeTagLink(t, root, "app", "v1", digest("missing-revision"))
	if _, err := c.Inventory(context.Background(), "r"); err == nil {
		t.Fatal("tag pointing outside retained revisions was trusted")
	}
}
