package nodeprobe

import (
	"context"
	"encoding/json"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

// NodeSelection supplies locators from the saved inventory, never a host path.
type NodeSelection struct {
	SourcePod, SourceUID, NodeName string
	Target                         ManagedTarget
	ImageMetadata                  string `json:"imageMetadata,omitempty"`
}

// Submit creates or reconciles a suspended job for an already admitted operation.
// It neither acquires permission nor promotes a store's readiness.
func (c *NodeCoordinator) Submit(ctx context.Context, r NodeRequest, selection NodeSelection) error {
	return c.selectionAction(ctx, r, selection, "submit-job")
}

// CancelBeforeGrant asks Core to prove no native grant exists, then records an
// immutable cancellation. It cannot override an executing or uncertain grant.
func (c *NodeCoordinator) CancelBeforeGrant(ctx context.Context, r NodeRequest, selection NodeSelection) error {
	return c.selectionAction(ctx, r, selection, "cancel-before-grant")
}
func (c *NodeCoordinator) selectionAction(ctx context.Context, r NodeRequest, selection NodeSelection, action string) error {
	expected, err := NewNodeRequest(selection.Target, r.Generation, r.Owner, r.OperationID, r.Fingerprint)
	if err != nil || expected != r || !validNodeLocator(NodeExecutorLocator{Pod: selection.SourcePod, PodUID: selection.SourceUID}) || !validNodeLocator(NodeExecutorLocator{Pod: selection.NodeName, PodUID: selection.Target.NodeUID}) {
		return cleanup.ErrInvalid
	}
	return c.acknowledge(ctx, r, action, struct {
		NodeRequest
		SourcePod        string `json:"source_pod"`
		SourceUID        string `json:"source_uid"`
		NodeName         string `json:"node_name"`
		NodeUID          string `json:"node_uid"`
		Entry            string `json:"entry"`
		EntryFingerprint string `json:"entry_fingerprint"`
		ResourceType     string `json:"resource_type,omitempty"`
		ImageMetadata    string `json:"image_metadata,omitempty"`
	}{r, selection.SourcePod, selection.SourceUID, selection.NodeName, selection.Target.NodeUID, selection.Target.Entry, selection.Target.Fingerprint, selection.Target.Kind, selection.ImageMetadata})
}

// Start requests source revalidation and startup of the original suspended Job.
func (c *NodeCoordinator) Start(ctx context.Context, r NodeRequest) error {
	return c.acknowledge(ctx, r, "start-job", r)
}

// Recover requests a receipt-only helper after Core verifies the original exit.
// It does not request a second native deletion grant.
func (c *NodeCoordinator) Recover(ctx context.Context, r NodeRequest) error {
	return c.acknowledge(ctx, r, "recover", r)
}

type NodeProgress struct {
	StorageID   string `json:"storage_id"`
	Generation  string `json:"generation"`
	OperationID string `json:"operation_id"`
	State       string `json:"state"`
	Outcome     string `json:"outcome"`
	Execution   struct {
		Protocol              int        `json:"protocol"`
		ResourceType          string     `json:"resource_type,omitempty"`
		CanceledBeforeGrantAt *time.Time `json:"canceled_before_grant_at"`
		ContainerID           string     `json:"container_id"`
		ImageID               string     `json:"image_id"`
		NodeUID               string     `json:"node_uid"`
		Entry                 string     `json:"entry"`
		Fingerprint           string     `json:"fingerprint"`
		PodName               string     `json:"pod_name"`
		PodUID                string     `json:"pod_uid"`
		FinishedAt            *time.Time `json:"finished_at"`
		Result                *struct {
			ResourceType string              `json:"resourceType,omitempty"`
			State        string              `json:"state"`
			Before       *ManagedMeasurement `json:"before"`
			After        *ManagedMeasurement `json:"after"`
		} `json:"result"`
	} `json:"execution"`
}

// Progress reads only the original task. A result without verified termination
// is not a completed deletion and cannot be counted as reclaimed space.
func (c *NodeCoordinator) Progress(ctx context.Context, r NodeRequest, target ManagedTarget) (NodeProgress, error) {
	var denied NodeProgress
	expected, err := NewNodeRequest(target, r.Generation, r.Owner, r.OperationID, r.Fingerprint)
	if err != nil || expected != r {
		return denied, cleanup.ErrInvalid
	}
	data, err := c.send(ctx, r, "status", r)
	if err != nil {
		return denied, err
	}
	var reply struct {
		Bean struct {
			Protocol int           `json:"protocol"`
			Job      *NodeProgress `json:"node_job"`
		} `json:"bean"`
	}
	if json.Unmarshal(data, &reply) != nil || reply.Bean.Protocol != 1 || reply.Bean.Job == nil {
		return denied, ErrNodeCoordination
	}
	job := *reply.Bean.Job
	execution := job.Execution
	if job.StorageID != r.StorageID || job.Generation != r.Generation || job.OperationID != r.OperationID || execution.Protocol != 1 || execution.ResourceType != target.Kind || execution.NodeUID != target.NodeUID || execution.Entry != target.Entry || execution.Fingerprint != target.Fingerprint {
		return denied, ErrNodeCoordination
	}
	if execution.CanceledBeforeGrantAt != nil {
		if execution.CanceledBeforeGrantAt.IsZero() || job.State != "finished" || job.Outcome != "canceled" || execution.Result != nil || execution.FinishedAt != nil || execution.PodName != "" || execution.PodUID != "" || execution.ContainerID != "" || execution.ImageID != "" {
			return denied, ErrNodeCoordination
		}
		return job, nil
	}
	if execution.Result != nil && (execution.Result.ResourceType != execution.ResourceType || !validManagedReport(ManagedExecution{ResourceType: execution.Result.ResourceType, State: execution.Result.State, Before: execution.Result.Before, After: execution.Result.After})) {
		return denied, ErrNodeCoordination
	}
	if job.State == "finished" && (execution.Result == nil || execution.Result.State == "unknown" || job.Outcome != execution.Result.State || execution.FinishedAt == nil || execution.FinishedAt.IsZero() || !validNodeLocator(NodeExecutorLocator{Pod: execution.PodName, PodUID: execution.PodUID})) {
		return denied, ErrNodeCoordination
	}
	switch job.State {
	case "active", "executing", "applied", "rejected", "uncertain", "finished":
	default:
		return denied, ErrNodeCoordination
	}
	return job, nil
}
