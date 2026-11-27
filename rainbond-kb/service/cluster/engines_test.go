package cluster

import (
	"context"
	"testing"
	"time"

	kb "github.com/apecloud/kubeblocks/apis/apps/v1"
	ops "github.com/apecloud/kubeblocks/apis/operations/v1alpha1"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/engine"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/index"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/model"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/testutil"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/service/kbkit"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func TestKafkaConnectionDoesNotRequireAnAccount(t *testing.T) {
	cluster := &kb.Cluster{ObjectMeta: metav1.ObjectMeta{Name: "events", Namespace: "team", Labels: map[string]string{index.ServiceIDLabel: "svc", engine.TypeLabel: "kafka"}}, Spec: kb.ClusterSpec{ClusterDef: "kafka", ComponentSpecs: []kb.ClusterComponentSpec{{Name: "kafka-combine"}}}}
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	info, err := NewService(testutil.NewFakeClient(cluster)).GetConnectInfo(ctx, model.RBDService{ServiceID: "svc"})
	if err != nil || len(info) != 1 || info[0].AuthType != "none" || info[0].Host == "" || len(info[0].Ports) != 1 {
		t.Fatalf("unauthenticated Kafka must have usable discovery information: %#v %v", info, err)
	}
}

func TestKafkaRestartTargetsActualComponent(t *testing.T) {
	cluster := &kb.Cluster{ObjectMeta: metav1.ObjectMeta{Name: "events", Namespace: "team"}, Spec: kb.ClusterSpec{ClusterDef: "kafka", ComponentSpecs: []kb.ClusterComponentSpec{{Name: "kafka-combine"}}}}
	c := testutil.NewFakeClient(cluster)
	if err := kbkit.CreateLifecycleOpsRequest(context.Background(), c, cluster, ops.RestartType); err != nil {
		t.Fatal(err)
	}
	var requests ops.OpsRequestList
	if err := c.List(context.Background(), &requests); err != nil {
		t.Fatal(err)
	}
	if len(requests.Items) != 1 || requests.Items[0].Spec.RestartList[0].ComponentName != "kafka-combine" {
		t.Fatalf("wrong restart target: %#v", requests.Items)
	}
}

func TestRestorePreservesComponentOnlyEngineType(t *testing.T) {
	source := &kb.Cluster{ObjectMeta: metav1.ObjectMeta{Labels: map[string]string{engine.TypeLabel: "clickhouse"}}}
	restored := &kb.Cluster{ObjectMeta: metav1.ObjectMeta{Name: "restored", Namespace: "team"}, Spec: kb.ClusterSpec{ComponentSpecs: []kb.ClusterComponentSpec{{Name: "clickhouse", ComponentDef: "clickhouse-1.0.1"}}}}
	c := testutil.NewFakeClient(restored)
	if err := NewService(c).setRestoredEngineType(context.Background(), source, restored); err != nil {
		t.Fatal(err)
	}
	if kbkit.ClusterType(restored) != "clickhouse" {
		t.Fatal("restored component-only clusters must retain their logical type")
	}
}
