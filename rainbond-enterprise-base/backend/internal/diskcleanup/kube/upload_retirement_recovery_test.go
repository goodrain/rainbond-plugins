package kube

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/access"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/business"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

func TestUploadRetirementRecoveryReadsStableOriginalOperation(t *testing.T) {
	key := []byte("test-only-key-material-for-retirement")
	state := "deleted"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		digest := sha256.Sum256(body)
		payload := "cleanup-retirement-inspect-v1\nPOST\n" + r.URL.RequestURI() + "\ne\nr\n" + r.Header.Get("X-Cleanup-Inspection-Time") + "\n" + hex.EncodeToString(digest[:])
		mac := hmac.New(sha256.New, key)
		mac.Write([]byte(payload))
		if r.URL.Path != "/console/cleanup/internal/inspect/e/r" || r.Header.Get("X-Cleanup-Inspection-Signature") != hex.EncodeToString(mac.Sum(nil)) {
			t.Fatal("wrong recovery request")
		}
		var command struct {
			Operation string `json:"operationId"`
		}
		json.Unmarshal(body, &command)
		if command.Operation != retirementOperationID("task", "upload-chunks:r:session") {
			t.Fatal("unstable operation identity", command.Operation)
		}
		json.NewEncoder(w).Encode(map[string]string{"operationId": command.Operation, "state": state})
	}))
	defer server.Close()
	p := &Provider{region: "r"}
	if err := p.ConfigureBusiness(business.Config{URL: server.URL, Enterprise: "e", Region: "r", Key: key, AllowHTTP: true, EnableRetirement: true}); err != nil {
		t.Fatal(err)
	}
	expected, _ := json.Marshal(map[string]any{"session_id": "session", "event_id": "event", "state_fingerprint": strings.Repeat("b", 64), "storage_fingerprint": strings.Repeat("a", 64), "idle_days": 9})
	resource := cleanup.Resource{ID: "upload-chunks:r:session", Cluster: "r", Category: "uploads", ResourceType: "upload_chunks", Observed: true, Retirement: &cleanup.RecordRetirement{Protocol: 1, Kind: "upload_chunks", Rank: 1, Expected: expected}}
	if !p.CanReconcileResource("r", "task", resource) {
		t.Fatal("saved upload target cannot recover")
	}
	ctx := access.WithPrincipal(context.Background(), access.Principal{Actor: "7", Enterprise: "e", Region: "r"})
	if result := p.ReconcileResource(ctx, "r", "task", resource); result.State != "deleted" {
		t.Fatal(result)
	}
	state = "present"
	if result := p.ReconcileResource(ctx, "r", "task", resource); result.State != "failed" {
		t.Fatal(result)
	}
	verification := p.VerifyTaskResource(ctx, "r", "task", resource)
	if verification.State != "present" || verification.ResourceID != resource.ID {
		t.Fatal(verification)
	}
}
