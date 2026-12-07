package cleanup

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/access"
)

func TestQueueTreatsConfirmedDeletionAwaitingGCAsCompleted(t *testing.T) {
	for _, mode := range []string{"execute", "interrupted", "legacy-failed", "legacy-uncertain"} {
		t.Run(mode, func(t *testing.T) {
			p := &receiptProvider{FixtureProvider: NewFixtureProvider(), result: DeleteResult{Items: []ItemResult{{ResourceID: "image-a", State: "pending_gc"}}}}
			dir := t.TempDir()
			e, err := NewEngine(p, filepath.Join(dir, "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			ctx := access.WithPrincipal(context.Background(), access.Principal{Actor: "admin", Enterprise: "e", Region: "prod"})
			scan, _ := e.Scan(ctx, "prod")
			plan, err := e.Plan(ctx, "prod", scan.ID, []string{"image-a"})
			if err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(dir, "jobs.json")
			q, err := NewQueue(e, path)
			if err != nil {
				t.Fatal(err)
			}
			job, err := q.Submit(ctx, "prod", "execute", plan.ID, plan.Hash, "once")
			if err != nil {
				t.Fatal(err)
			}
			if mode != "execute" {
				q.next()
				task, err := e.Execute(ctx, "prod", plan.ID, plan.Hash, "once")
				if err != nil {
					t.Fatal(err)
				}
				if mode == "legacy-failed" || mode == "legacy-uncertain" {
					state := q.state.copyIndex()
					previous := state.Jobs[job.ID]
					previous.State, previous.ErrorCode, previous.Task = "failed", "SOURCE_ERROR", &task
					now := time.Now().UTC()
					previous.FinishedAt = &now
					state.Jobs[job.ID] = previous
					if err := q.persist(state); err != nil {
						t.Fatal(err)
					}
					if mode == "legacy-uncertain" {
						saved := clone(e.state)
						original := saved.Tasks[task.ID]
						original.State, original.Items[0].State = "needs_verification", "unknown"
						saved.Tasks[task.ID] = original
						if err := e.save(saved); err != nil {
							t.Fatal(err)
						}
					}
				}
				e, err = NewEngine(p, e.path)
				if err != nil {
					t.Fatal(err)
				}
				q, err = NewQueue(e, path)
				if err != nil {
					t.Fatal(err)
				}
			}
			run, cancel := context.WithCancel(ctx)
			defer cancel()
			go q.Run(run)
			done := awaitJob(t, q, job.ID)
			if mode == "legacy-uncertain" {
				if done.State != "failed" || done.ErrorCode != "SOURCE_ERROR" || p.calls != 1 {
					t.Fatal("uncertain deletion was promoted to success", done, p.calls)
				}
				return
			}
			if done.State != "succeeded" || done.ErrorCode != "" || done.Task == nil || done.Task.State != "awaiting_gc" || done.TaskID != done.Task.ID || p.calls != 1 {
				t.Fatal("confirmed deletion mislabeled or replayed", done, p.calls)
			}
		})
	}
}
