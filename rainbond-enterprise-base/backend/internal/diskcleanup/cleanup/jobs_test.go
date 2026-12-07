package cleanup

import (
	"context"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/access"
	"path/filepath"
	"testing"
	"time"
)

func awaitJob(t *testing.T, q *Queue, id string) Job {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		j, err := q.Get("prod", id)
		if err != nil {
			t.Fatal(err)
		}
		if j.State == "succeeded" || j.State == "failed" {
			return j
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("job timed out")
	return Job{}
}
func TestDurableAsyncScan(t *testing.T) {
	e := setup(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	path := filepath.Join(t.TempDir(), "jobs.json")
	q, err := NewQueue(e, path)
	if err != nil {
		t.Fatal(err)
	}
	go q.Run(ctx)
	job, err := q.Submit(ctx, "prod", "scan", "", "", "scan-once")
	if err != nil {
		t.Fatal(err)
	}
	done := awaitJob(t, q, job.ID)
	if done.State != "succeeded" || done.Scan == nil || len(done.Scan.Items) == 0 {
		t.Fatal(done)
	}
	again, err := q.Submit(ctx, "prod", "scan", "", "", "scan-once")
	if err != nil || again.ID != job.ID {
		t.Fatal("idempotency", err)
	}
	restored, err := NewQueue(e, path)
	if err != nil {
		t.Fatal(err)
	}
	saved, err := restored.Get("prod", job.ID)
	if err != nil || saved.State != "succeeded" {
		t.Fatal(saved, err)
	}
	if _, err := q.Get("other", job.ID); err == nil {
		t.Fatal("cross cluster job")
	}
}
func TestPlanBoundToActor(t *testing.T) {
	e := setup(t)
	s, _ := e.Scan(context.Background(), "prod")
	a := access.WithPrincipal(context.Background(), access.Principal{Actor: "a", Enterprise: "e", Region: "prod"})
	b := access.WithPrincipal(context.Background(), access.Principal{Actor: "b", Enterprise: "e", Region: "prod"})
	p, err := e.Plan(a, "prod", s.ID, []string{"image-a"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = e.Execute(b, "prod", p.ID, p.Hash, "one"); err == nil {
		t.Fatal("actor binding lost")
	}
}

func TestAsyncExecutionPersistsResult(t *testing.T) {
	e := setup(t)
	s, err := e.Scan(context.Background(), "prod")
	if err != nil {
		t.Fatal(err)
	}
	p, err := e.Plan(context.Background(), "prod", s.ID, []string{"image-a"})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	q, err := NewQueue(e, "")
	if err != nil {
		t.Fatal(err)
	}
	go q.Run(ctx)
	job, err := q.Submit(ctx, "prod", "execute", p.ID, p.Hash, "execute-once")
	if err != nil {
		t.Fatal(err)
	}
	done := awaitJob(t, q, job.ID)
	if done.State != "succeeded" || done.Task == nil || done.Task.Count != 1 {
		t.Fatal(done)
	}
	again, err := q.Submit(ctx, "prod", "execute", p.ID, p.Hash, "execute-once")
	if err != nil || again.ID != job.ID {
		t.Fatal(again, err)
	}
}

func TestQueueExpiresSupersededScanPayloadWithoutLosingExecutionReceipts(t *testing.T) {
	e := setup(t)
	path := filepath.Join(t.TempDir(), "jobs.json")
	q, err := NewQueue(e, path)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	old := Job{ID: "old", Cluster: "prod", Kind: "scan", State: "succeeded", CreatedAt: now.Add(-time.Hour), Scan: &Scan{ID: "old-scan", Cluster: "prod"}}
	latest := Job{ID: "latest", Cluster: "prod", Kind: "scan", State: "succeeded", CreatedAt: now, Scan: &Scan{ID: "new-scan", Cluster: "prod"}}
	executed := Job{ID: "delete", Cluster: "prod", Kind: "execute", State: "succeeded", Task: &Task{ID: "receipt"}}
	s := q.state.copyIndex()
	s.Jobs[old.ID] = old
	s.Jobs[latest.ID] = latest
	s.Jobs[executed.ID] = executed
	s.Requests["::prod:original-request"] = "old"
	s.Keys["old"] = "original-request"
	if err := q.persist(s); err != nil {
		t.Fatal(err)
	}
	restored, err := NewQueue(e, path)
	if err != nil {
		t.Fatal(err)
	}
	prior, err := restored.Get("prod", "old")
	if err != nil {
		t.Fatal(err)
	}
	if prior.Scan != nil || prior.State != "expired" || prior.ErrorCode != "STATE_CHANGED" {
		t.Fatal("obsolete inventory still retained", prior.State)
	}
	current, _ := restored.Get("prod", "latest")
	if current.Scan == nil || current.Scan.ID != "new-scan" {
		t.Fatal("latest scan lost")
	}
	receipt, _ := restored.Get("prod", "delete")
	if receipt.Task == nil || receipt.Task.ID != "receipt" {
		t.Fatal("destructive recovery receipt lost")
	}
	replay, err := restored.Submit(context.Background(), "prod", "scan", "", "", "original-request")
	if err != nil || replay.ID != "old" || replay.State != "expired" {
		t.Fatal("expired request replayed scan", err)
	}
	if s.Jobs["old"].Scan == nil {
		t.Fatal("persistence mutated caller state")
	}
}
