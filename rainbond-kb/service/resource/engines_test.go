package resource

import (
	"context"
	"testing"

	kb "github.com/apecloud/kubeblocks/apis/apps/v1"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/testutil"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func TestKafkaDiscoveryRequiresCompleteLayout(t *testing.T) {
	ctx := context.Background()
	cv := &kb.ComponentVersion{ObjectMeta: metav1.ObjectMeta{Name: "kafka-combine"}, Spec: kb.ComponentVersionSpec{Releases: []kb.ComponentVersionRelease{{Name: "3.3.2", ServiceVersion: "3.3.2"}}, CompatibilityRules: []kb.ComponentVersionCompatibilityRule{{CompDefs: []string{"kafka-combine"}, Releases: []string{"3.3.2"}}}}}
	c := testutil.NewFakeClient(cv)
	svc := NewService(c)
	addons, err := svc.GetAddons(ctx)
	if err != nil || len(addons) != 0 {
		t.Fatalf("incomplete Addon must not be offered: %v %v", addons, err)
	}
	cd := &kb.ClusterDefinition{ObjectMeta: metav1.ObjectMeta{Name: "kafka"}, Spec: kb.ClusterDefinitionSpec{Topologies: []kb.ClusterTopology{{Name: "combined", Components: []kb.ClusterTopologyComponent{{Name: "kafka-combine", CompDef: "kafka-combine"}}}}}}
	def := &kb.ComponentDefinition{ObjectMeta: metav1.ObjectMeta{Name: "kafka-combine-1.0.1"}}
	if err := c.Create(ctx, cd); err != nil {
		t.Fatal(err)
	}
	if err := c.Create(ctx, def); err != nil {
		t.Fatal(err)
	}
	addons, err = svc.GetAddons(ctx)
	if err != nil || len(addons) != 1 || addons[0].Type != "kafka" || len(addons[0].Version) != 1 {
		t.Fatalf("expected logical Kafka type with combined releases: %#v %v", addons, err)
	}
}
