package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/nodeprobe"
)

func TestDescriptorRejectsArbitraryRootsAndUnknownFields(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "entry"), []byte("test"), 0600); err != nil {
		t.Fatal(err)
	}
	config := nodeprobe.Config{Region: "region", Node: "node", NodeUID: "uid", Roots: []nodeprobe.Root{{Kind: "cache", StorageID: "store", Path: root}}}
	report, err := nodeprobe.Collect(context.Background(), config, nil)
	if err != nil {
		t.Fatal(err)
	}
	plan := nodeprobe.NodeTaskPlan{Protocol: 1, Config: config, Resource: report.Resources[0], StateDir: t.TempDir(), Generation: "generation", Owner: "owner", OperationID: "task", Fingerprint: "plan"}
	raw, _ := json.Marshal(plan)
	if _, err := decodePlan(raw); err == nil {
		t.Fatal("arbitrary cache root accepted")
	}
	plan.Config.Roots[0].Path = "/cache/build"
	raw, _ = json.Marshal(plan)
	if _, err := decodePlan(raw); err != nil {
		t.Fatal("bound descriptor rejected", err)
	}
	var altered map[string]interface{}
	json.Unmarshal(raw, &altered)
	altered["allowUnsafeDeletion"] = true
	raw, _ = json.Marshal(altered)
	if _, err := decodePlan(raw); err == nil {
		t.Fatal("unknown permission override accepted")
	}
}

func TestDescriptorAcceptsCoreManagedRoots(t *testing.T) {
	for _, kind := range []string{"cache", "upload_events", "upload_components"} {
		t.Run(kind, func(t *testing.T) {
			root := t.TempDir()
			entry := "1234567890abcdef1234567890abcdef"
			if kind == "upload_components" {
				entry += "/events/abcdef1234567890abcdef1234567890"
			}
			if err := os.MkdirAll(filepath.Join(root, entry), 0700); err != nil {
				t.Fatal(err)
			}
			config := nodeprobe.Config{Region: "region", Node: "node", NodeUID: "uid", Roots: []nodeprobe.Root{{Kind: kind, StorageID: "store", Path: root}}}
			report, err := nodeprobe.Collect(context.Background(), config, nil)
			if err != nil || len(report.Resources) != 1 {
				t.Fatal("collect managed fixture", err, len(report.Resources))
			}
			config.Roots[0].Path = "/managed-root"
			plan := nodeprobe.NodeTaskPlan{Protocol: 1, Config: config, Resource: report.Resources[0]}
			raw, _ := json.Marshal(plan)
			if _, err := decodePlan(raw); err != nil {
				t.Fatal("Core managed descriptor rejected", err)
			}
			plan.Config.Roots[0].Path = "/cache/build"
			raw, _ = json.Marshal(plan)
			_, err = decodePlan(raw)
			if (err == nil) != (kind == "cache") {
				t.Fatal("legacy path must only support cache", err)
			}
			plan.Config.Roots[0].Path = "/managed-root"
			plan.Config.Roots[0].Kind = "logs"
			raw, _ = json.Marshal(plan)
			if _, err := decodePlan(raw); err == nil {
				t.Fatal("unsupported managed kind accepted")
			}
		})
	}
}

func TestExecutorRequiresOneDescriptorSource(t *testing.T) {
	t.Setenv("CLEANUP_NODE_OPERATION_BASE64", "")
	if err := run(context.Background(), []string{"--core-endpoint=https://core.invalid", "--credential-file=/not-read"}); err == nil {
		t.Fatal("missing descriptor accepted")
	}
	t.Setenv("CLEANUP_NODE_OPERATION_BASE64", "encoded")
	if err := run(context.Background(), []string{"--descriptor=/not-read", "--core-endpoint=https://core.invalid", "--credential-file=/not-read"}); err == nil {
		t.Fatal("ambiguous descriptor source accepted")
	}
}

func TestRecoveryRequiresOriginalExecutorIdentity(t *testing.T) {
	for _, args := range [][]string{
		{"--recover"},
		{"--recover", "--original-pod=old-pod"},
		{"--original-pod=old-pod", "--original-pod-uid=old-uid"},
	} {
		args = append(args, "--core-endpoint=https://core.invalid", "--credential-file=/not-read")
		err := run(context.Background(), args)
		if err == nil || err.Error() != "invalid recovery executor identity" {
			t.Fatalf("expected identity rejection, got %v", err)
		}
	}
}

func TestExecutorCanReportThroughInstallationSignature(t *testing.T) {
	key := []byte(strings.Repeat("fixture", 8))
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.URL.Path != "/console/cleanup/internal/coordination/enterprise/region" || r.Header.Get("Authorization") != "" || r.Header.Get("X-Cleanup-Coordination-Signature") == "" {
			t.Error("executor did not use scoped signature")
		}
		w.Write([]byte(`{"bean":{"protocol":1,"recorded":true}}`))
	}))
	defer server.Close()
	client, err := executorCoordinator(server.URL, key, "enterprise", "region", true, server.Client().Transport)
	if err != nil {
		t.Fatal(err)
	}
	request, err := nodeprobe.NewNodeRequest(nodeprobe.ManagedTarget{NodeUID: "node", StorageID: "store", Entry: "owned", Fingerprint: strings.Repeat("a", 64)}, "one", "owner", "operation", "plan")
	if err != nil {
		t.Fatal(err)
	}
	if err := client.Start(context.Background(), request); err != nil || calls != 1 {
		t.Fatal(err, calls)
	}
}

func TestExecutorCoordinationRejectsIncompleteSignedScope(t *testing.T) {
	for _, tc := range []struct {
		region string
		key    []byte
	}{
		{"", []byte(strings.Repeat("fixture", 8))},
		{"region", []byte("short")},
	} {
		if _, err := executorCoordinator("https://console.invalid", tc.key, "enterprise", tc.region, false, http.DefaultTransport); err == nil {
			t.Fatal("incomplete signed configuration accepted")
		}
	}
	if _, err := executorCoordinator("http://console.invalid", []byte(strings.Repeat("fixture", 8)), "enterprise", "region", false, http.DefaultTransport); err == nil {
		t.Fatal("plaintext coordination accepted without explicit opt-in")
	}
}

func TestExecutorRetainsDirectCoreAuthentication(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if !strings.HasPrefix(r.URL.Path, "/v2/cleanup/") || r.Header.Get("Authorization") == "" || r.Header.Get("X-Cleanup-Coordination-Signature") != "" {
			t.Error("direct Core authentication changed")
		}
		w.Write([]byte(`{"bean":{"protocol":1,"recorded":true}}`))
	}))
	defer server.Close()
	client, err := executorCoordinator(server.URL, []byte("fixture-token"), "", "region", true, server.Client().Transport)
	if err != nil {
		t.Fatal(err)
	}
	request, err := nodeprobe.NewNodeRequest(nodeprobe.ManagedTarget{NodeUID: "node", StorageID: "store", Entry: "owned", Fingerprint: strings.Repeat("a", 64)}, "one", "owner", "operation", "plan")
	if err != nil {
		t.Fatal(err)
	}
	if err := client.Start(context.Background(), request); err != nil || calls != 1 {
		t.Fatal(err, calls)
	}
}

func TestExecutionFailureReasonDoesNotExposeUnderlyingDetails(t *testing.T) {
	if got := executionFailureReason(os.ErrPermission); got != "local_permission_denied" {
		t.Fatal(got)
	}
	if got := executionFailureReason(nodeprobe.ErrNodeStateChanged); got != "coordination_changed" {
		t.Fatal(got)
	}
	if got := executionFailureReason(context.DeadlineExceeded); got != "deadline_exceeded" {
		t.Fatal(got)
	}
	if got := executionFailureReason(&os.PathError{Op: "read", Path: "private-path", Err: os.ErrNotExist}); got != "unconfirmed" {
		t.Fatal(got)
	}
}
