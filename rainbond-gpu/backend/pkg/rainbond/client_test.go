package rainbond

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestGetComponentMetadata(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/console/teams/default/apps/gr5ebd7a/detail" {
			t.Fatalf("unexpected request path %q", r.URL.Path)
		}
		if regionName := r.URL.Query().Get("region_name"); regionName != "rainbond" {
			t.Fatalf("unexpected region name %q", regionName)
		}
		if authorization := r.Header.Get("Authorization"); authorization != "GRJWT user-token" {
			t.Fatalf("unexpected authorization header %q", authorization)
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"code":200,"data":{"bean":{"service":{"service_id":"service-1","service_alias":"gr5ebd7a","service_cname":"demo-2048","group_name":"demo-app"}}}}`)
	}))
	t.Cleanup(server.Close)

	client := NewClient(server.URL)
	metadata, err := client.GetComponentMetadata(
		context.Background(),
		"GRJWT user-token",
		"rainbond",
		"default",
		"gr5ebd7a",
	)
	if err != nil {
		t.Fatalf("GetComponentMetadata returned error: %v", err)
	}
	if metadata.ServiceID != "service-1" || metadata.ComponentName != "demo-2048" || metadata.ApplicationName != "demo-app" {
		t.Fatalf("unexpected metadata: %#v", metadata)
	}
}

func TestGetComponentMetadataRejectsFailedConsoleResponse(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "forbidden", http.StatusForbidden)
	}))
	t.Cleanup(server.Close)

	client := NewClient(server.URL)
	if _, err := client.GetComponentMetadata(context.Background(), "GRJWT user-token", "rainbond", "default", "gr5ebd7a"); err == nil {
		t.Fatal("expected failed Console response to return an error")
	}
}

func TestGetTeamAliases(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/console/users/details" {
			t.Fatalf("unexpected request path %q", r.URL.Path)
		}
		if authorization := r.Header.Get("Authorization"); authorization != "GRJWT user-token" {
			t.Fatalf("unexpected authorization header %q", authorization)
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"code":200,"data":{"bean":{"teams":[{"team_id":"tenant-1","team_name":"default","team_alias":"admin 工作空间","namespace":"default"}]}}}`)
	}))
	t.Cleanup(server.Close)

	client := NewClient(server.URL)
	aliases, err := client.GetTeamAliases(context.Background(), "GRJWT user-token")
	if err != nil {
		t.Fatalf("GetTeamAliases returned error: %v", err)
	}
	for _, identity := range []string{"tenant-1", "default"} {
		if aliases[identity] != "admin 工作空间" {
			t.Fatalf("unexpected alias for %q: %q", identity, aliases[identity])
		}
	}
}
