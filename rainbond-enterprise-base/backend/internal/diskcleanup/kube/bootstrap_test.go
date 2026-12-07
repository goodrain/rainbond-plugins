package kube

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestGatewayBootstrapCreatesOnceAndPreservesKey(t *testing.T) {
	var stored gatewaySecret
	creates := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			creates++
			if r.Header.Get("Content-Type") != "application/json" {
				t.Error("incorrect create content type")
			}
			_ = json.NewDecoder(r.Body).Decode(&stored)
			w.WriteHeader(http.StatusCreated)
		} else if stored.Metadata.Name == "" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_ = json.NewEncoder(w).Encode(stored)
	}))
	defer server.Close()
	p := &Provider{region: "r", endpoint: server.URL, client: server.Client()}
	first, err := p.EnsureGateway(context.Background(), "plugins", "enterprise")
	if err != nil || len(first) < 32 {
		t.Fatalf("bootstrap failed: %v", err)
	}
	second, err := p.EnsureGateway(context.Background(), "plugins", "enterprise")
	if err != nil || string(first) != string(second) || creates != 1 {
		t.Fatal("bootstrap rotated key")
	}
	if _, err = p.EnsureGateway(context.Background(), "plugins", "other"); err == nil {
		t.Fatal("foreign enterprise accepted")
	}
}

func TestGatewayBootstrapDoesNotCreateOnForbidden(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			t.Error("created after denied read")
		}
		w.WriteHeader(http.StatusForbidden)
	}))
	defer server.Close()
	p := &Provider{region: "r", endpoint: server.URL, client: server.Client()}
	if _, err := p.EnsureGateway(context.Background(), "plugins", "enterprise"); err == nil {
		t.Fatal("denied bootstrap succeeded")
	}
}

func TestGatewayBootstrapReusesConcurrentWinner(t *testing.T) {
	reads := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			w.WriteHeader(http.StatusConflict)
			return
		}
		reads++
		if reads == 1 {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		var secret gatewaySecret
		secret.Metadata.Name, secret.Metadata.Namespace = GatewaySecretName, "plugins"
		secret.Metadata.Annotations = map[string]string{"cleanup.rainbond.io/enterprise": "enterprise", "cleanup.rainbond.io/region": "r"}
		secret.Data = map[string][]byte{"key": []byte("test-only-concurrent-existing-key-value")}
		_ = json.NewEncoder(w).Encode(secret)
	}))
	defer server.Close()
	p := &Provider{region: "r", endpoint: server.URL, client: server.Client()}
	key, err := p.EnsureGateway(context.Background(), "plugins", "enterprise")
	if err != nil || string(key) != "test-only-concurrent-existing-key-value" || reads != 2 {
		t.Fatal("concurrent key was not reused")
	}
}

func TestGatewayBootstrapMigratesLegacyKey(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		var secret gatewaySecret
		_ = json.NewDecoder(r.Body).Decode(&secret)
		w.WriteHeader(http.StatusCreated)
		_ = json.NewEncoder(w).Encode(secret)
	}))
	defer server.Close()
	p := &Provider{region: "r", endpoint: server.URL, client: server.Client()}
	legacy := []byte("test-only-existing-legacy-key-material")
	key, err := p.EnsureGateway(context.Background(), "plugins", "enterprise", legacy)
	if err != nil || string(key) != string(legacy) {
		t.Fatal("legacy key rotated")
	}
}
