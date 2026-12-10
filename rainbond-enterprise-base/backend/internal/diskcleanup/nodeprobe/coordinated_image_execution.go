package nodeprobe

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/statefile"
)

func imageOutcome(plan NodeTaskPlan, receipt CRIImageExecution) ManagedExecution {
	return ManagedExecution{ResourceType: "images", Operation: receipt.Operation, Target: *plan.Resource.ManagedTarget, State: receipt.State, Released: receipt.Released}
}

func runCoordinatedImageDeletion(ctx context.Context, plan NodeTaskPlan, coordinator *NodeCoordinator, locator NodeExecutorLocator) (ManagedExecution, error) {
	target, err := ResolveCRIResource(plan.Config, plan.Resource)
	if err != nil {
		return ManagedExecution{}, err
	}
	client, closeClient, err := openCRIImageClient(ctx, target.Endpoint)
	if err != nil {
		return ManagedExecution{}, err
	}
	defer closeClient()
	return runCoordinatedImageWithClient(ctx, plan, coordinator, locator, client)
}

func runCoordinatedImageWithClient(ctx context.Context, plan NodeTaskPlan, coordinator *NodeCoordinator, locator NodeExecutorLocator, native criImageClient) (ManagedExecution, error) {
	if plan.Protocol != 1 || coordinator == nil || !validNodeLocator(locator) || !plan.Resource.Selectable() || plan.Resource.Protection != "" {
		return ManagedExecution{}, cleanup.ErrInvalid
	}
	target, err := ResolveCRIResource(plan.Config, plan.Resource)
	if err != nil {
		return ManagedExecution{}, err
	}
	request, err := NewNodeRequest(*plan.Resource.ManagedTarget, plan.Generation, plan.Owner, plan.OperationID, plan.Fingerprint)
	if err != nil {
		return ManagedExecution{}, err
	}
	admit := func(ctx context.Context, selected CRIImageTarget) (CRIImageLease, error) {
		if selected != target {
			return CRIImageLease{}, cleanup.ErrConflict
		}
		if err := coordinator.enterOriginalExecutor(ctx, request, *plan.Resource.ManagedTarget, locator); err != nil {
			return CRIImageLease{}, err
		}
		return CRIImageLease{Finish: func(state string) error {
			receipt, err := ReadCRIImageExecution(plan.StateDir, plan.OperationID, target)
			if err != nil || receipt.State != state {
				return cleanup.ErrConflict
			}
			reportCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
			defer cancel()
			if err := coordinator.Record(reportCtx, request, locator, imageOutcome(plan, receipt)); err != nil {
				return err
			}
			return errNodeAwaitingExit
		}}, nil
	}
	receipt, err := ExecuteCRIImageDeletion(ctx, plan.StateDir, plan.OperationID, target, native, admit)
	if errors.Is(err, errNodeAwaitingExit) {
		err = nil
	}
	return imageOutcome(plan, receipt), err
}

// Recovery has no runtime socket and never retries RemoveImage. Only the saved
// known outcome can be finalized once Core proves the original process exited.
func recoverCoordinatedImageDeletion(ctx context.Context, plan NodeTaskPlan, coordinator *NodeCoordinator, original NodeExecutorLocator) (ManagedExecution, error) {
	if plan.Protocol != 1 || coordinator == nil || !validNodeLocator(original) {
		return ManagedExecution{}, cleanup.ErrInvalid
	}
	target, err := ResolveCRIResource(plan.Config, plan.Resource)
	if err != nil {
		return ManagedExecution{}, err
	}
	receipt, err := ReadCRIImageExecution(plan.StateDir, plan.OperationID, target)
	if err != nil {
		return ManagedExecution{}, err
	}
	result := imageOutcome(plan, receipt)
	if receipt.State != "deleted" && receipt.State != "failed" {
		return result, cleanup.ErrNeedsVerification
	}
	request, err := NewNodeRequest(*plan.Resource.ManagedTarget, plan.Generation, plan.Owner, plan.OperationID, plan.Fingerprint)
	if err != nil {
		return result, err
	}
	if err := coordinator.Record(ctx, request, original, result); err != nil {
		return result, err
	}
	if err := coordinator.Finish(ctx, request, original); err != nil {
		return result, err
	}
	receipt.Released = true
	raw, err := json.Marshal(receipt)
	if err != nil {
		return result, err
	}
	if err := statefile.Write(filepath.Join(plan.StateDir, plan.OperationID+".json"), raw); err != nil {
		return result, err
	}
	return imageOutcome(plan, receipt), nil
}
