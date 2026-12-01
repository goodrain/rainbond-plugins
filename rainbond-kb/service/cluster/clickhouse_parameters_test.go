package cluster

import (
	"context"
	"encoding/json"
	"os"
	"testing"

	kb "github.com/apecloud/kubeblocks/apis/apps/v1"
	ops "github.com/apecloud/kubeblocks/apis/operations/v1alpha1"
	params "github.com/apecloud/kubeblocks/apis/parameters/v1alpha1"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/engine"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/index"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/model"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/testutil"
	core "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"
)

func clickhouseClient(t *testing.T) (client.Client, *kb.Cluster) {
	t.Helper()
	data, err := os.ReadFile("testdata/clickhouse-v1.0.1.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct{ Objects []json.RawMessage }
	if err := json.Unmarshal(data, &fixture); err != nil {
		t.Fatal(err)
	}
	var objects []client.Object
	for _, raw := range fixture.Objects {
		var meta struct{ Kind string }
		if err := json.Unmarshal(raw, &meta); err != nil {
			t.Fatal(err)
		}
		var object client.Object
		switch meta.Kind {
		case "ComponentDefinition":
			object = &kb.ComponentDefinition{}
		case "ParamConfigRenderer":
			object = &params.ParamConfigRenderer{}
		case "ParametersDefinition":
			object = &params.ParametersDefinition{}
		}
		if err := json.Unmarshal(raw, object); err != nil {
			t.Fatal(err)
		}
		objects = append(objects, object)
	}
	cluster := &kb.Cluster{ObjectMeta: metav1.ObjectMeta{Name: "analytics", Namespace: "team", Labels: map[string]string{engine.TypeLabel: "clickhouse", index.ServiceIDLabel: "svc"}}, Spec: kb.ClusterSpec{ComponentSpecs: []kb.ClusterComponentSpec{{Name: "clickhouse", ComponentDef: "clickhouse-1.0.1", ServiceVersion: "24.8.3"}}}}
	config := &core.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: "analytics-clickhouse-clickhouse-tpl", Namespace: "team"}, Data: map[string]string{"00_default_overrides.xml": "<clickhouse><max_connections>100</max_connections><http_port>8123</http_port></clickhouse>"}}
	users := &core.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: "analytics-clickhouse-clickhouse-user-tpl", Namespace: "team"}, Data: map[string]string{"user.xml": "<clickhouse><profiles><default><max_threads>8</max_threads><use_concurrency_control>1</use_concurrency_control></default></profiles></clickhouse>"}}
	return testutil.NewFakeClient(append(objects, cluster, config, users)...), cluster
}

func TestPublisherReviewClickHouseUserParameters(t *testing.T) {
	c, cluster := clickhouseClient(t)
	s := NewService(c)
	entries, err := s.getParametersFromConfigmap(context.Background(), cluster)
	if err != nil {
		t.Fatal(err)
	}
	names := map[string]bool{}
	for _, entry := range entries {
		names[entry.Name] = true
	}
	if !names["max_connections"] || !names["profiles.default.max_threads"] {
		t.Fatalf("expected server AND user parameters, got %v", names)
	}
	result, err := s.GetClusterParameter(context.Background(), model.ClusterParametersQuery{RBDService: model.RBDService{ServiceID: "svc"}})
	if err != nil {
		t.Fatal(err)
	}
	names = map[string]bool{}
	for _, p := range result.Items {
		names[p.Name] = true
		if p.Name == "profiles.default.max_threads" && p.Type != model.ParameterTypeInteger {
			t.Fatal("missing CUE integer constraint")
		}
	}
	if !names["max_connections"] || !names["profiles.default.max_threads"] || names["http_port"] {
		t.Fatalf("schema merge/immutable filtering wrong: %v", names)
	}
	changed, err := s.ChangeClusterParameter(context.Background(), model.ClusterParametersChange{RBDService: model.RBDService{ServiceID: "svc"}, Parameters: []model.ParameterEntry{{Name: "max_connections", Value: 200}, {Name: "profiles.default.max_threads", Value: 12}, {Name: "profiles.default.use_concurrency_control", Value: 9}, {Name: "http_port", Value: 80}}})
	if err != nil {
		t.Fatal(err)
	}
	if len(changed.Applied) != 2 || len(changed.Invalids) != 2 {
		t.Fatalf("validation mismatch: %#v", changed)
	}
	var requests ops.OpsRequestList
	if err := c.List(context.Background(), &requests); err != nil {
		t.Fatal(err)
	}
	if len(requests.Items) != 1 {
		t.Fatal("missing reconfiguration")
	}
	r := requests.Items[0].Spec.Reconfigures[0]
	if r.ComponentName != "clickhouse" || r.Parameters[0].Key != "clickhouse.max_connections" || r.Parameters[1].Key != "clickhouse.profiles.default.max_threads" {
		t.Fatalf("wrong OpsRequest target or paths: %#v", r)
	}
}

func TestClickHouseConfigurationMissingAndForeignKeys(t *testing.T) {
	c, _ := clickhouseClient(t)
	s := NewService(c)
	var users core.ConfigMap
	key := client.ObjectKey{Name: "analytics-clickhouse-clickhouse-user-tpl", Namespace: "team"}
	if err := c.Get(context.Background(), key, &users); err != nil {
		t.Fatal(err)
	}
	if err := c.Delete(context.Background(), &users); err != nil {
		t.Fatal(err)
	}
	if _, err := s.GetClusterParameter(context.Background(), model.ClusterParametersQuery{RBDService: model.RBDService{ServiceID: "svc"}}); err == nil {
		t.Fatal("missing user file must not produce a partial success")
	}
	users.ResourceVersion = ""
	users.Data["user.xml"] = "<clickhouse><profiles><default><max_threads>8</max_threads><unrecognized>1</unrecognized></default></profiles></clickhouse>"
	if err := c.Create(context.Background(), &users); err != nil {
		t.Fatal(err)
	}
	result, err := s.GetClusterParameter(context.Background(), model.ClusterParametersQuery{RBDService: model.RBDService{ServiceID: "svc"}})
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range result.Items {
		if entry.Name == "profiles.default.unrecognized" {
			t.Fatal("unconstrained field offered for modification")
		}
	}
}

func TestClickHouseRejectsIncompleteParameterMetadata(t *testing.T) {
	for _, mode := range []string{"no-schema", "invalid-cue", "missing-definition", "unbound-file", "malformed-xml", "duplicate-file"} {
		t.Run(mode, func(t *testing.T) {
			c, cluster := clickhouseClient(t)
			var pd params.ParametersDefinition
			if err := c.Get(context.Background(), client.ObjectKey{Name: "clickhouse-user-pd"}, &pd); err != nil {
				t.Fatal(err)
			}
			switch mode {
			case "no-schema":
				pd.Spec.ParametersSchema = nil
			case "invalid-cue":
				pd.Spec.ParametersSchema.CUE = "broken: ["
			case "missing-definition":
				pd.Spec.ParametersSchema.TopLevelKey = "missing"
			case "unbound-file":
				pd.Spec.FileName = "unbound.xml"
			case "malformed-xml", "duplicate-file":
				var cm core.ConfigMap
				name := "analytics-clickhouse-clickhouse-user-tpl"
				if mode == "duplicate-file" {
					name = "analytics-clickhouse-clickhouse-tpl"
				}
				if err := c.Get(context.Background(), client.ObjectKey{Name: name, Namespace: "team"}, &cm); err != nil {
					t.Fatal(err)
				}
				cm.Data["user.xml"] = "<broken>"
				if err := c.Update(context.Background(), &cm); err != nil {
					t.Fatal(err)
				}
			}
			if err := c.Update(context.Background(), &pd); err != nil {
				t.Fatal(err)
			}
			if _, err := NewService(c).clickhouseParameters(context.Background(), cluster); err == nil {
				t.Fatal("incomplete or ambiguous metadata must not expose editable parameters")
			}
		})
	}
}
