package kube

import (
	"context"
	"net/url"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/registry"
)

// ConfigureRegistryCoordination installs the actual coordinator client. Its
// reference callback is selected here, never from an environment boolean.
func (p *Provider) ConfigureRegistryCoordination(config registry.CoordinatedDeletionConfig) error {
	if p.registry == nil || p.business == nil || !p.registry.HasStorageInventory() {
		return cleanup.ErrUnsupported
	}
	config.VerifyReferences = p.verifyRegistryBusinessReferences
	fence, err := registry.NewCoordinatedDeletionFence(config)
	if err != nil {
		return err
	}
	p.ConfigureRegistryDeletion(fence)
	p.registryCoordination = fence
	p.registryObservationScope = config.StorageID + ":" + config.Generation + ":" + config.RegistryURL
	return nil
}
func (p *Provider) verifyRegistryBusinessReferences(ctx context.Context, resource cleanup.Resource) error {
	if p.business == nil || p.registry == nil || resource.Cluster != p.region || resource.Locator == nil {
		return cleanup.ErrUnsupported
	}
	graph, err := p.registry.Graph(ctx)
	if err != nil {
		return err
	}
	if _, err := graph.PlanRemoval([]registry.ManifestKey{{Repository: resource.Locator.Repository, Digest: resource.Locator.Digest}}); err != nil {
		return err
	}
	origin, err := url.Parse(resource.Locator.StorageID)
	if err != nil || origin.Host == "" {
		return cleanup.ErrInvalid
	}
	candidate := resource
	candidate.References = nil
	candidate.Images = []string{origin.Host + "/" + resource.Locator.Repository + "@" + resource.Locator.Digest}
	for _, node := range graph.Manifests {
		if node.Repository == resource.Locator.Repository && node.Digest == resource.Locator.Digest {
			for _, tag := range node.Tags {
				candidate.Images = append(candidate.Images, origin.Host+"/"+node.Repository+":"+tag)
			}
		}
	}
	rows := []cleanup.Resource{candidate}
	for _, kind := range []string{"templates", "snapshots", "components"} {
		result, err := p.business.ReferenceInventory(ctx, kind)
		if err != nil {
			return err
		}
		if !result.ReferencesComplete || result.CoreUpgradeRequired || len(result.FailedScopes) > 0 {
			return cleanup.ErrUnsupported
		}
		rows = append(rows, result.Resources...)
	}
	linkKnownReferences(rows, p.RegistryAliases)
	if len(rows[0].References) > 0 {
		return cleanup.ErrConflict
	}
	return nil
}
