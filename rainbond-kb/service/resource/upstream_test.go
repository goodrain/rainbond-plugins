package resource

import (
	"context"
	"encoding/json"
	"os"
	"testing"

	kb "github.com/apecloud/kubeblocks/apis/apps/v1"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/model"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/testutil"
	"sigs.k8s.io/controller-runtime/pkg/client"
)

func TestOfficialAddonLayoutsAndVersions(t *testing.T) {
	data, err := os.ReadFile("testdata/addons-v1.0.1.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Objects []json.RawMessage `json:"objects"`
	}
	if err := json.Unmarshal(data, &fixture); err != nil {
		t.Fatal(err)
	}
	var objects []client.Object
	for _, raw := range fixture.Objects {
		var meta struct {
			Kind string `json:"kind"`
		}
		if err := json.Unmarshal(raw, &meta); err != nil {
			t.Fatal(err)
		}
		var object client.Object
		switch meta.Kind {
		case "ComponentVersion":
			object = &kb.ComponentVersion{}
		case "ComponentDefinition":
			object = &kb.ComponentDefinition{}
		case "ClusterDefinition":
			object = &kb.ClusterDefinition{}
		default:
			t.Fatalf("unexpected fixture kind %s", meta.Kind)
		}
		if err := json.Unmarshal(raw, object); err != nil {
			t.Fatal(err)
		}
		objects = append(objects, object)
	}
	c := testutil.NewFakeClient(objects...)
	addons, err := NewService(c).GetAddons(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	expected := map[string]int{"mongodb": 5, "kafka": 1, "elasticsearch": 6, "minio": 1, "clickhouse": 5}
	if len(addons) != len(expected) {
		t.Fatalf("expected all five official layouts, got %d", len(addons))
	}
	for _, addon := range addons {
		if len(addon.Version) != expected[addon.Type] || addon.Profile == nil {
			t.Fatalf("incorrect versions or capabilities for %s: %v", addon.Type, addon.Version)
		}
		if err := ValidateEngineInput(context.Background(), c, model.ClusterInput{ClusterInfo: model.ClusterInfo{Type: addon.Type, Version: addon.Version[0]}}); err != nil {
			t.Fatal(err)
		}
	}
	if err := ValidateEngineInput(context.Background(), c, model.ClusterInput{ClusterInfo: model.ClusterInfo{Type: "kafka", Version: "2.8.2"}}); err == nil {
		t.Fatal("uninstalled KRaft version accepted")
	}
}
