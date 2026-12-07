package registry

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func digest(raw string) string {
	v := sha256.Sum256([]byte(raw))
	return "sha256:" + hex.EncodeToString(v[:])
}
func TestCatalogPaginationAndSharedTags(t *testing.T) {
	manifest := `{"schemaVersion":2,"config":{"digest":"sha256:` + strings.Repeat("a", 64) + `","size":10},"layers":[{"digest":"sha256:` + strings.Repeat("b", 64) + `","size":100}]}`
	d := digest(manifest)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v2/_catalog":
			if r.URL.Query().Get("last") == "" {
				w.Header().Set("Link", `</v2/_catalog?n=100&last=app>; rel="next"`)
				fmt.Fprint(w, `{"repositories":["app"]}`)
			} else {
				fmt.Fprint(w, `{"repositories":[]}`)
			}
		case "/v2/app/tags/list":
			fmt.Fprint(w, `{"tags":["v1","v2"]}`)
		case "/v2/app/manifests/v1", "/v2/app/manifests/v2":
			w.Header().Set("Docker-Content-Digest", d)
			fmt.Fprint(w, manifest)
		default:
			w.WriteHeader(404)
		}
	}))
	defer server.Close()
	c, err := New(Config{URL: server.URL, AllowHTTP: true})
	if err != nil {
		t.Fatal(err)
	}
	rows, err := c.Inventory(context.Background(), "r1")
	if err != nil || len(rows) != 1 {
		t.Fatal(len(rows), err)
	}
	if rows[0].SizeBytes != 110 || !rows[0].Observed || rows[0].Protection != "reference_unknown" {
		t.Fatal(rows[0])
	}
	if rows[0].Locator == nil || rows[0].Locator.Repository != "app" || rows[0].Locator.Digest != d || rows[0].Locator.StorageID != server.URL {
		t.Fatal("missing exact manifest locator")
	}
	if len(rows[0].Tags) != 2 || rows[0].Tags[0] != "v1" || rows[0].Tags[1] != "v2" {
		t.Fatal("tag aliases lost", rows[0].Tags)
	}
}
func TestRejectsCrossOriginPagination(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Link", `<https://other.invalid/v2/_catalog>; rel="next"`)
		fmt.Fprint(w, `{"repositories":["app"]}`)
	}))
	defer server.Close()
	c, _ := New(Config{URL: server.URL, AllowHTTP: true})
	if _, err := c.Inventory(context.Background(), "r1"); err == nil {
		t.Fatal("cross-origin pagination followed")
	}
}

func TestMultiArchSharedBlobsCountOnce(t *testing.T) {
	child := `{"schemaVersion":2,"config":{"digest":"sha256:` + strings.Repeat("a", 64) + `","size":10},"layers":[{"digest":"sha256:` + strings.Repeat("b", 64) + `","size":100}]}`
	childDigest := digest(child)
	index := fmt.Sprintf(`{"schemaVersion":2,"manifests":[{"digest":%q,"size":%d},{"digest":%q,"size":%d}]}`, childDigest, len(child), childDigest, len(child))
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v2/_catalog":
			fmt.Fprint(w, `{"repositories":["app"]}`)
		case "/v2/app/tags/list":
			fmt.Fprint(w, `{"tags":["all"]}`)
		case "/v2/app/manifests/all":
			fmt.Fprint(w, index)
		case "/v2/app/manifests/" + childDigest:
			fmt.Fprint(w, child)
		default:
			w.WriteHeader(404)
		}
	}))
	defer server.Close()
	c, _ := New(Config{URL: server.URL, AllowHTTP: true})
	rows, err := c.Inventory(context.Background(), "region")
	if err != nil || len(rows) != 1 || rows[0].SizeBytes != 110 {
		t.Fatal(rows, err)
	}
}
func TestManifestDigestMismatchStopsInventory(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v2/_catalog":
			fmt.Fprint(w, `{"repositories":["app"]}`)
		case "/v2/app/tags/list":
			fmt.Fprint(w, `{"tags":["v1"]}`)
		default:
			w.Header().Set("Docker-Content-Digest", "sha256:"+strings.Repeat("0", 64))
			fmt.Fprint(w, `{"schemaVersion":2}`)
		}
	}))
	defer server.Close()
	c, _ := New(Config{URL: server.URL, AllowHTTP: true})
	if _, err := c.Inventory(context.Background(), "region"); err == nil {
		t.Fatal("unverified manifest accepted")
	}
}

func TestSchemaOneManifestUsesVerifiedBlobSizes(t *testing.T) {
	layer := "sha256:" + strings.Repeat("a", 64)
	manifest := `{"schemaVersion":1,"fsLayers":[{"blobSum":"` + layer + `"}],"history":[{"v1Compatibility":"{}"}]}`
	d := digest(manifest)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v2/_catalog":
			fmt.Fprint(w, `{"repositories":["legacy"]}`)
		case "/v2/legacy/tags/list":
			fmt.Fprint(w, `{"tags":["v1"]}`)
		case "/v2/legacy/manifests/v1":
			w.Header().Set("Docker-Content-Digest", d)
			fmt.Fprint(w, manifest)
		case "/v2/legacy/blobs/" + layer:
			if r.Method != http.MethodHead {
				t.Fatalf("blob size probe used %s", r.Method)
			}
			w.Header().Set("Content-Length", "123")
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	c, _ := New(Config{URL: server.URL, AllowHTTP: true})
	rows, err := c.Inventory(context.Background(), "region")
	if err != nil || len(rows) != 1 || rows[0].SizeBytes != 123 || rows[0].Locator.Digest != d {
		t.Fatal(rows, err)
	}
}

func TestRepositoryDisappearingAfterCatalogDoesNotFailInventory(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v2/_catalog":
			fmt.Fprint(w, `{"repositories":["deleted"]}`)
		case "/v2/deleted/tags/list":
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusNotFound)
			fmt.Fprint(w, `{"errors":[{"code":"NAME_UNKNOWN","message":"repository name not known to registry"}]}`)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	c, _ := New(Config{URL: server.URL, AllowHTTP: true})
	rows, err := c.Inventory(context.Background(), "region")
	if err != nil || len(rows) != 0 {
		t.Fatalf("disappeared repository blocked inventory: rows=%d err=%v", len(rows), err)
	}
}

func TestGenericTagsNotFoundStillFailsInventory(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v2/_catalog":
			fmt.Fprint(w, `{"repositories":["broken"]}`)
		case "/v2/broken/tags/list":
			w.WriteHeader(http.StatusNotFound)
			fmt.Fprint(w, `not a distribution error`)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	c, _ := New(Config{URL: server.URL, AllowHTTP: true})
	if _, err := c.Inventory(context.Background(), "region"); err == nil {
		t.Fatal("generic 404 was trusted as an empty repository")
	}
}
