package cleanup

import (
	"context"
	"path/filepath"
	"testing"
	"time"
)

type unifiedProvider struct {
	*gcQueueProvider
	deletes int
}

func (p *unifiedProvider) Delete(_ context.Context, _ string, items []Resource) (DeleteResult, error) {
	p.deletes++
	results := []ItemResult{}
	for _, item := range items {
		state := "deleted"
		if item.Category == "registry_unreferenced" {
			state = "pending_gc"
		}
		results = append(results, ItemResult{ResourceID: item.ID, State: state})
	}
	return DeleteResult{Items: results}, nil
}
func TestUnifiedCleanup(t *testing.T) {
	for _, tc := range []struct {
		name, id string
		restart  bool
	}{{"image", "image-a", false}, {"cache", "cache-a", false}, {"restart-after-delete", "image-a", true}} {
		t.Run(tc.name, func(t *testing.T) {
			p := &unifiedProvider{gcQueueProvider: &gcQueueProvider{FixtureProvider: NewFixtureProvider(), target: GCTarget{StorageID: "owned", Generation: "one", RegistryURL: "http://owned.test"}}}
			for n := range p.resources {
				if p.resources[n].ID == "image-a" {
					p.resources[n].Category = "registry_unreferenced"
				}
			}
			e, _ := NewEngine(p, filepath.Join(t.TempDir(), "engine.json"))
			ctx := context.Background()
			scan, _ := e.Scan(ctx, "prod")
			plan, err := e.PlanCleanup(ctx, "prod", scan.ID, []string{tc.id}, true)
			if err != nil {
				t.Fatal(err)
			}
			q, _ := NewQueue(e, filepath.Join(t.TempDir(), "jobs.json"))
			job, err := q.Submit(ctx, "prod", "execute", plan.ID, plan.Hash, "once")
			if err != nil {
				t.Fatal(err)
			}
			if tc.restart {
				j, key, _ := q.next()
				task, err := e.Execute(ctx, "prod", plan.ID, plan.Hash, key)
				if err != nil {
					t.Fatal(err)
				}
				j.Task, j.TaskID = &task, task.ID
				q.checkpoint(j)
				q, err = NewQueue(e, q.path)
				if err != nil {
					t.Fatal(err)
				}
			}
			run, cancel := context.WithCancel(ctx)
			defer cancel()
			go q.Run(run)
			var done Job
			deadline := time.Now().Add(15 * time.Second)
			for time.Now().Before(deadline) {
				done, _ = q.Get("prod", job.ID)
				if done.State == "succeeded" || done.State == "failed" {
					break
				}
				time.Sleep(10 * time.Millisecond)
			}
			if done.State != "succeeded" || p.deletes != 1 {
				t.Fatal(done, p.deletes)
			}
			if tc.id == "image-a" && (done.GC == nil || done.GC.State != "finished" || p.submits != 1) {
				t.Fatal("missing automatic reclamation", done)
			}
			if tc.id == "cache-a" && (done.GC != nil || p.submits != 0) {
				t.Fatal("file deletion started registry GC", done)
			}
			result := q.TaskResult(done.Task)
			if tc.id == "image-a" && result.CleanupState != "succeeded" {
				t.Fatal(result)
			}
			duplicate, err := q.Submit(ctx, "prod", "execute", plan.ID, plan.Hash, "once")
			if err != nil || duplicate.ID != job.ID {
				t.Fatal(duplicate, err)
			}
		})
	}
}

func TestUnifiedCleanupFailureRetriesOnlyReclamation(t *testing.T) {
	p := &unifiedProvider{gcQueueProvider: &gcQueueProvider{FixtureProvider: NewFixtureProvider(), state: "uncertain", target: GCTarget{StorageID: "owned", Generation: "one", RegistryURL: "http://owned.test"}}}
	for n := range p.resources {
		if p.resources[n].ID == "image-a" {
			p.resources[n].Category = "registry_unreferenced"
		}
	}
	e, _ := NewEngine(p, "")
	ctx := context.Background()
	scan, _ := e.Scan(ctx, "prod")
	plan, err := e.PlanCleanup(ctx, "prod", scan.ID, []string{"image-a"}, true)
	if err != nil {
		t.Fatal(err)
	}
	q, _ := NewQueue(e, "")
	j, err := q.Submit(ctx, "prod", "execute", plan.ID, plan.Hash, "retry-once")
	if err != nil {
		t.Fatal(err)
	}
	run, cancel := context.WithCancel(ctx)
	defer cancel()
	go q.Run(run)
	done := awaitJob(t, q, j.ID)
	result := q.TaskResult(done.Task)
	if done.State != "failed" || !result.CanResume || result.CleanupState != "failed" || p.deletes != 1 {
		t.Fatal(done, result, p.deletes)
	}
	p.state = "finished"
	resumed, err := q.ResumeTask(ctx, "prod", done.TaskID)
	if err != nil || resumed.ID != j.ID {
		t.Fatal(resumed, err)
	}
	done = awaitJob(t, q, j.ID)
	if done.State != "succeeded" || p.deletes != 1 || done.GC == nil {
		t.Fatal(done, p.deletes)
	}
}

func TestUnifiedCleanupRejectsChangedReclamationTarget(t *testing.T) {
	p := &unifiedProvider{gcQueueProvider: &gcQueueProvider{FixtureProvider: NewFixtureProvider(), target: GCTarget{StorageID: "owned", Generation: "one", RegistryURL: "http://owned.test"}}}
	for n := range p.resources {
		if p.resources[n].ID == "image-a" {
			p.resources[n].Category = "registry_unreferenced"
		}
	}
	e, _ := NewEngine(p, "")
	ctx := context.Background()
	scan, _ := e.Scan(ctx, "prod")
	plan, _ := e.PlanCleanup(ctx, "prod", scan.ID, []string{"image-a"}, true)
	p.target.Generation = "different"
	q, _ := NewQueue(e, "")
	if _, err := q.Submit(ctx, "prod", "execute", plan.ID, plan.Hash, "changed"); err == nil || p.deletes != 0 {
		t.Fatal("target changed without a new confirmation", err)
	}
}
