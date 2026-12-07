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
	"time"
)

func TestFilesystemRevisionInventoryIncludesUntaggedManifest(t *testing.T) {
	manifest := `{"schemaVersion":2,"config":{"digest":"sha256:` + strings.Repeat("a", 64) + `","size":10},"layers":[{"digest":"sha256:` + strings.Repeat("b", 64) + `","size":100}]}`
	id := digest(manifest)
	root := t.TempDir()
	dir := filepath.Join(root, "repositories", "app", "_manifests", "revisions", "sha256", strings.TrimPrefix(id, "sha256:"))
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "link"), []byte(id), 0600); err != nil {
		t.Fatal(err)
	}
	writeManifestBlob(t, root, id, manifest)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" {
			t.Fatal("inventory attempted write")
		}
		switch r.URL.Path {
		case "/v2/_catalog":
			fmt.Fprint(w, `{"repositories":["app"]}`)
		case "/v2/app/tags/list":
			fmt.Fprint(w, `{"tags":[]}`)
		case "/v2/app/manifests/" + id:
			fmt.Fprint(w, manifest)
		default:
			w.WriteHeader(404)
		}
	}))
	defer server.Close()
	c, err := New(Config{URL: server.URL, AllowHTTP: true, StorageRoot: root})
	if err != nil {
		t.Fatal(err)
	}
	rows, err := c.Inventory(context.Background(), "r")
	if err != nil || len(rows) != 1 {
		t.Fatal(len(rows), err)
	}
	if len(rows[0].Tags) != 0 || rows[0].Locator.Digest != id || rows[0].Selectable() {
		t.Fatal("untagged manifest not represented safely")
	}
}

func TestRegistryInventoryUsesLatestStoredManifestUpdateTime(t *testing.T) {
	manifest := `{"schemaVersion":2,"config":{"digest":"sha256:` + strings.Repeat("a", 64) + `","size":10},"layers":[]}`
	id := digest(manifest)
	root := t.TempDir()
	revision := filepath.Join(root, "repositories", "app", "_manifests", "revisions", "sha256", strings.TrimPrefix(id, "sha256:"), "link")
	tag := filepath.Join(root, "repositories", "app", "_manifests", "tags", "v1", "current", "link")
	for _, path := range []string{revision, tag} {
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(id), 0600); err != nil {
			t.Fatal(err)
		}
	}
	created := time.Now().UTC().Add(-10 * 24 * time.Hour).Truncate(time.Second)
	updated := created.Add(2 * 24 * time.Hour)
	if err := os.Chtimes(revision, created, created); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(tag, updated, updated); err != nil {
		t.Fatal(err)
	}
	writeManifestBlob(t, root, id, manifest)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v2/_catalog":
			fmt.Fprint(w, `{"repositories":["app"]}`)
		case "/v2/app/tags/list":
			fmt.Fprint(w, `{"tags":["v1"]}`)
		case "/v2/app/manifests/" + id, "/v2/app/manifests/v1":
			fmt.Fprint(w, manifest)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	c, err := New(Config{URL: server.URL, AllowHTTP: true, StorageRoot: root})
	if err != nil {
		t.Fatal(err)
	}
	rows, err := c.Inventory(context.Background(), "r")
	if err != nil || len(rows) != 1 || rows[0].UnusedSince == nil || !rows[0].UnusedSince.Equal(updated) {
		t.Fatal("stored manifest update time was not used", rows, err)
	}
}
