package cleanup

import (
	"context"
	"errors"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/access"
	"time"
)

// ResumeTask queues reconciliation of an existing execution, never Execute.
func (q *Queue) ResumeTask(ctx context.Context, cluster, taskID string) (Job, error) {
	q.mu.Lock()
	for _, job := range q.state.Jobs {
		if job.Cluster == cluster && job.Kind == "execute" && job.TaskID == taskID && job.GCTarget != nil && job.Task != nil {
			q.mu.Unlock()
			return q.ResumeGC(ctx, cluster, job.ID)
		}
	}
	q.mu.Unlock()
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.failed {
		return Job{}, errors.New("queue storage unavailable")
	}
	task, err := q.engine.Task(cluster, taskID)
	if err != nil {
		return Job{}, err
	}
	principal := access.FromContext(ctx)
	if principal.Actor == "" || principal.Enterprise == "" || principal.Enterprise != task.Principal.Enterprise || principal.Region != cluster {
		return Job{}, ErrVerificationDenied
	}
	if _, ok := q.engine.provider.(OriginalTaskReconciler); !ok {
		return Job{}, ErrUnsupported
	}
	var job Job
	for _, existing := range q.state.Jobs {
		if existing.Cluster == cluster && existing.Kind == "reconcile" && existing.TaskID == taskID {
			job = existing
			if existing.State == "queued" || existing.State == "running" || existing.State == "succeeded" {
				return clone(existing), nil
			}
		}
	}
	if task.State != "needs_verification" {
		return Job{}, ErrConflict
	}
	for _, other := range q.state.Jobs {
		if other.Cluster == cluster && (other.State == "queued" || other.State == "running") {
			return Job{}, ErrConflict
		}
	}
	if job.ID == "" {
		if len(q.state.Jobs) >= 10000 {
			return Job{}, errors.New("job history capacity reached")
		}
		job = Job{ID: newID(), TaskID: taskID, Cluster: cluster, Kind: "reconcile", CreatedAt: time.Now().UTC()}
	}
	job.Principal = principal
	job.State = "queued"
	job.FinishedAt = nil
	job.ErrorCode = ""
	next := q.state.copyIndex()
	next.Jobs[job.ID] = job
	if err := q.persist(next); err != nil {
		return Job{}, err
	}
	select {
	case q.wake <- struct{}{}:
	default:
	}
	return clone(job), nil
}
