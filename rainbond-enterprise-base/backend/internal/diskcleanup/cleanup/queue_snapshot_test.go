package cleanup

import (
	"context"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestQueueTransitionDoesNotCopyScanHistory(t *testing.T) {
	q, err := NewQueue(setup(t), "")
	if err != nil {
		t.Fatal(err)
	}
	inventory := make([]Resource, 1000)
	for i := range inventory {
		inventory[i] = Resource{ID: strconv.Itoa(i), Name: strings.Repeat("image", 200)}
	}
	for i := 0; i < 4; i++ {
		id := "finished-" + strconv.Itoa(i)
		q.state.Jobs[id] = Job{ID: id, Cluster: "prod", Kind: "scan", State: "succeeded", Scan: &Scan{ID: id, Inventory: inventory}}
	}
	pending := Job{ID: "pending", Cluster: "prod", Kind: "scan", State: "queued"}
	q.state.Keys[pending.ID] = "request"
	q.state.Requests["::prod:request"] = pending.ID
	result := testing.Benchmark(func(b *testing.B) {
		for n := 0; n < b.N; n++ {
			q.state.Jobs[pending.ID] = pending
			if _, _, ok := q.next(); !ok {
				b.Fatal("job not started")
			}
		}
	})
	if result.N == 0 {
		t.Fatal("no successful queue transitions measured")
	}
	t.Logf("metadata transition allocates %d bytes per operation", result.AllocedBytesPerOp())
	if result.AllocedBytesPerOp() > 1<<20 {
		t.Fatalf("metadata transition allocated %d bytes per operation", result.AllocedBytesPerOp())
	}
}

func TestQueueSnapshotPreservesReceiptsAndFailedWriteAtomicity(t *testing.T) {
	q, err := NewQueue(setup(t), "")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	q.state.Jobs["finished"] = Job{ID: "finished", Cluster: "prod", Kind: "scan", State: "succeeded", FinishedAt: &now, Scan: &Scan{Inventory: []Resource{{Name: "retained"}}}}
	// A directory cannot be replaced by the atomic state-file rename.
	q.path = t.TempDir()
	if _, err := q.Submit(context.Background(), "prod", "scan", "", "", "new-request"); err == nil {
		t.Fatal("invalid persistence target accepted")
	}
	if len(q.state.Jobs) != 1 || len(q.state.Requests) != 0 || len(q.state.Keys) != 0 {
		t.Fatal("failed write changed live state")
	}
	received, err := q.Get("prod", "finished")
	if err != nil {
		t.Fatal(err)
	}
	received.Scan.Inventory[0].Name = "changed by caller"
	q.path = ""
	job, err := q.Submit(context.Background(), "prod", "scan", "", "", "new-request")
	if err != nil {
		t.Fatal(err)
	}
	replay, err := q.Submit(context.Background(), "prod", "scan", "", "", "new-request")
	if err != nil || replay.ID != job.ID {
		t.Fatal("idempotency changed", err)
	}
	saved, err := q.Get("prod", "finished")
	if err != nil || saved.Scan.Inventory[0].Name != "retained" {
		t.Fatal("history was mutated", err)
	}
}

func TestQueueLatestKeepsNewestReceiptIsolated(t *testing.T) {
	q, err := NewQueue(setup(t), "")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	for i := 0; i < 5; i++ {
		id := strconv.Itoa(i)
		q.state.Jobs[id] = Job{ID: id, Cluster: "prod", State: "succeeded", CreatedAt: now.Add(time.Duration(i) * time.Second), Scan: &Scan{Inventory: []Resource{{Name: id}}}}
	}
	latest, err := q.Latest("prod")
	if err != nil || latest == nil || latest.ID != "4" {
		t.Fatal("wrong latest job", err)
	}
	latest.Scan.Inventory[0].Name = "caller mutation"
	again, err := q.Latest("prod")
	if err != nil || again.Scan.Inventory[0].Name != "4" {
		t.Fatal("latest receipt was mutated", err)
	}
}
