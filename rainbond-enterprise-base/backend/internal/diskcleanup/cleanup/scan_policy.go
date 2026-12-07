package cleanup

import (
	"context"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/access"
	"time"
)

// SaveScanPolicy changes local scan filtering only. It cannot update upstream
// retention or authorize execution, even if a caller requests shorter periods.
func (e *Engine) SaveScanPolicy(ctx context.Context, cluster, category string, revision int, rule Rule) (Policy, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if !e.known(cluster) {
		return Policy{}, ErrNotFound
	}
	if category == "logs" {
		return Policy{}, ErrUnsupported
	}
	if err := ValidateRule(category, rule); err != nil {
		return Policy{}, err
	}
	old := e.state.Policies[cluster]
	if old.Revision != revision || old.ApplyStatus == "applying" {
		return Policy{}, ErrConflict
	}
	next := clone(e.state)
	policy := next.Policies[cluster]
	policy.Rules[category] = rule
	policy.Revision++
	policy.ScanOnly = true
	policy.ApplyStatus = "effective"
	policy.DesiredRules = nil
	policy.PendingCategory = ""
	policy.UpdatedAt = time.Now().UTC()
	policy.ModifiedBy = access.FromContext(ctx)
	next.Policies[cluster] = policy
	for id, plan := range next.Plans {
		if plan.Cluster == cluster {
			delete(next.Plans, id)
		}
	}
	if err := e.save(next); err != nil {
		return Policy{}, err
	}
	return policy, nil
}
