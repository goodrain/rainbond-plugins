package registry

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

func TestGCClientBindsTargetAndPreservesOperationAcrossStages(t *testing.T) {
	calls := []string{}
	operation := ""
	status := http.StatusOK
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls = append(calls, r.URL.Path)
		var binding coordinationBinding
		if json.NewDecoder(r.Body).Decode(&binding) != nil {
			t.Fatal("invalid request")
		}
		if binding.Kind != "gc" || binding.Scope != "*" || binding.Generation != "gen" || binding.Target != "" || len(binding.OperationID) != 64 || r.Header.Get("Authorization") != "Token fixture" {
			t.Fatal("unbound request")
		}
		if operation == "" {
			operation = binding.OperationID
		} else if operation != binding.OperationID {
			t.Fatal("operation changed between phases")
		}
		if status != http.StatusOK {
			w.WriteHeader(status)
			_, _ = w.Write([]byte(`{"msg":"COORDINATION_BUSY"}`))
			return
		}
		if strings.HasSuffix(r.URL.Path, "/status") {
			_ = json.NewEncoder(w).Encode(map[string]any{"bean": map[string]any{"protocol": 1, "gc_job": map[string]any{"storage_id": "store", "generation": "gen", "operation_id": operation, "state": "draining"}}})
			return
		}
		_, _ = w.Write([]byte(`{"bean":{"protocol":1,"recorded":true}}`))
	}))
	defer server.Close()
	fence, err := NewCoordinatedDeletionFence(CoordinatedDeletionConfig{Endpoint: server.URL, Token: "fixture", StorageID: "store", Generation: "gen", RegistryURL: server.URL, AllowHTTP: true, VerifyReferences: func(context.Context, cleanup.Resource) error { return nil }})
	if err != nil {
		t.Fatal(err)
	}
	target := fence.GCTarget()
	if err := fence.SubmitGC(context.Background(), target, "original-job"); err != nil {
		t.Fatal(err)
	}
	if err := fence.StartGC(context.Background(), target, "original-job"); err != nil {
		t.Fatal(err)
	}
	progress, err := fence.GCProgress(context.Background(), target, "original-job")
	if err != nil || progress.OperationID != operation || progress.State != "draining" {
		t.Fatal(progress, err)
	}
	if err := fence.RestoreGC(context.Background(), target, "original-job"); err != nil {
		t.Fatal(err)
	}
	before := len(calls)
	changed := target
	changed.Generation = "new"
	if err := fence.SubmitGC(context.Background(), changed, "original-job"); err == nil || len(calls) != before {
		t.Fatal("changed target reached Core")
	}
	status = http.StatusConflict
	if err := fence.StartGC(context.Background(), target, "original-job"); !errors.Is(err, ErrGCBusy) {
		t.Fatal("busy state lost", err)
	}
	if len(calls) != before+1 {
		t.Fatal("mutation automatically replayed")
	}
	status = http.StatusForbidden
	if err := fence.RestoreGC(context.Background(), target, "original-job"); !errors.Is(err, ErrAuthorization) {
		t.Fatal(err)
	}
}

func TestGCProgressRejectsForeignAndIncompleteReceipts(t *testing.T) {
	for _, kind := range []string{"wrong-generation", "missing-measurements", "unknown-state"} {
		t.Run(kind, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var binding coordinationBinding
				_ = json.NewDecoder(r.Body).Decode(&binding)
				generation, state, outcome := "gen", "draining", ""
				switch kind {
				case "wrong-generation":
					generation = "other"
				case "missing-measurements":
					state = "finished"
					outcome = "succeeded"
				case "unknown-state":
					state = "invented"
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"bean": map[string]any{"protocol": 1, "gc_job": map[string]any{"storage_id": "store", "generation": generation, "operation_id": binding.OperationID, "state": state, "outcome": outcome}}})
			}))
			defer server.Close()
			fence, err := NewCoordinatedDeletionFence(CoordinatedDeletionConfig{Endpoint: server.URL, Token: "fixture", StorageID: "store", Generation: "gen", RegistryURL: server.URL, AllowHTTP: true, VerifyReferences: func(context.Context, cleanup.Resource) error { return nil }})
			if err != nil {
				t.Fatal(err)
			}
			if _, err := fence.GCProgress(context.Background(), fence.GCTarget(), "job"); err == nil {
				t.Fatal("unverified receipt accepted")
			}
		})
	}
}
