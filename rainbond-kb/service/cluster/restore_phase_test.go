package cluster

import (
	"context"
	"testing"

	kb "github.com/apecloud/kubeblocks/apis/apps/v1"
	ops "github.com/apecloud/kubeblocks/apis/operations/v1alpha1"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/model"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/testutil"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func TestClusterDetailKeepsRestorePhaseSeparateFromRunningCluster(t *testing.T) {
	for _, phase := range []ops.OpsPhase{"", ops.OpsRunningPhase, ops.OpsFailedPhase, ops.OpsSucceedPhase} {
		cluster := testutil.NewMySQLCluster("restored", "team").WithServiceID("new").WithPhase(kb.RunningClusterPhase).Build()
		operation := &ops.OpsRequest{ObjectMeta: metav1.ObjectMeta{Name: "restore", Namespace: "team"}, Spec: ops.OpsRequestSpec{ClusterName: cluster.Name, Type: ops.RestoreType}, Status: ops.OpsRequestStatus{Phase: phase}}
		detail, err := NewService(testutil.NewFakeClient(cluster, operation)).GetClusterDetail(context.Background(), model.RBDService{ServiceID: "new"})
		if err != nil {
			t.Fatal(err)
		}
		expected := string(phase)
		if expected == "" {
			expected = "Pending"
		}
		if detail.RestorePhase != expected || detail.Basic.Status.Status != "running" {
			t.Fatalf("lost restore state: %#v", detail)
		}
	}
}
