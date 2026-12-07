package nodeprobe

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestAdvanceNodeJobWaitsForOriginalExitWithoutResubmitting(t *testing.T) {
	for _, code := range []string{"COORDINATION_BUSY", "COORDINATION_CHANGED"} {
		t.Run(code, func(t *testing.T) { checkAdvanceWaitsForOriginalExit(t, code) })
	}
}
func checkAdvanceWaitsForOriginalExit(t *testing.T, code string) {
	target := ManagedTarget{NodeUID: "uid", StorageID: "store", Entry: "entry", Fingerprint: strings.Repeat("a", 64)}
	request, _ := NewNodeRequest(target, "generation", "owner", "task", "plan")
	var job NodeProgress
	json.Unmarshal([]byte(`{"storage_id":"store","generation":"generation","operation_id":"task","state":"rejected","outcome":"failed","execution":{"protocol":1,"node_uid":"uid","entry":"entry","fingerprint":"`+target.Fingerprint+`","pod_name":"original","pod_uid":"original-uid","result":{"state":"failed"}}}`), &job)
	exited := false
	actions := []string{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		action := filepath.Base(r.URL.Path)
		actions = append(actions, action)
		if action == "status" {
			json.NewEncoder(w).Encode(map[string]interface{}{"bean": map[string]interface{}{"protocol": 1, "node_job": job}})
			return
		}
		if action != "finish" {
			t.Error("recovery created or restarted native task", action)
		}
		if !exited {
			w.WriteHeader(409)
			json.NewEncoder(w).Encode(map[string]string{"msg": code})
			return
		}
		job.State = "finished"
		now := time.Now()
		job.Execution.FinishedAt = &now
		w.Write([]byte(`{"bean":{"protocol":1,"recorded":true}}`))
	}))
	defer server.Close()
	client, _ := NewNodeCoordinator(NodeCoordinatorConfig{Endpoint: server.URL, Token: "isolated-fixture", AllowHTTP: true})
	current, done, err := client.Advance(context.Background(), request, target)
	if err != nil || done || current.State != "rejected" {
		t.Fatal("live executor not pending", done, err)
	}
	exited = true
	current, done, err = client.Advance(context.Background(), request, target)
	if err != nil || !done || current.Outcome != "failed" {
		t.Fatal("original failed outcome not finalized", done, err)
	}
	if strings.Join(actions, ",") != "status,finish,status,finish,status" {
		t.Fatal(actions)
	}
	actions = nil
	if _, done, err := client.Advance(context.Background(), request, target); err != nil || !done || strings.Join(actions, ",") != "status" {
		t.Fatal("completed task mutated", done, err, actions)
	}
}

func TestAdvanceRecoversReceiptWithoutRepeatingDeletion(t *testing.T) {
	for _, tc := range []struct {
		status int
		code   string
	}{{409, "COORDINATION_BUSY"}, {409, "COORDINATION_CHANGED"}, {403, "FORBIDDEN"}, {200, ""}} {
		status := tc.status
		t.Run(http.StatusText(status)+tc.code, func(t *testing.T) {
			target := ManagedTarget{NodeUID: "uid", StorageID: "store", Entry: "entry", Fingerprint: strings.Repeat("a", 64)}
			request, _ := NewNodeRequest(target, "generation", "owner", "task", "plan")
			var job NodeProgress
			json.Unmarshal([]byte(`{"storage_id":"store","generation":"generation","operation_id":"task","state":"executing","execution":{"protocol":1,"node_uid":"uid","entry":"entry","fingerprint":"`+target.Fingerprint+`","pod_name":"original","pod_uid":"original-uid"}}`), &job)
			actions := []string{}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				action := filepath.Base(r.URL.Path)
				actions = append(actions, action)
				if action == "status" {
					json.NewEncoder(w).Encode(map[string]interface{}{"bean": map[string]interface{}{"protocol": 1, "node_job": job}})
					return
				}
				if action != "recover" {
					t.Error("unexpected native mutation", action)
				}
				if status != 200 {
					w.WriteHeader(status)
					json.NewEncoder(w).Encode(map[string]string{"msg": tc.code})
					return
				}
				w.Write([]byte(`{"bean":{"protocol":1,"recorded":true}}`))
			}))
			defer server.Close()
			client, _ := NewNodeCoordinator(NodeCoordinatorConfig{Endpoint: server.URL, Token: "isolated-fixture", AllowHTTP: true})
			_, done, err := client.Advance(context.Background(), request, target)
			if done || (status == 403 && err == nil) || (status != 403 && err != nil) {
				t.Fatal("helper admission misreported as completion", done, err)
			}
			want := "status,recover"
			if status == 200 {
				want += ",status"
			}
			if strings.Join(actions, ",") != want {
				t.Fatal(actions)
			}
		})
	}
}
