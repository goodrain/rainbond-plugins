package registry

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

type observationRoundTrip func(*http.Request) (*http.Response, error)

func (f observationRoundTrip) RoundTrip(request *http.Request) (*http.Response, error) {
	return f(request)
}

func TestCoordinatedStorageObservationUsesCorePermitAndExactMeasurement(t *testing.T) {
	fingerprint := strings.Repeat("a", 64)
	permit := "short-lived-observation"
	coreTransport := observationRoundTrip(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path != "/v2/cleanup/stores/store/observation-permit" || r.Method != http.MethodPost || r.Header.Get("Authorization") != "Token fixture" {
			t.Fatal("wrong Core observation request", r.URL.Path)
		}
		var body map[string]string
		json.NewDecoder(r.Body).Decode(&body)
		if len(body) != 1 || body["generation"] != "one" {
			t.Fatal("wrong observation binding", body)
		}
		payload, _ := json.Marshal(map[string]any{"bean": map[string]any{"protocol": 1, "permit": permit, "binding_fingerprint": fingerprint}})
		return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(payload)), Header: http.Header{}}, nil
	})
	registryTransport := observationRoundTrip(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path != "/storagez" || r.Method != http.MethodGet || r.Header.Get("X-Rainbond-Storage-Observation") != permit || r.Header.Get("Authorization") != "" {
			t.Fatal("wrong sidecar observation request")
		}
		body, _ := json.Marshal(map[string]any{
			"protocol": 1, "storage_id": "store", "generation": "one", "binding_fingerprint": fingerprint,
			"filesystem_id": "filesystem", "observed_at": time.Now().UTC(), "total_bytes": 1000,
			"free_bytes": 400, "available_bytes": 300, "total_inodes": 100, "free_inodes": 25,
		})
		return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(body)), Header: http.Header{}}, nil
	})
	fence, err := NewCoordinatedDeletionFence(CoordinatedDeletionConfig{Endpoint: "http://127.0.0.1:18080", Token: "fixture", StorageID: "store", Generation: "one", RegistryURL: "http://127.0.0.1:18081", AllowHTTP: true, VerifyReferences: func(context.Context, cleanup.Resource) error { return nil }})
	if err != nil {
		t.Fatal(err)
	}
	fence.client.Transport = coreTransport
	fence.registryClient.Transport = registryTransport
	observation, err := fence.StorageObservation(context.Background())
	if err != nil || observation.Status != "ready" || observation.CapacityBytes == nil || *observation.CapacityBytes != 1000 || observation.UsedBytes == nil || *observation.UsedBytes != 600 || observation.AvailableBytes == nil || *observation.AvailableBytes != 300 || observation.TotalInodes == nil || *observation.TotalInodes != 100 || observation.FreeInodes == nil || *observation.FreeInodes != 25 {
		t.Fatal(observation, err)
	}
}
