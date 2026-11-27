package resource

import (
	"context"
	"testing"

	kb "github.com/apecloud/kubeblocks/apis/apps/v1"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/testutil"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func TestLegacyKafkaVersionNameCannotBypassLayoutDiscovery(t *testing.T) {
	cv := &kb.ComponentVersion{ObjectMeta: metav1.ObjectMeta{Name: "kafka"}, Spec: kb.ComponentVersionSpec{Releases: []kb.ComponentVersionRelease{{Name: "legacy", ServiceVersion: "2.8.2"}}}}
	addons, err := NewService(testutil.NewFakeClient(cv)).GetAddons(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(addons) != 0 {
		t.Fatal("only kafka-combine releases with a complete KRaft layout may be exposed")
	}
}
