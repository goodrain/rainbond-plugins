package cleanup

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/access"
)

type delayedOriginalReceiptProvider struct {
	*verificationProvider
	original string
	reads    int
	pending  bool
}

func (p *delayedOriginalReceiptProvider) Delete(ctx context.Context, cluster string, items []Resource) (DeleteResult, error) {
	p.original = ExecutionID(ctx)
	return p.verificationProvider.Delete(ctx, cluster, items)
}
func (p *delayedOriginalReceiptProvider) CanReconcileResource(cluster, task string, r Resource) bool {
	return cluster == "prod" && task == p.original && r.ID == "image-a"
}
func (p *delayedOriginalReceiptProvider) ReconcileResource(_ context.Context, cluster, task string, r Resource) ItemResult {
	if !p.CanReconcileResource(cluster, task, r) {
		panic("changed original task")
	}
	p.reads++
	state := "unknown"
	if !p.pending && p.reads >= 2 {
		state = "deleted"
	}
	return ItemResult{ResourceID: r.ID, State: state}
}
func TestExecuteQueueFinalizesOriginalReceiptWithoutAnotherDelete(t *testing.T) {
	p := &delayedOriginalReceiptProvider{verificationProvider: &verificationProvider{FixtureProvider: NewFixtureProvider()}}
	e, err := NewEngine(p, filepath.Join(t.TempDir(), "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	ctx := access.WithPrincipal(context.Background(), access.Principal{Actor: "admin", Enterprise: "e", Region: "prod"})
	scan, err := e.Scan(ctx, "prod")
	if err != nil {
		t.Fatal(err)
	}
	plan, err := e.Plan(ctx, "prod", scan.ID, []string{"image-a"})
	if err != nil {
		t.Fatal(err)
	}
	q, err := NewQueue(e, filepath.Join(t.TempDir(), "jobs.json"))
	if err != nil {
		t.Fatal(err)
	}
	job, err := q.Submit(ctx, "prod", "execute", plan.ID, plan.Hash, "one-native-delete")
	if err != nil {
		t.Fatal(err)
	}
	run, cancel := context.WithCancel(ctx)
	defer cancel()
	go q.Run(run)
	done := awaitJob(t, q, job.ID)
	if done.State != "succeeded" || done.Task == nil || done.Task.ID != p.original || done.Task.Count != 1 || p.deletes != 1 || p.reads != 2 {
		t.Fatalf("not finalized from original receipt: %+v deletes=%d reads=%d", done, p.deletes, p.reads)
	}
	again, err := q.Submit(ctx, "prod", "execute", plan.ID, plan.Hash, "one-native-delete")
	if err != nil || again.ID != job.ID || p.deletes != 1 {
		t.Fatal("replayed native deletion", err)
	}
}
func TestAutomaticOriginalReceiptWaitStopsOnDeadline(t *testing.T) {
	p := &delayedOriginalReceiptProvider{verificationProvider: &verificationProvider{FixtureProvider: NewFixtureProvider()}, pending: true}
	e, _ := NewEngine(p, "")
	ctx := access.WithPrincipal(context.Background(), access.Principal{Actor: "admin", Enterprise: "e", Region: "prod"})
	scan, _ := e.Scan(ctx, "prod")
	plan, _ := e.Plan(ctx, "prod", scan.ID, []string{"image-a"})
	task, err := e.Execute(ctx, "prod", plan.ID, plan.Hash, "once")
	if err != nil {
		t.Fatal(err)
	}
	q, _ := NewQueue(e, "")
	bounded, cancel := context.WithTimeout(ctx, 100*time.Millisecond)
	defer cancel()
	result := q.reconcileExecution(bounded, task)
	if result.ID != task.ID || result.State != "needs_verification" || result.Count != 0 || p.deletes != 1 || p.reads > 1 {
		t.Fatal("invented completion or replayed deletion", result, p.deletes, p.reads)
	}
}
