package business

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

func TestBusinessInventoryUsesScopedSignatureAndKeepsResourcesProtected(t *testing.T) {
	key := make([]byte, 32)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
			t.Error("unexpected method or browser credential forwarding")
		}
		raw := strings.Join([]string{"cleanup-inventory-v1", "GET", r.URL.RequestURI(), "e", "r", r.Header.Get("X-Cleanup-Source-Time")}, "\n")
		mac := hmac.New(sha256.New, key)
		mac.Write([]byte(raw))
		if r.Header.Get("X-Cleanup-Source-Signature") != hex.EncodeToString(mac.Sum(nil)) {
			t.Error("request scope not signed")
		}
		json.NewEncoder(w).Encode(map[string]any{"enterprise": "e", "region": "r", "kind": "templates", "cursor": 0, "upper": 1, "resources": []any{map[string]any{"id": "template-1", "cluster": "r", "category": "templates", "name": "app/v1", "decision": "direct", "unusedSince": "2020-01-01T00:00:00Z", "sizeKnown": false, "sizeImages": []string{"hub/app:v1"}}}})
	}))
	defer server.Close()
	file := filepath.Join(t.TempDir(), "signing-file")
	if err := os.WriteFile(file, key, 0600); err != nil {
		t.Fatal(err)
	}
	c, err := New(Config{URL: server.URL, Enterprise: "e", Region: "r", KeyFile: file, AllowHTTP: true})
	if err != nil {
		t.Fatal(err)
	}
	result, err := c.Inventory(context.Background(), "templates")
	if err != nil || len(result.Resources) != 1 {
		t.Fatal(err)
	}
	row := result.Resources[0]
	if row.SizeImages == nil || len(*row.SizeImages) != 1 || (*row.SizeImages)[0] != "hub/app:v1" {
		t.Fatal("Console size image contract was lost")
	}
	if row.Selectable() || row.UnusedSince != nil || row.Protection != "reference_unknown" {
		t.Fatal("business listing enabled deletion")
	}
}

func TestRetirementUsesStableSourceIdleTimeAfterTwoObservations(t *testing.T) {
	now := time.Date(2026, 10, 13, 0, 0, 0, 0, time.UTC)
	sourceTime := "2026-01-02T03:04:05Z"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		expected := map[string]string{
			"service_id": "service", "version": "old", "current_version": "current",
			"image": "registry/app:old", "event_id": "event", "activation_revision": "revision",
		}
		json.NewEncoder(w).Encode(map[string]any{
			"enterprise": "e", "region": "r", "kind": "versions", "cursor": 0, "upper": 1,
			"resources": []any{map[string]any{
				"id": "version:r:service:old", "cluster": "r", "category": "rollbacks",
				"resourceType": "build_version", "observed": true, "unusedSince": sourceTime,
				"retirement": map[string]any{"protocol": 1, "kind": "build_version", "rank": 2, "expected": expected},
			}},
		})
	}))
	defer server.Close()
	collector, err := New(Config{URL: server.URL, Enterprise: "e", Region: "r", Key: make([]byte, 32), AllowHTTP: true, EnableRetirement: true, Now: func() time.Time { return now }})
	if err != nil {
		t.Fatal(err)
	}
	first, err := collector.Inventory(context.Background(), "versions")
	if err != nil || len(first.Resources) != 1 || first.Resources[0].UnusedSince != nil {
		t.Fatal("first observation trusted source age", first, err)
	}
	now = now.Add(time.Second)
	second, err := collector.Inventory(context.Background(), "versions")
	want := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	if err != nil || len(second.Resources) != 1 || second.Resources[0].UnusedSince == nil || !second.Resources[0].UnusedSince.Equal(want) {
		t.Fatal("stable signed source age was not preserved", second, err)
	}
	sourceTime = "2026-02-03T04:05:06Z"
	now = now.Add(time.Second)
	changed, err := collector.Inventory(context.Background(), "versions")
	if err != nil || len(changed.Resources) != 1 || changed.Resources[0].UnusedSince != nil {
		t.Fatal("changed source age bypassed repeat observation", changed, err)
	}
}

func TestBusinessInventoryRejectsWrongScope(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"enterprise":"other","region":"r","kind":"templates","resources":[],"cursor":0,"upper":0}`))
	}))
	defer server.Close()
	file := filepath.Join(t.TempDir(), "signing-file")
	os.WriteFile(file, make([]byte, 32), 0600)
	c, err := New(Config{URL: server.URL, Enterprise: "e", Region: "r", KeyFile: file, AllowHTTP: true})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = c.Inventory(context.Background(), "templates"); err == nil {
		t.Fatal("cross enterprise inventory accepted")
	}
}

func TestSnapshotInventoryNeverBecomesRetirementCandidate(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("kind") != "snapshots" {
			t.Error("wrong snapshot inventory request")
		}
		if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
			t.Error("browser credentials forwarded")
		}
		w.Write([]byte(`{"enterprise":"e","region":"r","kind":"snapshots","resources":[{"id":"snapshot-reference:r:1","cluster":"r","category":"templates","observed":true,"images":["goodrain.me/app:v1"],"retirement":{"protocol":1,"kind":"template_version","rank":9}}],"cursor":0,"upper":1,"failedScopes":[]}`))
	}))
	defer server.Close()
	c, err := New(Config{URL: server.URL, Enterprise: "e", Region: "r", AllowHTTP: true, Key: make([]byte, 32), EnableRetirement: true})
	if err != nil {
		t.Fatal(err)
	}
	result, err := c.Inventory(context.Background(), "snapshots")
	if err != nil || len(result.Resources) != 1 {
		t.Fatal(result, err)
	}
	row := result.Resources[0]
	if row.Retirement != nil || row.Selectable() || row.UnusedSince != nil || len(row.Images) != 1 {
		t.Fatal("reference-only snapshot gained deletion capability", row)
	}
}

func TestOldCoreProtocolIsReportedWithoutAuthorizingDeletion(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"enterprise":"e","region":"r","kind":"versions","cursor":0,"upper":1,"resources":[{"id":"version:r:s:old","cluster":"r","category":"rollbacks","observed":true,"protection":"core_upgrade_required"}]}`))
	}))
	defer server.Close()
	c, err := New(Config{URL: server.URL, Enterprise: "e", Region: "r", AllowHTTP: true, Key: make([]byte, 32)})
	if err != nil {
		t.Fatal(err)
	}
	result, err := c.Inventory(context.Background(), "versions")
	if err != nil || !result.CoreUpgradeRequired || len(result.Resources) != 1 || result.Resources[0].Selectable() || c.CanRetire("rollbacks") {
		t.Fatal("core upgrade requirement lost", result, err)
	}
}

func TestReferenceCompletenessRequiresEveryPageAndNoFailures(t *testing.T) {
	for _, mode := range []string{"complete", "missing", "partial-page", "failed-scope"} {
		t.Run(mode, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				second := r.URL.Query().Get("cursor") == "1"
				body := map[string]any{"enterprise": "e", "region": "r", "kind": "templates", "cursor": 1, "upper": 2, "resources": []any{}}
				if second {
					body["cursor"] = 0
				}
				if mode != "missing" {
					body["referencesComplete"] = mode != "partial-page" || !second
				}
				if mode == "failed-scope" {
					body["failedScopes"] = []string{"unavailable"}
				}
				_ = json.NewEncoder(w).Encode(body)
			}))
			defer server.Close()
			collector, err := New(Config{URL: server.URL, Enterprise: "e", Region: "r", Key: make([]byte, 32), AllowHTTP: true})
			if err != nil {
				t.Fatal(err)
			}
			result, err := collector.Inventory(context.Background(), "templates")
			if err != nil || result.ReferencesComplete != (mode == "complete") {
				t.Fatal("incorrect completeness", result.ReferencesComplete, err)
			}
		})
	}
}

func TestRegistryReferenceInventoryRequiresScopeAndPreservesIdleEvidence(t *testing.T) {
	for _, kind := range []string{"templates", "snapshots", "components"} {
		for _, scope := range []string{"registry", ""} {
			t.Run(kind+"/scope="+scope, func(t *testing.T) {
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if r.URL.Query().Get("reference_scope") != "registry" {
						t.Error("missing reference scope")
					}
					_ = json.NewEncoder(w).Encode(map[string]any{"enterprise": "e", "region": "r", "kind": kind, "referenceScope": scope, "referencesComplete": true, "cursor": 0, "upper": 0, "resources": []any{}})
				}))
				defer server.Close()
				collector, err := New(Config{URL: server.URL, Enterprise: "e", Region: "r", Key: make([]byte, 32), AllowHTTP: true})
				if err != nil {
					t.Fatal(err)
				}
				collector.observations["keep"] = observation{Kind: "templates"}
				result, err := collector.ReferenceInventory(context.Background(), kind)
				if (err == nil) != (scope == "registry") {
					t.Fatal("unscoped reference evidence accepted", err)
				}
				if err == nil && !result.ReferencesComplete {
					t.Fatal("complete reference response discarded")
				}
				if _, exists := collector.observations["keep"]; !exists {
					t.Fatal("reference check erased scan idle evidence")
				}
			})
		}
	}
}

func TestRetirementInventoryBindsOnlyItsAnonymizedSelfReference(t *testing.T) {
	key := []byte("01234567890123456789012345678901")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"enterprise": "e", "region": "r", "kind": "templates", "cursor": 0, "upper": 125,
			"resources": []any{map[string]any{"id": "template:r:125", "cluster": "r", "category": "templates", "observed": true}},
		})
	}))
	defer server.Close()
	collector, err := New(Config{URL: server.URL, Enterprise: "e", Region: "r", Key: key, AllowHTTP: true})
	if err != nil {
		t.Fatal(err)
	}
	result, err := collector.Inventory(context.Background(), "templates")
	if err != nil || len(result.Resources) != 1 {
		t.Fatal("template inventory failed", err)
	}
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte("templates:125"))
	want := "reference:" + hex.EncodeToString(mac.Sum(nil))
	if got := result.Resources[0].RetirementSelfReferences; len(got) != 1 || got[0] != want {
		t.Fatalf("wrong anonymized self reference: got=%v want=%s", got, want)
	}
}

func TestBuildVersionRanksKeepNewestHistoryFirst(t *testing.T) {
	oldTime := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	newTime := oldTime.Add(24 * time.Hour)
	expected := func(service string) json.RawMessage {
		return json.RawMessage(`{"service_id":"` + service + `"}`)
	}
	rows := []cleanup.Resource{
		{ID: "version:r:a:old", UnusedSince: &oldTime, Retirement: &cleanup.RecordRetirement{Kind: "build_version", Rank: 1, Expected: expected("a")}},
		{ID: "version:r:a:new", UnusedSince: &newTime, Retirement: &cleanup.RecordRetirement{Kind: "build_version", Rank: 2, Expected: expected("a")}},
		{ID: "version:r:b:only", UnusedSince: &oldTime, Retirement: &cleanup.RecordRetirement{Kind: "build_version", Rank: 9, Expected: expected("b")}},
	}
	normalizeBuildVersionRanks(rows)
	if rows[0].Retirement.Rank != 2 || rows[1].Retirement.Rank != 1 || rows[2].Retirement.Rank != 9 {
		t.Fatalf("build version ranks are not newest-first: %d %d %d", rows[0].Retirement.Rank, rows[1].Retirement.Rank, rows[2].Retirement.Rank)
	}
}

func TestComponentsAreProtectionEvidenceOnly(t *testing.T) {
	collector := &Collector{}
	if _, err := collector.Inventory(context.Background(), "components"); err == nil {
		t.Fatal("component references exposed as ordinary retirement inventory")
	}
}

func TestUploadChunkInventoryKeepsMeasuredSizeWithoutGrantingDeletion(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("kind") != "uploads" || r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
			t.Error("invalid upload inventory request")
		}
		json.NewEncoder(w).Encode(map[string]any{"enterprise": "e", "region": "r", "kind": "uploads", "cursor": 0, "upper": 1, "referencesComplete": false,
			"failedScopes": []string{"upload_package_and_reference_inventory_incomplete"}, "resources": []any{map[string]any{
				"id": "upload-chunks:r:owned", "cluster": "r", "category": "uploads", "resourceType": "upload_chunks", "name": "应用.zip / 上传分片", "sizeBytes": 17, "sizeKnown": true, "observed": true,
				"decision": "direct", "protection": "referenced", "usageStatus": "referenced", "unusedSince": "2020-01-01T00:00:00Z"}}})
	}))
	defer server.Close()
	collector, err := New(Config{URL: server.URL, Enterprise: "e", Region: "r", Key: []byte(strings.Repeat("x", 32)), AllowHTTP: true, EnableRetirement: true})
	if err != nil {
		t.Fatal(err)
	}
	result, err := collector.Inventory(context.Background(), "uploads")
	if err != nil || len(result.Resources) != 1 {
		t.Fatal("upload inventory unavailable", err)
	}
	row := result.Resources[0]
	if row.SizeBytes != 17 || row.SizeKnown == nil || !*row.SizeKnown || row.Name != "应用.zip / 上传分片" {
		t.Fatal("measured upload metadata lost")
	}
	if row.Protection != "referenced" || row.UsageStatus != "referenced" {
		t.Fatal("positive upload reference lost")
	}
	if row.Selectable() || row.UnusedSince != nil || row.Retirement != nil || result.ReferencesComplete {
		t.Fatal("unfenced upload became deletable")
	}
	if _, err := collector.ReferenceInventory(context.Background(), "uploads"); err == nil {
		t.Fatal("upload chunks substituted for registry reference evidence")
	}
}

func TestUploadInventoryDeduplicatesOnlyIdenticalCrossPageResources(t *testing.T) {
	for _, changed := range []bool{false, true} {
		t.Run(strconv.FormatBool(changed), func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				cursor := 1
				size := int64(17)
				if r.URL.Query().Get("cursor") == "1" {
					cursor = 0
					if changed {
						size = 18
					}
				}
				json.NewEncoder(w).Encode(map[string]any{"enterprise": "e", "region": "r", "kind": "uploads", "cursor": cursor, "upper": 2, "referencesComplete": false, "failedScopes": []string{"upload_package_and_reference_inventory_incomplete"}, "resources": []any{map[string]any{"id": "upload-package:r:owned", "cluster": "r", "category": "uploads", "resourceType": "upload_package", "name": "上传包", "sizeBytes": size, "sizeKnown": true, "observed": true}}})
			}))
			defer server.Close()
			c, err := New(Config{URL: server.URL, Enterprise: "e", Region: "r", Key: []byte(strings.Repeat("x", 32)), AllowHTTP: true})
			if err != nil {
				t.Fatal(err)
			}
			result, err := c.Inventory(context.Background(), "uploads")
			if changed {
				if err == nil {
					t.Fatal("conflicting cross-page upload accepted")
				}
				return
			}
			if err != nil || len(result.Resources) != 1 || result.Resources[0].SizeBytes != 17 || result.Resources[0].Selectable() ||
				result.Resources[0].ArtifactID != "upload-event:r:owned" ||
				len(result.FailedScopes) != 1 || result.FailedScopes[0] != "upload_package_and_reference_inventory_incomplete" {
				t.Fatal("identical event discarded inventory or duplicated size", err)
			}
		})
	}
}

func TestExpiredUploadChunkTargetRequiresTwoStableObservations(t *testing.T) {
	now := time.Date(2026, 9, 20, 0, 0, 0, 0, time.UTC)
	expected := map[string]any{"session_id": "session", "event_id": "event", "state_fingerprint": strings.Repeat("b", 64), "storage_fingerprint": strings.Repeat("a", 64), "idle_days": 9}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]any{"enterprise": "e", "region": "r", "kind": "uploads", "cursor": 0, "upper": 1, "referencesComplete": false,
			"resources": []any{map[string]any{"id": "upload-chunks:r:session", "cluster": "r", "category": "uploads", "resourceType": "upload_chunks", "name": "app.zip / 上传分片", "sizeBytes": 17, "sizeKnown": true, "observed": true,
				"protection": "reference_unknown", "retirement": map[string]any{"protocol": 1, "kind": "upload_chunks", "rank": 1, "expected": expected}}}})
	}))
	defer server.Close()
	c, err := New(Config{URL: server.URL, Enterprise: "e", Region: "r", Key: []byte(strings.Repeat("x", 32)), AllowHTTP: true, EnableRetirement: true, ObservationFile: filepath.Join(t.TempDir(), "observations.json"), Now: func() time.Time { return now }})
	if err != nil {
		t.Fatal(err)
	}
	first, err := c.Inventory(context.Background(), "uploads")
	if err != nil || len(first.Resources) != 1 || first.Resources[0].Selectable() || !c.CanRetire("uploads") {
		t.Fatal("first observation granted deletion or target was unsupported", err)
	}
	now = now.Add(8 * 24 * time.Hour)
	second, err := c.Inventory(context.Background(), "uploads")
	if err != nil || second.Resources[0].Protection != "" || second.Resources[0].Retirement == nil || second.Resources[0].UnusedSince == nil {
		t.Fatal("stable expired chunks never produced policy evidence", err)
	}
	conflicting := second.Resources[0]
	conflicting.Retirement.Expected = json.RawMessage(`{"session_id":"different"}`)
	if _, valid := validTarget(conflicting); valid {
		t.Fatal("changed upload identity remained executable")
	}
}
