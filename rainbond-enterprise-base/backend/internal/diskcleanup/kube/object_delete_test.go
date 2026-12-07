package kube

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/access"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/objectstore"
)

type isolatedObjectFence struct{ referenced bool }

func (f *isolatedObjectFence) WithObjectDeletion(ctx context.Context, _ cleanup.Resource, action func(context.Context) error) error {
	if f.referenced {
		return cleanup.ErrConflict
	}
	return action(ctx)
}

// The reference evidence and S3 server are isolated fixtures. This exercises the
// real Engine -> Provider -> signed S3 HTTP adapter path, not a production fence.
func TestObjectSelectionDeletionAndRecovery(t *testing.T) {
	deleted := map[string]bool{}
	writes := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		version := r.URL.Query().Get("versionId")
		if version == "" {
			t.Error("versionless request")
			w.WriteHeader(400)
			return
		}
		if r.Method == "DELETE" {
			writes++
			deleted[version] = true
			w.WriteHeader(204)
			return
		}
		if deleted[version] {
			w.WriteHeader(404)
			fmt.Fprint(w, "<Error><Code>NoSuchVersion</Code></Error>")
			return
		}
		w.Header().Set("x-amz-version-id", version)
		w.Header().Set("Content-Length", "0")
	}))
	defer server.Close()
	root := t.TempDir()
	a, b := filepath.Join(root, "access"), filepath.Join(root, "secret")
	for path, value := range map[string]string{a: "fixture-access", b: "fixture-secret"} {
		if err := os.WriteFile(path, []byte(value), 0600); err != nil {
			t.Fatal(err)
		}
	}
	provider := &Provider{region: "r"}
	if err := provider.ConfigureObjects(objectstore.Config{Endpoint: server.URL, Bucket: "bucket", Prefix: "tmp/", AccessKeyFile: a, SecretKeyFile: b, AllowHTTP: true}); err != nil {
		t.Fatal(err)
	}
	ctx := access.WithPrincipal(context.Background(), access.Principal{Actor: "admin", Enterprise: "e", Region: "r"})
	if err := provider.CheckOperation(ctx, "r", "uploads", cleanup.OperationDelete); err == nil {
		t.Fatal("unfenced deletion allowed")
	}
	fence := &isolatedObjectFence{}
	provider.ConfigureObjectDeletion(fence)
	p := &registryFixtureProvider{Provider: provider, removed: map[string]bool{}}
	since := time.Now().Add(-30 * 24 * time.Hour)
	for _, version := range []string{"selected-version", "retained-version"} {
		loc := cleanup.ResourceLocator{Kind: "object_version", StorageID: server.URL, Bucket: "bucket", Key: "tmp/app.zip", VersionID: version}
		id, _ := loc.ResourceID("r")
		artifact, _ := loc.ArtifactID()
		p.rows = append(p.rows, cleanup.Resource{ID: id, ArtifactID: artifact, Cluster: "r", Category: "uploads", ResourceType: "object_version", Locator: &loc, Name: version, Observed: true, UnusedSince: &since, SizeBytes: 10})
	}
	state := filepath.Join(root, "state.json")
	e, err := cleanup.NewEngine(p, state)
	if err != nil {
		t.Fatal(err)
	}
	scan, err := e.Scan(ctx, "r")
	if err != nil {
		t.Fatal(err)
	}
	plan, err := e.Plan(ctx, "r", scan.ID, []string{p.rows[0].ID})
	if err != nil {
		t.Fatal(err)
	}
	task, err := e.Execute(ctx, "r", plan.ID, plan.Hash, "selected-only")
	if err != nil || task.Count != 1 || task.State != "succeeded" || task.ReclaimedBytes != nil || writes != 1 || deleted["retained-version"] {
		t.Fatal(task, err, writes, deleted)
	}
	e, err = cleanup.NewEngine(p, state)
	if err != nil {
		t.Fatal(err)
	}
	recovered, err := e.Execute(ctx, "r", plan.ID, plan.Hash, "selected-only")
	if err != nil || recovered.ID != task.ID || writes != 1 {
		t.Fatal("idempotency lost", recovered, err, writes)
	}
	verified, err := e.VerifyTask(ctx, "r", task.ID)
	if err != nil || verified.Verification.Items[0].State != "absent" || writes != 1 {
		t.Fatal("verification replayed deletion", verified, err, writes)
	}
	scan, err = e.Scan(ctx, "r")
	if err != nil {
		t.Fatal(err)
	}
	plan, err = e.Plan(ctx, "r", scan.ID, []string{p.rows[1].ID})
	if err != nil {
		t.Fatal(err)
	}
	fence.referenced = true // References change after scan and confirmation.
	task, err = e.Execute(ctx, "r", plan.ID, plan.Hash, "now-referenced")
	if err != nil || task.Count != 0 || task.State != "failed" || writes != 1 {
		t.Fatal("new reference not protected", task, err, writes)
	}
}

func TestMinIOPartialListingPreservesObjectSizes(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/bucket" {
			w.Header().Set("Server", "MinIO")
			switch {
			case r.URL.Query().Has("versioning"):
				fmt.Fprint(w, "<VersioningConfiguration><Status>Enabled</Status></VersioningConfiguration>")
			case r.URL.Query().Has("versions"):
				fmt.Fprint(w, "<ListVersionsResult><IsTruncated>false</IsTruncated><Version><Key>tmp/app.zip</Key><VersionId>original</VersionId><Size>123</Size></Version></ListVersionsResult>")
			case r.URL.Query().Has("uploads"):
				fmt.Fprint(w, "<ListMultipartUploadsResult><IsTruncated>false</IsTruncated></ListMultipartUploadsResult>")
			default:
				w.WriteHeader(400)
			}
			return
		}
		fmt.Fprint(w, `{"metadata":{"resourceVersion":"1"},"items":[]}`)
	}))
	defer server.Close()
	root := t.TempDir()
	a, b := filepath.Join(root, "access"), filepath.Join(root, "secret")
	for path, value := range map[string]string{a: "fixture-access", b: "fixture-secret"} {
		if err := os.WriteFile(path, []byte(value), 0600); err != nil {
			t.Fatal(err)
		}
	}
	p := &Provider{region: "r", endpoint: server.URL, client: server.Client(), tokenFile: a}
	if err := p.ConfigureObjects(objectstore.Config{Endpoint: server.URL, Bucket: "bucket", Prefix: "tmp/", AccessKeyFile: a, SecretKeyFile: b, AllowHTTP: true}); err != nil {
		t.Fatal(err)
	}
	rows, err := p.Inventory(context.Background(), "r")
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, row := range rows {
		if row.Category == "uploads" {
			found = true
			if row.SizeBytes != 123 || row.SizeKnown == nil || !*row.SizeKnown || row.Protection != "reference_unknown" {
				t.Fatal("lost size or protection", row)
			}
		}
	}
	if !found {
		t.Fatal("partial multipart coverage discarded known object")
	}
	reportFound := false
	for _, report := range p.reports {
		if report.Source == "managed_objects" {
			reportFound = true
			if report.Status != "partial" || report.Reason != "object_multipart_inventory_incomplete" || report.Count == nil || *report.Count != 1 {
				t.Fatal("false complete/empty inventory", report)
			}
		}
	}
	if !reportFound {
		t.Fatal("missing source report")
	}
	if err := p.CheckOperation(context.Background(), "r", "uploads", cleanup.OperationDelete); err == nil {
		t.Fatal("partial listing enabled deletion")
	}
}
