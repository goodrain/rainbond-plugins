package registry

import (
	"context"
	"crypto/sha256"
	"encoding/hex"

	"net/http"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

// ErrGCBusy is a verified pending transition, not permission to retry deletion.
var ErrGCBusy = cleanup.ErrGCBusy

// GCTarget returns configuration identity only, not evidence of GC readiness.
func (f *CoordinatedDeletionFence) GCTarget() cleanup.GCTarget {
	return cleanup.GCTarget{StorageID: f.config.StorageID, Generation: f.config.Generation, RegistryURL: f.config.RegistryURL}
}
func (f *CoordinatedDeletionFence) gcBinding(target cleanup.GCTarget, execution string) (coordinationBinding, error) {
	if target != f.GCTarget() || execution == "" || len(execution) > 128 {
		return coordinationBinding{}, cleanup.ErrConflict
	}
	hash := sha256.Sum256([]byte("manual-gc\x00" + target.StorageID + "\x00" + target.Generation + "\x00" + target.RegistryURL + "\x00" + execution))
	id := hex.EncodeToString(hash[:])
	return coordinationBinding{Generation: target.Generation, Owner: "disk-cleanup", OperationID: id, Kind: "gc", Scope: "*", Fingerprint: id}, nil
}
func (f *CoordinatedDeletionFence) gcCall(ctx context.Context, target cleanup.GCTarget, execution, action string) (coordinationReply, coordinationBinding, error) {
	binding, err := f.gcBinding(target, execution)
	if err != nil {
		return coordinationReply{}, binding, err
	}
	path := "/v2/cleanup/stores/" + target.StorageID + "/operations/" + binding.OperationID + "/maintenance/job" + action
	reply, status, err := f.requestStatus(ctx, path, binding, 65536)
	if err != nil {
		return reply, binding, err
	}
	if status != http.StatusOK {
		if status == http.StatusConflict {
			switch reply.Msg {
			case "COORDINATION_BUSY":
				return reply, binding, ErrGCBusy
			case "COORDINATION_CHANGED":
				return reply, binding, cleanup.ErrConflict
			case "COORDINATION_UNCERTAIN":
				return reply, binding, cleanup.ErrNeedsVerification
			}
		}
		if status == http.StatusNotFound && reply.Msg == "COORDINATION_NOT_FOUND" {
			return reply, binding, cleanup.ErrNotFound
		}
		return reply, binding, ErrDeletion
	}
	return reply, binding, nil
}
func (f *CoordinatedDeletionFence) gcRecord(ctx context.Context, target cleanup.GCTarget, execution, action string) error {
	reply, _, err := f.gcCall(ctx, target, execution, action)
	if err != nil {
		return err
	}
	if reply.Bean.Recorded == nil || !*reply.Bean.Recorded {
		return ErrDeletion
	}
	return nil
}

// SubmitGC requests only the original server-derived suspended Job.
func (f *CoordinatedDeletionFence) SubmitGC(ctx context.Context, target cleanup.GCTarget, execution string) error {
	return f.gcRecord(ctx, target, execution, "")
}

// StartGC starts the original Job after Core verifies the source and writer drain.
func (f *CoordinatedDeletionFence) StartGC(ctx context.Context, target cleanup.GCTarget, execution string) error {
	return f.gcRecord(ctx, target, execution, "/start")
}

// RestoreGC delegates verified write restoration without an override flag.
func (f *CoordinatedDeletionFence) RestoreGC(ctx context.Context, target cleanup.GCTarget, execution string) error {
	return f.gcRecord(ctx, target, execution, "/restore")
}

// GCProgress reads a matching immutable receipt, without mutation retries.
func (f *CoordinatedDeletionFence) GCProgress(ctx context.Context, target cleanup.GCTarget, execution string) (cleanup.GCProgress, error) {
	reply, binding, err := f.gcCall(ctx, target, execution, "/status")
	if err != nil {
		return cleanup.GCProgress{}, err
	}
	progress := reply.Bean.GCJob
	if progress == nil || progress.StorageID != target.StorageID || progress.Generation != target.Generation || progress.OperationID != binding.OperationID {
		return cleanup.GCProgress{}, cleanup.ErrConflict
	}
	switch progress.State {
	case "draining", "exclusive", "restore_pending", "restoring", "uncertain", "finished":
	default:
		return cleanup.GCProgress{}, ErrDeletion
	}
	for _, m := range []*cleanup.GCMeasurement{progress.Before, progress.After} {
		if m == nil {
			continue
		}
		if m.Protocol != 1 || m.StorageID != target.StorageID || m.Generation != target.Generation || m.BindingFingerprint == "" || m.FilesystemID == "" || m.ObservedAt.IsZero() || m.TotalBytes == 0 || m.FreeBytes > m.TotalBytes || m.AvailableBytes > m.FreeBytes || (m.TotalInodes == nil) != (m.FreeInodes == nil) {
			return cleanup.GCProgress{}, ErrDeletion
		}
		if m.TotalInodes != nil && (*m.TotalInodes == 0 || *m.FreeInodes > *m.TotalInodes) {
			return cleanup.GCProgress{}, ErrDeletion
		}
	}
	if progress.After != nil && (progress.Before == nil || progress.Before.FilesystemID != progress.After.FilesystemID || progress.Before.BindingFingerprint != progress.After.BindingFingerprint || progress.After.ObservedAt.Before(progress.Before.ObservedAt)) {
		return cleanup.GCProgress{}, ErrDeletion
	}
	if progress.State == "finished" && progress.Outcome != "canceled" {
		if (progress.Outcome != "succeeded" && progress.Outcome != "failed") || progress.Before == nil || progress.After == nil {
			return cleanup.GCProgress{}, ErrDeletion
		}
	}
	return *progress, nil
}

// CheckGCReady reads actual Core admission state; configured credentials alone
// never imply that production reference and producer coverage is ready.
func (f *CoordinatedDeletionFence) CheckGCReady(ctx context.Context) error {
	reply, err := f.request(ctx, "/v2/cleanup/stores/"+f.config.StorageID+"/status", map[string]string{"generation": f.config.Generation}, 65536)
	if err != nil {
		return err
	}
	observed := reply.Bean.Storage
	if observed == nil || observed.StorageID != f.config.StorageID || observed.Generation != f.config.Generation {
		return cleanup.ErrUnsupported
	}
	if observed.Mode != "ready" {
		return cleanup.ErrUnsupported
	}
	return nil
}

// CancelFailedGC only ends a failed pre-admission Job; Core rejects active GC.
func (f *CoordinatedDeletionFence) CancelFailedGC(ctx context.Context, target cleanup.GCTarget, execution string) error {
	return f.gcRecord(ctx, target, execution, "/cancel-failed")
}
