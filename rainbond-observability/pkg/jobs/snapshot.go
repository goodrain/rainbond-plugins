package jobs

import (
	"context"
	"errors"
	"sync/atomic"
	"time"

	"github.com/sirupsen/logrus"
)

type RouteGroupSnapshotStore interface {
	RefreshRouteGroupSnapshots(ctx context.Context) error
}

// SnapshotRunGate prevents memory-intensive snapshot jobs from running at the
// same time. Jobs sharing a gate skip a cycle instead of waiting and building
// up more work behind the active cycle.
type SnapshotRunGate struct {
	running atomic.Bool
}

func (g *SnapshotRunGate) tryAcquire() bool {
	return g == nil || g.running.CompareAndSwap(false, true)
}

func (g *SnapshotRunGate) release() {
	if g != nil {
		g.running.Store(false)
	}
}

type SnapshotJob struct {
	Store     RouteGroupSnapshotStore
	Runner    func(context.Context) error
	Gate      *SnapshotRunGate
	Name      string
	Interval  time.Duration
	Timeout   time.Duration
	Logger    *logrus.Logger
	afterFunc func(time.Duration) <-chan time.Time
}

func (j SnapshotJob) RunOnce(ctx context.Context) error {
	if !j.Gate.tryAcquire() {
		if j.Logger != nil {
			j.Logger.WithField("job", j.Name).Debug("skip snapshot cycle while another cycle is running")
		}
		return nil
	}
	defer j.Gate.release()

	timeout := j.Timeout
	if timeout <= 0 {
		timeout = 2 * time.Minute
	}
	refreshCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	started := time.Now()
	runner := j.Runner
	if runner == nil {
		if j.Store == nil {
			return errors.New("snapshot store is not configured")
		}
		runner = j.Store.RefreshRouteGroupSnapshots
	}
	err := runner(refreshCtx)
	if j.Logger != nil {
		entry := j.Logger.WithFields(logrus.Fields{
			"elapsed_ms": time.Since(started).Milliseconds(),
			"job":        j.Name,
			"timeout_ms": timeout.Milliseconds(),
		})
		if err != nil {
			entry.WithError(err).Warn("route group snapshot cycle completed with errors")
		} else {
			entry.Debug("route group snapshot cycle completed")
		}
	}
	return err
}

func (j SnapshotJob) Start(ctx context.Context) {
	interval := j.Interval
	if interval <= 0 {
		interval = 5 * time.Second
	}
	go func() {
		for {
			_ = j.RunOnce(ctx)
			select {
			case <-ctx.Done():
				return
			case <-j.after(interval):
			}
		}
	}()
}

func (j SnapshotJob) after(interval time.Duration) <-chan time.Time {
	if j.afterFunc != nil {
		return j.afterFunc(interval)
	}
	return time.After(interval)
}
