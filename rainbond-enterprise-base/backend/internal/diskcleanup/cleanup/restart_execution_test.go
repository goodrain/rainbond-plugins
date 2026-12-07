package cleanup

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/access"
)

func TestInterruptedExecuteResumesOnlyItsOriginalTask(t *testing.T) {
	p := &delayedOriginalReceiptProvider{verificationProvider: &verificationProvider{FixtureProvider: NewFixtureProvider()}}
	dir := t.TempDir()
	e, err := NewEngine(p, filepath.Join(dir, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	ctx := access.WithPrincipal(context.Background(), access.Principal{Actor: "admin", Enterprise: "e", Region: "prod"})
	scan, _ := e.Scan(ctx, "prod")
	plan, _ := e.Plan(ctx, "prod", scan.ID, []string{"image-a"})
	q, _ := NewQueue(e, filepath.Join(dir, "jobs.json"))
	job, err := q.Submit(ctx, "prod", "execute", plan.ID, plan.Hash, "original")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, ok := q.next(); !ok {
		t.Fatal("not running")
	}
	task, err := e.Execute(ctx, "prod", plan.ID, plan.Hash, "original")
	if err != nil {
		t.Fatal(err)
	}
	// Reproduce the durable checkpoint left while native execution is in flight.
	saved := clone(e.state)
	original := saved.Tasks[task.ID]
	original.State = "running"
	saved.Tasks[task.ID] = original
	delete(saved.Plans, plan.ID)
	if err := e.save(saved); err != nil {
		t.Fatal(err)
	}
	state := q.state.copyIndex()
	old := state.Jobs[job.ID]
	old.CreatedAt = time.Now().Add(-time.Hour)
	state.Jobs[job.ID] = old
	if err := q.persist(state); err != nil {
		t.Fatal(err)
	}
	e, err = NewEngine(p, filepath.Join(dir, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	q, err = NewQueue(e, filepath.Join(dir, "jobs.json"))
	if err != nil {
		t.Fatal(err)
	}
	pending, _ := q.Get("prod", job.ID)
	if pending.State != "queued" || pending.Kind != "execute" || pending.TaskID != task.ID {
		t.Fatal("lost original in-flight task", pending)
	}
	run, cancel := context.WithCancel(ctx)
	defer cancel()
	go q.Run(run)
	done := awaitJob(t, q, job.ID)
	if done.State != "succeeded" || done.Task == nil || done.Task.ID != task.ID || p.deletes != 1 {
		t.Fatal("replayed execution or lost original result", done, p.deletes)
	}
	duplicate, err := q.Submit(ctx, "prod", "execute", plan.ID, plan.Hash, "original")
	if err != nil || duplicate.ID != job.ID || p.deletes != 1 {
		t.Fatal("lost idempotency after restart", err)
	}
}

func TestInterruptedExecuteWithoutOriginalTaskIsNotReplayed(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	scan, _ := e.Scan(ctx, "prod")
	plan, _ := e.Plan(ctx, "prod", scan.ID, []string{"image-a"})
	file := filepath.Join(t.TempDir(), "jobs.json")
	q, _ := NewQueue(e, file)
	job, _ := q.Submit(ctx, "prod", "execute", plan.ID, plan.Hash, "not-started")
	q.next()
	q, err := NewQueue(e, file)
	if err != nil {
		t.Fatal(err)
	}
	pending, _ := q.Get("prod", job.ID)
	if pending.State != "failed" || pending.ErrorCode != "INTERRUPTED_VERIFY_SOURCE" {
		t.Fatal("invented a resumable execution", pending)
	}
}

type shutdownReceiptProvider struct {
	*delayedOriginalReceiptProvider
	entered chan struct{}
}

func (p *shutdownReceiptProvider) Delete(ctx context.Context, cluster string, items []Resource) (DeleteResult, error) {
	p.original = ExecutionID(ctx)
	p.deletes++
	close(p.entered)
	<-ctx.Done()
	return DeleteResult{}, ctx.Err()
}
func TestShutdownPreservesExecutionForOriginalReceiptRecovery(t *testing.T) {
	p := &shutdownReceiptProvider{delayedOriginalReceiptProvider: &delayedOriginalReceiptProvider{verificationProvider: &verificationProvider{FixtureProvider: NewFixtureProvider()}}, entered: make(chan struct{})}
	dir := t.TempDir()
	file := filepath.Join(dir, "state.json")
	jobs := filepath.Join(dir, "jobs.json")
	e, _ := NewEngine(p, file)
	ctx := access.WithPrincipal(context.Background(), access.Principal{Actor: "admin", Enterprise: "e", Region: "prod"})
	scan, _ := e.Scan(ctx, "prod")
	plan, _ := e.Plan(ctx, "prod", scan.ID, []string{"image-a"})
	q, _ := NewQueue(e, jobs)
	job, err := q.Submit(ctx, "prod", "execute", plan.ID, plan.Hash, "shutdown-once")
	if err != nil {
		t.Fatal(err)
	}
	run, cancel := context.WithCancel(ctx)
	defer cancel()
	stopped := make(chan struct{})
	go func() { q.Run(run); close(stopped) }()
	select {
	case <-p.entered:
	case <-time.After(time.Second):
		t.Fatal("not executing")
	}
	cancel()
	select {
	case <-stopped:
	case <-time.After(time.Second):
		t.Fatal("did not stop")
	}
	interrupted, _ := q.Get("prod", job.ID)
	if interrupted.State != "running" {
		t.Fatal("shutdown discarded in-flight checkpoint", interrupted.State)
	}
	e, err = NewEngine(p, file)
	if err != nil {
		t.Fatal(err)
	}
	q, err = NewQueue(e, jobs)
	if err != nil {
		t.Fatal(err)
	}
	next, stop := context.WithCancel(ctx)
	defer stop()
	go q.Run(next)
	done := awaitJob(t, q, job.ID)
	if done.State != "succeeded" || done.Task == nil || done.Task.ID != p.original || p.deletes != 1 {
		t.Fatal("restart replayed original deletion", done, p.deletes)
	}
}

func TestRestartCannotAttachAnUnrelatedExecution(t *testing.T) {
	e := setup(t)
	ctx := access.WithPrincipal(context.Background(), access.Principal{Actor: "admin", Enterprise: "e", Region: "prod"})
	scan, _ := e.Scan(ctx, "prod")
	plan, _ := e.Plan(ctx, "prod", scan.ID, []string{"image-a"})
	task, err := e.Execute(ctx, "prod", plan.ID, plan.Hash, "original")
	if err != nil {
		t.Fatal(err)
	}
	original := Job{Cluster: "prod", Kind: "execute", Principal: access.FromContext(ctx), PlanID: plan.ID, PlanHash: plan.Hash}
	if got, ok := e.originalExecutionTask(original, "original"); !ok || got.ID != task.ID {
		t.Fatal("missing original task")
	}
	for _, change := range []func(*Job){
		func(j *Job) { j.PlanHash = "different" },
		func(j *Job) { j.PlanID = "different" },
		func(j *Job) { j.Principal.Actor = "other" },
		func(j *Job) { j.Principal.Enterprise = "other" },
		func(j *Job) { j.TaskID = "other" },
		func(j *Job) { j.Cluster = "other" },
	} {
		altered := original
		change(&altered)
		if _, ok := e.originalExecutionTask(altered, "original"); ok {
			t.Fatal("attached unrelated execution")
		}
	}
	if _, ok := e.originalExecutionTask(original, "different-key"); ok {
		t.Fatal("ignored original idempotency key")
	}
}
