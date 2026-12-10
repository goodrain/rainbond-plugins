package nodeprobe

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"syscall"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

var errNodeAwaitingExit = errors.New("node result recorded; original executor must exit before finalization")

// NodeTaskPlan is emitted by the trusted scheduler, not accepted from browser paths.
type NodeTaskPlan struct {
	Protocol    int              `json:"protocol"`
	Config      Config           `json:"config"`
	Resource    cleanup.Resource `json:"resource"`
	StateDir    string           `json:"stateDir"`
	Generation  string           `json:"generation"`
	Owner       string           `json:"owner"`
	OperationID string           `json:"operationId"`
	Fingerprint string           `json:"fingerprint"`
}

// ReadManagedExecution reads a bounded original journal without taking the
// execution lock, so its owner can report the receipt while holding that lock.
func ReadManagedExecution(stateDir, operation string, target ManagedTarget) (ManagedExecution, error) {
	var receipt ManagedExecution
	if !managedOperation.MatchString(operation) {
		return receipt, cleanup.ErrInvalid
	}
	file, err := os.OpenFile(filepath.Join(stateDir, operation+".json"), os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return receipt, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return receipt, cleanup.ErrConflict
	}
	data, err := io.ReadAll(io.LimitReader(file, 65537))
	if err != nil || len(data) > 65536 || json.Unmarshal(data, &receipt) != nil || receipt.Operation != operation || receipt.Target != target {
		return receipt, cleanup.ErrConflict
	}
	return receipt, nil
}

// RunCoordinatedNodeDeletion reports effects but never releases a live executor's
// protection. The parent controller must verify termination and finish Core's task.
func RunCoordinatedNodeDeletion(ctx context.Context, plan NodeTaskPlan, client *NodeCoordinator, locator NodeExecutorLocator) (ManagedExecution, error) {
	if plan.Resource.ResourceType == "images" {
		return runCoordinatedImageDeletion(ctx, plan, client, locator)
	}
	if plan.Protocol != 1 || client == nil || !validNodeLocator(locator) {
		return ManagedExecution{}, cleanup.ErrInvalid
	}
	_, target, err := ResolveManagedResource(plan.Config, plan.Resource)
	if err != nil {
		return ManagedExecution{}, err
	}
	request, err := NewNodeRequest(target, plan.Generation, plan.Owner, plan.OperationID, plan.Fingerprint)
	if err != nil {
		return ManagedExecution{}, err
	}
	admit := func(ctx context.Context, selected ManagedTarget) (ManagedLease, error) {
		if selected != target {
			return ManagedLease{}, cleanup.ErrConflict
		}
		if err := client.enterOriginalExecutor(ctx, request, target, locator); err != nil {
			return ManagedLease{}, err
		}
		return ManagedLease{Finish: func(state string) error {
			receipt, err := ReadManagedExecution(plan.StateDir, plan.OperationID, target)
			if err != nil || receipt.State != state {
				return cleanup.ErrConflict
			}
			// Finish reporting a native effect even if the initiating request canceled.
			reportContext, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
			defer cancel()
			if err := client.Record(reportContext, request, locator, receipt); err != nil {
				return err
			}
			return errNodeAwaitingExit
		}}, nil
	}
	receipt, err := ExecuteManagedResourceDeletion(ctx, plan.Config, plan.StateDir, plan.OperationID, plan.Resource, admit)
	if errors.Is(err, errNodeAwaitingExit) {
		return receipt, nil
	}
	return receipt, err
}

// RecoverCoordinatedNodeDeletion submits only an existing durable outcome using
// the original executor locator. Core verifies its termination before release.
// It never reacquires native permission or inspects/deletes the current path.
func RecoverCoordinatedNodeDeletion(ctx context.Context, plan NodeTaskPlan, client *NodeCoordinator, original NodeExecutorLocator) (ManagedExecution, error) {
	if plan.Resource.ResourceType == "images" {
		return recoverCoordinatedImageDeletion(ctx, plan, client, original)
	}
	if plan.Protocol != 1 || client == nil || !validNodeLocator(original) {
		return ManagedExecution{}, cleanup.ErrInvalid
	}
	_, target, err := ResolveManagedResource(plan.Config, plan.Resource)
	if err != nil {
		return ManagedExecution{}, err
	}
	request, err := NewNodeRequest(target, plan.Generation, plan.Owner, plan.OperationID, plan.Fingerprint)
	if err != nil {
		return ManagedExecution{}, err
	}
	return RecoverManagedExecution(ctx, plan.StateDir, plan.OperationID, target, func(ctx context.Context, receipt ManagedExecution) error {
		if err := client.Record(ctx, request, original, receipt); err != nil {
			return err
		}
		return client.Finish(ctx, request, original)
	})
}

// enterOriginalExecutor tolerates Kubernetes runtime-status propagation only
// after an explicit rejection and a fresh proof that no grant was consumed.
// Transport errors and uncertain outcomes must never replay admission.
func (c *NodeCoordinator) enterOriginalExecutor(ctx context.Context, request NodeRequest, target ManagedTarget, locator NodeExecutorLocator) error {
	bounded, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	for {
		err := c.Enter(bounded, request, locator)
		if !errors.Is(err, ErrNodeStateChanged) {
			return err
		}
		progress, readErr := c.Progress(bounded, request, target)
		if readErr != nil {
			return readErr
		}
		if progress.State != "active" || progress.Execution.PodUID != "" || progress.Execution.ContainerID != "" || progress.Execution.Result != nil || progress.Execution.CanceledBeforeGrantAt != nil {
			return ErrNodeUncertain
		}
		timer := time.NewTimer(200 * time.Millisecond)
		select {
		case <-bounded.Done():
			timer.Stop()
			return bounded.Err()
		case <-timer.C:
		}
	}
}
