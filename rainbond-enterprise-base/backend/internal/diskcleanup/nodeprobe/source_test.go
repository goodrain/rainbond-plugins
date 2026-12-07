package nodeprobe

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/coretransport"
)

type sourceRoundTripFunc func(*http.Request) (*http.Response, error)

func (f sourceRoundTripFunc) RoundTrip(request *http.Request) (*http.Response, error) {
	return f(request)
}

func TestManagedPackageSourceSelectsExactReadyRegistration(t *testing.T) {
	volume := "package-volume"
	registration := func(kind, root string) CacheRegistration {
		id := sha256.Sum256([]byte("node-upload-packages\x00" + volume + "\x00" + kind))
		return CacheRegistration{StorageID: hex.EncodeToString(id[:]), Generation: "generation", VolumeUID: volume, RootPath: root}
	}
	events := registration("upload_events", "/grdata/package_build/temp/events")
	components := registration("upload_components", "/grdata/package_build/components")
	storage := func(reg CacheRegistration) map[string]interface{} {
		raw, _ := json.Marshal(reg)
		hash := sha256.Sum256(raw)
		return map[string]interface{}{"storage_id": reg.StorageID, "generation": reg.Generation, "registration_fingerprint": hex.EncodeToString(hash[:]), "mode": "ready", "revision": 1}
	}
	transport := sourceRoundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path != "/v2/cleanup/managed-packages/prepare" {
			t.Error("wrong package route", r.URL.Path)
		}
		body, _ := json.Marshal(map[string]interface{}{"bean": map[string]interface{}{"protocol": 1, "quiescent": true, "registrations": []CacheRegistration{events, components}, "storages": []interface{}{storage(events), storage(components)}, "node_uid": "node-uid", "node_name": "node"}})
		return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(string(body)))}, nil
	})
	client := &NodeCoordinator{origin: "http://core.invalid", token: "isolated-fixture", client: &http.Client{Transport: transport}}
	store, err := NewDispatchStore(t.TempDir(), client)
	if err != nil {
		t.Fatal(err)
	}
	entry := "event-one"
	fingerprint := sha256.Sum256([]byte("fixture"))
	target := ManagedTarget{NodeUID: "node-uid", StorageID: events.StorageID, Entry: entry, Fingerprint: hex.EncodeToString(fingerprint[:])}
	resource := cleanup.Resource{ManagedTarget: &target, ID: resourceID("rainbond/node-uid/"+events.StorageID, "upload_events", entry), ArtifactID: "upload-event:rainbond:" + entry, Cluster: "rainbond", Category: "uploads", ResourceType: "node_upload_package", Node: "node", NodeUID: "node-uid", Name: entry, Owner: events.StorageID, Source: "node_upload_events", Observed: true, Decision: "direct"}
	observed, selection, err := store.Resolve(context.Background(), resource, NodeExecutorLocator{Pod: "builder", PodUID: "builder-uid"})
	if err != nil || !observed.Ready || observed.Registration != events || selection.Target != target {
		t.Fatal("exact package registration was not resolved", observed, selection, err)
	}
	if _, err := store.Prepare("task", resource, observed.Registration.Generation, selection); err != nil {
		t.Fatal("package dispatch was not persisted", err)
	}
}

func TestManagedSourceRequiresMatchingCoreRegistration(t *testing.T) {
	volume := "volume-uid"
	sum := sha256.Sum256([]byte("managed-build-cache\x00" + volume))
	id := hex.EncodeToString(sum[:])
	mode := "collecting"
	revision := uint64(0)
	omitRevision := false
	quiescent := true
	changed := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v2/cleanup/managed-cache/prepare" {
			t.Error("wrong source route", r.URL.Path)
		}
		reg := CacheRegistration{StorageID: id, Generation: "one", VolumeUID: volume, RootPath: "/cache/build"}
		raw, _ := json.Marshal(reg)
		hash := sha256.Sum256(raw)
		if changed {
			reg.StorageID = "other"
		}
		storage := map[string]interface{}{"storage_id": id, "generation": "one", "mode": mode, "revision": revision, "registration_fingerprint": hex.EncodeToString(hash[:])}
		if omitRevision {
			delete(storage, "revision")
		}
		json.NewEncoder(w).Encode(map[string]interface{}{"bean": map[string]interface{}{"protocol": 1, "quiescent": quiescent, "registration": reg, "node_uid": "node-uid", "node_name": "node", "storage": storage}})
	}))
	defer server.Close()
	client, err := NewNodeCoordinator(NodeCoordinatorConfig{Endpoint: server.URL, Token: "isolated-fixture", AllowHTTP: true})
	if err != nil {
		t.Fatal(err)
	}
	locator := NodeExecutorLocator{Pod: "builder", PodUID: "builder-uid"}
	observed, err := client.PrepareCache(context.Background(), locator)
	if err != nil || observed.Ready || observed.Registration.StorageID != id {
		t.Fatal("enrollment promoted readiness", observed, err)
	}
	mode = "ready"
	if _, err := client.PrepareCache(context.Background(), locator); err == nil {
		t.Fatal("zero revision granted ready storage")
	}
	mode = "collecting"
	omitRevision = true
	if _, err := client.PrepareCache(context.Background(), locator); err == nil {
		t.Fatal("missing revision accepted")
	}
	omitRevision = false
	revision = 1
	mode = "ready"
	observed, err = client.PrepareCache(context.Background(), locator)
	if err != nil || !observed.Ready {
		t.Fatal("verified ready source rejected", err)
	}
	quiescent = false
	observed, err = client.PrepareCache(context.Background(), locator)
	if err != nil || observed.Ready {
		t.Fatal("active operations ignored", err)
	}
	quiescent = true
	changed = true
	if _, err := client.PrepareCache(context.Background(), locator); err == nil {
		t.Fatal("changed physical binding accepted")
	}
}

func TestNodeCoordinationRejectsUnavailableTLSMaterial(t *testing.T) {
	if _, err := NewNodeCoordinator(NodeCoordinatorConfig{Endpoint: "https://core.invalid", Token: "isolated-fixture", TLS: coretransport.Files{CAFile: filepath.Join(t.TempDir(), "missing")}}); err == nil {
		t.Fatal("TLS configuration ignored")
	}
}

func TestNodeCoordinatorUsesSignedConsoleWithoutRegionToken(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.URL.Path != "/console/cleanup/internal/coordination/e/r" || r.Header.Get("Authorization") != "" || r.Header.Get("X-Cleanup-Coordination-Signature") == "" {
			t.Error("automatic signed transport not used")
		}
		w.Write([]byte(`{"bean":{"protocol":1,"recorded":true}}`))
	}))
	defer server.Close()
	c, err := NewNodeCoordinator(NodeCoordinatorConfig{Endpoint: server.URL, AllowHTTP: true, Console: coretransport.Console{Enterprise: "e", Region: "r", Key: []byte(strings.Repeat("fixture", 8))}})
	if err != nil {
		t.Fatal(err)
	}
	r, err := NewNodeRequest(ManagedTarget{NodeUID: "node", StorageID: "store", Entry: "owned", Fingerprint: strings.Repeat("a", 64)}, "one", "owner", "operation", "plan")
	if err != nil {
		t.Fatal(err)
	}
	if err := c.Start(context.Background(), r); err != nil || calls != 1 {
		t.Fatal("signed start not acknowledged", err, calls)
	}
}
