package resource

import (
	"testing"

	kb "github.com/apecloud/kubeblocks/apis/apps/v1"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/engine"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func TestElasticsearchDiscoveryRequiresCombinedDefinition(t *testing.T) {
	profile := engine.Profiles["elasticsearch"]
	version := kb.ComponentVersion{Spec: kb.ComponentVersionSpec{CompatibilityRules: []kb.ComponentVersionCompatibilityRule{{
		CompDefs: []string{"^elasticsearch.*-8-"}, Releases: []string{"8.15.5"},
	}}}}
	definition := kb.ClusterDefinition{ObjectMeta: metav1.ObjectMeta{Name: "elasticsearch"}, Spec: kb.ClusterDefinitionSpec{Topologies: []kb.ClusterTopology{{
		Name: "mdit", Components: []kb.ClusterTopologyComponent{{Name: "mdit", CompDef: "^elasticsearch-"}},
	}}}}
	installed := []kb.ComponentDefinition{{ObjectMeta: metav1.ObjectMeta{Name: "elasticsearch-master-8-1.0.1"}}, {ObjectMeta: metav1.ObjectMeta{Name: "elasticsearch-data-8-1.0.1"}}}
	if layoutAvailable(profile, version, "8.15.5", installed, []kb.ClusterDefinition{definition}) {
		t.Fatal("dedicated master/data definitions cannot implement the combined mdit layout")
	}
	installed = append(installed, kb.ComponentDefinition{ObjectMeta: metav1.ObjectMeta{Name: "elasticsearch-8-1.0.1"}})
	if !layoutAvailable(profile, version, "8.15.5", installed, []kb.ClusterDefinition{definition}) {
		t.Fatal("the compatible combined definition should be advertised")
	}
}
