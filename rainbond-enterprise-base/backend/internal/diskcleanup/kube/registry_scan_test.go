package kube

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/business"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/registry"
)

func TestRegistryScanUsesStoredAgeAndRequiresCompleteReferences(t *testing.T) {
	now := time.Now().UTC()
	storedAt := now.Add(-24 * time.Hour)
	raw := `{"schemaVersion":2,"config":{"digest":"sha256:` + strings.Repeat("a", 64) + `","size":10},"layers":[]}`
	sum := sha256.Sum256([]byte(raw))
	digest := "sha256:" + hex.EncodeToString(sum[:])
	complete, referenced := true, false
	registryReady := true
	consoleComplete := true
	componentReferenced, componentUnavailable := false, false
	changeTags := false
	corruptGraph := false
	var root, manifest string
	var origin string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasPrefix(r.URL.Path, "/console/cleanup/"):
			resources := []cleanup.Resource{}
			if r.URL.Query().Get("kind") == "components" {
				if componentUnavailable {
					http.Error(w, "unsupported inventory", http.StatusBadRequest)
					return
				}
				if componentReferenced {
					resources = append(resources, cleanup.Resource{ID: "component-reference", Cluster: "r", Category: "templates", Images: []string{origin + "/app:v1"}, Observed: true})
				}
			}
			json.NewEncoder(w).Encode(map[string]any{"enterprise": "e", "region": "r", "kind": r.URL.Query().Get("kind"), "referenceScope": r.URL.Query().Get("reference_scope"), "resources": resources, "referencesComplete": consoleComplete})
		case strings.HasSuffix(r.URL.Path, "/reference-inventory"):
			if corruptGraph {
				if err := os.WriteFile(manifest, []byte(`{}`), 0600); err != nil {
					t.Error(err)
				}
			}
			if changeTags {
				tag := filepath.Join(root, "repositories", "app", "_manifests", "tags", "v2", "current", "link")
				if err := os.MkdirAll(filepath.Dir(tag), 0700); err != nil {
					t.Error(err)
				}
				if err := os.WriteFile(tag, []byte(digest), 0600); err != nil {
					t.Error(err)
				}
				if err := os.Chtimes(tag, storedAt, storedAt); err != nil {
					t.Error(err)
				}
				if err := os.Remove(filepath.Join(root, "repositories", "app", "_manifests", "tags", "v1", "current", "link")); err != nil {
					t.Error(err)
				}
			}
			images := []string{}
			if referenced {
				images = append(images, origin+"/app:v1")
			}
			json.NewEncoder(w).Encode(map[string]any{"bean": map[string]any{"protocol": 1, "storage_id": "store", "generation": "gen", "region_records_complete": complete, "registry_ready": registryReady, "images": images}})
		case r.URL.Path == "/v2/_catalog":
			fmt.Fprint(w, `{"repositories":["app"]}`)
		case strings.HasSuffix(r.URL.Path, "/tags/list"):
			fmt.Fprint(w, `{"tags":["v1"]}`)
		case strings.Contains(r.URL.Path, "/manifests/"):
			fmt.Fprint(w, raw)
		default:
			fmt.Fprint(w, `{"metadata":{"resourceVersion":"1"},"items":[]}`)
		}
	}))
	defer server.Close()
	origin = strings.TrimPrefix(server.URL, "http://")
	root = t.TempDir()
	path := filepath.Join(root, "repositories", "app", "_manifests", "revisions", "sha256", strings.TrimPrefix(digest, "sha256:"))
	if err := os.MkdirAll(path, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(path, "link"), []byte(digest), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(filepath.Join(path, "link"), storedAt, storedAt); err != nil {
		t.Fatal(err)
	}
	value := strings.TrimPrefix(digest, "sha256:")
	manifest = filepath.Join(root, "blobs", "sha256", value[:2], value, "data")
	if err := os.MkdirAll(filepath.Dir(manifest), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(manifest, []byte(raw), 0600); err != nil {
		t.Fatal(err)
	}
	tag := filepath.Join(root, "repositories", "app", "_manifests", "tags", "v1", "current", "link")
	if err := os.MkdirAll(filepath.Dir(tag), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(tag, []byte(digest), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(tag, storedAt, storedAt); err != nil {
		t.Fatal(err)
	}
	p := &Provider{region: "r", endpoint: server.URL, client: server.Client()}
	if err := p.ConfigureRegistry(registry.Config{URL: server.URL, AllowHTTP: true, StorageRoot: root}); err != nil {
		t.Fatal(err)
	}
	if err := p.ConfigureBusiness(business.Config{URL: server.URL, Enterprise: "e", Region: "r", AllowHTTP: true, Key: make([]byte, 32), ObservationFile: filepath.Join(t.TempDir(), "observations.json"), Now: func() time.Time { return now }}); err != nil {
		t.Fatal(err)
	}
	scan := func() cleanup.Resource {
		t.Helper()
		rows, err := p.Inventory(context.Background(), "r")
		if err != nil {
			t.Fatal(err)
		}
		for _, r := range rows {
			if r.Category == "registry_unreferenced" {
				return cleanup.Eligible(r, cleanup.DefaultRules(), now)
			}
		}
		t.Fatal("missing registry inventory")
		return cleanup.Resource{}
	}
	referenceReport := func() cleanup.SourceReport {
		t.Helper()
		for _, report := range p.reports {
			if report.Source == "registry_reference_evidence" {
				return report
			}
		}
		t.Fatal("missing registry reference report")
		return cleanup.SourceReport{}
	}
	if r := scan(); r.UnusedSince != nil || r.Selectable() {
		t.Fatal("unconfigured coordinator certified candidate")
	}
	if err := p.ConfigureRegistryCoordination(registry.CoordinatedDeletionConfig{Endpoint: server.URL, Token: "fixture", StorageID: "store", Generation: "gen", RegistryURL: server.URL, AllowHTTP: true}); err != nil {
		t.Fatal(err)
	}
	registryReady = false
	if r := scan(); r.Selectable() || r.UnusedSince == nil || !r.UnusedSince.Equal(storedAt) {
		t.Fatal("read-only inventory incorrectly required mutation readiness")
	}
	if report := referenceReport(); report.Status != "ready" {
		t.Fatal("complete read-only references unavailable", report)
	}
	registryReady = true
	if r := scan(); r.UnusedSince == nil || !r.UnusedSince.Equal(storedAt) || r.Selectable() {
		t.Fatal("complete first observation not recorded", r.Protection)
	}
	now = now.Add(8 * 24 * time.Hour)
	if r := scan(); !r.Selectable() {
		t.Fatal("aged unreferenced candidate not selectable", r.Reason)
	}
	componentReferenced = true
	if r := scan(); r.Selectable() || r.UnusedSince != nil || len(r.References) == 0 {
		t.Fatal("unbuilt component reference ignored")
	}
	componentReferenced = false
	componentUnavailable = true
	if r := scan(); r.Selectable() || r.UnusedSince != nil {
		t.Fatal("unsupported component inventory certified candidate")
	}
	componentUnavailable = false
	referenced = true
	if r := scan(); r.Selectable() || r.UnusedSince != nil || len(r.References) == 0 {
		t.Fatal("retained version reference ignored")
	}
	referenced = false
	now = now.Add(time.Hour)
	if r := scan(); r.UnusedSince == nil || !r.UnusedSince.Equal(storedAt) || !r.Selectable() {
		t.Fatal("stored age was reset after references disappeared")
	}
	complete = false
	if r := scan(); r.Selectable() || r.UnusedSince != nil {
		t.Fatal("incomplete inventory certified candidate")
	}
	complete = true
	now = now.Add(8 * 24 * time.Hour)
	if r := scan(); r.UnusedSince == nil || !r.UnusedSince.Equal(storedAt) || !r.Selectable() {
		t.Fatal("stored age was reset after inventory recovered")
	}
	consoleComplete = false
	if r := scan(); r.Selectable() || r.UnusedSince != nil {
		t.Fatal("incomplete Console references certified candidate")
	}
	if report := referenceReport(); report.Reason != "business_reference_unverified" {
		t.Fatal("business reference failure lost", report)
	}
	consoleComplete = true
	now = now.Add(8 * 24 * time.Hour)
	if r := scan(); r.UnusedSince == nil || !r.UnusedSince.Equal(storedAt) || !r.Selectable() {
		t.Fatal("stored age was reset after Console coverage recovered")
	}
	corruptGraph = true
	if r := scan(); r.Selectable() || r.UnusedSince != nil {
		t.Fatal("invalid registry graph certified candidate")
	}
	if report := referenceReport(); report.Reason != "registry_graph_unverified" {
		t.Fatal("registry graph failure lost", report)
	}
	corruptGraph = false
	if err := os.WriteFile(manifest, []byte(raw), 0600); err != nil {
		t.Fatal(err)
	}
	changeTags = true
	if r := scan(); r.Selectable() || r.UnusedSince != nil {
		t.Fatal("tag change during scan certified candidate")
	}

}
