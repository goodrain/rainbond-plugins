package nodeprobe

import (
	"context"
	"encoding/json"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

// Admit asks Core to hold the selected scope. This is not native permission:
// the bound executor must still pass the separate one-use runtime identity gate.
func (c *NodeCoordinator) Admit(ctx context.Context, r NodeRequest) (bool, error) {
	data, err := c.send(ctx, r, "", r)
	if err != nil {
		return false, err
	}
	var reply struct {
		Bean struct {
			Protocol      int   `json:"protocol"`
			NewlyAdmitted *bool `json:"newly_admitted"`
		} `json:"bean"`
	}
	if json.Unmarshal(data, &reply) != nil || reply.Bean.Protocol != 1 || reply.Bean.NewlyAdmitted == nil {
		return false, ErrNodeCoordination
	}
	return *reply.Bean.NewlyAdmitted, nil
}

// Launch durably records the selected task before requesting admission. Only a
// newly acknowledged admission submits its original Job. A lost/repeated grant
// must be reconciled; it never grants another submit or native deletion attempt.
func (s *DispatchStore) Launch(ctx context.Context, task string, resource cleanup.Resource, generation string, selection NodeSelection) (NodeProgress, error) {
	if s.client == nil {
		return NodeProgress{}, cleanup.ErrUnsupported
	}
	if err := ctx.Err(); err != nil {
		return NodeProgress{}, err
	}
	original, err := s.Prepare(task, resource, generation, selection)
	if err != nil {
		return NodeProgress{}, err
	}
	newlyAdmitted, err := s.client.Admit(ctx, original.Request)
	if err != nil {
		return NodeProgress{}, err
	}
	if newlyAdmitted {
		if err := s.client.Submit(ctx, original.Request, original.Selection); err != nil {
			return NodeProgress{}, err
		}
	}
	progress, _, err := s.client.Advance(ctx, original.Request, original.Selection.Target)
	return progress, err
}

// Execute waits on the original source task within the caller's queue deadline.
// A timeout or lost source response retains an unknown receipt for reconciliation.
func (s *DispatchStore) Execute(ctx context.Context, task string, resource cleanup.Resource, generation string, selection NodeSelection) (cleanup.ItemResult, error) {
	receipt := cleanup.ItemResult{ResourceID: resource.ID, State: "unknown"}
	progress, err := s.Launch(ctx, task, resource, generation, selection)
	if err != nil {
		return receipt, err
	}
	original, err := s.Load(task, resource)
	if err != nil {
		return receipt, err
	}
	for {
		if progress.State == "finished" {
			if progress.Outcome == "canceled" {
				receipt.State = "failed"
				return receipt, nil
			}
			if progress.Outcome != "deleted" && progress.Outcome != "failed" {
				return receipt, ErrNodeCoordination
			}
			receipt.State = progress.Outcome
			attachStorageChange(&receipt, progress)
			return receipt, nil
		}
		timer := time.NewTimer(time.Second)
		select {
		case <-ctx.Done():
			timer.Stop()
			return receipt, ctx.Err()
		case <-timer.C:
		}
		progress, _, err = s.client.Advance(ctx, original.Request, original.Selection.Target)
		if err != nil {
			return receipt, err
		}
	}
}
