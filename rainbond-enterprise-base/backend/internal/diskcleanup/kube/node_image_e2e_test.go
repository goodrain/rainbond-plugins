package kube

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/access"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/nodeprobe"
	"google.golang.org/grpc"
	runtimeapi "k8s.io/cri-api/pkg/apis/runtime/v1"
)

type imageE2ERuntime struct {
	runtimeapi.UnimplementedImageServiceServer
	mu      sync.Mutex
	images  map[string]*runtimeapi.Image
	removed []string
}

func (s *imageE2ERuntime) ListImages(context.Context, *runtimeapi.ListImagesRequest) (*runtimeapi.ListImagesResponse, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	result := &runtimeapi.ListImagesResponse{Images: []*runtimeapi.Image{}}
	for _, image := range s.images {
		result.Images = append(result.Images, image)
	}
	return result, nil
}
func (s *imageE2ERuntime) RemoveImage(_ context.Context, r *runtimeapi.RemoveImageRequest) (*runtimeapi.RemoveImageResponse, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.removed = append(s.removed, r.Image.Image)
	delete(s.images, r.Image.Image)
	return &runtimeapi.RemoveImageResponse{}, nil
}

type imageE2EContainers struct {
	runtimeapi.UnimplementedRuntimeServiceServer
}

func (*imageE2EContainers) ListContainers(context.Context, *runtimeapi.ListContainersRequest) (*runtimeapi.ListContainersResponse, error) {
	return &runtimeapi.ListContainersResponse{Containers: []*runtimeapi.Container{}}, nil
}

// Exercise real CRI gRPC clients and the production Engine -> Provider ->
// dispatch -> executor -> result/finish contract with isolated API servers.
func TestSelectedNodeImageDeletionEndToEnd(t *testing.T) {
	selectedID := "sha256:" + strings.Repeat("a", 64)
	retainedID := "sha256:" + strings.Repeat("b", 64)
	native := &imageE2ERuntime{images: map[string]*runtimeapi.Image{
		selectedID: {Id: selectedID, RepoTags: []string{"example/selected:old"}, Size_: 9},
		retainedID: {Id: retainedID, RepoTags: []string{"example/retained:old"}, Size_: 2},
	}}
	socket := filepath.Join(t.TempDir(), "runtime.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	grpcServer := grpc.NewServer()
	runtimeapi.RegisterImageServiceServer(grpcServer, native)
	runtimeapi.RegisterRuntimeServiceServer(grpcServer, &imageE2EContainers{})
	go grpcServer.Serve(listener)
	defer grpcServer.Stop()
	defer listener.Close()
	domain := sha256.Sum256([]byte("managed-build-cache\x00volume"))
	storageID := hex.EncodeToString(domain[:])
	registration := nodeprobe.CacheRegistration{StorageID: storageID, Generation: "generation", VolumeUID: "volume", RootPath: "/cache/build"}
	config := nodeprobe.Config{Region: "r", Node: "node", NodeUID: "node-uid", RuntimeEndpoint: "unix://" + socket, Roots: []nodeprobe.Root{{Kind: "cache", StorageID: storageID, Path: t.TempDir()}}}
	command, closeReader, err := nodeprobe.NewCRICommand(context.Background(), config.RuntimeEndpoint)
	if err != nil {
		t.Fatal(err)
	}
	report, err := nodeprobe.Collect(context.Background(), config, command)
	closeReader()
	if err != nil {
		t.Fatal(err)
	}
	var rows []cleanup.Resource
	var selected cleanup.Resource
	now := time.Now().UTC()
	for _, r := range report.Resources {
		if r.ResourceType == "images" {
			r.Protection = ""
			r.UsageStatus = "unreferenced"
			r.UnusedSince = &now
			r.Decision = "direct"
			rows = append(rows, r)
			if r.ManagedTarget.Entry == strings.TrimPrefix(selectedID, "sha256:") {
				selected = r
			}
		}
	}
	if len(rows) != 2 || selected.ManagedTarget == nil {
		t.Fatal("native inventory did not yield two bound images")
	}
	var coordinator *nodeprobe.NodeCoordinator
	var original nodeprobe.NodeRequest
	state := "active"
	var saved map[string]any
	var finished time.Time
	exited := false
	counts := map[string]int{}
	var mu sync.Mutex
	journal := t.TempDir()
	locator := nodeprobe.NodeExecutorLocator{Pod: "original-executor", PodUID: "executor-uid"}
	core := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v2/cleanup/managed-cache/prepare" {
			raw, _ := json.Marshal(registration)
			fp := sha256.Sum256(raw)
			json.NewEncoder(w).Encode(map[string]any{"bean": map[string]any{"protocol": 1, "quiescent": true, "registration": registration, "storage": map[string]any{"storage_id": storageID, "generation": "generation", "registration_fingerprint": hex.EncodeToString(fp[:]), "mode": "ready", "revision": 1}, "node_uid": "node-uid", "node_name": "node", "node_image_protocol": 1}})
			return
		}
		var body struct {
			nodeprobe.NodeRequest
			ResourceType  string         `json:"resource_type"`
			ImageMetadata string         `json:"image_metadata"`
			Result        map[string]any `json:"result"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
			w.WriteHeader(400)
			return
		}
		body.StorageID = storageID
		action := filepath.Base(r.URL.Path)
		mu.Lock()
		counts[action]++
		if action == "operations" {
			original = body.NodeRequest
			mu.Unlock()
			json.NewEncoder(w).Encode(map[string]any{"bean": map[string]any{"protocol": 1, "newly_admitted": true}})
			return
		}
		if action == "submit-job" && (body.ResourceType != "images" || body.ImageMetadata != selected.ImageMetadata) {
			mu.Unlock()
			t.Error("image intent lost its native metadata")
			w.WriteHeader(400)
			return
		}
		if action == "result" {
			saved = body.Result
			state = "applied"
		}
		if action == "finish" {
			if !exited {
				mu.Unlock()
				t.Error("released before native process exited")
				w.WriteHeader(409)
				return
			}
			state = "finished"
			if finished.IsZero() {
				finished = time.Now().UTC()
			}
		}
		if action == "status" {
			execution := map[string]any{"protocol": 1, "resource_type": "images", "node_uid": "node-uid", "entry": selected.ManagedTarget.Entry, "fingerprint": selected.ManagedTarget.Fingerprint}
			if saved != nil {
				execution["result"] = saved
				execution["pod_name"] = locator.Pod
				execution["pod_uid"] = locator.PodUID
			}
			if state == "finished" {
				execution["finished_at"] = finished
			}
			response := map[string]any{"bean": map[string]any{"protocol": 1, "node_job": map[string]any{"storage_id": storageID, "generation": "generation", "operation_id": original.OperationID, "state": state, "outcome": map[bool]string{true: "deleted", false: ""}[saved != nil], "execution": execution}}}
			mu.Unlock()
			json.NewEncoder(w).Encode(response)
			return
		}
		if action == "start-job" {
			state = "executing"
			request := original
			mu.Unlock()
			plan := nodeprobe.NodeTaskPlan{Protocol: 1, Config: config, Resource: selected, StateDir: journal, Generation: request.Generation, Owner: request.Owner, OperationID: request.OperationID, Fingerprint: request.Fingerprint}
			receipt, err := nodeprobe.RunCoordinatedNodeDeletion(r.Context(), plan, coordinator, locator)
			mu.Lock()
			exited = true
			mu.Unlock()
			if err != nil || receipt.State != "deleted" {
				t.Errorf("native executor failed: %v", err)
				w.WriteHeader(503)
				return
			}
		} else {
			mu.Unlock()
		}
		json.NewEncoder(w).Encode(map[string]any{"bean": map[string]any{"protocol": 1, "recorded": true}})
	}))
	defer core.Close()
	coordinator, err = nodeprobe.NewNodeCoordinator(nodeprobe.NodeCoordinatorConfig{Endpoint: core.URL, Token: "isolated-fixture-placeholder", AllowHTTP: true})
	if err != nil {
		t.Fatal(err)
	}
	dispatchDir := t.TempDir()
	dispatch, err := nodeprobe.NewDispatchStore(dispatchDir, coordinator)
	if err != nil {
		t.Fatal(err)
	}
	kube := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]any{"metadata": map[string]any{"resourceVersion": "1"}, "items": []any{map[string]any{"metadata": map[string]any{"name": "builder", "uid": "builder-uid", "labels": map[string]string{"name": "rbd-chaos"}}, "spec": map[string]string{"nodeName": "node"}, "status": map[string]string{"phase": "Running"}}}})
	}))
	defer kube.Close()
	token := filepath.Join(t.TempDir(), "fixture")
	if err := os.WriteFile(token, []byte("isolated-fixture-placeholder"), 0600); err != nil {
		t.Fatal(err)
	}
	provider := &Provider{region: "r", endpoint: kube.URL, client: kube.Client(), tokenFile: token, nodeTasks: dispatch, nodeReady: true}
	fixture := &registryFixtureProvider{Provider: provider, rows: rows, removed: map[string]bool{}}
	ctx := access.WithPrincipal(context.Background(), access.Principal{Actor: "admin", Enterprise: "enterprise", Region: "r"})
	stateFile := filepath.Join(t.TempDir(), "engine.json")
	engine, err := cleanup.NewEngine(fixture, stateFile)
	if err != nil {
		t.Fatal(err)
	}
	policy, err := engine.Policy("r")
	if err != nil {
		t.Fatal(err)
	}
	rule := policy.Rules["nodeResources"]
	rule.ImageIdleDays = 0
	if _, err := engine.SaveScanPolicy(ctx, "r", "nodeResources", policy.Revision, rule); err != nil {
		t.Fatal(err)
	}
	scan, err := engine.Scan(ctx, "r")
	if err != nil || len(scan.Items) != 2 {
		t.Fatal("native images were not candidates", len(scan.Items), err)
	}
	plan, err := engine.PlanCleanup(ctx, "r", scan.ID, []string{selected.ID}, true)
	if err != nil || len(plan.Items) != 1 || plan.GCTarget != nil {
		t.Fatal("selected-only image plan failed", err)
	}
	task, err := engine.Execute(ctx, "r", plan.ID, plan.Hash, "selected node image only")
	if err != nil || task.State != "succeeded" || task.Count != 1 || task.ReclaimedBytes != nil {
		t.Fatal("image task did not finish with honest space accounting", task, err)
	}
	native.mu.Lock()
	if len(native.removed) != 1 || native.removed[0] != selectedID || native.images[retainedID] == nil || native.images[selectedID] != nil {
		t.Error("selected image or retained control incorrect")
	}
	native.mu.Unlock()
	engine, err = cleanup.NewEngine(fixture, stateFile)
	if err != nil {
		t.Fatal(err)
	}
	replayed, err := engine.Execute(ctx, "r", plan.ID, plan.Hash, "selected node image only")
	if err != nil || replayed.ID != task.ID {
		t.Fatal("original task did not survive restart", err)
	}
	verified, err := engine.VerifyTask(ctx, "r", task.ID)
	if err != nil || len(verified.Verification.Items) != 1 || verified.Verification.Items[0].State != "absent" {
		t.Fatal("original image result cannot be verified", err)
	}
	mu.Lock()
	if counts["operations"] != 1 || counts["submit-job"] != 1 || counts["start-job"] != 1 {
		t.Error("task replay repeated dispatch", counts)
	}
	mu.Unlock()
}
