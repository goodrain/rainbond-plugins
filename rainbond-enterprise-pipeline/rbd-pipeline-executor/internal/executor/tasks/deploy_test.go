package tasks

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/sirupsen/logrus"
)

func TestDeployExecutorKeepsLocalAndCloudTemplatesWithSameIDDistinct(t *testing.T) {
	var mu sync.Mutex
	var requests []map[string]interface{}
	var sources []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/openapi/v1/teams/team-id/regions/test-region/app-model/smart-deploy" {
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		if r.Header.Get("Content-Type") != "application/json" {
			t.Errorf("unexpected content type: %q", r.Header.Get("Content-Type"))
		}
		var body map[string]interface{}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Errorf("failed to decode request: %v", err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		// Match the Console contract: market_name, rather than the legacy
		// install_from_cloud flag, selects the cloud market.
		source := "local"
		if market, _ := body["market_name"].(string); strings.TrimSpace(market) != "" {
			source = "cloud:" + market
		}
		mu.Lock()
		requests = append(requests, body)
		sources = append(sources, source)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"code":200,"msg":"success","bean":{"action":"install","template_id":"shared-template-id","template_version":"1.0"}}`)
	}))
	t.Cleanup(server.Close)
	t.Setenv("RAINBOND_API_URL", server.URL)
	t.Setenv("RAINBOND_API_TOKEN", "test-only-api-token")
	logger := logrus.New()
	logger.SetOutput(io.Discard)
	executor := NewDeployExecutor(NewTaskConfig(logger))
	for _, config := range []map[string]interface{}{
		{"team_id": "team-id", "region_name": "test-region", "app_name": "local-app", "template_id": "shared-template-id", "install_from_cloud": false},
		{"team_id": "team-id", "region_name": "test-region", "app_name": "cloud-app", "template_id": "shared-template-id", "install_from_cloud": true, "market_name": "RainbondMarket"},
		{"team_id": "team-id", "region_name": "test-region", "app_name": "legacy-local-app", "template_id": "shared-template-id"},
	} {
		if err := executor.Execute(context.Background(), config); err != nil {
			t.Fatalf("valid source config failed: %v", err)
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if len(requests) != 3 {
		t.Fatalf("expected one request per task, got %d", len(requests))
	}
	if sources[0] != "local" || sources[1] != "cloud:RainbondMarket" || sources[2] != "local" {
		t.Fatalf("local/cloud source identity was changed: %v", sources)
	}
	if requests[1]["market_name"] != "RainbondMarket" || requests[1]["install_from_cloud"] != true {
		t.Fatalf("cloud market metadata missing: %#v", requests[1])
	}
	if requests[0]["market_name"] != nil && requests[0]["market_name"] != "" {
		t.Fatalf("local config acquired a market: %#v", requests[0])
	}
	if requests[0]["template_id"] != requests[1]["template_id"] {
		t.Fatal("test must exercise identical local/cloud template IDs")
	}
}

func TestDeployExecutorRejectsAmbiguousMarketBeforeRequest(t *testing.T) {
	for _, test := range []struct {
		name   string
		cloud  bool
		market interface{}
	}{
		{name: "cloud without market", cloud: true},
		{name: "cloud with blank market", cloud: true, market: " \t "},
		{name: "local with cloud market", cloud: false, market: "RainbondMarket"},
	} {
		t.Run(test.name, func(t *testing.T) {
			var mu sync.Mutex
			calls := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				mu.Lock()
				calls++
				mu.Unlock()
				_, _ = io.WriteString(w, `{"code":200,"bean":{"action":"install"}}`)
			}))
			t.Cleanup(server.Close)
			t.Setenv("RAINBOND_API_URL", server.URL)
			t.Setenv("RAINBOND_API_TOKEN", "test-only-api-token")
			logger := logrus.New()
			logger.SetOutput(io.Discard)
			config := map[string]interface{}{"team_id": "team-id", "region_name": "test-region", "app_name": "test-app", "template_id": "shared-template-id", "install_from_cloud": test.cloud}
			if test.market != nil {
				config["market_name"] = test.market
			}
			err := NewDeployExecutor(NewTaskConfig(logger)).Execute(context.Background(), config)
			if err == nil || !strings.Contains(err.Error(), "market_name") {
				t.Fatalf("ambiguous market must fail explicitly: %v", err)
			}
			mu.Lock()
			defer mu.Unlock()
			if calls != 0 {
				t.Fatalf("invalid source must not reach deployment endpoint, got %d requests", calls)
			}
		})
	}
}
