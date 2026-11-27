package cluster

import (
	"context"
	"fmt"

	kb "github.com/apecloud/kubeblocks/apis/apps/v1"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/engine"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/model"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/service/kbkit"
	corev1 "k8s.io/api/core/v1"
	storagev1 "k8s.io/api/storage/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"
)

// Validate all restrictions before creating any operation, including when CPU
// and an unsupported disk/replica change are submitted in the same request.
func (s *Service) validateEngineExpansion(ctx context.Context, cluster *kb.Cluster, input model.ExpansionInput, desired *model.ParsedResources) error {
	p, ok := engine.Profiles[kbkit.ClusterType(cluster)]
	if !ok {
		return nil
	}
	if len(cluster.Spec.ComponentSpecs) != 1 || cluster.Spec.ComponentSpecs[0].Name != p.Component {
		return fmt.Errorf("unsupported %s component layout", p.Type)
	}
	if err := p.ValidateReplicas(input.Replicas); err != nil {
		return err
	}
	current := cluster.Spec.ComponentSpecs[0]
	if desired.CPU.Sign() <= 0 || desired.Memory.Sign() <= 0 || desired.Storage.Sign() <= 0 {
		return fmt.Errorf("resources must be positive")
	}
	if input.Replicas != current.Replicas && !p.Capabilities.HorizontalScaling {
		return fmt.Errorf("%s topology does not support horizontal scaling", p.Type)
	}
	if input.Replicas < current.Replicas && !p.Capabilities.ScaleIn {
		return fmt.Errorf("%s does not support scale-in", p.Type)
	}
	for _, volume := range current.VolumeClaimTemplates {
		if volume.Name != "data" {
			continue
		}
		old := volume.Spec.Resources.Requests[corev1.ResourceStorage]
		comparison := desired.Storage.Cmp(old)
		if comparison < 0 {
			return fmt.Errorf("storage shrinking is not supported")
		}
		if comparison > 0 {
			if !p.Capabilities.VolumeExpansion {
				return fmt.Errorf("%s does not support volume expansion", p.Type)
			}
			var sc storagev1.StorageClass
			if volume.Spec.StorageClassName == nil || *volume.Spec.StorageClassName == "" {
				return fmt.Errorf("storage class is required for expansion")
			}
			if err := s.client.Get(ctx, client.ObjectKey{Name: *volume.Spec.StorageClassName}, &sc); err != nil {
				return fmt.Errorf("read StorageClass: %w", err)
			}
			if sc.AllowVolumeExpansion == nil || !*sc.AllowVolumeExpansion {
				return fmt.Errorf("StorageClass does not allow volume expansion")
			}
		}
	}
	return nil
}
