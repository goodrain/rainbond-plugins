package cluster

import (
	"context"
	"testing"

	kb "github.com/apecloud/kubeblocks/apis/apps/v1"
	ops "github.com/apecloud/kubeblocks/apis/operations/v1alpha1"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/index"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/model"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/testutil"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/service/registry"
)

func TestUnsupportedMinIOScalingCreatesNoOperations(t *testing.T) {
	input := model.ClusterInput{ClusterInfo: model.ClusterInfo{Name: "objects", Namespace: "team", Type: "minio", Version: "2024.6.29", StorageClass: "standard"}, ClusterResource: model.ClusterResource{CPU: "1", Memory: "2Gi", Storage: "20Gi", Replicas: 4}}
	cluster, err := registry.Cluster["minio"].Builder.BuildCluster(input)
	if err != nil {
		t.Fatal(err)
	}
	cluster.Labels[index.ServiceIDLabel] = "svc"
	cluster.Status.Phase = kb.RunningClusterPhase
	c := testutil.NewFakeClient(cluster)
	for _, resource := range []model.ClusterResource{
		{CPU: "2", Memory: "2Gi", Storage: "20Gi", Replicas: 2},
		{CPU: "2", Memory: "2Gi", Storage: "30Gi", Replicas: 4},
	} {
		if err := NewService(c).ExpansionCluster(context.Background(), model.ExpansionInput{RBDService: model.RBDService{ServiceID: "svc"}, ClusterResource: resource}); err == nil {
			t.Fatal("unsupported operation accepted")
		}
	}
	var operations ops.OpsRequestList
	if err := c.List(context.Background(), &operations); err != nil {
		t.Fatal(err)
	}
	if len(operations.Items) != 0 {
		t.Fatal("partial operations created before validating complete input")
	}
}

func TestMongoDBVolumeExpansionRequiresExpandableStorage(t *testing.T) {
	for _, allow := range []bool{false, true} {
		input := model.ClusterInput{ClusterInfo: model.ClusterInfo{Name: "documents", Namespace: "team", Type: "mongodb", Version: "8.0.8", StorageClass: "standard"}, ClusterResource: model.ClusterResource{CPU: "1", Memory: "2Gi", Storage: "20Gi", Replicas: 3}}
		cluster, err := registry.Cluster["mongodb"].Builder.BuildCluster(input)
		if err != nil {
			t.Fatal(err)
		}
		cluster.Labels[index.ServiceIDLabel] = "svc"
		cluster.Status.Phase = kb.RunningClusterPhase
		sc := testutil.NewStorageClassBuilder("standard").WithAllowVolumeExpansion(allow).Build()
		c := testutil.NewFakeClient(cluster, sc)
		err = NewService(c).ExpansionCluster(context.Background(), model.ExpansionInput{RBDService: model.RBDService{ServiceID: "svc"}, ClusterResource: model.ClusterResource{CPU: "1", Memory: "2Gi", Storage: "30Gi", Replicas: 3}})
		if (err == nil) != allow {
			t.Fatalf("incorrect StorageClass handling: allow=%v error=%v", allow, err)
		}
		var operations ops.OpsRequestList
		if err := c.List(context.Background(), &operations); err != nil {
			t.Fatal(err)
		}
		if allow && (len(operations.Items) != 1 || operations.Items[0].Spec.VolumeExpansionList[0].ComponentName != "mongodb") {
			t.Fatal("volume expansion did not target the MongoDB component")
		}
		if !allow && len(operations.Items) != 0 {
			t.Fatal("operation created for a non-expandable StorageClass")
		}
	}
}
