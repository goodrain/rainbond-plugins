package builder

import (
	"testing"

	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/index"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/model"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	kbappsv1 "github.com/apecloud/kubeblocks/apis/apps/v1"
)

func TestBuilderBuildClusterAddsRainbondResourceLabels(t *testing.T) {
	input := newTestClusterInput("mysql")

	cluster, err := (&Builder{}).BuildCluster(input)

	require.NoError(t, err)
	require.Len(t, cluster.Spec.ComponentSpecs, 1)
	assertRainbondComponentLabels(t, cluster.Spec.ComponentSpecs[0], input.RBDService)
}

func TestRedisBuildClusterAddsRainbondResourceLabelsToAllComponents(t *testing.T) {
	input := newTestClusterInput("redis")

	cluster, err := (&Redis{}).BuildCluster(input)

	require.NoError(t, err)
	require.Len(t, cluster.Spec.ComponentSpecs, 2)
	for _, component := range cluster.Spec.ComponentSpecs {
		assertRainbondComponentLabels(t, component, input.RBDService)
	}
}

func TestPostgreSQLBuildClusterPreservesPatroniScopeAndAddsRainbondResourceLabels(t *testing.T) {
	input := newTestClusterInput("postgresql")

	cluster, err := (&PostgreSQL{}).BuildCluster(input)

	require.NoError(t, err)
	require.Len(t, cluster.Spec.ComponentSpecs, 1)

	component := cluster.Spec.ComponentSpecs[0]
	assertRainbondComponentLabels(t, component, input.RBDService)
	assert.Equal(t, cluster.Name+"-postgresql", component.Labels["apps.kubeblocks.postgres.patroni/scope"])
}

func newTestClusterInput(clusterType string) model.ClusterInput {
	return model.ClusterInput{
		ClusterInfo: model.ClusterInfo{
			Name:              "test-db",
			Namespace:         "default",
			Type:              clusterType,
			Version:           "8.0",
			StorageClass:      "standard",
			TerminationPolicy: kbappsv1.Delete,
		},
		ClusterResource: model.ClusterResource{
			CPU:      "500m",
			Memory:   "1Gi",
			Storage:  "10Gi",
			Replicas: 1,
		},
		RBDService: model.RBDService{
			ServiceID: "test-service-id",
			AppID:     "test-app-id",
		},
	}
}

func assertRainbondComponentLabels(t *testing.T, component kbappsv1.ClusterComponentSpec, rbdService model.RBDService) {
	t.Helper()

	require.NotNil(t, component.Labels)
	assert.Equal(t, "Rainbond", component.Labels["creator"])
	assert.Equal(t, rbdService.ServiceID, component.Labels[index.ServiceIDLabel])
	assert.Equal(t, rbdService.AppID, component.Labels[index.AppIDLabel])
}
