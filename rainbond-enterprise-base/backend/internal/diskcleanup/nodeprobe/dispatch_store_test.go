package nodeprobe

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestDispatchStoreKeepsOriginalTaskAndRejectsReplacement(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "entry"), []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	config := Config{Region: "region", Node: "node", NodeUID: "uid", Roots: []Root{{Kind: "cache", StorageID: "store", Path: root}}}
	inventory, err := Collect(context.Background(), config, nil)
	if err != nil {
		t.Fatal(err)
	}
	resource := inventory.Resources[0]
	resource.Decision = "direct"
	resource.Protection = ""
	dir := t.TempDir()
	store, err := NewDispatchStore(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	selection := NodeSelection{SourcePod: "builder", SourceUID: "builder-uid", NodeName: "node", Target: *resource.ManagedTarget}
	saved, err := store.Prepare("task", resource, "generation", selection)
	if err != nil {
		t.Fatal(err)
	}
	restored, err := NewDispatchStore(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	original, err := restored.Load("task", resource)
	if err != nil || original.Request != saved.Request || original.Selection != selection {
		t.Fatal("lost original binding", original, err)
	}
	changed := selection
	changed.SourceUID = "replacement"
	if _, err := restored.Prepare("task", resource, "other-generation", changed); err == nil {
		t.Fatal("original task replaced")
	}
	if _, err := restored.Load("another-task", resource); err == nil {
		t.Fatal("invented task")
	}
	resource.ManagedTarget.Fingerprint = "changed"
	if _, err := restored.Load("task", resource); err == nil {
		t.Fatal("replacement target accepted")
	}
}

func TestDispatchRecoveryUsesPersistedIdentityOnly(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "entry"), []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	inventory, err := Collect(context.Background(), Config{Region: "region", Node: "node", NodeUID: "uid", Roots: []Root{{Kind: "cache", StorageID: "store", Path: root}}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	resource := inventory.Resources[0]
	resource.Decision = "direct"
	resource.Protection = ""
	calls := 0
	var record DispatchRecord
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if filepath.Base(r.URL.Path) != "status" {
			t.Error("recovery attempted mutation", r.URL.Path)
		}
		json.NewEncoder(w).Encode(map[string]interface{}{"bean": map[string]interface{}{"protocol": 1, "node_job": map[string]interface{}{"storage_id": "store", "generation": "generation", "operation_id": record.Request.OperationID, "state": "finished", "outcome": "failed", "execution": map[string]interface{}{"protocol": 1, "node_uid": "uid", "entry": "entry", "fingerprint": resource.ManagedTarget.Fingerprint, "pod_name": "original", "pod_uid": "original-uid", "finished_at": time.Now().UTC(), "result": map[string]interface{}{"state": "failed"}}}}})
	}))
	defer server.Close()
	client, err := NewNodeCoordinator(NodeCoordinatorConfig{Endpoint: server.URL, Token: "isolated-fixture", AllowHTTP: true})
	if err != nil {
		t.Fatal(err)
	}
	store, err := NewDispatchStore(t.TempDir(), client)
	if err != nil {
		t.Fatal(err)
	}
	if result := store.ReconcileResource(context.Background(), "region", "task", resource); result.State != "unknown" || calls != 0 {
		t.Fatal("missing record synthesized", result)
	}
	record, err = store.Prepare("task", resource, "generation", NodeSelection{SourcePod: "builder", SourceUID: "builder-uid", NodeName: "node", Target: *resource.ManagedTarget})
	if err != nil {
		t.Fatal(err)
	}
	// No lookup or re-delete of a later same-name filesystem entry during recovery.
	if err := os.WriteFile(filepath.Join(root, "entry"), []byte("replacement"), 0600); err != nil {
		t.Fatal(err)
	}
	result := store.ReconcileResource(context.Background(), "region", "task", resource)
	if result.State != "failed" || calls != 1 {
		t.Fatal("lost original failed receipt", result, calls)
	}
	data, err := os.ReadFile(filepath.Join(root, "entry"))
	if err != nil || string(data) != "replacement" {
		t.Fatal("replacement changed", err)
	}
}
