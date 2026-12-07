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
)

func TestLaunchPersistsBeforeAdmissionAndNeverSubmitsAfterLostGrant(t *testing.T) {
	for _, response := range []string{"denied", "lost", "accepted", "existing"} {
		t.Run(response, func(t *testing.T) {
			root := t.TempDir()
			os.WriteFile(filepath.Join(root, "entry"), []byte("owned"), 0600)
			inventory, err := Collect(context.Background(), Config{Region: "region", Node: "node", NodeUID: "uid", Roots: []Root{{Kind: "cache", StorageID: "store", Path: root}}}, nil)
			if err != nil {
				t.Fatal(err)
			}
			resource := inventory.Resources[0]
			resource.Decision = "direct"
			resource.Protection = ""
			var store *DispatchStore
			actions := []string{}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				action := filepath.Base(r.URL.Path)
				actions = append(actions, action)
				record, err := store.Load("task", resource)
				if err != nil {
					t.Error("network before persisted intent", err)
					w.WriteHeader(500)
					return
				}
				if action == "operations" {
					if response == "denied" {
						w.WriteHeader(409)
						w.Write([]byte(`{"msg":"COORDINATION_BUSY"}`))
						return
					}
					if response == "lost" {
						w.Write([]byte(`{`))
						return
					}
					if response == "existing" {
						w.Write([]byte(`{"bean":{"protocol":1,"newly_admitted":false}}`))
						return
					}
					w.Write([]byte(`{"bean":{"protocol":1,"newly_admitted":true}}`))
					return
				}
				if action == "recover" {
					w.WriteHeader(http.StatusConflict)
					w.Write([]byte(`{"msg":"COORDINATION_BUSY"}`))
					return
				}
				if action == "status" {
					json.NewEncoder(w).Encode(map[string]interface{}{"bean": map[string]interface{}{"protocol": 1, "node_job": map[string]interface{}{"storage_id": "store", "generation": "generation", "operation_id": record.Request.OperationID, "state": "executing", "execution": map[string]interface{}{"protocol": 1, "node_uid": "uid", "entry": "entry", "fingerprint": resource.ManagedTarget.Fingerprint}}}})
					return
				}
				w.Write([]byte(`{"bean":{"protocol":1,"recorded":true}}`))
			}))
			defer server.Close()
			client, err := NewNodeCoordinator(NodeCoordinatorConfig{Endpoint: server.URL, Token: "isolated-fixture", AllowHTTP: true})
			if err != nil {
				t.Fatal(err)
			}
			store, err = NewDispatchStore(t.TempDir(), client)
			if err != nil {
				t.Fatal(err)
			}
			selection := NodeSelection{SourcePod: "builder", SourceUID: "builder-uid", NodeName: "node", Target: *resource.ManagedTarget}
			result, err := store.Launch(context.Background(), "task", resource, "generation", selection)
			if response == "denied" || response == "lost" {
				if err == nil || len(actions) != 1 {
					t.Fatal("launched without acknowledged admission", actions, err)
				}
			} else if err != nil || result.State != "executing" || (response == "accepted" && strings.Join(actions, ",") != "operations,submit-job,status,recover") || (response == "existing" && strings.Join(actions, ",") != "operations,status,recover") {
				t.Fatal(result, actions, err)
			}
			if result.State == "finished" {
				t.Fatal("admission treated as deletion")
			}

		})
	}
}
