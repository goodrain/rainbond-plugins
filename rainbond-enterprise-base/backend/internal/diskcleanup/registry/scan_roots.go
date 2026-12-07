package registry

// ScanRoots returns revisions removable individually without breaking a retained
// parent manifest. It validates the entire store once, not once per candidate.
// These are graph facts only: business references, rules and admission still
// have to be checked before anything can be deleted.
func (g ManifestGraph) ScanRoots() (map[ManifestKey]bool, error) {
	if !g.Complete || g.StorageID == "" {
		return nil, ErrInventory
	}
	roots := make(map[ManifestKey]bool, len(g.Manifests))
	if len(g.Manifests) == 0 {
		return roots, nil
	}
	keys := make([]ManifestKey, 0, len(g.Manifests))
	for _, node := range g.Manifests {
		key := ManifestKey{Repository: node.Repository, Digest: node.Digest}
		keys = append(keys, key)
		roots[key] = true
	}
	// PlanRemoval validates identities, duplicate revisions, sizes, closure,
	// missing children and cycles. This does not execute the all-keys proposal.
	if _, err := g.PlanRemoval(keys); err != nil {
		return nil, err
	}
	for _, node := range g.Manifests {
		for _, child := range node.Children {
			delete(roots, ManifestKey{Repository: node.Repository, Digest: child})
		}
	}
	return roots, nil
}
