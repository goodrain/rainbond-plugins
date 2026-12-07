package cleanup

import (
	"context"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/access"
)

// OriginalTaskReconciler retrieves authoritative receipts for the original task.
// It may finalize that executor after verified exit, but must never create a new
// deletion/admission, delete today's resource, or infer success from absence.
type OriginalTaskReconciler interface {
	ReconcileResource(context.Context, string, string, Resource) ItemResult
}

// ReconcileTask updates only saved unknown outcomes using original execution
// evidence. It does not rescan, recreate an expired plan, or call Provider.Delete.
func (e *Engine) ReconcileTask(ctx context.Context, cluster, id string) (Task, error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	e.mu.Lock()
	defer e.mu.Unlock()
	task, ok := e.state.Tasks[id]
	if !ok || task.Cluster != cluster {
		return Task{}, ErrNotFound
	}
	principal := access.FromContext(ctx)
	if principal.Actor == "" || principal.Enterprise == "" || principal.Enterprise != task.Principal.Enterprise || principal.Region != cluster {
		return Task{}, ErrVerificationDenied
	}
	if task.State == "running" {
		return Task{}, ErrConflict
	}
	if task.State != "needs_verification" {
		return e.publicTask(task), nil
	}
	task = e.unattemptedTaskItems(clone(task))
	reconciler, ok := e.provider.(OriginalTaskReconciler)
	if !ok {
		return Task{}, ErrUnsupported
	}
	checker, ok := e.provider.(OriginalTaskRecoveryAvailability)
	if !ok {
		return Task{}, ErrUnsupported
	}
	targets := e.state.TaskTargets[id]
	if len(targets) == 0 || len(targets) != len(task.Items) {
		return Task{}, ErrUnsupported
	}
	original := map[string]ItemResult{}
	for _, item := range task.Items {
		if _, exists := original[item.ResourceID]; exists {
			return Task{}, ErrNeedsVerification
		}
		original[item.ResourceID] = item
	}
	seen := map[string]bool{}
	for _, target := range targets {
		if target.Cluster != cluster || seen[target.ID] {
			return Task{}, ErrNeedsVerification
		}
		if _, ok := original[target.ID]; !ok {
			return Task{}, ErrNeedsVerification
		}
		if len(target.Actions) != 0 {
			return Task{}, ErrUnsupported
		}
		seen[target.ID] = true
	}
	result := DeleteResult{}
	for _, target := range targets {
		receipt := original[target.ID]
		if receipt.State == "unknown" && ctx.Err() == nil {
			if !checker.CanReconcileResource(cluster, id, clone(target)) {
				return Task{}, ErrUnsupported
			}
			receipt = reconciler.ReconcileResource(ctx, cluster, id, clone(target))
			if receipt.ResourceID != target.ID || (receipt.State != "deleted" && receipt.State != "pending_gc" && receipt.State != "failed" && receipt.State != "unknown") {
				receipt = ItemResult{ResourceID: target.ID, State: "unknown"}
			}
		}
		result.Items = append(result.Items, receipt)
	}
	task.Count = 0
	task.SizeBytes = 0
	task.LogicalBytes = 0
	task.Error = ""
	removed, released := task.applyResult(Plan{Items: targets}, result, ctx.Err())
	next := clone(e.state)
	appendUnique := func(existing, add []string) []string {
		known := map[string]bool{}
		for _, id := range existing {
			known[id] = true
		}
		for _, id := range add {
			if !known[id] {
				existing = append(existing, id)
				known[id] = true
			}
		}
		return existing
	}
	next.Removed[cluster] = appendUnique(next.Removed[cluster], removed)
	next.Released[cluster] = appendUnique(next.Released[cluster], released)
	next.Tasks[id] = task
	for scanID, scan := range next.Scans {
		if scan.Cluster == cluster {
			delete(next.Scans, scanID)
		}
	}
	if err := e.save(next); err != nil {
		return Task{}, err
	}
	return e.publicTask(task), nil
}
