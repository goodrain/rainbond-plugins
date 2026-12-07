package nodeprobe

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestNodeCoordinatorDoesNotRetryLostAdmissionOrFollowRedirect(t *testing.T) {
	for _, mode := range []string{"lost", "redirect"} {
		var calls, forwarded atomic.Int32
		other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { forwarded.Add(1); w.WriteHeader(200) }))
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			calls.Add(1)
			if mode == "redirect" {
				http.Redirect(w, r, other.URL, http.StatusTemporaryRedirect)
				return
			}
			conn, _, err := w.(http.Hijacker).Hijack()
			if err != nil {
				t.Fatal(err)
			}
			conn.Close()
		}))
		client, err := NewNodeCoordinator(NodeCoordinatorConfig{Endpoint: server.URL, Token: "isolated-fixture", AllowHTTP: true})
		if err != nil {
			t.Fatal(err)
		}
		target := ManagedTarget{NodeUID: "node", StorageID: "store", Entry: "entry", Fingerprint: strings.Repeat("a", 64)}
		request, err := NewNodeRequest(target, "generation", "owner", "operation", "plan")
		if err != nil {
			t.Fatal(err)
		}
		if err := client.Enter(context.Background(), request, NodeExecutorLocator{Pod: "pod", PodUID: "uid"}); err == nil {
			t.Fatal("unacknowledged admission accepted")
		}
		if calls.Load() != 1 || forwarded.Load() != 0 {
			t.Fatal("admission replayed or credential destination changed", calls.Load(), forwarded.Load())
		}
		server.Close()
		other.Close()
	}
}

func TestNodeCoordinatorUsesBoundCoreContract(t *testing.T) {
	target := ManagedTarget{NodeUID: "node", StorageID: "store", Entry: "entry", Fingerprint: strings.Repeat("a", 64)}
	request, err := NewNodeRequest(target, "generation", "owner", "operation", "plan")
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v2/cleanup/stores/store/operations/operation/node/enter-job" || r.Header.Get("Authorization") != "Token isolated-fixture" {
			t.Error("wrong Core route or authentication")
		}
		var body map[string]interface{}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		if body["kind"] != "delete" || body["scope"] != request.Scope || body["target"] != request.Target || body["pod"] != "pod" || body["pod_uid"] != "uid" {
			t.Error("original binding lost")
		}
		if _, ok := body["storage_id"]; ok {
			t.Error("storage should come from route")
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"bean":{"protocol":1,"recorded":true}}`))
	}))
	defer server.Close()
	client, err := NewNodeCoordinator(NodeCoordinatorConfig{Endpoint: server.URL, Token: "isolated-fixture", AllowHTTP: true})
	if err != nil {
		t.Fatal(err)
	}
	if err := client.Enter(context.Background(), request, NodeExecutorLocator{Pod: "pod", PodUID: "uid"}); err != nil {
		t.Fatal(err)
	}
}

func TestNodeCoordinatorRecordsUnknownButRejectsChangedTarget(t *testing.T) {
	target := ManagedTarget{NodeUID: "node", StorageID: "store", Entry: "entry", Fingerprint: strings.Repeat("a", 64)}
	request, err := NewNodeRequest(target, "generation", "owner", "operation", "plan")
	if err != nil {
		t.Fatal(err)
	}
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if !strings.HasSuffix(r.URL.Path, "/node/result") {
			t.Error("wrong result route")
		}
		var body struct {
			Result struct {
				State string `json:"state"`
			} `json:"result"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Result.State != "unknown" {
			t.Error("unknown outcome lost", err)
		}
		w.Write([]byte(`{"bean":{"protocol":1,"recorded":true}}`))
	}))
	defer server.Close()
	client, err := NewNodeCoordinator(NodeCoordinatorConfig{Endpoint: server.URL, Token: "isolated-fixture", AllowHTTP: true})
	if err != nil {
		t.Fatal(err)
	}
	receipt := ManagedExecution{Operation: "operation", Target: target, State: "unknown"}
	locator := NodeExecutorLocator{Pod: "pod", PodUID: "uid"}
	if err := client.Record(context.Background(), request, locator, receipt); err != nil {
		t.Fatal(err)
	}
	receipt.Target.Entry = "another-entry"
	if err := client.Record(context.Background(), request, locator, receipt); err == nil || calls != 1 {
		t.Fatal("different target reported", err, calls)
	}
}

func TestNodeRequestSupportsManagedComponentUploadEntries(t *testing.T) {
	target := ManagedTarget{NodeUID: "node", StorageID: "store", Entry: "component/events/upload", Fingerprint: strings.Repeat("a", 64)}
	if _, err := NewNodeRequest(target, "generation", "owner", "operation", "plan"); err != nil {
		t.Fatal("managed component upload rejected", err)
	}
	for _, entry := range []string{"../upload", "component/other/upload", "component/events/../upload", "component\\events\\upload", "/component/events/upload", "component/events/upload/extra"} {
		target.Entry = entry
		if _, err := NewNodeRequest(target, "generation", "owner", "operation", "plan"); err == nil {
			t.Fatal("unmanaged entry accepted", entry)
		}
	}
}
