package cleanup

import "context"

// ReadOnlyProvider is a server-side stage boundary, including native retention writes.
// It never delegates mutation methods even if an underlying adapter supports them.
type ReadOnlyProvider struct{ Provider }

func usesFixtureState(provider Provider) bool {
	switch p := provider.(type) {
	case *FixtureProvider:
		return true
	case ReadOnlyProvider:
		return usesFixtureState(p.Provider)
	default:
		return false
	}
}

func (p ReadOnlyProvider) CheckOperation(context.Context, string, string, string) error {
	return ErrUnsupported
}
func (p ReadOnlyProvider) ApplyPolicy(context.Context, string, string, Rule) error {
	return ErrUnsupported
}
func (p ReadOnlyProvider) Delete(context.Context, string, []Resource) (DeleteResult, error) {
	return DeleteResult{}, ErrUnsupported
}
func (p ReadOnlyProvider) ReadEffectiveRules(ctx context.Context, cluster string) (Rules, error) {
	if reader, ok := p.Provider.(EffectiveRulesReader); ok {
		return reader.ReadEffectiveRules(ctx, cluster)
	}
	return Rules{}, nil
}
func (p ReadOnlyProvider) Overview(ctx context.Context, cluster string) (Overview, error) {
	o, err := p.Provider.Overview(ctx, cluster)
	o.ReadOnly = true
	for n := range o.Capabilities {
		o.Capabilities[n].CanConfigureScan = o.Capabilities[n].Category != "logs"
		o.Capabilities[n].CanConfigure = false
		o.Capabilities[n].CanDelete = false
	}
	return o, err
}

func (p ReadOnlyProvider) VerifyResource(ctx context.Context, cluster string, resource Resource) ResourceVerification {
	if verifier, ok := p.Provider.(ResourceVerifier); ok {
		return verifier.VerifyResource(ctx, cluster, resource)
	}
	return ResourceVerification{ResourceID: resource.ID, State: "unsupported"}
}

func (p ReadOnlyProvider) VerifyTaskResource(ctx context.Context, cluster, taskID string, resource Resource) ResourceVerification {
	if verifier, ok := p.Provider.(TaskResourceVerifier); ok {
		return verifier.VerifyTaskResource(ctx, cluster, taskID, resource)
	}
	return p.VerifyResource(ctx, cluster, resource)
}

// RefreshInventory delegates observation only, preserving the deletion boundary.
func (p ReadOnlyProvider) RefreshInventory(ctx context.Context, cluster, scanID string) error {
	if observer, ok := p.Provider.(ManualInventoryRefresher); ok {
		return observer.RefreshInventory(ctx, cluster, scanID)
	}
	return nil
}
