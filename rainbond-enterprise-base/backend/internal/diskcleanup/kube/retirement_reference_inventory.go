package kube

import (
	"context"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

// RetirementReferenceInventory refreshes the business records and Registry
// manifests that can share a selected retirement owner. Node, workload, log,
// upload and cache collection cannot create those record-owner keys and is not
// repeated while the user waits for a non-destructive preview.
func (p *Provider) RetirementReferenceInventory(ctx context.Context, region string, selected []cleanup.Resource) ([]cleanup.Resource, error) {
	if region != p.region || p.business == nil || p.registry == nil || !p.registry.HasStorageInventory() {
		return nil, cleanup.ErrUnsupported
	}
	kinds := map[string]bool{}
	for _, item := range selected {
		switch item.Category {
		case "templates":
			kinds["templates"] = true
		case "rollbacks":
			kinds["versions"] = true
		}
	}
	type result struct {
		rows []cleanup.Resource
		err  error
	}
	results := make(chan result, len(kinds)+1)
	for kind := range kinds {
		kind := kind
		go func() {
			inventory, err := p.business.Inventory(ctx, kind)
			if err == nil && (!inventory.ReferencesComplete || inventory.CoreUpgradeRequired || len(inventory.FailedScopes) > 0) {
				err = cleanup.ErrUnsupported
			}
			results <- result{rows: inventory.Resources, err: err}
		}()
	}
	go func() {
		rows, err := p.registry.Inventory(ctx, region)
		results <- result{rows: rows, err: err}
	}()
	rows := []cleanup.Resource{}
	for pending := len(kinds) + 1; pending > 0; pending-- {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case current := <-results:
			if current.err != nil {
				return nil, current.err
			}
			rows = append(rows, current.rows...)
		}
	}
	linkKnownReferences(rows, p.RegistryAliases)
	return rows, nil
}
