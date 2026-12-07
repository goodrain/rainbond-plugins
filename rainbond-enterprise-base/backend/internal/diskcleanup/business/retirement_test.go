package business

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/access"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

type retirementProvider struct{ collector *Collector }

type retirementTransport func(*http.Request) (*http.Response, error)

func (f retirementTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	return f(request)
}

func (p retirementProvider) Clusters(context.Context) ([]cleanup.Cluster, error) {
	return []cleanup.Cluster{{ID: "prod", Name: "prod"}}, nil
}

type uploadRetirementProvider struct{ collector *Collector }

func (p uploadRetirementProvider) Clusters(context.Context) ([]cleanup.Cluster, error) {
	return []cleanup.Cluster{{ID: "prod", Name: "prod"}}, nil
}
func (p uploadRetirementProvider) Overview(context.Context, string) (cleanup.Overview, error) {
	return cleanup.Overview{Capabilities: []cleanup.Capability{{Category: "uploads", Status: "ready", CanDelete: p.collector.CanRetire("uploads")}}}, nil
}
func (p uploadRetirementProvider) Inventory(ctx context.Context, _ string) ([]cleanup.Resource, error) {
	result, err := p.collector.Inventory(ctx, "uploads")
	return result.Resources, err
}
func (p uploadRetirementProvider) CheckOperation(context.Context, string, string, string) error {
	if !p.collector.CanRetire("uploads") {
		return cleanup.ErrUnsupported
	}
	return nil
}
func (p uploadRetirementProvider) ApplyPolicy(context.Context, string, string, cleanup.Rule) error {
	return cleanup.ErrUnsupported
}
func (p uploadRetirementProvider) Delete(ctx context.Context, _ string, items []cleanup.Resource) (cleanup.DeleteResult, error) {
	result := cleanup.DeleteResult{}
	for n, item := range items {
		if err := p.collector.Retire(ctx, item, fmt.Sprintf("%s-%d", cleanup.ExecutionID(ctx), n)); err != nil {
			return result, err
		}
		result.Items = append(result.Items, cleanup.ItemResult{ResourceID: item.ID, State: "deleted"})
		for _, reference := range item.Actions {
			result.ReleasedReferences = append(result.ReleasedReferences, reference.Key)
		}
	}
	return result, nil
}

func TestExpiredUploadChunksFollowRuleSelectionConfirmationAndSignedDeletion(t *testing.T) {
	key := []byte("test-only-key-material-for-retirement")
	now := time.Date(2026, 9, 20, 0, 0, 0, 0, time.UTC)
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			expected, _ := json.Marshal(map[string]any{"session_id": "session", "event_id": "event", "state_fingerprint": strings.Repeat("b", 64), "storage_fingerprint": strings.Repeat("a", 64), "idle_days": 9})
			row := cleanup.Resource{ID: "upload-chunks:prod:session", Cluster: "prod", Category: "uploads", ResourceType: "upload_chunks", Name: "app.zip / 上传分片", SizeBytes: 17, Observed: true, Protection: "reference_unknown", Retirement: &cleanup.RecordRetirement{Protocol: 1, Kind: "upload_chunks", Rank: 1, Expected: expected}}
			json.NewEncoder(w).Encode(map[string]any{"enterprise": "e", "region": "prod", "kind": "uploads", "resources": []cleanup.Resource{row}, "cursor": 0, "upper": 1, "referencesComplete": false})
			return
		}
		requests++
		var command struct {
			Kind      string `json:"kind"`
			Operation string `json:"operationId"`
		}
		body, _ := io.ReadAll(r.Body)
		if json.Unmarshal(body, &command) != nil || command.Kind != "upload_chunks" || command.Operation == "" {
			t.Error("wrong upload retirement command")
		}
		json.NewEncoder(w).Encode(map[string]any{"record_retired": true, "image_deleted": false, "chunks_deleted": true, "operationId": command.Operation})
	}))
	defer server.Close()
	collector, err := New(Config{URL: server.URL, Enterprise: "e", Region: "prod", Key: key, AllowHTTP: true, EnableRetirement: true, ObservationFile: filepath.Join(t.TempDir(), "observations.json"), Now: func() time.Time { return now }})
	if err != nil {
		t.Fatal(err)
	}
	engine, err := cleanup.NewEngine(uploadRetirementProvider{collector}, "")
	if err != nil {
		t.Fatal(err)
	}
	ctx := access.WithPrincipal(context.Background(), access.Principal{Actor: "7", Enterprise: "e", Region: "prod"})
	first, err := engine.Scan(ctx, "prod")
	if err != nil || len(first.Items) != 0 {
		t.Fatal("first observation granted upload deletion", err)
	}
	now = now.Add(8 * 24 * time.Hour)
	scan, err := engine.Scan(ctx, "prod")
	if err != nil || len(scan.Items) != 1 {
		t.Fatal("mature upload candidate missing", err)
	}
	plan, err := engine.Plan(ctx, "prod", scan.ID, []string{"upload-chunks:prod:session"})
	if err != nil || plan.MetadataOnly || requests != 0 {
		t.Fatal("physical chunk plan was mislabeled or mutated before confirmation", err)
	}
	task, err := engine.Execute(ctx, "prod", plan.ID, plan.Hash, "upload-request")
	if err != nil || task.State != "succeeded" || task.MetadataOnly || task.ReclaimedBytes != nil || requests != 1 {
		t.Fatal("confirmed upload deletion receipt invalid", err, task.State)
	}
}

func TestUploadChunkInspectionUsesDistinctSignedReadOnlyEndpoint(t *testing.T) {
	key := []byte("test-only-key-material-for-retirement")
	expected, _ := json.Marshal(map[string]any{"session_id": "session", "event_id": "event", "state_fingerprint": strings.Repeat("b", 64), "storage_fingerprint": strings.Repeat("a", 64), "idle_days": 9})
	resource := cleanup.Resource{ID: "upload-chunks:prod:session", Cluster: "prod", Category: "uploads", ResourceType: "upload_chunks", Observed: true, Retirement: &cleanup.RecordRetirement{Protocol: 1, Kind: "upload_chunks", Rank: 1, Expected: expected}}
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		if r.URL.Path != "/console/cleanup/internal/inspect/e/prod" || r.Method != http.MethodPost {
			t.Error("wrong inspection endpoint", r.URL.Path, r.Method)
		}
		body, _ := io.ReadAll(r.Body)
		digest := sha256.Sum256(body)
		payload := "cleanup-retirement-inspect-v1\nPOST\n" + r.URL.RequestURI() + "\ne\nprod\n" + r.Header.Get("X-Cleanup-Inspection-Time") + "\n" + hex.EncodeToString(digest[:])
		mac := hmac.New(sha256.New, key)
		mac.Write([]byte(payload))
		if r.Header.Get("X-Cleanup-Inspection-Signature") != hex.EncodeToString(mac.Sum(nil)) || r.Header.Get("X-Cleanup-Retirement-Signature") != "" {
			t.Error("invalid inspection signature")
		}
		var command struct {
			Operation string `json:"operationId"`
			Kind      string `json:"kind"`
		}
		if json.Unmarshal(body, &command) != nil || command.Operation != "operation" || command.Kind != "upload_chunks" {
			t.Error("wrong inspection command")
		}
		json.NewEncoder(w).Encode(map[string]any{"operationId": command.Operation, "state": "deleted"})
	}))
	defer server.Close()
	collector, err := New(Config{URL: server.URL, Enterprise: "e", Region: "prod", Key: key, AllowHTTP: true, EnableRetirement: true})
	if err != nil {
		t.Fatal(err)
	}
	ctx := access.WithPrincipal(context.Background(), access.Principal{Actor: "7", Enterprise: "e", Region: "prod"})
	state, err := collector.InspectRetirement(ctx, resource, "operation")
	if err != nil || state != "deleted" || requests != 1 {
		t.Fatal(state, err, requests)
	}
}

func TestVersionInspectionUsesRecordStateWithoutRetirementReplay(t *testing.T) {
	key := []byte("test-only-key-material-for-retirement")
	expected, _ := json.Marshal(map[string]any{"service_id": "service", "version": "old", "current_version": "current", "image": "hub/app@sha256:" + strings.Repeat("a", 64), "event_id": "event", "activation_revision": "revision"})
	resource := cleanup.Resource{ID: "version:prod:service:old", Cluster: "prod", Category: "rollbacks", ResourceType: "build_version", Observed: true, Retirement: &cleanup.RecordRetirement{Protocol: 1, Kind: "build_version", Rank: 2, Expected: expected}}
	collector, err := New(Config{URL: "http://console.invalid", Enterprise: "e", Region: "prod", Key: key, AllowHTTP: true, EnableRetirement: true})
	if err != nil {
		t.Fatal(err)
	}
	requests := 0
	collector.client.Transport = retirementTransport(func(request *http.Request) (*http.Response, error) {
		requests++
		if request.URL.Path != "/console/cleanup/internal/inspect/e/prod" || request.Header.Get("X-Cleanup-Retirement-Signature") != "" {
			t.Fatal("inspection crossed the destructive endpoint", request.URL.Path)
		}
		body := io.NopCloser(strings.NewReader(`{"operationId":"operation","recordState":"absent"}`))
		return &http.Response{StatusCode: http.StatusOK, Body: body, Header: make(http.Header)}, nil
	})
	ctx := access.WithPrincipal(context.Background(), access.Principal{Actor: "7", Enterprise: "e", Region: "prod"})
	state, err := collector.InspectRetirement(ctx, resource, "operation")
	if err != nil || state != "absent" || requests != 1 {
		t.Fatal(state, err, requests)
	}
}
func (p retirementProvider) Overview(context.Context, string) (cleanup.Overview, error) {
	return cleanup.Overview{Capabilities: []cleanup.Capability{{Category: "rollbacks", Status: "ready", CanDelete: p.collector.CanRetire("rollbacks")}}}, nil
}
func (p retirementProvider) Inventory(ctx context.Context, cluster string) ([]cleanup.Resource, error) {
	result, err := p.collector.Inventory(ctx, "versions")
	return result.Resources, err
}
func (p retirementProvider) CheckOperation(context.Context, string, string, string) error {
	if !p.collector.CanRetire("rollbacks") {
		return cleanup.ErrUnsupported
	}
	return nil
}
func (p retirementProvider) ApplyPolicy(context.Context, string, string, cleanup.Rule) error {
	return cleanup.ErrUnsupported
}
func (p retirementProvider) Delete(ctx context.Context, cluster string, items []cleanup.Resource) (cleanup.DeleteResult, error) {
	result := cleanup.DeleteResult{}
	for n, item := range items {
		if err := p.collector.Retire(ctx, item, fmt.Sprintf("%s-%d", cleanup.ExecutionID(ctx), n)); err != nil {
			return result, err
		}
		result.Items = append(result.Items, cleanup.ItemResult{ResourceID: item.ID, State: "deleted"})
		for _, ref := range item.Actions {
			result.ReleasedReferences = append(result.ReleasedReferences, ref.Key)
		}
	}
	return result, nil
}

func TestRuleScanSelectionConfirmationAndRetirement(t *testing.T) {
	key := []byte("test-only-key-material-for-retirement")
	now := time.Now().UTC().Add(-30 * 24 * time.Hour)
	deleted := map[string]bool{}
	requests := 0
	active := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodGet {
			rows := []cleanup.Resource{}
			for _, service := range []string{"a", "b"} {
				if deleted[service] {
					continue
				}
				expected, _ := json.Marshal(map[string]string{"service_id": service, "version": "old", "current_version": "current", "image": "registry/app:old", "event_id": "event-" + service, "activation_revision": ""})
				target := &cleanup.RecordRetirement{Protocol: 1, Kind: "build_version", Rank: 6, Expected: expected}
				if active {
					target = nil
				}
				rows = append(rows, cleanup.Resource{ID: "version:prod:" + service + ":old", Cluster: "prod", Category: "rollbacks", ResourceType: "build_version", Name: service, Observed: true, Retirement: target})
			}
			_ = json.NewEncoder(w).Encode(map[string]interface{}{"enterprise": "e", "region": "prod", "kind": "versions", "resources": rows, "cursor": 0, "upper": 1})
			return
		}
		requests++
		body, _ := io.ReadAll(r.Body)
		digest := sha256.Sum256(body)
		payload := "cleanup-retirement-v1\nPOST\n" + r.URL.RequestURI() + "\ne\nprod\n" + r.Header.Get("X-Cleanup-Retirement-Time") + "\n" + hex.EncodeToString(digest[:])
		mac := hmac.New(sha256.New, key)
		mac.Write([]byte(payload))
		if r.Header.Get("X-Cleanup-Retirement-Signature") != hex.EncodeToString(mac.Sum(nil)) {
			t.Error("invalid signed retirement request")
		}
		var command struct {
			Actor     string            `json:"actor"`
			Operation string            `json:"operationId"`
			Expected  map[string]string `json:"expected"`
		}
		if json.Unmarshal(body, &command) != nil || command.Actor != "7" {
			t.Error("missing actor binding")
		}
		deleted[command.Expected["service_id"]] = true
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"record_retired": true, "image_deleted": false, "operationId": command.Operation})
	}))
	defer server.Close()
	collector, err := New(Config{URL: server.URL, Enterprise: "e", Region: "prod", Key: key, AllowHTTP: true, EnableRetirement: true, ObservationFile: filepath.Join(t.TempDir(), "observations.json"), Now: func() time.Time { return now }})
	if err != nil {
		t.Fatal(err)
	}
	engine, err := cleanup.NewEngine(retirementProvider{collector}, "")
	if err != nil {
		t.Fatal(err)
	}
	ctx := access.WithPrincipal(context.Background(), access.Principal{Actor: "7", Enterprise: "e", Region: "prod"})
	first, err := engine.Scan(ctx, "prod")
	if err != nil || len(first.Items) != 0 {
		t.Fatal("first observation inferred old idle age", err)
	}
	now = time.Now().UTC()
	scan, err := engine.Scan(ctx, "prod")
	if err != nil || len(scan.Items) != 2 {
		t.Fatal("mature rule candidates missing", err)
	}
	plan, err := engine.Plan(ctx, "prod", scan.ID, []string{"version:prod:a:old"})
	if err != nil || !plan.MetadataOnly || requests != 0 {
		t.Fatal("confirmation preparation performed mutation", err)
	}
	task, err := engine.Execute(ctx, "prod", plan.ID, plan.Hash, "request-1")
	if err != nil || task.Count != 1 || task.State != "succeeded" || !task.MetadataOnly || task.ReclaimedBytes != nil || !deleted["a"] || deleted["b"] {
		t.Fatal("selection or receipt is incorrect", err, task.State)
	}
	scan, err = engine.Scan(ctx, "prod")
	if err != nil || len(scan.Items) != 1 {
		t.Fatal("unselected record changed", err)
	}
	plan, err = engine.Plan(ctx, "prod", scan.ID, []string{"version:prod:b:old"})
	if err != nil {
		t.Fatal(err)
	}
	active = true
	if _, err = engine.Execute(ctx, "prod", plan.ID, plan.Hash, "request-2"); err == nil {
		t.Fatal("newly referenced record was retired")
	}
	if requests != 1 {
		t.Fatal("revalidation did not prevent deletion")
	}
}
