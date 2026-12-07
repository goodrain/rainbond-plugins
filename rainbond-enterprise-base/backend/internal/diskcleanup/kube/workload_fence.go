package kube

import (
	"context"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/registry"
)

// workloadFence adds fresh Kubernetes evidence to the authoritative coordinator.
// It cannot replace that coordinator: the delegate must still serialize new
// references and validate Console history, custom resources and storage scope.
type workloadFence struct {
	provider *Provider
	delegate registry.ManifestDeletionFence
}

func (f workloadFence) check(ctx context.Context, resource cleanup.Resource) error {
	rows, report := f.provider.workloadReferences(ctx)
	if report.Status != "ready" {
		return cleanup.ErrUnsupported
	}
	combined := make([]cleanup.Resource, 0, 1+len(rows))
	candidate := resource
	candidate.References = nil
	combined = append(combined, candidate)
	combined = append(combined, rows...)
	linkKnownReferences(combined, f.provider.RegistryAliases)
	if len(combined[0].References) > 0 {
		return cleanup.ErrConflict
	}
	return nil
}
func (f workloadFence) WithManifestDeletion(ctx context.Context, resource cleanup.Resource, action func(context.Context) error) error {
	if f.delegate == nil || resource.Cluster != f.provider.region {
		return cleanup.ErrUnsupported
	}
	if err := f.check(ctx, resource); err != nil {
		return err
	}
	return f.delegate.WithManifestDeletion(ctx, resource, func(locked context.Context) error {
		if err := f.check(locked, resource); err != nil {
			return err
		}
		return action(locked)
	})
}
