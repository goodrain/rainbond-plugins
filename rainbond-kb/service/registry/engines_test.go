package registry_test

import (
	"testing"

	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/model"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/service/kbkit"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/service/registry"
)

func TestAdditionalEngineClusters(t *testing.T) {
	for _, tc := range []struct {
		engine, version, topology, component string
		replicas                             int32
		port                                 int
	}{
		{"mongodb", "8.0.8", "replicaset", "mongodb", 3, 27017},
		{"kafka", "3.3.2", "combined", "kafka-combine", 3, 9092},
		{"elasticsearch", "8.15.5", "mdit", "mdit", 3, 9200},
		{"minio", "2024.6.29", "", "minio", 4, 9000},
		{"clickhouse", "24.8.3", "", "clickhouse", 1, 9000},
	} {
		t.Run(tc.engine, func(t *testing.T) {
			a, ok := registry.Cluster[tc.engine]
			if !ok {
				t.Fatalf("missing adapter for %s", tc.engine)
			}
			input := model.ClusterInput{ClusterInfo: model.ClusterInfo{Name: "orders", Namespace: "team", Type: tc.engine, Version: tc.version, StorageClass: "standard"}, ClusterResource: model.ClusterResource{CPU: "1", Memory: "2Gi", Storage: "20Gi", Replicas: tc.replicas}, RBDService: model.RBDService{ServiceID: "service-test"}}
			cluster, err := a.Builder.BuildCluster(input)
			if err != nil {
				t.Fatal(err)
			}
			if kbkit.ClusterType(cluster) != tc.engine || cluster.Spec.Topology != tc.topology || cluster.Spec.ComponentSpecs[0].Name != tc.component {
				t.Fatalf("incorrect engine layout: %#v", cluster.Spec)
			}
			if a.Coordinator.TargetPort() != tc.port {
				t.Fatal("incorrect client port")
			}
			if tc.engine == "minio" && (cluster.Spec.ClusterDef != "" || cluster.Spec.ComponentSpecs[0].ComponentDef != "minio") {
				t.Fatal("MinIO must use a ComponentDefinition without a ClusterDefinition")
			}
			if tc.engine == "clickhouse" && (cluster.Spec.ClusterDef != "" || cluster.Spec.ComponentSpecs[0].ComponentDef != "clickhouse-1") {
				t.Fatal("standalone ClickHouse must use its data ComponentDefinition, without the sharding topology or Keeper")
			}
			if tc.engine == "kafka" && len(cluster.Spec.ComponentSpecs[0].VolumeClaimTemplates) != 2 {
				t.Fatal("KRaft needs data and metadata volumes")
			}
			input.Replicas = 2
			if _, err := a.Builder.BuildCluster(input); err == nil {
				t.Fatal("unsafe replica count accepted")
			}
		})
	}
}
