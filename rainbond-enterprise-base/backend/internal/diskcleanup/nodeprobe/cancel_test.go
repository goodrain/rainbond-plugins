package nodeprobe

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestRecoveryCancelsOnlyAnUngrantableOriginalTask(t *testing.T) {
	for _, scenario := range []string{"missing", "granted", "denied"} {
		t.Run(scenario, func(t *testing.T) {
			root := t.TempDir()
			os.WriteFile(filepath.Join(root, "entry"), []byte("owned"), 0600)
			report, err := Collect(context.Background(), Config{Region: "region", Node: "node", NodeUID: "uid", Roots: []Root{{Kind: "cache", StorageID: "store", Path: root}}}, nil)
			if err != nil {
				t.Fatal(err)
			}
			resource := report.Resources[0]
			resource.Decision = "direct"
			resource.Protection = ""
			var record DispatchRecord
			canceled := false
			actions := []string{}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				action := filepath.Base(r.URL.Path)
				actions = append(actions, action)
				if action == "cancel-before-grant" {
					if scenario == "granted" {
						w.WriteHeader(409)
						w.Write([]byte(`{"msg":"COORDINATION_UNCERTAIN"}`))
						return
					}
					if scenario == "denied" {
						t.Error("retry after authorization denial")
					}
					canceled = true
					w.Write([]byte(`{"bean":{"protocol":1,"recorded":true}}`))
					return
				}
				if action != "status" {
					t.Error("recovery reissued native work", action)
				}
				if !canceled {
					if scenario == "denied" {
						w.WriteHeader(403)
						w.Write([]byte(`{"msg":"COORDINATION_DENIED"}`))
						return
					}
					if scenario == "granted" {
						w.WriteHeader(409)
						w.Write([]byte(`{"msg":"COORDINATION_UNCERTAIN"}`))
						return
					}
					w.WriteHeader(404)
					w.Write([]byte(`{"msg":"NODE_JOB_NOT_PREPARED"}`))
					return
				}
				json.NewEncoder(w).Encode(map[string]interface{}{"bean": map[string]interface{}{"protocol": 1, "node_job": map[string]interface{}{"storage_id": "store", "generation": "one", "operation_id": record.Request.OperationID, "state": "finished", "outcome": "canceled", "execution": map[string]interface{}{"protocol": 1, "node_uid": "uid", "entry": "entry", "fingerprint": resource.ManagedTarget.Fingerprint, "canceled_before_grant_at": time.Now().UTC()}}}})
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
			record, err = store.Prepare("task", resource, "one", NodeSelection{SourcePod: "builder", SourceUID: "builder-uid", NodeName: "node", Target: *resource.ManagedTarget})
			if err != nil {
				t.Fatal(err)
			}
			result := store.ReconcileResource(context.Background(), "region", "task", resource)
			if scenario == "missing" {
				if result.State != "failed" || strings.Join(actions, ",") != "status,cancel-before-grant,status" {
					t.Fatal(result, actions)
				}
			} else if result.State != "unknown" {
				t.Fatal("possible execution called canceled", result)
			}
			if scenario == "denied" && len(actions) != 1 {
				t.Fatal("authorization rejection retried", actions)
			}
			data, err := os.ReadFile(filepath.Join(root, "entry"))
			if err != nil || string(data) != "owned" {
				t.Fatal("recovery deleted data")
			}
		})
	}
}
