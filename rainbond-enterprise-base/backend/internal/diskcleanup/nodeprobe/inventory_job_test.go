package nodeprobe

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestCollectCacheVerifiesAcknowledgmentWithoutGrantingDeletion(t *testing.T) {
	for _, state := range []string{"submitted", "succeeded", "failed", "unknown"} {
		t.Run(state, func(t *testing.T) {
			calls := 0
			source := CacheSource{Registration: CacheRegistration{StorageID: strings.Repeat("a", 64), Generation: "one", RootPath: "/cache/build"}, NodeUID: "node-uid", NodeName: "node", Ready: false}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				if r.Method != "POST" || r.URL.Path != "/v2/cleanup/managed-cache/inventory" {
					t.Error("wrong route")
				}
				var body struct {
					Pod  string `json:"pod"`
					UID  string `json:"pod_uid"`
					Scan string `json:"scan_id"`
				}
				if json.NewDecoder(r.Body).Decode(&body) != nil || body.Pod != "builder" || body.UID != "builder-uid" || body.Scan != "scan" {
					t.Error("unbound scan")
				}
				json.NewEncoder(w).Encode(map[string]interface{}{"bean": map[string]interface{}{"protocol": 1, "state": state, "job_name": "collector", "job_uid": "collector-uid", "storage_id": source.Registration.StorageID, "generation": "one", "node_uid": source.NodeUID, "report": Report{Version: 1, ScanID: "scan", NodeUID: source.NodeUID, Node: source.NodeName, ObservedAt: time.Now()}}})
			}))
			defer server.Close()
			c, _ := NewNodeCoordinator(NodeCoordinatorConfig{Endpoint: server.URL, Token: "isolated-fixture", AllowHTTP: true})
			job, err := c.CollectCache(context.Background(), NodeExecutorLocator{Pod: "builder", PodUID: "builder-uid"}, "scan", source)
			if calls != 1 || (state == "unknown" && err == nil) || (state != "unknown" && (err != nil || job.State != state)) {
				t.Fatal(job, err, calls)
			}
			if source.Ready {
				t.Fatal("scan enabled deletion")
			}
		})
	}
}

func TestCollectCacheRecoversOnlyUncertainOriginalScan(t *testing.T) {
	for _, tc := range []struct {
		name      string
		status    int
		message   string
		always    bool
		wantCalls int
		wantError bool
	}{
		{"recover", 409, "COORDINATION_UNCERTAIN", false, 2, false},
		{"bounded", 409, "COORDINATION_UNCERTAIN", true, 2, true},
		{"changed", 409, "COORDINATION_CHANGED", true, 1, true},
		{"forbidden", 403, "FORBIDDEN", true, 1, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			source := CacheSource{Registration: CacheRegistration{StorageID: strings.Repeat("a", 64), Generation: "one", RootPath: "/cache/build"}, NodeUID: "node-uid", NodeName: "node"}
			calls := 0
			var first string
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				var body map[string]string
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Error(err)
				}
				raw, _ := json.Marshal(body)
				if calls == 1 {
					first = string(raw)
				} else if string(raw) != first {
					t.Error("changed original scan request")
				}
				if body["scan_id"] != "original-scan" || body["pod_uid"] != "builder-uid" {
					t.Error("lost source identity")
				}
				if calls == 1 || tc.always {
					w.WriteHeader(tc.status)
					json.NewEncoder(w).Encode(map[string]string{"msg": tc.message})
					return
				}
				json.NewEncoder(w).Encode(map[string]interface{}{"bean": map[string]interface{}{"protocol": 1, "state": "submitted", "job_name": "collector", "job_uid": "original-job-uid", "storage_id": source.Registration.StorageID, "generation": "one", "node_uid": source.NodeUID}})
			}))
			defer server.Close()
			c, _ := NewNodeCoordinator(NodeCoordinatorConfig{Endpoint: server.URL, Token: "isolated-fixture", AllowHTTP: true})
			job, err := c.CollectCache(context.Background(), NodeExecutorLocator{Pod: "builder", PodUID: "builder-uid"}, "original-scan", source)
			if calls != tc.wantCalls || (err != nil) != tc.wantError {
				t.Fatalf("calls=%d error=%v", calls, err)
			}
			if err == nil && job.JobUID != "original-job-uid" {
				t.Fatal("wrong recovered job")
			}
		})
	}
}
