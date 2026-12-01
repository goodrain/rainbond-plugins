package kbkit_test

import (
	"context"
	"testing"

	kb "github.com/apecloud/kubeblocks/apis/apps/v1"
	ops "github.com/apecloud/kubeblocks/apis/operations/v1alpha1"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/engine"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/testutil"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/service/kbkit"
	"github.com/stretchr/testify/require"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/utils/ptr"
	"sigs.k8s.io/controller-runtime/pkg/client"
)

func TestRepeatedLifecycleKeepsAcceptedOperation(t *testing.T) {
	for _, operation := range []ops.OpsType{ops.StartType, ops.StopType, ops.RestartType} {
		t.Run(string(operation), func(t *testing.T) {
			ctx := context.Background()
			cluster := &kb.Cluster{ObjectMeta: metav1.ObjectMeta{Name: "minio", Namespace: "team", Labels: map[string]string{engine.TypeLabel: "minio"}}, Spec: kb.ClusterSpec{ComponentSpecs: []kb.ClusterComponentSpec{{Name: "minio", Replicas: 4}}}}
			accepted := testutil.NewOpsRequestBuilder("accepted", "team").WithClusterName("minio").WithInstanceLabel("minio").WithType(operation).WithPhase(ops.OpsRunningPhase).Build()
			accepted.Spec.TimeoutSeconds = ptr.To(int32(600))
			c := testutil.NewFakeClientWithIndexes()
			require.NoError(t, c.Create(ctx, accepted))
			require.NoError(t, kbkit.CreateLifecycleOpsRequest(ctx, c, cluster, operation))
			var list ops.OpsRequestList
			require.NoError(t, c.List(ctx, &list, client.InNamespace("team")))
			require.Len(t, list.Items, 1, "a repeated request must reuse the accepted lifecycle operation")
			require.Equal(t, int32(600), *list.Items[0].Spec.TimeoutSeconds, "retries must not shorten the accepted operation to a one-second timeout")
			require.False(t, list.Items[0].Spec.Cancel)
		})
	}
}
