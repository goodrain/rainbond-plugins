package cleanup

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"os"
	"sort"
	"sync"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/statefile"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/access"
)

type Job struct {
	GCQueuedAt   *time.Time       `json:"gcQueuedAt,omitempty"`
	RecoveryOnly bool             `json:"recoveryOnly,omitempty"`
	TaskID       string           `json:"taskId,omitempty"`
	GCTarget     *GCTarget        `json:"gcTarget,omitempty"`
	GC           *GCProgress      `json:"gc,omitempty"`
	ID           string           `json:"id"`
	Cluster      string           `json:"cluster"`
	Kind         string           `json:"kind"`
	State        string           `json:"state"`
	Principal    access.Principal `json:"principal"`
	PlanID       string           `json:"planId,omitempty"`
	PlanHash     string           `json:"planHash,omitempty"`
	RequestKey   string           `json:"-"`
	CreatedAt    time.Time        `json:"createdAt"`
	FinishedAt   *time.Time       `json:"finishedAt,omitempty"`
	ErrorCode    string           `json:"errorCode,omitempty"`
	Scan         *Scan            `json:"scan,omitempty"`
	Task         *Task            `json:"task,omitempty"`
}

// Request keys are persisted outside the public Job representation.
type queueState struct {
	Jobs     map[string]Job    `json:"jobs"`
	Requests map[string]string `json:"requests"`
	Keys     map[string]string `json:"keys"`
}

// Published Scan and Task receipts are immutable. State transitions replace
// Job values rather than mutating receipt payloads; public reads deep-copy the
// selected receipt. Copy only the indexes before an atomic persistence write.
func (s queueState) copyIndex() queueState {
	return queueState{Jobs: maps.Clone(s.Jobs), Requests: maps.Clone(s.Requests), Keys: maps.Clone(s.Keys)}
}

type Queue struct {
	mu     sync.Mutex
	engine *Engine
	path   string
	state  queueState
	wake   chan struct{}
	failed bool
}

func NewQueue(e *Engine, path string) (*Queue, error) {
	q := &Queue{engine: e, path: path, wake: make(chan struct{}, 1), state: queueState{Jobs: map[string]Job{}, Requests: map[string]string{}, Keys: map[string]string{}}}
	if path != "" {
		b, err := os.ReadFile(path)
		if err == nil {
			if err = json.Unmarshal(b, &q.state); err != nil {
				return nil, err
			}
		} else if !os.IsNotExist(err) {
			return nil, err
		}
	}
	if q.state.Jobs == nil || q.state.Requests == nil || q.state.Keys == nil {
		return nil, errors.New("invalid queue state")
	}
	now := time.Now().UTC()
	for id, j := range q.state.Jobs {
		if j.GCTarget == nil && j.Kind == "execute" && j.State == "failed" && j.ErrorCode == "SOURCE_ERROR" {
			if task, ok := e.originalExecutionTask(j, q.state.Keys[id]); ok && task.State == "awaiting_gc" {
				j.State, j.ErrorCode, j.Task, j.TaskID = "succeeded", "", &task, task.ID
				q.state.Jobs[id] = j
			}
		}
		if j.State == "running" && (j.Kind == "gc" || j.Kind == "reconcile" || (j.Kind == "execute" && j.GCTarget != nil && j.Task != nil)) {
			j.State = "queued"
			q.state.Jobs[id] = j
		} else if j.State == "running" {
			j.State = "failed"
			j.ErrorCode = "INTERRUPTED_VERIFY_SOURCE"
			j.FinishedAt = &now
			if j.Kind == "execute" {
				if task, ok := e.originalExecutionTask(j, q.state.Keys[id]); ok {
					j.Task, j.TaskID = &task, task.ID
					if task.CanResume || task.State != "needs_verification" {
						j.State, j.RecoveryOnly, j.ErrorCode, j.FinishedAt = "queued", true, "", nil
					}
				}
			}
			q.state.Jobs[id] = j
		}
		if j.Kind == "scan" && j.State == "failed" && j.ErrorCode == "INTERRUPTED_VERIFY_SOURCE" {
			j.ErrorCode = "INTERRUPTED_SCAN"
			q.state.Jobs[id] = j
		}
	}
	if err := q.persist(q.state); err != nil {
		return nil, err
	}
	return q, nil
}

// compactScanReceipts keeps the latest completed snapshot per cluster. Older
// snapshots cannot authorize plans after a newer scan and need not duplicate
// the entire inventory in every queue write. Keep identities for idempotency
// and never discard destructive execution or reconciliation evidence.
func compactScanReceipts(s queueState) queueState {
	latest := map[string]Job{}
	for _, j := range s.Jobs {
		if j.Kind != "scan" || j.State != "succeeded" || j.Scan == nil {
			continue
		}
		old, ok := latest[j.Cluster]
		if !ok || j.CreatedAt.After(old.CreatedAt) || (j.CreatedAt.Equal(old.CreatedAt) && j.ID > old.ID) {
			latest[j.Cluster] = j
		}
	}
	compact := s.copyIndex()
	for id, j := range compact.Jobs {
		if j.Kind == "scan" && j.State == "succeeded" && j.Scan != nil && latest[j.Cluster].ID != id {
			j.Scan, j.State, j.ErrorCode = nil, "expired", "STATE_CHANGED"
			compact.Jobs[id] = j
		}
	}
	return compact
}

func (q *Queue) persist(s queueState) error {
	s = compactScanReceipts(s)
	if q.path != "" {
		raw, err := json.Marshal(s)
		if err != nil {
			return err
		}
		if err := statefile.Write(q.path, raw); err != nil {
			return err
		}
	}
	q.state = s
	return nil
}
func (q *Queue) Submit(ctx context.Context, cluster, kind, planID, planHash, key string) (Job, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.failed {
		return Job{}, errors.New("queue storage unavailable")
	}
	if !q.engine.known(cluster) {
		return Job{}, ErrNotFound
	}
	if kind != "scan" && kind != "execute" && kind != "gc" {
		return Job{}, ErrInvalid
	}
	if key == "" || len(key) > 128 {
		return Job{}, ErrInvalid
	}
	principal := access.FromContext(ctx)
	requestKey := principal.Enterprise + ":" + principal.Actor + ":" + cluster + ":" + key
	if id, ok := q.state.Requests[requestKey]; ok {
		job := q.state.Jobs[id]
		if job.Kind != kind || job.PlanID != planID || job.PlanHash != planHash {
			return Job{}, ErrConflict
		}
		return clone(job), nil
	}
	if kind == "execute" {
		if err := q.engine.CheckExecution(ctx, cluster, planID, planHash); err != nil {
			return Job{}, err
		}
	}
	var target *GCTarget
	if kind == "gc" {
		value, err := q.engine.checkGCPlan(ctx, cluster, planID, planHash)
		if err != nil {
			return Job{}, err
		}
		target = &value
	}
	if kind == "execute" {
		q.engine.mu.Lock()
		plan := q.engine.state.Plans[planID]
		if plan.GCTarget != nil {
			provider, ok := q.engine.provider.(GCProvider)
			if !ok {
				q.engine.mu.Unlock()
				return Job{}, ErrUnsupported
			}
			current, err := provider.GCTarget(ctx, cluster)
			if err != nil {
				q.engine.mu.Unlock()
				return Job{}, err
			}
			if current != *plan.GCTarget {
				q.engine.mu.Unlock()
				return Job{}, ErrConflict
			}
			value := *plan.GCTarget
			target = &value
		}
		q.engine.mu.Unlock()
	}
	next := q.state.copyIndex()
	for _, j := range next.Jobs {
		if j.Cluster == cluster && (j.State == "queued" || j.State == "running") {
			if j.Kind == "scan" && kind == "scan" {
				next.Requests[requestKey] = j.ID
				if err := q.persist(next); err != nil {
					return Job{}, err
				}
				return clone(j), nil
			}
			return Job{}, ErrConflict
		}
	}
	for id, j := range next.Jobs {
		if j.Kind == "gc" && (j.GC == nil || j.GC.State != "finished") {
			continue
		}
		if j.FinishedAt != nil && time.Since(*j.FinishedAt) > 7*24*time.Hour {
			delete(next.Jobs, id)
			delete(next.Keys, id)
			for k, v := range next.Requests {
				if v == id {
					delete(next.Requests, k)
				}
			}
		}
	}
	if len(next.Jobs) >= 10000 {
		return Job{}, errors.New("job history capacity reached")
	}
	job := Job{GCTarget: target, ID: newID(), Cluster: cluster, Kind: kind, State: "queued", Principal: principal, PlanID: planID, PlanHash: planHash, CreatedAt: time.Now().UTC()}
	next.Jobs[job.ID] = job
	next.Keys[job.ID] = key
	next.Requests[requestKey] = job.ID
	if err := q.persist(next); err != nil {
		return Job{}, err
	}
	select {
	case q.wake <- struct{}{}:
	default:
	}
	return clone(job), nil
}
func (q *Queue) Get(cluster, id string) (Job, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	job, ok := q.state.Jobs[id]
	if !ok || job.Cluster != cluster {
		return Job{}, ErrNotFound
	}
	return clone(job), nil
}
func (q *Queue) Latest(cluster string) (*Job, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if !q.engine.known(cluster) {
		return nil, ErrNotFound
	}
	var latest Job
	found := false
	for _, j := range q.state.Jobs {
		if j.Cluster == cluster && (!found || j.CreatedAt.After(latest.CreatedAt)) {
			latest, found = j, true
		}
	}
	if !found {
		return nil, nil
	}
	result := clone(latest)
	return &result, nil
}
func (q *Queue) next() (Job, string, bool) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.failed {
		return Job{}, "", false
	}
	pending := []Job{}
	for _, j := range q.state.Jobs {
		if j.State == "queued" {
			pending = append(pending, j)
		}
	}
	if len(pending) == 0 {
		return Job{}, "", false
	}
	sort.Slice(pending, func(i, j int) bool { return pending[i].CreatedAt.Before(pending[j].CreatedAt) })
	j := pending[0]
	j.State = "running"
	next := q.state.copyIndex()
	next.Jobs[j.ID] = j
	if err := q.persist(next); err != nil {
		q.failed = true
		return Job{}, "", false
	}
	return j, q.state.Keys[j.ID], true
}
func (q *Queue) finish(j Job) {
	q.mu.Lock()
	defer q.mu.Unlock()
	next := q.state.copyIndex()
	now := time.Now().UTC()
	j.FinishedAt = &now
	next.Jobs[j.ID] = j
	if q.persist(next) != nil {
		q.failed = true
	}
}
func jobError(err error) string {
	switch {
	case errors.Is(err, ErrGCBusy):
		return "GC_BUSY"
	case errors.Is(err, ErrNeedsVerification):
		return "VERIFY_SOURCE_REQUIRED"
	case errors.Is(err, ErrConflict):
		return "STATE_CHANGED"
	case errors.Is(err, ErrSelectionConflict):
		return "SELECTION_CONFLICT"
	case errors.Is(err, ErrUnsupported):
		return "UNSUPPORTED_OPERATION"
	case errors.Is(err, context.DeadlineExceeded):
		return "TIMEOUT"
	default:
		return "SOURCE_ERROR"
	}
}
func (q *Queue) Run(ctx context.Context) {
	for {
		if ctx.Err() != nil {
			return
		}
		job, key, ok := q.next()
		if !ok {
			select {
			case <-ctx.Done():
				return
			case <-q.wake:
				continue
			}
		}
		if !ok {
			continue
		}
		if job.Kind == "execute" && !job.RecoveryOnly && job.Task == nil && time.Since(job.CreatedAt) > 2*time.Minute {
			job.State = "failed"
			job.ErrorCode = "AUTHORIZATION_EXPIRED"
			q.finish(job)
			continue
		}
		runCtx, cancel := context.WithTimeout(access.WithPrincipal(ctx, job.Principal), 10*time.Minute)
		var err error
		if job.Kind == "gc" {
			err = q.runGC(runCtx, &job)
			if ctx.Err() != nil {
				cancel()
				return
			}
		} else if job.Kind == "execute" && job.GCTarget != nil && job.Task != nil {
			// The durable deletion checkpoint exists. Never Execute it again.
			if job.Task.State != "succeeded" && job.Task.State != "awaiting_gc" {
				err = ErrNeedsVerification
			}
		} else if job.Kind == "execute" && job.RecoveryOnly {
			result, ok := q.engine.originalExecutionTask(job, key)
			if !ok {
				err = ErrVerificationDenied
			} else {
				result = q.reconcileExecution(runCtx, result)
				job.Task, job.TaskID = &result, result.ID
				if result.State != "succeeded" && result.State != "awaiting_gc" {
					err = ErrNeedsVerification
				}
			}
		} else if job.Kind == "reconcile" {
			var result Task
			result, err = q.engine.ReconcileTask(runCtx, job.Cluster, job.TaskID)
			if err == nil {
				job.Task, job.TaskID = &result, result.ID
				if result.State == "needs_verification" {
					err = ErrNeedsVerification
				}
			}
		} else if job.Kind == "scan" {
			var result Scan
			result, err = q.engine.Scan(runCtx, job.Cluster)
			if err == nil {
				job.Scan = &result
			}
		} else {
			var result Task
			result, err = q.engine.Execute(runCtx, job.Cluster, job.PlanID, job.PlanHash, key)
			if err == nil {
				result = q.reconcileExecution(runCtx, result)
				job.Task, job.TaskID = &result, result.ID
				if result.State != "succeeded" && result.State != "awaiting_gc" {
					err = errors.New("source task failed")
				}
			}
		}

		if job.Kind == "execute" && job.GCTarget != nil && job.Task != nil {
			// Persist deletion before touching Registry. A restart resumes this same GC identity.
			if job.GCQueuedAt == nil {
				now := time.Now().UTC()
				job.GCQueuedAt = &now
			}
			if saveErr := q.checkpoint(job); saveErr != nil {
				err = saveErr
			} else {
				pending := false
				for _, item := range job.Task.Items {
					pending = pending || item.State == "pending_gc"
				}
				if pending {
					gcErr := q.runGC(runCtx, &job)
					if gcErr != nil {
						err = gcErr
					}
				}
			}
		}

		if ctx.Err() != nil {
			// Keep the durable running checkpoint. Startup can reconcile a
			// proven original task without submitting its deletion again.
			cancel()
			return
		}
		cancel()
		job.State = "succeeded"
		if err != nil {
			job.State = "failed"
			job.ErrorCode = jobError(err)
		}
		q.finish(job)
	}
}
