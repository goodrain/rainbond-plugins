package kube

import (
	"context"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

func (p *Provider) GCTarget(ctx context.Context, cluster string) (cleanup.GCTarget, error) {
	if cluster != p.region {
		return cleanup.GCTarget{}, cleanup.ErrNotFound
	}
	if p.registryCoordination == nil {
		return cleanup.GCTarget{}, cleanup.ErrUnsupported
	}
	if err := p.registryCoordination.CheckGCReady(ctx); err != nil {
		return cleanup.GCTarget{}, err
	}
	return p.registryCoordination.GCTarget(), nil
}
func (p *Provider) InspectGC(ctx context.Context, cluster string, target cleanup.GCTarget, execution string) (cleanup.GCProgress, error) {
	if cluster != p.region {
		return cleanup.GCProgress{}, cleanup.ErrNotFound
	}
	if p.registryCoordination == nil {
		return cleanup.GCProgress{}, cleanup.ErrUnsupported
	}
	return p.registryCoordination.GCProgress(ctx, target, execution)
}
func (p *Provider) SubmitGC(ctx context.Context, cluster string, target cleanup.GCTarget, execution string) error {
	if cluster != p.region {
		return cleanup.ErrNotFound
	}
	if p.registryCoordination == nil {
		return cleanup.ErrUnsupported
	}
	return p.registryCoordination.SubmitGC(ctx, target, execution)
}
func (p *Provider) StartGC(ctx context.Context, cluster string, target cleanup.GCTarget, execution string) error {
	if cluster != p.region {
		return cleanup.ErrNotFound
	}
	if p.registryCoordination == nil {
		return cleanup.ErrUnsupported
	}
	return p.registryCoordination.StartGC(ctx, target, execution)
}
func (p *Provider) RestoreGC(ctx context.Context, cluster string, target cleanup.GCTarget, execution string) error {
	if cluster != p.region {
		return cleanup.ErrNotFound
	}
	if p.registryCoordination == nil {
		return cleanup.ErrUnsupported
	}
	return p.registryCoordination.RestoreGC(ctx, target, execution)
}

func (p *Provider) CancelFailedGC(ctx context.Context, cluster string, target cleanup.GCTarget, execution string) error {
	if cluster != p.region {
		return cleanup.ErrNotFound
	}
	if p.registryCoordination == nil {
		return cleanup.ErrUnsupported
	}
	return p.registryCoordination.CancelFailedGC(ctx, target, execution)
}
