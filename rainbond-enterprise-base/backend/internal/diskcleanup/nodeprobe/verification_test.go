package nodeprobe

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestDispatchVerificationReadsOriginalDeletedReceiptOnly(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "entry"), []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	report, err := Collect(context.Background(), Config{Region: "r", Node: "node", NodeUID: "uid", Roots: []Root{{Kind: "cache", StorageID: "store", Path: root}}}, nil)
	if err != nil || len(report.Resources) != 1 {
		t.Fatal(report, err)
	}
	resource := report.Resources[0]
	resource.Decision, resource.Protection = "direct", ""
	var original DispatchRecord
	calls := 0
	transport := sourceRoundTripFunc(func(request *http.Request) (*http.Response, error) {
		calls++
		if filepath.Base(request.URL.Path) != "status" {
			t.Fatal("verification attempted a mutation", request.URL.Path)
		}
		measurement := map[string]interface{}{"rootDevice": 1, "rootInode": 2, "totalBytes": 100, "freeBytes": 10, "availableBytes": 5, "totalInodes": 10, "freeInodes": 2, "observedAt": "2026-09-26T01:01:00Z"}
		body, _ := json.Marshal(map[string]interface{}{"bean": map[string]interface{}{"protocol": 1, "node_job": map[string]interface{}{"storage_id": original.Request.StorageID, "generation": original.Request.Generation, "operation_id": original.Request.OperationID, "state": "finished", "outcome": "deleted", "execution": map[string]interface{}{"protocol": 1, "node_uid": original.Selection.Target.NodeUID, "entry": original.Selection.Target.Entry, "fingerprint": original.Selection.Target.Fingerprint, "pod_name": "original", "pod_uid": "original-uid", "finished_at": time.Now().UTC(), "result": map[string]interface{}{"state": "deleted", "before": measurement, "after": measurement}}}}})
		return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(string(body)))}, nil
	})
	client, err := NewNodeCoordinator(NodeCoordinatorConfig{Endpoint: "http://core.invalid", Token: "isolated-fixture", AllowHTTP: true, Transport: transport})
	if err != nil {
		t.Fatal(err)
	}
	store, err := NewDispatchStore(t.TempDir(), client)
	if err != nil {
		t.Fatal(err)
	}
	original, err = store.Prepare("task", resource, "generation", NodeSelection{SourcePod: "builder", SourceUID: "builder-uid", NodeName: "node", Target: *resource.ManagedTarget})
	if err != nil {
		t.Fatal(err)
	}
	verification := store.VerifyResource(context.Background(), "r", "task", resource)
	if verification.State != "absent" || verification.ResourceID != resource.ID || calls != 1 {
		t.Fatal("original deleted receipt was not verified read-only", verification, calls)
	}
	if missing := store.VerifyResource(context.Background(), "r", "other-task", resource); missing.State != "unknown" || calls != 1 {
		t.Fatal("missing task invented a receipt", missing, calls)
	}
}
