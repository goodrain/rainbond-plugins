package registry

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/coretransport"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

func TestCoordinationReadTimeoutCoversLiveCertification(t *testing.T) {
	if coordinationRequestTimeout < 20*time.Second {
		t.Fatal("coordination timeout cannot cover live registry certification")
	}
	fence, err := NewCoordinatedDeletionFence(CoordinatedDeletionConfig{
		Endpoint: "http://core.invalid", RegistryURL: "http://registry.invalid", AllowHTTP: true,
		Token: "owned-fixture", StorageID: "owned", Generation: "one",
		VerifyReferences: func(context.Context, cleanup.Resource) error { return nil },
	})
	if err != nil {
		t.Fatal(err)
	}
	if fence.client.Timeout != coordinationRequestTimeout {
		t.Fatal("coordination client did not use the certification timeout")
	}
	if fence.registryClient.Timeout != 10*time.Second {
		t.Fatal("registry request timeout changed unexpectedly")
	}
}

func TestCoordinatedDeletionRequiresNewAdmissionAndFreshReferences(t *testing.T) {
	for _, scenario := range []string{"success", "duplicate", "referenced", "unknown", "region-referenced", "region-incomplete"} {
		t.Run(scenario, func(t *testing.T) {
			calls := []string{}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls = append(calls, r.URL.Path)
				w.Header().Set("Content-Type", "application/json")
				bean := map[string]any{"protocol": 1, "recorded": true}
				switch {
				case strings.HasSuffix(r.URL.Path, "/operations"):
					bean["newly_admitted"] = scenario != "duplicate"
				case strings.HasSuffix(r.URL.Path, "/registry-references"):
					bean["region_records_complete"] = scenario != "region-incomplete"
					bean["referenced"] = scenario == "region-referenced"
				case strings.HasSuffix(r.URL.Path, "/registry-permit"):
					bean["permit"] = "owned-test-permit"
				case strings.HasSuffix(r.URL.Path, "/finish"):
					var body struct {
						Confirmed bool `json:"confirmed"`
					}
					_ = json.NewDecoder(r.Body).Decode(&body)
					if body.Confirmed != (scenario != "unknown") {
						t.Error("incorrect completion outcome")
					}
				default:
					t.Error("unexpected operation")
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"bean": bean})
			}))
			defer server.Close()
			checked, acted := false, false
			fence, err := NewCoordinatedDeletionFence(CoordinatedDeletionConfig{Endpoint: server.URL, RegistryURL: "http://registry.invalid", AllowHTTP: true, Token: "owned-fixture", StorageID: "owned", Generation: "one", VerifyReferences: func(context.Context, cleanup.Resource) error {
				checked = true
				if scenario == "referenced" {
					return cleanup.ErrConflict
				}
				return nil
			}})
			if err != nil {
				t.Fatal(err)
			}
			locator := cleanup.ResourceLocator{Kind: "registry_manifest", StorageID: "http://registry.invalid", Repository: "app", Digest: "sha256:" + strings.Repeat("a", 64)}
			id, _ := locator.ResourceID("owned")
			artifact, _ := locator.ArtifactID()
			row := cleanup.Resource{ID: id, ArtifactID: artifact, Cluster: "owned", Locator: &locator}
			err = fence.withExecution(context.Background(), "owned-task", row, func(ctx context.Context) error {
				acted = true
				permit, ok := ctx.Value(deletionPermitKey{}).(deletionPermit)
				if !ok || permit.value != "owned-test-permit" {
					t.Error("missing bound permit")
				}
				if scenario == "unknown" {
					return ErrDeletion
				}
				return nil
			})
			if (err == nil) != (scenario == "success") {
				t.Fatal("unexpected outcome", err)
			}
			if scenario == "duplicate" && (checked || acted || len(calls) != 1) {
				t.Fatal("duplicate admission executed work")
			}
			if scenario == "referenced" && (acted || len(calls) != 3) {
				t.Fatal("referenced image executed delete")
			}
			if strings.HasPrefix(scenario, "region-") && (checked || acted || len(calls) != 3) {
				t.Fatal("Region evidence did not block deletion")
			}
			if (scenario == "success" || scenario == "unknown") && (!checked || !acted || len(calls) != 4) {
				t.Fatal("incomplete lifecycle")
			}
		})
	}
}

func TestCoordinatorRejectsForeignRegistryBeforeAdmission(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { calls++ }))
	defer server.Close()
	fence, err := NewCoordinatedDeletionFence(CoordinatedDeletionConfig{Endpoint: server.URL, RegistryURL: "http://registry.invalid", AllowHTTP: true, Token: "owned-fixture", StorageID: "owned", Generation: "one", VerifyReferences: func(context.Context, cleanup.Resource) error { return nil }})
	if err != nil {
		t.Fatal(err)
	}
	locator := cleanup.ResourceLocator{Kind: "registry_manifest", StorageID: "http://another.invalid", Repository: "app", Digest: "sha256:" + strings.Repeat("a", 64)}
	id, _ := locator.ResourceID("owned")
	artifact, _ := locator.ArtifactID()
	row := cleanup.Resource{ID: id, ArtifactID: artifact, Cluster: "owned", Locator: &locator}
	err = fence.withExecution(context.Background(), "owned-task", row, func(context.Context) error { t.Fatal("foreign target executed"); return nil })
	if err == nil || calls != 0 {
		t.Fatal("foreign registry reached control plane")
	}
}

func TestReferenceInventoryRejectsWrongStorageAndIncompleteEvidence(t *testing.T) {
	for _, scenario := range []string{"valid", "wrong-store", "incomplete", "not-ready", "legacy"} {
		t.Run(scenario, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/v2/cleanup/stores/owned/reference-inventory" {
					t.Error("wrong inventory route")
				}
				storage := "owned"
				if scenario == "wrong-store" {
					storage = "another"
				}
				bean := map[string]any{"protocol": 1, "storage_id": storage, "generation": "one", "region_records_complete": scenario != "incomplete", "images": []string{"goodrain.me/app:v1"}}
				if scenario != "legacy" {
					bean["registry_ready"] = scenario != "not-ready"
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"bean": bean})
			}))
			defer server.Close()
			fence, err := NewCoordinatedDeletionFence(CoordinatedDeletionConfig{Endpoint: server.URL, RegistryURL: "http://registry.invalid", AllowHTTP: true, Token: "owned-fixture", StorageID: "owned", Generation: "one", VerifyReferences: func(context.Context, cleanup.Resource) error { return nil }})
			if err != nil {
				t.Fatal(err)
			}
			images, err := fence.ReferenceImages(context.Background())
			if (err == nil) != (scenario == "valid" || scenario == "not-ready") {
				t.Fatal("invalid source accepted", err)
			}
			if err == nil && (len(images) != 1 || images[0] != "goodrain.me/app:v1") {
				t.Fatal("reference identity lost")
			}
		})
	}
}

func TestReadOnlyRegistryInventoryDoesNotGrantDeletionDuringActiveWrites(t *testing.T) {
	acted := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/reference-inventory") {
			json.NewEncoder(w).Encode(map[string]any{"bean": map[string]any{"protocol": 1, "storage_id": "owned", "generation": "one", "registry_ready": false, "region_records_complete": true, "images": []string{}}})
			return
		}
		if !strings.HasSuffix(r.URL.Path, "/operations") {
			t.Error("busy writer reached deletion audit")
		}
		w.WriteHeader(http.StatusConflict)
		json.NewEncoder(w).Encode(map[string]string{"msg": "COORDINATION_BUSY"})
	}))
	defer server.Close()
	fence, err := NewCoordinatedDeletionFence(CoordinatedDeletionConfig{Endpoint: server.URL, RegistryURL: "http://registry.invalid", AllowHTTP: true, Token: "fixture", StorageID: "owned", Generation: "one", VerifyReferences: func(context.Context, cleanup.Resource) error {
		t.Error("busy admission reached deletion references")
		return nil
	}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := fence.ReferenceImages(context.Background()); err != nil {
		t.Fatal("read-only inventory was blocked by write readiness", err)
	}
	locator := cleanup.ResourceLocator{Kind: "registry_manifest", StorageID: "http://registry.invalid", Repository: "app", Digest: "sha256:" + strings.Repeat("a", 64)}
	id, _ := locator.ResourceID("r")
	artifact, _ := locator.ArtifactID()
	err = fence.withExecution(context.Background(), "task", cleanup.Resource{ID: id, ArtifactID: artifact, Cluster: "r", Locator: &locator}, func(context.Context) error { acted = true; return nil })
	if err == nil || acted {
		t.Fatal("read-only evidence bypassed active-write admission", err)
	}
}

func TestRegistryCoordinationRejectsUnavailableTLSMaterial(t *testing.T) {
	_, err := NewCoordinatedDeletionFence(CoordinatedDeletionConfig{Endpoint: "https://core.invalid", Token: "isolated-fixture", StorageID: "store", Generation: "one", RegistryURL: "https://registry.invalid", VerifyReferences: func(context.Context, cleanup.Resource) error { return nil }, TLS: coretransport.Files{CAFile: filepath.Join(t.TempDir(), "missing")}})
	if err == nil {
		t.Fatal("TLS configuration ignored")
	}
}

func TestRegistryHTTPSettingDoesNotDisableCoreTLS(t *testing.T) {
	cfg := CoordinatedDeletionConfig{Endpoint: "https://core.invalid", Token: "fixture", StorageID: "store", Generation: "one", RegistryURL: "http://registry.invalid", RegistryAllowHTTP: true, VerifyReferences: func(context.Context, cleanup.Resource) error { return nil }}
	if _, err := NewCoordinatedDeletionFence(cfg); err != nil {
		t.Fatal(err)
	}
	cfg.Endpoint = "http://core.invalid"
	if _, err := NewCoordinatedDeletionFence(cfg); err == nil {
		t.Fatal("registry HTTP permission leaked into Core connection")
	}
}
