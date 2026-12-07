package cleanup

import (
	"context"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/access"
	"path/filepath"
	"testing"
)

type originalReceiptProvider struct {
	*verificationProvider
	taskID     string
	reconciles int
}

func (p *originalReceiptProvider) ReconcileResource(_ context.Context, cluster, taskID string, r Resource) ItemResult {
	p.reconciles++
	if cluster != "prod" || taskID != p.taskID || r.ID != "image-a" {
		panic("original identity changed")
	}
	return ItemResult{ResourceID: r.ID, State: "deleted"}
}
func TestReconcileUsesSavedOriginalTaskWithoutDeletionReplay(t *testing.T) {
	p := &originalReceiptProvider{verificationProvider: &verificationProvider{FixtureProvider: NewFixtureProvider()}}
	path := filepath.Join(t.TempDir(), "state.json")
	e, err := NewEngine(p, path)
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
	task, err := e.Execute(ctx, "prod", plan.ID, plan.Hash, "original")
	if err != nil || task.State != "needs_verification" {
		t.Fatal(task, err)
	}
	p.taskID = task.ID
	if _, err := e.Scan(ctx, "prod"); err != nil {
		t.Fatal(err)
	}
	e, err = NewEngine(p, path)
	if err != nil {
		t.Fatal(err)
	}
	wrong := access.WithPrincipal(context.Background(), access.Principal{Actor: "admin", Enterprise: "different", Region: "prod"})
	if _, err := e.ReconcileTask(wrong, "prod", task.ID); err == nil || p.reconciles != 0 {
		t.Fatal("cross-enterprise recovery", err)
	}
	recovered, err := e.ReconcileTask(ctx, "prod", task.ID)
	if err != nil || recovered.State != "succeeded" || recovered.Count != 1 || recovered.ReclaimedBytes != nil {
		t.Fatal(recovered, err)
	}
	if p.deletes != 1 || p.reconciles != 1 {
		t.Fatal("native deletion replayed", p.deletes, p.reconciles)
	}
	again, err := e.ReconcileTask(ctx, "prod", task.ID)
	if err != nil || again.Count != 1 || p.reconciles != 1 {
		t.Fatal("final receipt recounted", again, err)
	}
}

func TestQueueRecoverySurvivesRestartWithoutExecute(t *testing.T) {
	p := &originalReceiptProvider{verificationProvider: &verificationProvider{FixtureProvider: NewFixtureProvider()}}
	e, err := NewEngine(p, filepath.Join(t.TempDir(), "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	ctx := access.WithPrincipal(context.Background(), access.Principal{Actor: "admin", Enterprise: "e", Region: "prod"})
	scan, _ := e.Scan(ctx, "prod")
	plan, _ := e.Plan(ctx, "prod", scan.ID, []string{"image-a"})
	task, err := e.Execute(ctx, "prod", plan.ID, plan.Hash, "original")
	if err != nil {
		t.Fatal(err)
	}
	p.taskID = task.ID
	path := filepath.Join(t.TempDir(), "jobs.json")
	q, err := NewQueue(e, path)
	if err != nil {
		t.Fatal(err)
	}
	job, err := q.ResumeTask(ctx, "prod", task.ID)
	if err != nil {
		t.Fatal(err)
	}
	// Persist running, then restart before the source receipt was reconciled.
	if _, _, ok := q.next(); !ok {
		t.Fatal("missing queued recovery")
	}
	q, err = NewQueue(e, path)
	if err != nil {
		t.Fatal(err)
	}
	run, cancel := context.WithCancel(ctx)
	defer cancel()
	go q.Run(run)
	done := awaitJob(t, q, job.ID)
	if done.State != "succeeded" || done.Task == nil || done.Task.ID != task.ID || p.deletes != 1 {
		t.Fatal("recovery replayed execution", done, p.deletes)
	}
	repeat, err := q.ResumeTask(ctx, "prod", task.ID)
	if err != nil || repeat.ID != job.ID {
		t.Fatal("duplicate recovery", repeat, err)
	}
}

func (p *originalReceiptProvider) CanReconcileResource(cluster, taskID string, r Resource) bool {
	return cluster == "prod" && taskID == p.taskID && r.ID == "image-a"
}

type sequentialReceiptProvider struct{ originalReceiptProvider }

func (*sequentialReceiptProvider) StopsAfterDeletionError() bool { return true }

func TestRecoverySeparatesUnattemptedTailFromUnknownExecution(t *testing.T) {
	p := &sequentialReceiptProvider{originalReceiptProvider: originalReceiptProvider{verificationProvider: &verificationProvider{FixtureProvider: NewFixtureProvider()}, taskID: "original"}}
	e, err := NewEngine(p, filepath.Join(t.TempDir(), "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	principal := access.Principal{Actor: "admin", Enterprise: "e", Region: "prod"}
	task := Task{ID: "original", Cluster: "prod", Principal: principal, State: "needs_verification", Items: []ItemResult{
		{ResourceID: "image-a", State: "unknown", ErrorCode: "SOURCE_ERROR"},
		{ResourceID: "cache-a", State: "unknown", ErrorCode: "MISSING_RECEIPT"},
	}}
	e.state.Tasks[task.ID] = task
	e.state.TaskTargets[task.ID] = []Resource{{ID: "image-a", Cluster: "prod"}, {ID: "cache-a", Cluster: "prod"}}
	if err := e.save(e.state); err != nil {
		t.Fatal(err)
	}
	e, err = NewEngine(p, e.path)
	if err != nil {
		t.Fatal(err)
	}
	e.provider = &p.originalReceiptProvider
	if got, _ := e.Task("prod", task.ID); got.CanResume || got.Items[1].State != "unknown" {
		t.Fatal("provider without ordered receipt contract inferred non-execution", got)
	}
	e.provider = p
	got, _ := e.Task("prod", task.ID)
	if !got.CanResume || got.Items[1].State != "failed" {
		t.Fatal("unattempted item blocked original recovery", got)
	}
	got, err = e.ReconcileTask(access.WithPrincipal(context.Background(), principal), "prod", task.ID)
	if err != nil || got.State != "partial" || got.Count != 1 || p.reconciles != 1 || p.deletes != 0 {
		t.Fatal("recovery replayed or lost receipts", got, err)
	}
	if err := e.checkDeletion(context.Background(), "prod", []Resource{{ID: "cache-a", Cluster: "prod", Category: "nodeResources"}}); err != nil {
		t.Fatal("never-started resource stayed blocked", err)
	}
	for _, items := range [][]ItemResult{
		{{ResourceID: "image-a", State: "unknown", ErrorCode: "MISSING_RECEIPT"}, {ResourceID: "cache-a", State: "unknown", ErrorCode: "MISSING_RECEIPT"}},
		{{ResourceID: "image-a", State: "unknown", ErrorCode: "SOURCE_ERROR"}, {ResourceID: "cache-a", State: "unknown", ErrorCode: "SOURCE_ERROR"}},
	} {
		task.Items = items
		e.state.Tasks[task.ID] = task
		got, _ = e.Task("prod", task.ID)
		if got.CanResume || got.Items[1].State != "unknown" {
			t.Fatal("uncertain execution was declared unattempted", got)
		}
	}
}
func TestRecoveryAvailabilityComesFromOriginalRecords(t *testing.T) {
	p := &originalReceiptProvider{verificationProvider: &verificationProvider{FixtureProvider: NewFixtureProvider()}}
	path := filepath.Join(t.TempDir(), "state.json")
	e, err := NewEngine(p, path)
	if err != nil {
		t.Fatal(err)
	}
	ctx := access.WithPrincipal(context.Background(), access.Principal{Actor: "admin", Enterprise: "e", Region: "prod"})
	scan, _ := e.Scan(ctx, "prod")
	plan, _ := e.Plan(ctx, "prod", scan.ID, []string{"image-a"})
	task, err := e.Execute(ctx, "prod", plan.ID, plan.Hash, "original")
	if err != nil {
		t.Fatal(err)
	}
	if task.CanResume {
		t.Fatal("missing source record offered recovery")
	}
	p.taskID = task.ID
	task, err = e.Task("prod", task.ID)
	if err != nil || !task.CanResume {
		t.Fatal("original recovery unavailable", err)
	}
	e, err = NewEngine(ReadOnlyProvider{Provider: p}, path)
	if err != nil {
		t.Fatal(err)
	}
	task, err = e.Task("prod", task.ID)
	if err != nil || task.CanResume {
		t.Fatal("read-only mode exposed mutation recovery", err)
	}
}

type retirementReceiptProvider struct{ reads int }

func (p *retirementReceiptProvider) Clusters(context.Context) ([]Cluster, error) { return nil, nil }
func (p *retirementReceiptProvider) Overview(context.Context, string) (Overview, error) {
	return Overview{}, nil
}
func (p *retirementReceiptProvider) Inventory(context.Context, string) ([]Resource, error) {
	return nil, nil
}
func (p *retirementReceiptProvider) CheckOperation(context.Context, string, string, string) error {
	return nil
}
func (p *retirementReceiptProvider) ApplyPolicy(context.Context, string, string, Rule) error {
	return nil
}
func (p *retirementReceiptProvider) Delete(context.Context, string, []Resource) (DeleteResult, error) {
	panic("replayed retirement")
}
func (p *retirementReceiptProvider) CanReconcileResource(cluster, task string, r Resource) bool {
	return cluster == "prod" && task == "task" && r.ID == "upload" && r.Retirement != nil && r.Retirement.Kind == "upload_chunks"
}
func (p *retirementReceiptProvider) ReconcileResource(_ context.Context, cluster, task string, r Resource) ItemResult {
	if !p.CanReconcileResource(cluster, task, r) {
		panic("changed retirement identity")
	}
	p.reads++
	return ItemResult{ResourceID: r.ID, State: "deleted"}
}

func TestReconcileAllowsOnlyProviderVerifiedRetirementReceipt(t *testing.T) {
	p := &retirementReceiptProvider{}
	e, err := NewEngine(p, "")
	if err != nil {
		t.Fatal(err)
	}
	principal := access.Principal{Actor: "7", Enterprise: "e", Region: "prod"}
	e.state.Tasks["task"] = Task{ID: "task", Cluster: "prod", Principal: principal, State: "needs_verification", Items: []ItemResult{{ResourceID: "upload", State: "unknown"}}}
	e.state.TaskTargets["task"] = []Resource{{ID: "upload", Cluster: "prod", Category: "uploads", ResourceType: "upload_chunks", Retirement: &RecordRetirement{Protocol: 1, Kind: "upload_chunks", Rank: 1, Expected: []byte(`{}`)}}}
	task, err := e.Task("prod", "task")
	if err != nil || !task.CanResume {
		t.Fatal("verified retirement recovery unavailable", err, task.CanResume)
	}
	ctx := access.WithPrincipal(context.Background(), principal)
	task, err = e.ReconcileTask(ctx, "prod", "task")
	if err != nil || task.State != "succeeded" || task.Count != 1 || p.reads != 1 {
		t.Fatal(task, err, p.reads)
	}
}
