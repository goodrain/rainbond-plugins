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

func TestCoordinatedNodeDeletionReportsSavedOutcomeWithoutLiveRelease(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "selected"), []byte("owned test file"), 0600); err != nil {
		t.Fatal(err)
	}
	config := Config{Region: "region", Node: "node", NodeUID: "uid", Roots: []Root{{Kind: "cache", StorageID: "store", Path: root}}}
	report, err := Collect(context.Background(), config, nil)
	if err != nil || len(report.Resources) != 1 {
		t.Fatal(err)
	}
	resource := report.Resources[0]
	// The fixture owns the root and has no concurrent application writers.
	resource.Decision = "direct"
	resource.Protection = ""
	plan := NodeTaskPlan{Protocol: 1, Config: config, Resource: resource, StateDir: t.TempDir(), Generation: "generation", Owner: "owner", OperationID: "node-task", Fingerprint: "plan"}
	actions := []string{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		action := filepath.Base(r.URL.Path)
		actions = append(actions, action)
		if action == "result" {
			var body struct {
				Result struct {
					State         string `json:"state"`
					Before, After *ManagedMeasurement
				} `json:"result"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Result.State != "deleted" || body.Result.Before == nil || body.Result.After == nil {
				t.Error("native outcome not reported", err)
			}
			if _, err := os.Stat(filepath.Join(root, "selected")); !os.IsNotExist(err) {
				t.Error("reported deletion before native effect")
			}
		}
		w.Write([]byte(`{"bean":{"protocol":1,"recorded":true}}`))
	}))
	defer server.Close()
	client, err := NewNodeCoordinator(NodeCoordinatorConfig{Endpoint: server.URL, Token: "isolated-fixture", AllowHTTP: true})
	if err != nil {
		t.Fatal(err)
	}
	receipt, err := RunCoordinatedNodeDeletion(context.Background(), plan, client, NodeExecutorLocator{Pod: "pod", PodUID: "pod-uid"})
	if err != nil || receipt.State != "deleted" || receipt.Released || strings.Join(actions, ",") != "enter-job,result" {
		t.Fatal(receipt, actions, err)
	}
	if _, err := RunCoordinatedNodeDeletion(context.Background(), plan, client, NodeExecutorLocator{Pod: "pod", PodUID: "pod-uid"}); err == nil || len(actions) != 2 {
		t.Fatal("original native execution replayed", actions, err)
	}
}

func TestCoordinatedRecoveryRetriesReceiptWithoutDeletingReplacement(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "selected")
	if err := os.WriteFile(path, []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	config := Config{Region: "region", Node: "node", NodeUID: "uid", Roots: []Root{{Kind: "cache", StorageID: "store", Path: root}}}
	report, err := Collect(context.Background(), config, nil)
	if err != nil || len(report.Resources) != 1 {
		t.Fatal(err)
	}
	resource := report.Resources[0]
	resource.Decision, resource.Protection = "direct", ""
	plan := NodeTaskPlan{Protocol: 1, Config: config, Resource: resource, StateDir: t.TempDir(), Generation: "generation", Owner: "owner", OperationID: "recovery-task", Fingerprint: "plan"}
	locator := NodeExecutorLocator{Pod: "original-pod", PodUID: "original-uid"}
	failReport, failFinish := true, true
	actions := []string{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		action := filepath.Base(r.URL.Path)
		actions = append(actions, action)
		var body struct{ NodeExecutorLocator }
		if json.NewDecoder(r.Body).Decode(&body) != nil || body.NodeExecutorLocator != locator {
			t.Error("lost original executor identity")
		}
		if (action == "result" && failReport) || (action == "finish" && failFinish) {
			w.WriteHeader(http.StatusConflict)
			return
		}
		w.Write([]byte(`{"bean":{"protocol":1,"recorded":true}}`))
	}))
	defer server.Close()
	client, err := NewNodeCoordinator(NodeCoordinatorConfig{Endpoint: server.URL, Token: "isolated-fixture", AllowHTTP: true})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := RunCoordinatedNodeDeletion(context.Background(), plan, client, locator); err == nil {
		t.Fatal("lost report acknowledged")
	}
	if err := os.WriteFile(path, []byte("replacement"), 0600); err != nil {
		t.Fatal(err)
	}
	failReport = false
	if receipt, err := RecoverCoordinatedNodeDeletion(context.Background(), plan, client, locator); err == nil || receipt.Released {
		t.Fatal("unconfirmed termination released", err)
	}
	failFinish = false
	receipt, err := RecoverCoordinatedNodeDeletion(context.Background(), plan, client, locator)
	if err != nil || !receipt.Released || receipt.State != "deleted" {
		t.Fatal(receipt, err)
	}
	count := len(actions)
	if _, err := RecoverCoordinatedNodeDeletion(context.Background(), plan, client, locator); err != nil || len(actions) != count {
		t.Fatal("completed recovery repeated requests", err)
	}
	if strings.Join(actions, ",") != "enter-job,result,result,finish,result,finish" {
		t.Fatal(actions)
	}
	data, err := os.ReadFile(path)
	if err != nil || string(data) != "replacement" {
		t.Fatal("recovery removed replacement", err)
	}
}

func TestOriginalExecutorWaitsOnlyBeforeConfirmedAdmission(t *testing.T) {
	for _, state := range []string{"active", "executing", "uncertain", "transport"} {
		t.Run(state, func(t *testing.T) {
			target := ManagedTarget{NodeUID: "uid", StorageID: "store", Entry: "selected", Fingerprint: strings.Repeat("a", 64)}
			request, err := NewNodeRequest(target, "generation", "owner", "operation", "plan")
			if err != nil {
				t.Fatal(err)
			}
			enters := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch filepath.Base(r.URL.Path) {
				case "enter-job":
					enters++
					if state == "transport" {
						w.WriteHeader(http.StatusServiceUnavailable)
						return
					}
					if enters == 1 {
						w.WriteHeader(409)
						w.Write([]byte(`{"msg":"COORDINATION_CHANGED"}`))
						return
					}
					w.Write([]byte(`{"bean":{"protocol":1,"recorded":true}}`))
				case "status":
					json.NewEncoder(w).Encode(map[string]interface{}{"bean": map[string]interface{}{"protocol": 1, "node_job": map[string]interface{}{"storage_id": "store", "generation": "generation", "operation_id": "operation", "state": state, "execution": map[string]interface{}{"protocol": 1, "node_uid": "uid", "entry": "selected", "fingerprint": target.Fingerprint}}}})
				default:
					t.Error("unexpected action")
				}
			}))
			defer server.Close()
			client, _ := NewNodeCoordinator(NodeCoordinatorConfig{Endpoint: server.URL, Token: "isolated-fixture", AllowHTTP: true})
			err = client.enterOriginalExecutor(context.Background(), request, target, NodeExecutorLocator{Pod: "executor", PodUID: "executor-uid"})
			if state == "active" {
				if err != nil || enters != 2 {
					t.Fatalf("expected original admission recovery: %v %d", err, enters)
				}
			} else if err == nil || enters != 1 {
				t.Fatal("retried a possibly granted execution", err, enters)
			}
		})
	}
}

func TestOriginalExecutorAdmissionWaitIsBounded(t *testing.T) {
	target := ManagedTarget{NodeUID: "uid", StorageID: "store", Entry: "selected", Fingerprint: strings.Repeat("a", 64)}
	request, _ := NewNodeRequest(target, "generation", "owner", "operation", "plan")
	enters := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if filepath.Base(r.URL.Path) == "enter-job" {
			enters++
			w.WriteHeader(409)
			w.Write([]byte(`{"msg":"COORDINATION_CHANGED"}`))
			return
		}
		json.NewEncoder(w).Encode(map[string]interface{}{"bean": map[string]interface{}{"protocol": 1, "node_job": map[string]interface{}{"storage_id": "store", "generation": "generation", "operation_id": "operation", "state": "active", "execution": map[string]interface{}{"protocol": 1, "node_uid": "uid", "entry": "selected", "fingerprint": target.Fingerprint}}}})
	}))
	defer server.Close()
	client, _ := NewNodeCoordinator(NodeCoordinatorConfig{Endpoint: server.URL, Token: "isolated-fixture", AllowHTTP: true})
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	if err := client.enterOriginalExecutor(ctx, request, target, NodeExecutorLocator{Pod: "executor", PodUID: "executor-uid"}); err == nil || enters != 1 {
		t.Fatal("did not stop before another admission", err, enters)
	}
}
