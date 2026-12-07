package nodeprobe

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

func TestScannedManagedTargetUsesConfiguredRootAndRejectsOtherNode(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "entry"), []byte("owned"), 0600); err != nil {
		t.Fatal(err)
	}
	config := Config{Region: "region", Node: "node", NodeUID: "uid", Roots: []Root{{Kind: "cache", StorageID: "store", Path: root}}}
	report, err := Collect(context.Background(), config, nil)
	if err != nil || len(report.Resources) != 1 {
		t.Fatal(report, err)
	}
	resource := report.Resources[0]
	resource.Path = "/not/a/trusted/path"
	path, target, err := ResolveManagedResource(config, resource)
	if err != nil || path != root || target.Entry != "entry" {
		t.Fatal("display path became execution path", path, err)
	}
	other := config
	other.NodeUID = "replacement"
	if _, _, err := ResolveManagedResource(other, resource); err == nil {
		t.Fatal("replacement node accepted")
	}
	other = config
	other.Roots = append(append([]Root{}, config.Roots...), config.Roots...)
	if _, _, err := ResolveManagedResource(other, resource); err == nil {
		t.Fatal("ambiguous root mapping accepted")
	}
	resource.ManagedTarget.NodeUID = "replacement"
	if validManagedResource(resource) {
		t.Fatal("foreign node target accepted in report")
	}
}

func TestSavedManagedScanExecutesOnlyItsSelectedEntry(t *testing.T) {
	root := t.TempDir()
	for _, name := range []string{"selected", "retained"} {
		if err := os.WriteFile(filepath.Join(root, name), []byte("test"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	config := Config{Region: "region", Node: "node", NodeUID: "uid", Roots: []Root{{Kind: "cache", StorageID: "store", Path: root}}}
	report, err := Collect(context.Background(), config, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, resource := range report.Resources {
		if resource.Name != "selected" {
			continue
		}
		admit := func(context.Context, ManagedTarget) (ManagedLease, error) {
			return ManagedLease{Finish: func(string) error { return nil }}, nil
		}
		if _, err := ExecuteManagedResourceDeletion(context.Background(), config, t.TempDir(), "protected", resource, admit); err == nil {
			t.Fatal("scan protection bypassed")
		}
		// The test exclusively owns this temporary directory and its test writer.
		// Production requires reference evaluation and cooperating-writer admission.
		resource.Decision = "direct"
		resource.Protection = ""
		receipt, err := ExecuteManagedResourceDeletion(context.Background(), config, t.TempDir(), "selected", resource, admit)
		if err != nil || receipt.State != "deleted" {
			t.Fatal(receipt, err)
		}
	}
	if _, err := os.Stat(filepath.Join(root, "selected")); !os.IsNotExist(err) {
		t.Fatal("selected item still exists")
	}
	if _, err := os.Stat(filepath.Join(root, "retained")); err != nil {
		t.Fatal("unselected item removed")
	}
}

func TestSavedPackageScanExecutesOnlyItsSelectedEventDirectory(t *testing.T) {
	for _, kind := range []string{"upload_events", "upload_components"} {
		t.Run(kind, func(t *testing.T) {
			root := t.TempDir()
			entry := func(event string) string { return event }
			if kind == "upload_components" {
				entry = func(event string) string { return filepath.Join("service", "events", event) }
			}
			for _, event := range []string{"selected", "retained"} {
				path := filepath.Join(root, entry(event), "package.zip")
				if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, []byte(event), 0600); err != nil {
					t.Fatal(err)
				}
			}
			config := Config{Region: "region", Node: "node", NodeUID: "uid", Roots: []Root{{Kind: kind, StorageID: "packages", Path: root}}}
			report, err := Collect(context.Background(), config, nil)
			if err != nil || len(report.Resources) != 2 {
				t.Fatal(report, err)
			}
			var selected cleanup.Resource
			for _, resource := range report.Resources {
				if resource.Name == filepath.ToSlash(entry("selected")) {
					selected = resource
				}
			}
			if selected.ManagedTarget == nil {
				t.Fatal("package scan has no immutable target")
			}
			selected.Path = "/not/a/trusted/path"
			path, _, err := ResolveManagedResource(config, selected)
			if err != nil || path != root {
				t.Fatal("saved package target did not resolve configured root", path, err)
			}
			admit := func(context.Context, ManagedTarget) (ManagedLease, error) {
				return ManagedLease{Finish: func(string) error { return nil }}, nil
			}
			if _, err := ExecuteManagedResourceDeletion(context.Background(), config, t.TempDir(), "protected", selected, admit); err == nil {
				t.Fatal("package protection bypassed")
			}
			selected.Decision, selected.Protection = "direct", ""
			receipt, err := ExecuteManagedResourceDeletion(context.Background(), config, t.TempDir(), "selected", selected, admit)
			if err != nil || receipt.State != "deleted" {
				t.Fatal(receipt, err)
			}
			if _, err := os.Stat(filepath.Join(root, entry("selected"))); !os.IsNotExist(err) {
				t.Fatal("selected package still exists", err)
			}
			if _, err := os.Stat(filepath.Join(root, entry("retained"), "package.zip")); err != nil {
				t.Fatal("unselected package changed", err)
			}
		})
	}
}
