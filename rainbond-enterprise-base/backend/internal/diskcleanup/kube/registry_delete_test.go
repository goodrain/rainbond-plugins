package kube

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/access"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/registry"
)

type isolatedRegistryFence struct{ protected bool }

func (f *isolatedRegistryFence) WithManifestDeletion(ctx context.Context, r cleanup.Resource, action func(context.Context) error) error {
	if f.protected {
		return cleanup.ErrConflict
	}
	return action(ctx)
}

// This provider supplies isolated fixture evidence, but Delete and operation
// checks below exercise the real production provider dispatch and HTTP adapter.
type registryFixtureProvider struct {
	*Provider
	rows    []cleanup.Resource
	removed map[string]bool
}

func (p *registryFixtureProvider) Overview(context.Context, string) (cleanup.Overview, error) {
	return cleanup.Overview{}, nil
}
func (p *registryFixtureProvider) Inventory(context.Context, string) ([]cleanup.Resource, error) {
	var rows []cleanup.Resource
	for _, row := range p.rows {
		if !p.removed[row.ID] {
			rows = append(rows, row)
		}
	}
	return rows, nil
}
func TestRegistryTaskDeletesOnlySelectionAndSurvivesRestart(t *testing.T) {
	raw := `{"schemaVersion":2,"config":{"digest":"sha256:` + strings.Repeat("a", 64) + `","size":10},"layers":[]}`
	sum := sha256.Sum256([]byte(raw))
	digest := "sha256:" + hex.EncodeToString(sum[:])
	deleted := map[string]bool{}
	requests := 0
	referenced := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") || strings.HasPrefix(r.URL.Path, "/apis/") {
			if referenced && r.URL.Path == "/apis/apps/v1/deployments" {
				fmt.Fprint(w, `{"metadata":{"resourceVersion":"2"},"items":[{"metadata":{"uid":"new","name":"new-app","namespace":"team"},"spec":{"replicas":0,"template":{"spec":{"containers":[{"name":"app","image":"goodrain.me/retained:v1"}]}}}}]}`)
				return
			}
			fmt.Fprint(w, `{"metadata":{"resourceVersion":"1"},"items":[]}`)
			return
		}
		if r.Method == http.MethodDelete {
			requests++
			deleted[r.URL.Path] = true
			w.WriteHeader(202)
			return
		}
		if deleted[r.URL.Path] {
			w.WriteHeader(404)
			fmt.Fprint(w, `{"errors":[{"code":"MANIFEST_UNKNOWN"}]}`)
			return
		}
		fmt.Fprint(w, raw)
	}))
	defer server.Close()
	provider := &Provider{region: "r", endpoint: server.URL, client: server.Client(), RegistryAliases: map[string]string{"goodrain.me": strings.TrimPrefix(server.URL, "http://")}}
	if err := provider.ConfigureRegistry(registry.Config{URL: server.URL, AllowHTTP: true}); err != nil {
		t.Fatal(err)
	}
	ctx := access.WithPrincipal(context.Background(), access.Principal{Actor: "7", Enterprise: "e", Region: "r"})
	if err := provider.CheckOperation(ctx, "r", "registry_unreferenced", cleanup.OperationDelete); err == nil {
		t.Fatal("no fence nevertheless enabled deletion")
	}
	fence := &isolatedRegistryFence{}
	provider.ConfigureRegistryDeletion(fence)
	since := time.Now().Add(-10 * 24 * time.Hour)
	p := &registryFixtureProvider{Provider: provider, removed: map[string]bool{}}
	for _, repo := range []string{"selected", "retained"} {
		loc := cleanup.ResourceLocator{Kind: "registry_manifest", StorageID: server.URL, Repository: repo, Digest: digest}
		id, _ := loc.ResourceID("r")
		artifact, _ := loc.ArtifactID()
		p.rows = append(p.rows, cleanup.Resource{ID: id, ArtifactID: artifact, Cluster: "r", Category: "registry_unreferenced", ResourceType: "images", Locator: &loc, Name: repo, Images: []string{strings.TrimPrefix(server.URL, "http://") + "/" + repo + ":v1"}, Observed: true, UnusedSince: &since, SizeBytes: 10})
	}
	path := t.TempDir() + "/tasks.json"
	engine, err := cleanup.NewEngine(p, path)
	if err != nil {
		t.Fatal(err)
	}
	scan, err := engine.Scan(ctx, "r")
	if err != nil || len(scan.Items) != 2 {
		t.Fatal(scan, err)
	}
	plan, err := engine.Plan(ctx, "r", scan.ID, []string{p.rows[0].ID})
	if err != nil || requests != 0 {
		t.Fatal(plan, err)
	}
	task, err := engine.Execute(ctx, "r", plan.ID, plan.Hash, "one-request")
	if err != nil || task.State != "awaiting_gc" || task.Count != 1 || task.ReclaimedBytes != nil || requests != 1 {
		t.Fatal(task, err, requests)
	}
	if deleted["/v2/retained/manifests/"+digest] {
		t.Fatal("unselected manifest was deleted")
	}
	restarted, err := cleanup.NewEngine(p, path)
	if err != nil {
		t.Fatal(err)
	}
	again, err := restarted.Execute(ctx, "r", plan.ID, plan.Hash, "one-request")
	if err != nil || again.ID != task.ID || requests != 1 {
		t.Fatal("retry replayed deletion", again, err, requests)
	}

	scan, err = restarted.Scan(ctx, "r")
	if err != nil {
		t.Fatal(err)
	}
	plan, err = restarted.Plan(ctx, "r", scan.ID, []string{p.rows[1].ID})
	if err != nil {
		t.Fatal(err)
	}
	referenced = true
	rejected, err := restarted.Execute(ctx, "r", plan.ID, plan.Hash, "new-reference")
	if err != nil || rejected.State != "failed" || requests != 1 || rejected.Count != 0 {
		t.Fatal("new reference did not stop deletion", rejected, err, requests)
	}
}
