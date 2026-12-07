package cleanup

// OriginalTaskRecoveryAvailability checks persisted original identity only.
// Configured credentials or a freshly scanned resource are not sufficient.
type OriginalTaskRecoveryAvailability interface {
	CanReconcileResource(string, string, Resource) bool
}

// OrderedDeletionProvider returns receipts in selection order and stops before
// starting the next item when a source returns an error.
type OrderedDeletionProvider interface {
	StopsAfterDeletionError() bool
}

func (e *Engine) unattemptedTaskItems(task Task) Task {
	ordered, ok := e.provider.(OrderedDeletionProvider)
	if !ok || !ordered.StopsAfterDeletionError() || task.State != "needs_verification" {
		return task
	}
	targets := e.state.TaskTargets[task.ID]
	if len(targets) != len(task.Items) {
		return task
	}
	firstMissing := -1
	for i, item := range task.Items {
		if item.ResourceID != targets[i].ID {
			return task
		}
		if item.State == "unknown" && item.ErrorCode == "MISSING_RECEIPT" {
			if firstMissing == -1 {
				firstMissing = i
			}
		} else if firstMissing != -1 {
			return task
		}
	}
	if firstMissing <= 0 || task.Items[firstMissing-1].ErrorCode != "SOURCE_ERROR" {
		return task
	}
	for i := firstMissing; i < len(task.Items); i++ {
		task.Items[i].State = "failed"
		task.Items[i].ErrorCode = "NOT_STARTED"
	}
	return task
}

func (e *Engine) publicTask(task Task) Task {
	task = clone(task)
	task = e.unattemptedTaskItems(task)
	task.CanResume = false
	if task.State != "needs_verification" {
		return task
	}
	checker, ok := e.provider.(OriginalTaskRecoveryAvailability)
	if !ok {
		return task
	}
	if _, ok := e.provider.(OriginalTaskReconciler); !ok {
		return task
	}
	targets := e.state.TaskTargets[task.ID]
	if len(targets) == 0 || len(targets) != len(task.Items) {
		return task
	}
	unknown := map[string]bool{}
	for _, item := range task.Items {
		if item.State == "unknown" {
			unknown[item.ResourceID] = true
		}
	}
	if len(unknown) == 0 {
		return task
	}
	for _, target := range targets {
		if target.Cluster != task.Cluster || len(target.Actions) != 0 {
			return task
		}
		if unknown[target.ID] {
			if !checker.CanReconcileResource(task.Cluster, task.ID, clone(target)) {
				return task
			}
			delete(unknown, target.ID)
		}
	}
	task.CanResume = len(unknown) == 0
	return task
}
