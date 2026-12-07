package kube

import (
	"context"
	"errors"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/business"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/logpolicy"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/registry"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestCompleteBusinessInventoryIsReportedReady(t *testing.T) {
	now := time.Now().UTC()
	complete := businessSourceReport("templates", business.Result{ReferencesComplete: true}, now)
	if complete.Status != "ready" || complete.Reason != "" {
		t.Fatal("complete inventory remained partial", complete)
	}
	incomplete := businessSourceReport("rollbacks", business.Result{ReferencesComplete: false}, now)
	if incomplete.Status != "partial" || incomplete.Reason != "business_reference_unverified" {
		t.Fatal("incomplete inventory lost protection", incomplete)
	}
	failed := businessSourceReport("templates", business.Result{ReferencesComplete: true, FailedScopes: []string{"scope"}}, now)
	if failed.Status != "partial" || failed.Reason != "business_collection_partial" || len(failed.FailedScopes) != 1 {
		t.Fatal("failed scope was reported ready", failed)
	}
}

func TestMetricsAreMeasuredAndIncompleteMetricsStayUnknown(t *testing.T) {
	complete := true
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/nodes" {
			_, _ = w.Write([]byte(`{"items":[{"metadata":{"name":"n1"}}]}`))
			return
		}
		if complete {
			_, _ = w.Write([]byte(`{"node":{"fs":{"capacityBytes":1000,"usedBytes":600,"availableBytes":350}}}`))
		} else {
			_, _ = w.Write([]byte(`{"node":{}}`))
		}
	}))
	defer server.Close()
	file := filepath.Join(t.TempDir(), "service-account")
	if err := os.WriteFile(file, []byte("test-only-placeholder"), 0600); err != nil {
		t.Fatal(err)
	}
	p := &Provider{region: "r1", endpoint: server.URL, tokenFile: file, client: server.Client()}
	storage := t.TempDir()
	for _, child := range []string{"repositories", "blobs"} {
		if err := os.Mkdir(filepath.Join(storage, child), 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := p.ConfigureRegistry(registry.Config{URL: server.URL, AllowHTTP: true, StorageRoot: storage}); err != nil {
		t.Fatal(err)
	}
	o, err := p.Overview(context.Background(), "r1")
	if err != nil || o.CapacityBytes == nil || *o.CapacityBytes != 1000 || *o.AvailableBytes != 350 || o.Status != "partial" {
		t.Fatal(o, err)
	}
	if o.RegistryStorage == nil || o.RegistryStorage.Status != "ready" || o.RegistryStorage.CapacityBytes == nil || *o.RegistryStorage.CapacityBytes <= 1000 {
		t.Fatal("registry mount observation missing or conflated with node metrics", o.RegistryStorage)
	}
	complete = false
	o, err = p.Overview(context.Background(), "r1")
	if err != nil || o.CapacityBytes != nil || o.Status != "unknown" {
		t.Fatal(o, err)
	}
	if p.CheckOperation(context.Background(), "r1", "nodeResources", cleanup.OperationDelete) == nil {
		t.Fatal("live writes enabled")
	}
	if _, err := p.Delete(context.Background(), "r1", nil); !errors.Is(err, cleanup.ErrUnsupported) {
		t.Fatal("delete permitted")
	}
}

func TestLiveCapabilitiesNeverAuthorizeDataDeletion(t *testing.T) {
	for _, configured := range []bool{false, true} {
		p := &Provider{region: "r1"}
		if configured {
			p.logs = &logpolicy.Adapter{}
		}
		for category := range cleanup.DefaultRules() {
			if err := p.CheckOperation(context.Background(), "r1", category, cleanup.OperationDelete); !errors.Is(err, cleanup.ErrUnsupported) {
				t.Fatal("live deletion authorized", category, err)
			}
		}
		if err := p.CheckOperation(context.Background(), "r1", "templates", cleanup.OperationConfigure); err != nil {
			t.Fatal(err)
		}
		if err := p.CheckOperation(context.Background(), "r1", "rollbacks", cleanup.OperationConfigure); !errors.Is(err, cleanup.ErrUnsupported) {
			t.Fatal(err)
		}
		if err := p.CheckOperation(context.Background(), "r1", "templates", "unknown"); !errors.Is(err, cleanup.ErrUnsupported) {
			t.Fatal(err)
		}
		if err := p.CheckOperation(context.Background(), "other", "templates", cleanup.OperationConfigure); !errors.Is(err, cleanup.ErrNotFound) {
			t.Fatal(err)
		}
		// Template filtering must work without any native policy adapter.
		p.logs = nil
		e, err := cleanup.NewEngine(p, "")
		if err != nil {
			t.Fatal(err)
		}
		policy, err := e.SavePolicy(context.Background(), "r1", "templates", 1, cleanup.Rule{KeepCount: 4, IdleDays: 90}, false)
		if err != nil || policy.Rules["templates"].KeepCount != 4 {
			t.Fatal(policy, err)
		}
	}
}
