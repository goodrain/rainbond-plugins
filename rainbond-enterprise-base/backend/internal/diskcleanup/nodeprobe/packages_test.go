package nodeprobe

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestAnUnmeasurablePackageDoesNotInvalidateOtherEnumeratedPackages(t *testing.T) {
	root := t.TempDir()
	for _, event := range []string{"good", "protected"} {
		path := filepath.Join(root, "service", "events", event)
		if err := os.MkdirAll(path, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(path, "source.zip"), []byte("fixture"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(t.TempDir(), filepath.Join(root, "service", "events", "protected", "link")); err != nil {
		t.Fatal(err)
	}
	rows, source := collectPackages(context.Background(), Config{Region: "r", Node: "node", NodeUID: "node-id"}, Root{Kind: "upload_components", StorageID: "packages", Path: root}, time.Now())
	if source.Status != "ready" || len(rows) != 2 {
		t.Fatal("one protected package blocked the whole source", source.Status)
	}
	for _, row := range rows {
		if row.Name == "service/events/protected" {
			if row.ManagedTarget != nil || row.SizeKnown == nil || *row.SizeKnown || row.Selectable() {
				t.Fatal("unmeasurable package became selectable")
			}
		} else if row.ManagedTarget == nil || row.SizeKnown == nil || !*row.SizeKnown {
			t.Fatal("verified package lost its target")
		}
	}
}

func TestNodePackagesRetainPhysicalScopeAndStayProtected(t *testing.T) {
	events, components := t.TempDir(), t.TempDir()
	for path, body := range map[string]string{filepath.Join(events, "event-a", "app.zip"): "temporary", filepath.Join(components, "service-a", "events", "event-a", "app.zip"): "retained"} {
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	config := Config{Region: "r", Node: "node", NodeUID: "node-id", Roots: []Root{{Kind: "upload_events", StorageID: "temp-volume", Path: events}, {Kind: "upload_components", StorageID: "component-volume", Path: components}}}
	report, err := Collect(context.Background(), config, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(report.Resources) != 2 {
		t.Fatalf("missing retained/temporary package: %d", len(report.Resources))
	}
	directory := t.TempDir()
	raw, _ := json.Marshal(report)
	if err := os.WriteFile(filepath.Join(directory, "node.json"), raw, 0600); err != nil {
		t.Fatal(err)
	}
	observed, sources, _ := ReadReports(context.Background(), directory, "r", map[string]bool{"node-id": true}, time.Now())
	if len(observed) != 2 {
		t.Fatal("package report consumer discarded uploads")
	}
	for _, source := range sources {
		if source.Source == "node_upload_components" && (source.Category != "uploads" || source.Count == nil || *source.Count != 1) {
			t.Fatal("wrong package report scope")
		}
	}
	ids := map[string]bool{}
	artifacts := map[string]bool{}
	for _, row := range report.Resources {
		if row.Category != "uploads" || row.ResourceType != "node_upload_package" || row.SizeKnown == nil || !*row.SizeKnown || row.SizeBytes == 0 || row.ManagedTarget == nil || len(row.ManagedTarget.Fingerprint) != 64 || row.Selectable() || ids[row.ID] || row.ArtifactID != "upload-event:r:event-a" {
			t.Fatalf("incorrect package projection: %+v", row)
		}
		ids[row.ID] = true
		artifacts[row.ArtifactID] = true
	}
	if len(artifacts) != 1 {
		t.Fatal("temporary and retained replicas lost shared event identity", artifacts)
	}
	if err := os.Symlink(t.TempDir(), filepath.Join(events, "foreign")); err != nil {
		t.Fatal(err)
	}
	report, err = Collect(context.Background(), config, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, source := range report.Sources {
		if source.Source == "node_upload_events" && source.Status != "partial" {
			t.Fatal("symlink omitted without marking incompleteness")
		}
	}
}
