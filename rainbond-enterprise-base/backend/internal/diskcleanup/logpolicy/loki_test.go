package logpolicy

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakeStore struct {
	mu           sync.Mutex
	cm           ConfigMap
	reload       bool
	effective    string
	conflict     bool
	runtimeDelay time.Duration
}

func (f *fakeStore) ReadJSON(_ context.Context, _ string, out any) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	b, _ := json.Marshal(f.cm)
	return json.Unmarshal(b, out)
}
func (f *fakeStore) PatchJSON(_ context.Context, _ string, body any, out any) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.conflict {
		return cleanup.ErrConflict
	}
	raw, _ := json.Marshal(body)
	var patch ConfigMap
	json.Unmarshal(raw, &patch)
	if patch.Metadata.ResourceVersion != f.cm.Metadata.ResourceVersion {
		return cleanup.ErrConflict
	}
	f.cm.Data = patch.Data
	f.cm.Metadata.ResourceVersion = "2"
	if f.reload {
		if strings.Contains(f.cm.Data["runtime.yaml"], "72h") {
			f.effective = "72h"
		}
	}
	b, _ := json.Marshal(f.cm)
	return json.Unmarshal(b, out)
}
func setup(t *testing.T) (*Adapter, *fakeStore, func()) {
	f := &fakeStore{reload: true, effective: "720h"}
	f.cm.Metadata.ResourceVersion = "1"
	f.cm.Data = map[string]string{"runtime.yaml": "overrides:\n  fake:\n    retention_period: 720h\n    max_query_parallelism: 8\n", "unrelated": "preserve"}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		if r.URL.Path == "/config" {
			w.Write([]byte("auth_enabled: false\ncompactor:\n  retention_enabled: true\nruntime_config:\n  file: /etc/loki/runtime.yaml\nschema_config:\n  configs:\n  - store: tsdb\n    index:\n      period: 24h\nlimits_config:\n  retention_period: 720h\n"))
		} else if r.URL.Path == "/runtime_config" {
			time.Sleep(f.runtimeDelay)
			w.Write([]byte("overrides:\n  fake:\n    retention_period: " + f.effective + "\n"))
		} else {
			w.WriteHeader(404)
		}
	}))
	a, err := New(Config{Namespace: "logs", ConfigMap: "runtime", DataKey: "runtime.yaml", URL: server.URL, AllowHTTP: true, VerifyTimeout: 2 * time.Second, PollInterval: time.Millisecond}, f)
	if err != nil {
		t.Fatal(err)
	}
	return a, f, server.Close
}
func TestReadApplyAndPreserveOtherSettings(t *testing.T) {
	a, f, done := setup(t)
	defer done()
	days, err := a.Read(context.Background())
	if err != nil || days != 30 {
		t.Fatal(days, err)
	}
	if err := a.Apply(context.Background(), 3); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(f.cm.Data["runtime.yaml"], "max_query_parallelism: 8") || f.cm.Data["unrelated"] != "preserve" {
		t.Fatal("unrelated config lost")
	}
	days, _ = a.Read(context.Background())
	if days != 3 {
		t.Fatal(days)
	}
}

// A healthy runtime read can take longer than 20ms on a loaded build host.
func TestApplyAllowsNormalRuntimeReadLatency(t *testing.T) {
	a, f, done := setup(t)
	defer done()
	f.runtimeDelay = 30 * time.Millisecond
	if err := a.Apply(context.Background(), 3); err != nil {
		t.Fatal(err)
	}
}

func TestPendingIsNotSuccess(t *testing.T) {
	a, f, done := setup(t)
	defer done()
	f.reload = false
	a.config.VerifyTimeout = 20 * time.Millisecond
	if err := a.Apply(context.Background(), 3); !errors.Is(err, cleanup.ErrPolicyPending) {
		t.Fatal(err)
	}
}
func TestCASConflictDoesNotOverwrite(t *testing.T) {
	a, f, done := setup(t)
	defer done()
	f.conflict = true
	if err := a.Apply(context.Background(), 3); !errors.Is(err, cleanup.ErrConflict) {
		t.Fatal(err)
	}
}

func TestReadOnlyGlobalRetentionWithoutRuntimeConfig(t *testing.T) {
	for _, tc := range []struct {
		config string
		want   int
		valid  bool
	}{
		{"compactor:\n  retention_enabled: true\nlimits_config:\n  retention_period: 15d\n", 15, true},
		{"compactor:\n  retention_enabled: false\nlimits_config:\n  retention_period: 15d\n", 0, false},
		{"compactor:\n  retention_enabled: true\nlimits_config:\n  retention_period: 0s\n", 0, false},
	} {
		calls := 0
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			calls++
			if r.Method != "GET" || r.URL.Path != "/config" {
				t.Error("unexpected operation")
			}
			w.Write([]byte(tc.config))
		}))
		adapter, err := New(Config{URL: server.URL, AllowHTTP: true, ReadOnly: true}, nil)
		if err != nil {
			t.Fatal(err)
		}
		got, err := adapter.Read(context.Background())
		if (err == nil) != tc.valid || got != tc.want {
			t.Fatalf("got %d %v", got, err)
		}
		if !errors.Is(adapter.Apply(context.Background(), 1), cleanup.ErrUnsupported) || calls != 1 {
			t.Fatal("read-only adapter attempted a write or extra request")
		}
		server.Close()
	}
}
