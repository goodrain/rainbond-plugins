package registry_test

import (
	"testing"

	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/model"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/service/registry"
)

func TestNewEngineRejectsInvalidCreationInput(t *testing.T) {
	valid := model.ClusterInput{ClusterInfo: model.ClusterInfo{Name: "events", Type: "kafka", Version: "3.3.2"}, ClusterResource: model.ClusterResource{CPU: "1", Memory: "2Gi", Storage: "20Gi", Replicas: 3}}
	for _, change := range []func(*model.ClusterInput){
		func(v *model.ClusterInput) { v.Topology = "separated" },
		func(v *model.ClusterInput) { v.BackupRepo = "repo" },
		func(v *model.ClusterInput) { v.CPU = "invalid" },
		func(v *model.ClusterInput) { v.CPU = "0" },
	} {
		input := valid
		change(&input)
		if _, err := registry.Cluster["kafka"].Builder.BuildCluster(input); err == nil {
			t.Fatal("invalid input accepted")
		}
	}
}
