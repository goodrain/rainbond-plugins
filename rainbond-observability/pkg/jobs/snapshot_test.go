package jobs

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"github.com/sirupsen/logrus"
	logtest "github.com/sirupsen/logrus/hooks/test"
)

type fakeSnapshotStore struct {
	calls   int
	called  chan struct{}
	refresh func(context.Context) error
}

func (f *fakeSnapshotStore) RefreshRouteGroupSnapshots(ctx context.Context) error {
	f.calls++
	if f.called != nil {
		f.called <- struct{}{}
	}
	if f.refresh != nil {
		return f.refresh(ctx)
	}
	return nil
}

func TestSnapshotJobRunOnceRefreshesSnapshots(t *testing.T) {
	store := &fakeSnapshotStore{}
	job := SnapshotJob{Store: store, Interval: 5 * time.Second}

	if err := job.RunOnce(context.Background()); err != nil {
		t.Fatalf("RunOnce() unexpected error: %v", err)
	}
	if store.calls != 1 {
		t.Fatalf("refresh calls = %d; want 1", store.calls)
	}
}

func TestSnapshotJobRunOnceUsesExplicitRunner(t *testing.T) {
	called := 0
	job := SnapshotJob{
		Runner: func(context.Context) error {
			called++
			return nil
		},
	}
	if err := job.RunOnce(context.Background()); err != nil {
		t.Fatalf("RunOnce() unexpected error: %v", err)
	}
	if called != 1 {
		t.Fatalf("runner calls = %d; want 1", called)
	}
}

func TestSnapshotJobWaitsAfterRunCompletion(t *testing.T) {
	called := make(chan struct{}, 2)
	waitRequested := make(chan time.Duration, 2)
	ticks := make(chan time.Time, 1)
	store := &fakeSnapshotStore{called: called}
	job := SnapshotJob{
		Store:    store,
		Interval: 5 * time.Second,
		afterFunc: func(interval time.Duration) <-chan time.Time {
			waitRequested <- interval
			return ticks
		},
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	job.Start(ctx)
	<-called
	if got := <-waitRequested; got != 5*time.Second {
		t.Fatalf("wait interval = %s; want 5s", got)
	}
	select {
	case <-called:
		t.Fatal("snapshot job ran again before the post-run interval elapsed")
	default:
	}

	ticks <- time.Now()
	<-called
}

func TestSnapshotJobRunOnceAppliesCycleTimeout(t *testing.T) {
	store := &fakeSnapshotStore{
		refresh: func(ctx context.Context) error {
			<-ctx.Done()
			return ctx.Err()
		},
	}
	job := SnapshotJob{Store: store, Timeout: 10 * time.Millisecond}

	started := time.Now()
	err := job.RunOnce(context.Background())
	if err == nil {
		t.Fatal("RunOnce() error = nil; want deadline error")
	}
	if elapsed := time.Since(started); elapsed > time.Second {
		t.Fatalf("RunOnce() elapsed = %s; want bounded cycle", elapsed)
	}
}

func TestSnapshotJobRunOnceLogsCycleResult(t *testing.T) {
	logger, hook := logtest.NewNullLogger()
	logger.SetLevel(logrus.DebugLevel)
	job := SnapshotJob{Store: &fakeSnapshotStore{}, Logger: logger}
	if err := job.RunOnce(context.Background()); err != nil {
		t.Fatalf("RunOnce() unexpected error: %v", err)
	}
	if entry := hook.LastEntry(); entry == nil || entry.Message != "route group snapshot cycle completed" {
		t.Fatalf("success log entry = %#v", entry)
	}

	hook.Reset()
	job.Store = &fakeSnapshotStore{refresh: func(context.Context) error { return errors.New("boom") }}
	if err := job.RunOnce(context.Background()); err == nil {
		t.Fatal("RunOnce() error = nil; want store error")
	}
	if entry := hook.LastEntry(); entry == nil || entry.Message != "route group snapshot cycle completed with errors" {
		t.Fatalf("error log entry = %#v", entry)
	}
}

func TestSnapshotJobsWithSharedGateDoNotOverlap(t *testing.T) {
	gate := &SnapshotRunGate{}
	firstStarted := make(chan struct{})
	releaseFirst := make(chan struct{})
	firstDone := make(chan error, 1)
	var secondCalls atomic.Int32

	first := SnapshotJob{
		Gate: gate,
		Runner: func(context.Context) error {
			close(firstStarted)
			<-releaseFirst
			return nil
		},
	}
	second := SnapshotJob{
		Gate: gate,
		Runner: func(context.Context) error {
			secondCalls.Add(1)
			return nil
		},
	}

	go func() {
		firstDone <- first.RunOnce(context.Background())
	}()
	<-firstStarted

	if err := second.RunOnce(context.Background()); err != nil {
		t.Fatalf("second RunOnce() unexpected error while gate is held: %v", err)
	}
	if got := secondCalls.Load(); got != 0 {
		t.Fatalf("second runner calls while first cycle is active = %d; want 0", got)
	}

	close(releaseFirst)
	if err := <-firstDone; err != nil {
		t.Fatalf("first RunOnce() unexpected error: %v", err)
	}
	if err := second.RunOnce(context.Background()); err != nil {
		t.Fatalf("second RunOnce() after release unexpected error: %v", err)
	}
	if got := secondCalls.Load(); got != 1 {
		t.Fatalf("second runner calls after gate release = %d; want 1", got)
	}
}
