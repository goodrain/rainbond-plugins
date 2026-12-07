package cleanup

import (
	"context"
	"time"
)

// reconcileExecution stays inside the current job and its authenticated scope.
// It only observes/finalizes the saved original task; it never calls Execute or
// Provider.Delete. Missing or uncertain source evidence remains unconfirmed.
func (q *Queue) reconcileExecution(ctx context.Context, task Task) Task {
	bounded, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	for attempt := 0; attempt < 5 && task.State == "needs_verification" && task.CanResume; attempt++ {
		if bounded.Err() != nil {
			return task
		}
		current, err := q.engine.ReconcileTask(bounded, task.Cluster, task.ID)
		if err != nil {
			return task
		}
		task = current
		if task.State != "needs_verification" || !task.CanResume || attempt == 4 {
			return task
		}
		timer := time.NewTimer(time.Second)
		select {
		case <-bounded.Done():
			timer.Stop()
			return task
		case <-timer.C:
		}
	}
	return task
}
