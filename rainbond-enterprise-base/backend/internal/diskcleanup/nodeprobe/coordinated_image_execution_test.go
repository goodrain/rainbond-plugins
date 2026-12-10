package nodeprobe

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	runtimeapi "k8s.io/cri-api/pkg/apis/runtime/v1"
)

func nativeImagePlan(t *testing.T) NodeTaskPlan {
	t.Helper()
	image := testCRIImage()
	f, err := criImageFingerprint(image)
	if err != nil {
		t.Fatal(err)
	}
	m := imageMetadata{Protocol: 1, ID: image.Id, Tags: image.RepoTags, Digests: image.RepoDigests, Size: image.Size_}
	raw, _ := json.Marshal(m)
	target := &cleanup.ManagedTarget{Kind: "images", NodeUID: "node-uid", StorageID: "store", Entry: strings.TrimPrefix(image.Id, "sha256:"), Fingerprint: f}
	return NodeTaskPlan{Protocol: 1, Config: Config{Region: "rainbond", Node: "node", NodeUID: target.NodeUID, RuntimeEndpoint: "unix:///runtime/containerd.sock", Roots: []Root{{Kind: "cache", StorageID: "store", Path: "/cache/build"}}}, Resource: cleanup.Resource{ID: resourceID("rainbond/node-uid", "cri_image", image.Id), Cluster: "rainbond", Category: "nodeResources", ResourceType: "images", Node: "node", NodeUID: target.NodeUID, Owner: "store", Name: "example/app:v1", Runtime: "unix:///runtime/containerd.sock", Source: "cri_images", ManagedTarget: target, ImageMetadata: string(raw), Decision: "direct"}, StateDir: t.TempDir(), Generation: "generation", Owner: "owner", OperationID: "operation", Fingerprint: "plan"}
}

func TestCoordinatedImageExecutionReportsThenRecoversWithoutRuntime(t *testing.T) {
	plan := nativeImagePlan(t)
	finishAllowed := false
	enterCalls, recordCalls, finishCalls := 0, 0, 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/enter-job"):
			enterCalls++
		case strings.HasSuffix(r.URL.Path, "/result"):
			recordCalls++
			var body struct {
				Result struct {
					ResourceType string `json:"resourceType"`
					State        string `json:"state"`
					Before       any    `json:"before"`
					After        any    `json:"after"`
				}
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
			}
			if body.Result.ResourceType != "images" || body.Result.State != "deleted" || body.Result.Before != nil || body.Result.After != nil {
				t.Error("image result invented filesystem measurements")
			}
		case strings.HasSuffix(r.URL.Path, "/finish"):
			finishCalls++
			if !finishAllowed {
				t.Error("released before original process exit")
			}
		default:
			t.Error("unexpected mutation", r.URL.Path)
		}
		json.NewEncoder(w).Encode(map[string]any{"bean": map[string]any{"protocol": 1, "recorded": true}})
	}))
	defer server.Close()
	coordinator, err := NewNodeCoordinator(NodeCoordinatorConfig{Endpoint: server.URL, Token: "isolated-test-placeholder", AllowHTTP: true})
	if err != nil {
		t.Fatal(err)
	}
	retained := &runtimeapi.Image{Id: "sha256:" + strings.Repeat("c", 64), RepoTags: []string{"example/retained:v1"}}
	native := &fakeCRIImageClient{images: [][]*runtimeapi.Image{{testCRIImage(), retained}, {retained}}}
	locator := NodeExecutorLocator{Pod: "original", PodUID: "original-uid"}
	result, err := runCoordinatedImageWithClient(context.Background(), plan, coordinator, locator, native)
	if err != nil || result.State != "deleted" || result.Released || enterCalls != 1 || recordCalls != 1 || finishCalls != 0 || len(native.removeCalls) != 1 {
		t.Fatalf("original effect was not durably reported: %+v %v", result, err)
	}
	finishAllowed = true
	result, err = RecoverCoordinatedNodeDeletion(context.Background(), plan, coordinator, locator)
	if err != nil || !result.Released || finishCalls != 1 || len(native.removeCalls) != 1 {
		t.Fatal("receipt-only recovery failed or repeated native deletion", result, err)
	}
}

func TestImageObservationPersistsAndResetsOnReferences(t *testing.T) {
	plan := nativeImagePlan(t)
	store, err := NewDispatchStore(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 7, 0, 0, 0, 0, time.UTC)
	first, err := store.ObserveImage(plan.Resource, now, true)
	if err != nil || first == nil || !first.Equal(now) {
		t.Fatal(first, err)
	}
	store, err = NewDispatchStore(store.directory, nil)
	if err != nil {
		t.Fatal(err)
	}
	later, err := store.ObserveImage(plan.Resource, now.Add(24*time.Hour), true)
	if err != nil || !later.Equal(now) {
		t.Fatal("restart lost idle evidence", later, err)
	}
	reset, err := store.ObserveImage(plan.Resource, now.Add(25*time.Hour), false)
	if err != nil || reset != nil {
		t.Fatal("references did not reset idle timer", reset, err)
	}
	at := now.Add(26 * time.Hour)
	later, err = store.ObserveImage(plan.Resource, at, true)
	if err != nil || !later.Equal(at) {
		t.Fatal("old unused interval was reused", later, err)
	}
}
