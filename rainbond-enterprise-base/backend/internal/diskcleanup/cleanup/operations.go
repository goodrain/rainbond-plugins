package cleanup

import (
	"context"
	"errors"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/access"
	"time"
)

const (
	OperationConfigure = "configure"
	OperationDelete    = "delete"
)

// checkDeletion checks the entire immutable selection, including owner effects.
// A provider capability is permission to attempt an operation, not reference evidence.
func (e *Engine) checkDeletion(ctx context.Context, cluster string, items []Resource) error {
	if len(items) == 0 {
		return ErrInvalid
	}
	for _, task := range e.state.Tasks {
		if task.Cluster != cluster {
			continue
		}
		uncertain := task.State == "running" || task.State == "needs_verification"
		if uncertain && len(task.Items) == 0 {
			return ErrNeedsVerification
		}
		for _, receipt := range task.Items {
			if !uncertain && receipt.State != "unknown" && receipt.State != "pending_gc" {
				continue
			}
			for _, item := range items {
				if receipt.ResourceID == item.ID {
					return ErrNeedsVerification
				}
			}
		}
	}
	categories := map[string]bool{}
	for _, item := range items {
		if item.Cluster != cluster {
			return ErrConflict
		}
		if _, known := DefaultRules()[item.Category]; !known || item.Category == "logs" {
			return ErrUnsupported
		}
		categories[item.Category] = true
		for _, owner := range item.Actions {
			if owner.Kind != "templates" && owner.Kind != "rollbacks" && owner.Kind != "uploads" {
				return ErrUnsupported
			}
			categories[owner.Kind] = true
		}
	}
	for category := range categories {
		if err := e.provider.CheckOperation(ctx, cluster, category, OperationDelete); err != nil {
			return err
		}
	}
	return nil
}

// executionPlan requires e.mu. It validates authorization and current capabilities;
// Execute additionally rechecks inventory before calling the destructive adapter.
func (e *Engine) executionPlan(ctx context.Context, cluster, planID, hash string) (Plan, error) {
	p, ok := e.state.Plans[planID]
	if !ok {
		return Plan{}, conflictAt("missing")
	}
	if p.Cluster != cluster {
		return Plan{}, conflictAt("cluster")
	}
	if p.Principal != access.FromContext(ctx) {
		return Plan{}, conflictAt("principal")
	}
	if p.Hash != hash {
		return Plan{}, conflictAt("hash")
	}
	if p.PolicyRevision != e.state.Policies[cluster].Revision {
		return Plan{}, conflictAt("policy")
	}
	if time.Now().After(p.ExpiresAt) {
		return Plan{}, conflictAt("expired")
	}
	if err := e.checkDeletion(ctx, cluster, p.Items); err != nil {
		if errors.Is(err, ErrConflict) {
			return Plan{}, conflictAt("precondition")
		}
		return Plan{}, err
	}
	return p, nil
}

// CheckExecution rejects unsupported selections before they enter the durable queue.
func (e *Engine) CheckExecution(ctx context.Context, cluster, planID, hash string) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if !e.known(cluster) {
		return ErrNotFound
	}
	_, err := e.executionPlan(ctx, cluster, planID, hash)
	return err
}

type executionIDKey struct{}

func ExecutionID(ctx context.Context) string {
	value, _ := ctx.Value(executionIDKey{}).(string)
	return value
}
