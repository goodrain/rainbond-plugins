package cleanup

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/access"
)

type gcQueueProvider struct {
	executor string
	cancels  int
	*FixtureProvider
	target                    GCTarget
	state                     string
	submits, starts, restores int
}

func (p *gcQueueProvider) GCTarget(context.Context, string) (GCTarget, error) { return p.target, nil }
func (p *gcQueueProvider) InspectGC(_ context.Context, _ string, target GCTarget, _ string) (GCProgress, error) {
	if target != p.target {
		return GCProgress{}, ErrConflict
	}
	if p.state == "" {
		return GCProgress{}, ErrNotFound
	}
	return GCProgress{StorageID: target.StorageID, Generation: target.Generation, OperationID: "original", ExecutorState: p.executor, JobUID: "job", State: p.state, Outcome: "succeeded", Before: &GCMeasurement{TotalBytes: 100, AvailableBytes: 10}, After: &GCMeasurement{TotalBytes: 100, AvailableBytes: 20}}, nil
}
func (p *gcQueueProvider) SubmitGC(context.Context, string, GCTarget, string) error {
	p.submits++
	p.state = "draining"
	return nil
}
func (p *gcQueueProvider) StartGC(context.Context, string, GCTarget, string) error {
	p.starts++
	p.state = "restore_pending"
	return nil
}
func (p *gcQueueProvider) RestoreGC(context.Context, string, GCTarget, string) error {
	p.restores++
	p.state = "finished"
	return nil
}
func TestGCQueueRestartsWithOriginalConfirmationAndTarget(t *testing.T) {
	provider := &gcQueueProvider{FixtureProvider: NewFixtureProvider(), target: GCTarget{StorageID: "owned", Generation: "one", RegistryURL: "http://owned.test"}}
	engine, err := NewEngine(provider, filepath.Join(t.TempDir(), "engine.json"))
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	plan, err := engine.PlanGC(ctx, "prod")
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "queue.json")
	queue, err := NewQueue(engine, path)
	if err != nil {
		t.Fatal(err)
	}
	job, err := queue.Submit(ctx, "prod", "gc", plan.ID, plan.Hash, "confirmed-gc")
	if err != nil {
		t.Fatal(err)
	}
	started, _, ok := queue.next()
	if !ok || started.ID != job.ID {
		t.Fatal("not persisted before execution")
	}
	if err := provider.SubmitGC(ctx, "prod", plan.Target, job.ID); err != nil {
		t.Fatal(err)
	}
	resumed, err := NewQueue(engine, path)
	if err != nil {
		t.Fatal(err)
	}
	restored, err := resumed.Get("prod", job.ID)
	if err != nil || restored.State != "queued" || restored.GCTarget == nil || *restored.GCTarget != plan.Target {
		t.Fatal(restored, err)
	}
	result, err := engine.advanceGC(ctx, restored)
	if err != nil || result.State != "draining" || provider.submits != 1 || provider.starts != 1 {
		t.Fatal("restart repeated submission", result, err)
	}
	restored.GC = &result
	result, err = engine.advanceGC(ctx, restored)
	if err != nil || provider.restores != 1 {
		t.Fatal(result, err)
	}
	result, err = engine.advanceGC(ctx, restored)
	if err != nil || result.State != "finished" || provider.starts != 1 {
		t.Fatal(result, err)
	}
}
func TestGCConfirmationRejectsOtherActorAndExpiredMissingOperation(t *testing.T) {
	provider := &gcQueueProvider{FixtureProvider: NewFixtureProvider(), target: GCTarget{StorageID: "owned", Generation: "one", RegistryURL: "http://owned.test"}}
	engine, err := NewEngine(provider, "")
	if err != nil {
		t.Fatal(err)
	}
	actor := access.WithPrincipal(context.Background(), access.Principal{Actor: "a", Enterprise: "enterprise", Region: "prod"})
	other := access.WithPrincipal(context.Background(), access.Principal{Actor: "b", Enterprise: "enterprise", Region: "prod"})
	plan, err := engine.PlanGC(actor, "prod")
	if err != nil {
		t.Fatal(err)
	}
	queue, err := NewQueue(engine, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := queue.Submit(other, "prod", "gc", plan.ID, plan.Hash, "other"); err == nil {
		t.Fatal("other actor confirmed plan")
	}
	target := plan.Target
	if _, err := engine.advanceGC(actor, Job{ID: "expired", Cluster: "prod", Kind: "gc", GCTarget: &target, CreatedAt: time.Now().Add(-3 * time.Minute)}); err == nil || provider.submits != 0 {
		t.Fatal("expired task started a new operation", err)
	}
	provider.target.Generation = "replacement"
	if _, err := queue.Submit(actor, "prod", "gc", plan.ID, plan.Hash, "changed"); err == nil {
		t.Fatal("confirmation retargeted")
	}
}

func TestUnresolvedGCHistorySurvivesPruningAndResumeKeepsIdentity(t *testing.T) {
	provider := &gcQueueProvider{FixtureProvider: NewFixtureProvider(), target: GCTarget{StorageID: "owned", Generation: "one", RegistryURL: "http://owned.test"}}
	engine, err := NewEngine(provider, "")
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	plan, err := engine.PlanGC(ctx, "prod")
	if err != nil {
		t.Fatal(err)
	}
	queue, err := NewQueue(engine, "")
	if err != nil {
		t.Fatal(err)
	}
	job, err := queue.Submit(ctx, "prod", "gc", plan.ID, plan.Hash, "gc")
	if err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-8 * 24 * time.Hour)
	job.State = "failed"
	job.FinishedAt = &old
	job.GC = &GCProgress{OperationID: "original", State: "exclusive"}
	queue.state.Jobs[job.ID] = job
	scan, err := queue.Submit(ctx, "prod", "scan", "", "", "scan")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := queue.Get("prod", job.ID); err != nil {
		t.Fatal("unresolved maintenance receipt pruned")
	}
	if _, err := queue.ResumeGC(ctx, "prod", job.ID); err == nil {
		t.Fatal("recovery overlapped active scan")
	}
	scan.State = "succeeded"
	queue.finish(scan)
	resumed, err := queue.ResumeGC(ctx, "prod", job.ID)
	if err != nil || resumed.ID != job.ID || resumed.CreatedAt != job.CreatedAt || *resumed.GCTarget != plan.Target || resumed.GC.OperationID != "original" {
		t.Fatal("recovery changed original authorization", resumed, err)
	}
}

func TestGCWorkerRecordsOriginalCompletedReceipt(t *testing.T) {
	provider := &gcQueueProvider{FixtureProvider: NewFixtureProvider(), target: GCTarget{StorageID: "owned", Generation: "one", RegistryURL: "http://owned.test"}, state: "finished"}
	engine, err := NewEngine(provider, "")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	plan, err := engine.PlanGC(ctx, "prod")
	if err != nil {
		t.Fatal(err)
	}
	queue, err := NewQueue(engine, filepath.Join(t.TempDir(), "gc.json"))
	if err != nil {
		t.Fatal(err)
	}
	job, err := queue.Submit(ctx, "prod", "gc", plan.ID, plan.Hash, "confirmed")
	if err != nil {
		t.Fatal(err)
	}
	go queue.Run(ctx)
	done := awaitJob(t, queue, job.ID)
	if done.State != "succeeded" || done.GC == nil || done.GC.OperationID != "original" || provider.submits != 0 || provider.starts != 0 || provider.restores != 0 {
		t.Fatal("completed GC replayed", done)
	}
	copy, err := queue.Get("prod", job.ID)
	if err != nil {
		t.Fatal(err)
	}
	copy.GC.After.AvailableBytes = 999
	stored, _ := queue.Get("prod", job.ID)
	if stored.GC.After.AvailableBytes != 20 {
		t.Fatal("caller changed durable observation")
	}
}

func TestFailedGCJobCancelsOnlyBeforeExecutionPermission(t *testing.T) {
	provider := &gcQueueProvider{FixtureProvider: NewFixtureProvider(), target: GCTarget{StorageID: "owned", Generation: "one", RegistryURL: "http://owned.test"}, state: "draining", executor: "failed"}
	engine, err := NewEngine(provider, "")
	if err != nil {
		t.Fatal(err)
	}
	job := Job{ID: "original", Cluster: "prod", Kind: "gc", GCTarget: &provider.target, CreatedAt: time.Now()}
	if _, err := engine.advanceGC(context.Background(), job); err != nil || provider.cancels != 1 || provider.starts != 0 {
		t.Fatal("failed pre-execution job not reconciled", err)
	}
	provider.state = "exclusive"
	if _, err := engine.advanceGC(context.Background(), job); err == nil || provider.cancels != 1 {
		t.Fatal("admitted executor failure unlocked storage", err)
	}
}

func (p *gcQueueProvider) CancelFailedGC(context.Context, string, GCTarget, string) error {
	if p.state != "draining" {
		return ErrConflict
	}
	p.cancels++
	p.state = "finished"
	return nil
}
