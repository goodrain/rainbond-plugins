package resource

import (
	"context"
	"encoding/json"
	"os"
	"reflect"
	"sort"
	"testing"

	kb "github.com/apecloud/kubeblocks/apis/apps/v1"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/model"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/testutil"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"
)

func TestDatabaseDiscoveryPrefersCommonEngines(t *testing.T) {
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
		var header struct{ Kind string }
		if err := json.Unmarshal(raw, &header); err != nil {
			t.Fatal(err)
		}
		var object client.Object
		switch header.Kind {
		case "ComponentVersion":
			object = &kb.ComponentVersion{}
		case "ComponentDefinition":
			object = &kb.ComponentDefinition{}
		case "ClusterDefinition":
			object = &kb.ClusterDefinition{}
		default:
			t.Fatalf("unexpected fixture kind %q", header.Kind)
		}
		if err := json.Unmarshal(raw, object); err != nil {
			t.Fatal(err)
		}
		objects = append(objects, object)
	}
	for _, name := range []string{"rabbitmq", "postgresql", "redis", "mysql"} {
		objects = append(objects, displayOrderVersion(name))
	}
	assertDiscoveryOrder(t, objects, []string{
		"mysql", "redis", "postgresql", "mongodb", "rabbitmq",
		"kafka", "elasticsearch", "minio", "clickhouse",
	})
}

func TestDatabaseDiscoveryOrdersOnlyAvailableEngines(t *testing.T) {
	assertDiscoveryOrder(t, []client.Object{
		displayOrderVersion("rabbitmq"),
		displayOrderVersion("postgresql"),
		displayOrderVersion("mysql"),
		displayOrderVersion("etcd"),
		displayOrderVersion("mongodb"), // Its required layout is not installed.
	}, []string{"mysql", "postgresql", "rabbitmq"})
}

func TestAdditionalDatabaseTypesFollowPreferredEntries(t *testing.T) {
	addons := []*model.Addon{{Type: "future-z"}, {Type: "redis"}, {Type: "future-a"}}
	sort.Slice(addons, func(i, j int) bool { return databaseDisplayLess(addons[i], addons[j]) })
	got := []string{addons[0].Type, addons[1].Type, addons[2].Type}
	if want := []string{"redis", "future-a", "future-z"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("additional database order = %v, want %v", got, want)
	}
	if databaseDisplayLess(addons[0], addons[0]) {
		t.Fatal("identical database types must compare equal")
	}
}

func displayOrderVersion(name string) *kb.ComponentVersion {
	return &kb.ComponentVersion{
		ObjectMeta: metav1.ObjectMeta{Name: name},
		Spec: kb.ComponentVersionSpec{Releases: []kb.ComponentVersionRelease{{
			Name: "test-version", ServiceVersion: "test-version",
		}}},
	}
}

func assertDiscoveryOrder(t *testing.T, objects []client.Object, want []string) {
	t.Helper()
	addons, err := NewService(testutil.NewFakeClient(objects...)).GetAddons(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	got := make([]string, 0, len(addons))
	for _, addon := range addons {
		got = append(got, addon.Type)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("database discovery order = %v, want %v", got, want)
	}
}
