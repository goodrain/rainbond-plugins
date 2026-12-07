package nodeprobe

import (
	"context"
	"errors"
)

// Advance resumes an already-submitted original operation. The queue retains
// its immutable request and target; this function never creates a replacement
// Job or repeats native execution. done denotes a verified final outcome, which
// may be failed, and must not be interpreted as successful deletion.
func (c *NodeCoordinator) Advance(ctx context.Context, r NodeRequest, target ManagedTarget) (NodeProgress, bool, error) {
	job, err := c.Progress(ctx, r, target)
	if err != nil {
		return job, false, err
	}
	switch job.State {
	case "finished":
		return job, true, nil
	case "active":
		err := c.Start(ctx, r)
		if errors.Is(err, ErrNodeBusy) {
			return job, false, nil
		}
		return job, false, err
	case "executing":
		if err := c.Recover(ctx, r); err != nil {
			// Runtime observations can change while the original executor exits.
			// Only receipt reconciliation is retried; no native grant is issued.
			if errors.Is(err, ErrNodeBusy) || errors.Is(err, ErrNodeStateChanged) {
				return job, false, nil
			}
			return job, false, err
		}
		current, err := c.Progress(ctx, r, target)
		return current, err == nil && current.State == "finished", err
	case "applied", "rejected":
		result := job.Execution.Result
		if result == nil || (job.State == "applied" && result.State != "deleted") || (job.State == "rejected" && result.State != "failed") {
			return job, false, ErrNodeCoordination
		}
		original := NodeExecutorLocator{Pod: job.Execution.PodName, PodUID: job.Execution.PodUID}
		if err := c.Finish(ctx, r, original); err != nil {
			// The original receipt is known, but Kubernetes may not yet
			// expose termination. Keep observing; never infer completion.
			if errors.Is(err, ErrNodeBusy) || errors.Is(err, ErrNodeStateChanged) {
				return job, false, nil
			}
			return job, false, err
		}
		current, err := c.Progress(ctx, r, target)
		return current, err == nil && current.State == "finished", err
	default:
		return job, false, ErrNodeCoordination
	}
}
