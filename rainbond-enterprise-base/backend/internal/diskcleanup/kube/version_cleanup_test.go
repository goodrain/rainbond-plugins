package kube

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

func combinedVersionResource(t *testing.T) cleanup.Resource {
	t.Helper()
	digest := "sha256:" + strings.Repeat("a", 64)
	locator := cleanup.ResourceLocator{Kind: "registry_manifest", StorageID: "http://hub:5000", Repository: "team/app", Digest: digest}
	resourceID, err := locator.ResourceID("r")
	if err != nil {
		t.Fatal(err)
	}
	artifactID, _ := locator.ArtifactID()
	return cleanup.Resource{ID: "version:r:service:old", Cluster: "r", Category: "rollbacks", ResourceType: "build_version", Name: "old", Observed: true, Decision: "direct", Retirement: &cleanup.RecordRetirement{Protocol: 1, Kind: "build_version", Rank: 2, Expected: []byte(`{"service_id":"service","version":"old","current_version":"current","image":"hub:5000/team/app@` + digest + `","event_id":"event","activation_revision":"revision"}`)}, ManifestTargets: []cleanup.ManifestTarget{{ResourceID: resourceID, ArtifactID: artifactID, Locator: locator, Tags: []string{"old"}, SizeBytes: 123}}}
}

func TestCombinedVersionCleanupDeletesRecordAndManifestOnce(t *testing.T) {
	store, err := newVersionCleanupStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	resource := combinedVersionResource(t)
	retireCalls, deleteCalls := 0, 0
	actions := versionCleanupActions{
		Retire: func(context.Context, cleanup.Resource, string) error { retireCalls++; return nil },
		InspectRecord: func(context.Context, cleanup.Resource, string) (string, error) {
			return "absent", nil
		},
		DeleteManifest: func(_ context.Context, manifest cleanup.Resource) (cleanup.ItemResult, error) {
			deleteCalls++
			return cleanup.ItemResult{ResourceID: manifest.ID, State: "pending_gc"}, nil
		},
		VerifyManifest: func(_ context.Context, manifest cleanup.Resource) cleanup.ResourceVerification {
			return cleanup.ResourceVerification{ResourceID: manifest.ID, State: "absent"}
		},
	}
	receipt, err := store.Execute(context.Background(), "task", resource, actions)
	if err != nil || receipt.State != "pending_gc" || retireCalls != 1 || deleteCalls != 1 {
		t.Fatalf("combined deletion failed: %#v err=%v retire=%d delete=%d", receipt, err, retireCalls, deleteCalls)
	}
	if _, err := store.Execute(context.Background(), "task", resource, actions); !errors.Is(err, cleanup.ErrConflict) || retireCalls != 1 || deleteCalls != 1 {
		t.Fatalf("combined deletion replayed: err=%v retire=%d delete=%d", err, retireCalls, deleteCalls)
	}
	if !store.CanReconcile("task", resource) || store.CanReconcile("bad/task", resource) {
		t.Fatal("saved task reconciliation availability is incorrect")
	}
}

func TestCombinedVersionCleanupReconcilesStartedManifestReadOnly(t *testing.T) {
	store, err := newVersionCleanupStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	resource := combinedVersionResource(t)
	deleteCalls, verifyCalls := 0, 0
	actions := versionCleanupActions{
		Retire: func(context.Context, cleanup.Resource, string) error { return nil },
		InspectRecord: func(context.Context, cleanup.Resource, string) (string, error) {
			return "absent", nil
		},
		DeleteManifest: func(_ context.Context, manifest cleanup.Resource) (cleanup.ItemResult, error) {
			deleteCalls++
			return cleanup.ItemResult{ResourceID: manifest.ID, State: "unknown"}, errors.New("connection lost")
		},
		VerifyManifest: func(_ context.Context, manifest cleanup.Resource) cleanup.ResourceVerification {
			verifyCalls++
			return cleanup.ResourceVerification{ResourceID: manifest.ID, State: "absent"}
		},
	}
	receipt, err := store.Execute(context.Background(), "task", resource, actions)
	if err == nil || receipt.State != "unknown" || deleteCalls != 1 {
		t.Fatalf("uncertain manifest was accepted: %#v err=%v", receipt, err)
	}
	receipt = store.Reconcile(context.Background(), "task", resource, actions)
	if receipt.State != "pending_gc" || deleteCalls != 1 || verifyCalls != 1 {
		t.Fatalf("reconciliation replayed mutation: %#v delete=%d verify=%d", receipt, deleteCalls, verifyCalls)
	}
}

func TestCombinedVersionCleanupCannotSucceedWithRemainingManifest(t *testing.T) {
	store, err := newVersionCleanupStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	resource := combinedVersionResource(t)
	actions := versionCleanupActions{
		Retire: func(context.Context, cleanup.Resource, string) error { return nil },
		InspectRecord: func(context.Context, cleanup.Resource, string) (string, error) {
			return "absent", nil
		},
		DeleteManifest: func(_ context.Context, manifest cleanup.Resource) (cleanup.ItemResult, error) {
			return cleanup.ItemResult{ResourceID: manifest.ID, State: "unknown"}, errors.New("connection lost")
		},
		VerifyManifest: func(_ context.Context, manifest cleanup.Resource) cleanup.ResourceVerification {
			return cleanup.ResourceVerification{ResourceID: manifest.ID, State: "present"}
		},
	}
	_, _ = store.Execute(context.Background(), "task", resource, actions)
	if receipt := store.Reconcile(context.Background(), "task", resource, actions); receipt.State != "unknown" {
		t.Fatalf("remaining manifest reported as deleted: %#v", receipt)
	}
}

func TestCombinedVersionCleanupReconcilesUncertainRetirementWithoutReplay(t *testing.T) {
	store, err := newVersionCleanupStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	resource := combinedVersionResource(t)
	retireCalls, deleteCalls := 0, 0
	actions := versionCleanupActions{
		Retire: func(context.Context, cleanup.Resource, string) error {
			retireCalls++
			return errors.New("response lost")
		},
		InspectRecord: func(context.Context, cleanup.Resource, string) (string, error) {
			return "absent", nil
		},
		DeleteManifest: func(context.Context, cleanup.Resource) (cleanup.ItemResult, error) {
			deleteCalls++
			return cleanup.ItemResult{}, errors.New("must not run during reconciliation")
		},
		VerifyManifest: func(_ context.Context, manifest cleanup.Resource) cleanup.ResourceVerification {
			return cleanup.ResourceVerification{ResourceID: manifest.ID, State: "absent"}
		},
	}
	if receipt, err := store.Execute(context.Background(), "task", resource, actions); err == nil || receipt.State != "unknown" {
		t.Fatalf("uncertain retirement was accepted: %#v err=%v", receipt, err)
	}
	if receipt := store.Reconcile(context.Background(), "task", resource, actions); receipt.State != "pending_gc" || retireCalls != 1 || deleteCalls != 0 {
		t.Fatalf("retirement replayed during reconciliation: %#v retire=%d delete=%d", receipt, retireCalls, deleteCalls)
	}
}

func TestCombinedVersionCleanupRejectsInvalidStoreAndTargets(t *testing.T) {
	if _, err := newVersionCleanupStore(filepath.Join(t.TempDir(), "missing")); err == nil {
		t.Fatal("missing state directory accepted")
	}
	store, err := newVersionCleanupStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	resource := combinedVersionResource(t)
	if receipt, err := store.Execute(context.Background(), "task", resource, versionCleanupActions{}); !errors.Is(err, cleanup.ErrUnsupported) || receipt.State != "unknown" {
		t.Fatalf("missing execution adapters accepted: %#v err=%v", receipt, err)
	}
	if receipt := store.Reconcile(context.Background(), "task", resource, versionCleanupActions{}); receipt.State != "unknown" {
		t.Fatalf("missing verification adapters accepted: %#v", receipt)
	}
	notSelected := resource
	notSelected.Decision = "protected"
	if validVersionCleanupResource(notSelected) {
		t.Fatal("unselected version accepted")
	}
	resource.ManifestTargets = append(resource.ManifestTargets, resource.ManifestTargets[0])
	if validVersionCleanupResource(resource) || store.CanReconcile("task", resource) {
		t.Fatal("duplicate manifest target accepted")
	}
	if _, err := versionResourceFingerprint(resource); err == nil {
		t.Fatal("invalid resource fingerprinted")
	}
}
