package registry

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestAcceptanceSeederOwnsNewPrefixAndCannotReplay(t *testing.T) {
	calls := 0
	manifests := map[string][]byte{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if !strings.HasPrefix(r.URL.Path, "/v2/rainbond-disk-acceptance/") || r.Method == http.MethodDelete {
			t.Error("outside owned creation scope")
		}
		if r.Method == http.MethodPost {
			w.Header().Set("Location", r.URL.Path+"owned-upload?_state=fixture-private-state")
			w.WriteHeader(202)
			return
		}
		if r.Method == http.MethodPut {
			digest := r.URL.Query().Get("digest")
			if strings.Contains(r.URL.Path, "/manifests/") {
				raw, _ := io.ReadAll(r.Body)
				digest = acceptanceDigest(raw)
				manifests[strings.TrimSuffix(r.URL.Path, "fixture")+digest] = raw
			} else {
				io.Copy(io.Discard, r.Body)
			}
			w.Header().Set("Docker-Content-Digest", digest)
			w.WriteHeader(201)
			return
		}
		if r.Method == http.MethodGet {
			if body, ok := manifests[r.URL.Path]; ok {
				w.Write(body)
				return
			}
			w.WriteHeader(404)
			return
		}
		t.Error("unexpected request", r.Method)
	}))
	defer server.Close()
	collector, err := New(Config{URL: server.URL, AllowHTTP: true})
	if err != nil {
		t.Fatal(err)
	}
	receipt := filepath.Join(t.TempDir(), "acceptance.json")
	result, err := collector.CreateAcceptanceFixture(context.Background(), receipt)
	if err != nil || len(result.Images) != 2 || result.Images[0].Repository == result.Images[1].Repository {
		t.Fatal("fixture not created", err)
	}
	if _, err := os.Stat(receipt); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(receipt + ".complete"); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(receipt)
	if err != nil || strings.Contains(string(raw), "fixture-private-state") {
		t.Fatal("upload token persisted in receipt")
	}
	before := calls
	if _, err := collector.CreateAcceptanceFixture(context.Background(), receipt); err == nil || calls != before {
		t.Fatal("existing receipt replayed writes")
	}
}

func TestAcceptanceReceiptTimesRequireCompleteOwnedEvidence(t *testing.T) {
	dir := t.TempDir()
	created := time.Now().UTC().Add(-8 * 24 * time.Hour).Truncate(time.Second)
	runID := strings.Repeat("a", 32)
	receipt := AcceptanceReceipt{Protocol: 1, RunID: runID, Registry: "http://registry.invalid", CreatedAt: created, Images: []AcceptanceImage{
		{Repository: "rainbond-disk-acceptance/" + runID + "/selected", Digest: "sha256:" + strings.Repeat("b", 64)},
		{Repository: "rainbond-disk-acceptance/" + runID + "/retained", Digest: "sha256:" + strings.Repeat("c", 64)},
	}}
	raw, err := json.Marshal(receipt)
	if err != nil {
		t.Fatal(err)
	}
	valid := filepath.Join(dir, "registry-acceptance-valid.json")
	if err := os.WriteFile(valid, raw, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(valid+".complete", []byte(acceptanceDigest(raw)+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "registry-acceptance-incomplete.json"), raw, 0600); err != nil {
		t.Fatal(err)
	}
	times := acceptanceReceiptTimes(dir, "http://registry.invalid", time.Now().UTC())
	if len(times) != 2 || !times[receipt.Images[0].Repository+"@"+receipt.Images[0].Digest].Equal(created) {
		t.Fatal("complete acceptance receipt was not bound", times)
	}
	if foreign := acceptanceReceiptTimes(dir, "http://other.invalid", time.Now().UTC()); len(foreign) != 0 {
		t.Fatal("foreign registry receipt was trusted", foreign)
	}
}

func TestAcceptanceSeederStopsWithoutReplayingOrFollowingForeignLocation(t *testing.T) {
	for _, scenario := range []string{"denied", "foreign", "server-failed", "receipt-blocked", "completion-exists"} {
		t.Run(scenario, func(t *testing.T) {
			calls := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				switch scenario {
				case "denied":
					w.WriteHeader(403)
				case "server-failed":
					w.WriteHeader(500)
				default:
					w.Header().Set("Location", "http://foreign.invalid"+r.URL.Path+"owned-upload?_state=fixture-private-state")
					w.WriteHeader(202)
				}
			}))
			defer server.Close()
			collector, err := New(Config{URL: server.URL, AllowHTTP: true})
			if err != nil {
				t.Fatal(err)
			}
			receipt := filepath.Join(t.TempDir(), "receipt.json")
			if scenario == "receipt-blocked" {
				receipt = filepath.Join(receipt, "missing", "receipt.json")
			}
			if scenario == "completion-exists" {
				if err := os.WriteFile(receipt+".complete", []byte("existing-owned-evidence"), 0600); err != nil {
					t.Fatal(err)
				}
			}
			if _, err := collector.CreateAcceptanceFixture(context.Background(), receipt); err == nil {
				t.Fatal("failed preparation or server request accepted")
			}
			expected := 1
			if scenario == "receipt-blocked" || scenario == "completion-exists" {
				expected = 0
			}
			if calls != expected {
				t.Fatal("unexpected mutation count", calls, expected)
			}
			if scenario != "completion-exists" {
				if _, err := os.Stat(receipt + ".complete"); !os.IsNotExist(err) {
					t.Fatal("failed fixture marked complete")
				}
			}
		})
	}
}
