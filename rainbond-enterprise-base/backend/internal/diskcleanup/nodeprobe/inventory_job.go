package nodeprobe

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

// CacheInventoryJob identifies an observational job, not a deletion permission.
// Even succeeded requires the caller to read and verify the fresh node report.
type CacheInventoryJob struct {
	Report     *Report `json:"report,omitempty"`
	State      string  `json:"state"`
	JobName    string  `json:"job_name"`
	JobUID     string  `json:"job_uid"`
	StorageID  string  `json:"storage_id"`
	Generation string  `json:"generation"`
	NodeUID    string  `json:"node_uid"`
}

// CollectCache submits or observes the same manual scan ID. An uncertain
// read-only submission is reconciled once with that exact ID; deletion calls
// are never retried here and deletion readiness is never changed.
func (c *NodeCoordinator) CollectCache(ctx context.Context, locator NodeExecutorLocator, scanID string, expected CacheSource) (CacheInventoryJob, error) {
	var denied CacheInventoryJob
	if !validNodeLocator(locator) || !nodeIdentity.MatchString(scanID) || !nodeIdentity.MatchString(expected.Registration.StorageID) || !nodeIdentity.MatchString(expected.Registration.Generation) || expected.Registration.RootPath != "/cache/build" || !nodeIdentity.MatchString(expected.NodeUID) {
		return denied, cleanup.ErrInvalid
	}
	request := struct {
		NodeExecutorLocator
		ScanID string `json:"scan_id"`
	}{locator, scanID}
	data, err := c.postBounded(ctx, "/v2/cleanup/managed-cache/inventory", request, (32<<20)+(64<<10))
	if errors.Is(err, ErrNodeUncertain) && ctx.Err() == nil {
		data, err = c.postBounded(ctx, "/v2/cleanup/managed-cache/inventory", request, (32<<20)+(64<<10))
	}
	if err != nil {
		return denied, err
	}
	var reply struct {
		Bean struct {
			Protocol int `json:"protocol"`
			CacheInventoryJob
		} `json:"bean"`
	}
	if json.Unmarshal(data, &reply) != nil || reply.Bean.Protocol != 1 {
		return denied, ErrNodeCoordination
	}
	job := reply.Bean.CacheInventoryJob
	if job.StorageID != expected.Registration.StorageID || job.Generation != expected.Registration.Generation || job.NodeUID != expected.NodeUID || !validNodeLocator(NodeExecutorLocator{Pod: job.JobName, PodUID: job.JobUID}) || (job.State != "submitted" && job.State != "succeeded" && job.State != "failed") {
		return denied, ErrNodeCoordination
	}
	if job.State == "succeeded" && (job.Report == nil || job.Report.Version != 1 || job.Report.ScanID != scanID || job.Report.NodeUID != expected.NodeUID || job.Report.Node != expected.NodeName || job.Report.ObservedAt.IsZero()) {
		return denied, ErrNodeCoordination
	}
	return job, nil
}
