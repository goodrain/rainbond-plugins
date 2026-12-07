package kube

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/access"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/nodeprobe"
)

type packageTaskRoundTrip func(*http.Request) (*http.Response, error)

func (f packageTaskRoundTrip) RoundTrip(request *http.Request) (*http.Response, error) {
	return f(request)
}

func packageTaskResponse(body interface{}) *http.Response {
	raw, _ := json.Marshal(body)
	return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(string(raw)))}
}

// This is an isolated cross-layer smoke test. It exercises Engine selection,
// Provider dispatch, the Core HTTP contract, physical package deletion, saved
// task replay and read-only verification without touching a real cluster.
func TestSelectedManagedPackageDeletionEndToEnd(t *testing.T) {
	root := t.TempDir()
	for _, event := range []string{"selected-event", "retained-event"} {
		path := filepath.Join(root, event, "package.zip")
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(event), 0600); err != nil {
			t.Fatal(err)
		}
	}
	volume := "package-volume"
	registration := func(kind, path string) nodeprobe.CacheRegistration {
		id := sha256.Sum256([]byte("node-upload-packages\x00" + volume + "\x00" + kind))
		return nodeprobe.CacheRegistration{StorageID: hex.EncodeToString(id[:]), Generation: "generation", VolumeUID: volume, RootPath: path}
	}
	events := registration("upload_events", "/grdata/package_build/temp/events")
	components := registration("upload_components", "/grdata/package_build/components")
	report, err := nodeprobe.Collect(context.Background(), nodeprobe.Config{Region: "r", Node: "node", NodeUID: "node-uid", Roots: []nodeprobe.Root{{Kind: "upload_events", StorageID: events.StorageID, Path: root}}}, nil)
	if err != nil || len(report.Resources) != 2 {
		t.Fatal(report, err)
	}
	rows := make([]cleanup.Resource, 0, 2)
	for _, resource := range report.Resources {
		resource.Protection = ""
		resource.UsageStatus = "unreferenced"
		old := time.Now().UTC().Add(-30 * 24 * time.Hour)
		resource.UnusedSince = &old
		rows = append(rows, resource)
	}
	var selected cleanup.Resource
	for _, resource := range rows {
		if resource.Name == "selected-event" {
			selected = resource
		}
	}
	if selected.ManagedTarget == nil {
		t.Fatal("selected package has no managed target")
	}
	selected.Decision = "direct"

	stateDir := t.TempDir()
	started := false
	mutations := map[string]int{}
	var original nodeprobe.NodeRequest
	var receipt nodeprobe.ManagedExecution
	storage := func(reg nodeprobe.CacheRegistration) map[string]interface{} {
		raw, _ := json.Marshal(reg)
		digest := sha256.Sum256(raw)
		return map[string]interface{}{"storage_id": reg.StorageID, "generation": reg.Generation, "registration_fingerprint": hex.EncodeToString(digest[:]), "mode": "ready", "revision": 1}
	}
	coreTransport := packageTaskRoundTrip(func(request *http.Request) (*http.Response, error) {
		path := request.URL.Path
		if path == "/v2/cleanup/managed-packages/prepare" {
			return packageTaskResponse(map[string]interface{}{"bean": map[string]interface{}{"protocol": 1, "quiescent": true, "registrations": []nodeprobe.CacheRegistration{events, components}, "storages": []interface{}{storage(events), storage(components)}, "node_uid": "node-uid", "node_name": "node"}}), nil
		}
		var body nodeprobe.NodeRequest
		_ = json.NewDecoder(request.Body).Decode(&body)
		body.StorageID = events.StorageID
		if original.OperationID == "" && body.OperationID != "" {
			original = body
		}
		action := filepath.Base(path)
		if strings.HasSuffix(path, "/operations") {
			mutations["admit"]++
			return packageTaskResponse(map[string]interface{}{"bean": map[string]interface{}{"protocol": 1, "newly_admitted": true}}), nil
		}
		if action == "submit-job" {
			mutations[action]++
			return packageTaskResponse(map[string]interface{}{"bean": map[string]interface{}{"protocol": 1, "recorded": true}}), nil
		}
		if action == "start-job" {
			mutations[action]++
			config := nodeprobe.Config{Region: "r", Node: "node", NodeUID: "node-uid", Roots: []nodeprobe.Root{{Kind: "upload_events", StorageID: events.StorageID, Path: root}}}
			receipt, err = nodeprobe.ExecuteManagedResourceDeletion(request.Context(), config, stateDir, original.OperationID, selected, func(context.Context, nodeprobe.ManagedTarget) (nodeprobe.ManagedLease, error) {
				return nodeprobe.ManagedLease{Finish: func(string) error { return nil }}, nil
			})
			if err != nil || receipt.State != "deleted" {
				t.Fatalf("isolated executor failed: %+v %v", receipt, err)
			}
			started = true
			return packageTaskResponse(map[string]interface{}{"bean": map[string]interface{}{"protocol": 1, "recorded": true}}), nil
		}
		if action == "status" {
			execution := map[string]interface{}{"protocol": 1, "node_uid": selected.NodeUID, "entry": selected.ManagedTarget.Entry, "fingerprint": selected.ManagedTarget.Fingerprint}
			job := map[string]interface{}{"storage_id": events.StorageID, "generation": original.Generation, "operation_id": original.OperationID, "state": "active", "execution": execution}
			if started {
				execution["pod_name"], execution["pod_uid"] = "original", "original-uid"
				execution["finished_at"] = time.Now().UTC()
				execution["result"] = map[string]interface{}{"state": "deleted", "before": receipt.Before, "after": receipt.After}
				job["state"], job["outcome"] = "finished", "deleted"
			}
			return packageTaskResponse(map[string]interface{}{"bean": map[string]interface{}{"protocol": 1, "node_job": job}}), nil
		}
		t.Fatalf("unexpected Core operation: %s", path)
		return nil, nil
	})
	coordinator, err := nodeprobe.NewNodeCoordinator(nodeprobe.NodeCoordinatorConfig{Endpoint: "http://core.invalid", Token: "isolated-fixture", AllowHTTP: true, Transport: coreTransport})
	if err != nil {
		t.Fatal(err)
	}
	dispatchDir := t.TempDir()
	dispatch, err := nodeprobe.NewDispatchStore(dispatchDir, coordinator)
	if err != nil {
		t.Fatal(err)
	}
	kubeTransport := packageTaskRoundTrip(func(request *http.Request) (*http.Response, error) {
		if request.URL.Path != "/api/v1/namespaces/rbd-system/pods" || request.URL.Query().Get("fieldSelector") != "spec.nodeName=node" {
			t.Fatalf("unexpected Kubernetes discovery: %s", request.URL.String())
		}
		return packageTaskResponse(map[string]interface{}{"metadata": map[string]interface{}{"resourceVersion": "1"}, "items": []interface{}{map[string]interface{}{"metadata": map[string]interface{}{"name": "rbd-chaos", "uid": "builder-uid", "labels": map[string]string{"name": "rbd-chaos"}}, "spec": map[string]interface{}{"nodeName": "node"}, "status": map[string]interface{}{"phase": "Running"}}}}), nil
	})
	provider := &Provider{region: "r", endpoint: "http://kube.invalid", client: &http.Client{Transport: kubeTransport}, nodeTasks: dispatch}
	fixture := &registryFixtureProvider{Provider: provider, rows: rows, removed: map[string]bool{}}
	ctx := access.WithPrincipal(context.Background(), access.Principal{Actor: "admin", Enterprise: "enterprise", Region: "r"})
	engineState := filepath.Join(t.TempDir(), "engine.json")
	engine, err := cleanup.NewEngine(fixture, engineState)
	if err != nil {
		t.Fatal(err)
	}
	scan, err := engine.Scan(ctx, "r")
	if err != nil || len(scan.Items) != 2 {
		t.Fatal("rules did not generate package candidates", scan, err)
	}
	plan, err := engine.Plan(ctx, "r", scan.ID, []string{selected.ID})
	if err != nil || len(plan.Items) != 1 {
		t.Fatal("selected-only plan unavailable", plan, err)
	}
	task, err := engine.Execute(ctx, "r", plan.ID, plan.Hash, "selected package only")
	if err != nil || task.State != "succeeded" || task.Count != 1 || mutations["admit"] != 1 || mutations["submit-job"] != 1 || mutations["start-job"] != 1 {
		t.Fatal("selected package task failed", task, err, mutations)
	}
	if _, err := os.Stat(filepath.Join(root, "selected-event")); !os.IsNotExist(err) {
		t.Fatal("selected package still exists", err)
	}
	if data, err := os.ReadFile(filepath.Join(root, "retained-event", "package.zip")); err != nil || string(data) != "retained-event" {
		t.Fatal("unselected package changed", err, string(data))
	}
	restoredDispatch, err := nodeprobe.NewDispatchStore(dispatchDir, coordinator)
	if err != nil {
		t.Fatal("persisted dispatch did not reload", err)
	}
	provider.nodeTasks = restoredDispatch
	engine, err = cleanup.NewEngine(fixture, engineState)
	if err != nil {
		t.Fatal("persisted engine did not reload", err)
	}
	replayed, err := engine.Execute(ctx, "r", plan.ID, plan.Hash, "selected package only")
	if err != nil || replayed.ID != task.ID || mutations["admit"] != 1 || mutations["start-job"] != 1 {
		t.Fatal("completed task replayed deletion", replayed, err, mutations)
	}
	verified, err := engine.VerifyTask(ctx, "r", task.ID)
	if err != nil || len(verified.Verification.Items) != 1 || verified.Verification.Items[0].State != "absent" || mutations["start-job"] != 1 {
		t.Fatal("read-only verification lost original receipt", verified, err, mutations)
	}
}
