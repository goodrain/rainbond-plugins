package nodeprobe

import (
	"context"
	"encoding/json"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func TestNodeDispatchBindsSelectionAndRejectsFalseCompletion(t *testing.T) {
	target := ManagedTarget{NodeUID: "uid", StorageID: "store", Entry: "entry", Fingerprint: strings.Repeat("a", 64)}
	request, err := NewNodeRequest(target, "generation", "owner", "task", "plan")
	if err != nil {
		t.Fatal(err)
	}
	calls := []string{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		action := filepath.Base(r.URL.Path)
		calls = append(calls, action)
		if action == "status" {
			json.NewEncoder(w).Encode(map[string]interface{}{"bean": map[string]interface{}{"protocol": 1, "node_job": map[string]interface{}{"storage_id": "store", "generation": "generation", "operation_id": "task", "state": "finished", "outcome": "deleted", "execution": map[string]interface{}{"protocol": 1, "node_uid": "uid", "entry": "entry", "fingerprint": target.Fingerprint}}}})
			return
		}
		var body map[string]interface{}
		if json.NewDecoder(r.Body).Decode(&body) != nil {
			t.Error("invalid body")
		}
		if action == "submit-job" && (body["entry"] != "entry" || body["source_uid"] != "builder-uid" || body["entry_fingerprint"] != target.Fingerprint) {
			t.Error("lost target binding")
		}
		w.Write([]byte(`{"bean":{"protocol":1,"recorded":true}}`))
	}))
	defer server.Close()
	client, err := NewNodeCoordinator(NodeCoordinatorConfig{Endpoint: server.URL, Token: "isolated-fixture", AllowHTTP: true})
	if err != nil {
		t.Fatal(err)
	}
	selection := NodeSelection{SourcePod: "builder", SourceUID: "builder-uid", NodeName: "node", Target: target}
	if err := client.Submit(context.Background(), request, selection); err != nil {
		t.Fatal(err)
	}
	if err := client.Start(context.Background(), request); err != nil {
		t.Fatal(err)
	}
	if _, err := client.Progress(context.Background(), request, target); err == nil {
		t.Fatal("success without durable result/termination accepted")
	}
	selection.Target.Entry = "other"
	if err := client.Submit(context.Background(), request, selection); err == nil || len(calls) != 3 {
		t.Fatal("changed selection sent", err, calls)
	}
}

func TestNodeProgressAcceptsOnlyOriginalFinalReceipt(t *testing.T) {
	target := ManagedTarget{NodeUID: "uid", StorageID: "store", Entry: "entry", Fingerprint: strings.Repeat("a", 64)}
	request, err := NewNodeRequest(target, "generation", "owner", "task", "plan")
	if err != nil {
		t.Fatal(err)
	}
	payload := `{"bean":{"protocol":1,"node_job":{"storage_id":"store","generation":"generation","operation_id":"task","state":"finished","outcome":"deleted","execution":{"protocol":1,"node_uid":"uid","entry":"entry","fingerprint":"` + target.Fingerprint + `","pod_name":"original","pod_uid":"original-uid","finished_at":"2026-09-26T01:02:03Z","result":{"state":"deleted","before":{"rootDevice":1,"rootInode":2,"totalBytes":100,"freeBytes":10,"availableBytes":5,"totalInodes":10,"freeInodes":2,"observedAt":"2026-09-26T01:01:00Z"},"after":{"rootDevice":1,"rootInode":2,"totalBytes":100,"freeBytes":20,"availableBytes":15,"totalInodes":10,"freeInodes":3,"observedAt":"2026-09-26T01:02:00Z"}}}}}}`
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(payload)) }))
	defer server.Close()
	client, err := NewNodeCoordinator(NodeCoordinatorConfig{Endpoint: server.URL, Token: "isolated-fixture", AllowHTTP: true})
	if err != nil {
		t.Fatal(err)
	}
	progress, err := client.Progress(context.Background(), request, target)
	if err != nil || progress.Outcome != "deleted" || progress.Execution.Result.After.AvailableBytes != 15 {
		t.Fatal("saved receipt rejected", err)
	}
	result := cleanup.ItemResult{ResourceID: "selected", State: "deleted"}
	attachStorageChange(&result, progress)
	if result.StorageChange == nil || result.StorageChange.StorageID != "store" || result.StorageChange.NodeUID != "uid" || result.StorageChange.After.AvailableBytes != 15 {
		t.Fatal("lost verified target storage counters")
	}
	pending := progress
	pending.State = "applied"
	attachStorageChange(&result, pending)
	if result.StorageChange != nil {
		t.Fatal("published unfinalized measurements")
	}
	changed := target
	changed.Fingerprint = strings.Repeat("b", 64)
	changedRequest, _ := NewNodeRequest(changed, "generation", "owner", "task", "plan")
	if _, err := client.Progress(context.Background(), changedRequest, changed); err == nil {
		t.Fatal("different selected target accepted")
	}
}
