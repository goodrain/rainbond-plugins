package cleanup

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"reflect"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/access"
)

// ErrGCBusy means the original task is waiting for a verified transition.
var ErrGCBusy = errors.New("GC transition is pending")

type GCProvider interface {
	GCTarget(context.Context, string) (GCTarget, error)
	InspectGC(context.Context, string, GCTarget, string) (GCProgress, error)
	SubmitGC(context.Context, string, GCTarget, string) error
	StartGC(context.Context, string, GCTarget, string) error
	RestoreGC(context.Context, string, GCTarget, string) error
}

type GCFailureCanceler interface {
	CancelFailedGC(context.Context, string, GCTarget, string) error
}

type GCPlan struct {
	ID        string           `json:"id"`
	Cluster   string           `json:"cluster"`
	Target    GCTarget         `json:"target"`
	Principal access.Principal `json:"principal"`
	Hash      string           `json:"hash"`
	ExpiresAt time.Time        `json:"expiresAt"`
}

func (e *Engine) PlanGC(ctx context.Context, cluster string) (GCPlan, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if !e.known(cluster) {
		return GCPlan{}, ErrNotFound
	}
	provider, ok := e.provider.(GCProvider)
	if !ok {
		return GCPlan{}, ErrUnsupported
	}
	target, err := provider.GCTarget(ctx, cluster)
	if err != nil {
		return GCPlan{}, err
	}
	if target.StorageID == "" || target.Generation == "" || target.RegistryURL == "" {
		return GCPlan{}, ErrUnsupported
	}
	plan := GCPlan{ID: newID(), Cluster: cluster, Target: target, Principal: access.FromContext(ctx), ExpiresAt: time.Now().Add(5 * time.Minute).UTC()}
	raw, _ := json.Marshal(plan)
	sum := sha256.Sum256(raw)
	plan.Hash = hex.EncodeToString(sum[:])
	next := clone(e.state)
	for id, old := range next.GCPlans {
		if old.Cluster == cluster || time.Now().After(old.ExpiresAt) {
			delete(next.GCPlans, id)
		}
	}
	next.GCPlans[plan.ID] = plan
	if err := e.save(next); err != nil {
		return GCPlan{}, err
	}
	return plan, nil
}
func (e *Engine) checkGCPlan(ctx context.Context, cluster, id, hash string) (GCTarget, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	plan, ok := e.state.GCPlans[id]
	if !ok || plan.Cluster != cluster || plan.Hash != hash || plan.Principal != access.FromContext(ctx) || time.Now().After(plan.ExpiresAt) {
		return GCTarget{}, ErrConflict
	}
	provider, ok := e.provider.(GCProvider)
	if !ok {
		return GCTarget{}, ErrUnsupported
	}
	current, err := provider.GCTarget(ctx, cluster)
	if err != nil {
		return GCTarget{}, err
	}
	if current != plan.Target {
		return GCTarget{}, ErrConflict
	}
	return plan.Target, nil
}

// advanceGC reconciles first, then advances at most one guarded Core transition.
// An expired task may recover an existing operation but cannot create a new one.
func (e *Engine) advanceGC(ctx context.Context, job Job) (GCProgress, error) {
	provider, ok := e.provider.(GCProvider)
	if !ok {
		return GCProgress{}, ErrUnsupported
	}
	if job.GCTarget == nil || job.ID == "" {
		return GCProgress{}, ErrConflict
	}
	target := *job.GCTarget
	progress, err := provider.InspectGC(ctx, job.Cluster, target, job.ID)
	if errors.Is(err, ErrNotFound) {
		authorizedAt := job.CreatedAt
		if job.GCQueuedAt != nil {
			authorizedAt = *job.GCQueuedAt
		}
		if time.Since(authorizedAt) > 2*time.Minute || job.GC != nil {
			return GCProgress{}, ErrNeedsVerification
		}
		if err := provider.SubmitGC(ctx, job.Cluster, target, job.ID); err != nil {
			return GCProgress{}, err
		}
		return provider.InspectGC(ctx, job.Cluster, target, job.ID)
	}
	if err != nil {
		return GCProgress{}, err
	}
	if progress.StorageID != target.StorageID || progress.Generation != target.Generation || progress.OperationID == "" || (job.GC != nil && job.GC.OperationID != progress.OperationID) {
		return GCProgress{}, ErrConflict
	}
	switch progress.State {
	case "draining":
		if progress.ExecutorState == "failed" {
			canceler, ok := e.provider.(GCFailureCanceler)
			if !ok {
				return progress, ErrNeedsVerification
			}
			err = canceler.CancelFailedGC(ctx, job.Cluster, target, job.ID)
		} else if progress.JobUID == "" {
			err = provider.SubmitGC(ctx, job.Cluster, target, job.ID)
		} else {
			err = provider.StartGC(ctx, job.Cluster, target, job.ID)
		}
	case "exclusive":
		if progress.ExecutorState == "failed" || progress.ExecutorState == "succeeded" {
			return progress, ErrNeedsVerification
		}
	case "restore_pending", "restoring":
		err = provider.RestoreGC(ctx, job.Cluster, target, job.ID)
	case "uncertain":
		return progress, ErrNeedsVerification
	case "finished":
		if progress.Outcome != "canceled" && ((progress.Outcome != "succeeded" && progress.Outcome != "failed") || progress.Before == nil || progress.After == nil) {
			return progress, ErrNeedsVerification
		}
	default:
		return progress, ErrNeedsVerification
	}
	if errors.Is(err, ErrGCBusy) {
		err = nil
	}
	return progress, err
}

func (q *Queue) runGC(ctx context.Context, job *Job) error {
	for {
		progress, err := q.engine.advanceGC(ctx, *job)
		if progress.OperationID != "" && !reflect.DeepEqual(job.GC, &progress) {
			copy := clone(progress)
			job.GC = &copy
			q.mu.Lock()
			next := q.state.copyIndex()
			next.Jobs[job.ID] = *job
			persistErr := q.persist(next)
			if persistErr != nil {
				q.failed = true
			}
			q.mu.Unlock()
			if persistErr != nil {
				return persistErr
			}
		}
		if err != nil {
			return err
		}
		if progress.State == "finished" {
			if progress.Outcome != "succeeded" {
				return errors.New("GC did not succeed")
			}
			return nil
		}
		timer := time.NewTimer(2 * time.Second)
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-timer.C:
		}
	}
}

// ResumeGC reconciles the same persisted operation; it never renews its initial
// authorization deadline or substitutes a new target or execution identity.
func (q *Queue) ResumeGC(ctx context.Context, cluster, id string) (Job, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.failed {
		return Job{}, errors.New("queue storage unavailable")
	}
	job, ok := q.state.Jobs[id]
	if !ok || job.Cluster != cluster || (job.Kind != "gc" && !(job.Kind == "execute" && job.Task != nil && job.GCTarget != nil)) {
		return Job{}, ErrNotFound
	}
	if job.Principal != access.FromContext(ctx) || job.GCTarget == nil {
		return Job{}, ErrConflict
	}
	if job.State == "queued" || job.State == "running" || job.State == "succeeded" {
		return clone(job), nil
	}
	for _, active := range q.state.Jobs {
		if active.Cluster == cluster && active.ID != id && (active.State == "queued" || active.State == "running") {
			return Job{}, ErrConflict
		}
	}
	job.State = "queued"
	job.ErrorCode = ""
	job.FinishedAt = nil
	next := q.state.copyIndex()
	next.Jobs[id] = job
	if err := q.persist(next); err != nil {
		return Job{}, err
	}
	select {
	case q.wake <- struct{}{}:
	default:
	}
	return clone(job), nil
}

// LatestGC keeps recovery available when a later scan becomes the latest job.
func (q *Queue) LatestGC(cluster string) (*Job, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if !q.engine.known(cluster) {
		return nil, ErrNotFound
	}
	var latest *Job
	for _, job := range q.state.Jobs {
		if job.Cluster == cluster && job.Kind == "gc" && (latest == nil || job.CreatedAt.After(latest.CreatedAt)) {
			copy := job
			latest = &copy
		}
	}
	if latest == nil {
		return nil, nil
	}
	copy := clone(*latest)
	return &copy, nil
}

// GCReady reports the provider's current readiness without preparing a task.
func (e *Engine) GCReady(ctx context.Context, cluster string) bool {
	if !e.known(cluster) {
		return false
	}
	provider, ok := e.provider.(GCProvider)
	if !ok {
		return false
	}
	target, err := provider.GCTarget(ctx, cluster)
	return err == nil && target.StorageID != "" && target.Generation != "" && target.RegistryURL != ""
}
