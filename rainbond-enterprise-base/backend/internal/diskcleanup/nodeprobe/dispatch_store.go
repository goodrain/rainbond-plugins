package nodeprobe

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"syscall"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/statefile"
)

// DispatchRecord is persisted before admission/submission. It contains no token.
type DispatchRecord struct {
	Protocol     int           `json:"protocol"`
	TaskID       string        `json:"taskId"`
	ResourceID   string        `json:"resourceId"`
	Cluster      string        `json:"cluster"`
	ResourceHash string        `json:"resourceHash"`
	StorageID    string        `json:"storageId"`
	Request      NodeRequest   `json:"request"`
	Selection    NodeSelection `json:"selection"`
}
type DispatchStore struct {
	directory string
	client    *NodeCoordinator
}

// NewDispatchStore requires an existing persistent directory. Recovery never
// substitutes a fresh temporary directory when the original volume is missing.
func NewDispatchStore(directory string, client *NodeCoordinator) (*DispatchStore, error) {
	if directory == "" {
		return nil, cleanup.ErrInvalid
	}
	resolved, err := filepath.EvalSymlinks(directory)
	if err != nil {
		return nil, err
	}
	info, err := os.Stat(resolved)
	if err != nil || !info.IsDir() {
		return nil, cleanup.ErrInvalid
	}
	return &DispatchStore{directory: resolved, client: client}, nil
}
func dispatchID(task, resource string) string {
	sum := sha256.Sum256([]byte("node-delete\x00" + task + "\x00" + resource))
	return hex.EncodeToString(sum[:])
}
func resourceHash(resource cleanup.Resource) string {
	raw, _ := json.Marshal(resource)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}
func dispatchResource(task string, r cleanup.Resource) bool {
	return managedOperation.MatchString(task) && len(task) <= 64 && validManagedResource(r) && (r.ResourceType == "cache" || r.ResourceType == "images" || r.ResourceType == "node_upload_package") && r.Selectable() && r.Protection == "" && r.Retirement == nil && len(r.Actions) == 0
}
func (s *DispatchStore) path(task, resource string) string {
	return filepath.Join(s.directory, dispatchID(task, resource)+".json")
}

// Prepare creates one immutable association. A different generation, source Pod
// or selection on a repeat cannot replace a previously admitted task.
func (s *DispatchStore) Prepare(task string, resource cleanup.Resource, generation string, selection NodeSelection) (DispatchRecord, error) {
	var denied DispatchRecord
	if !dispatchResource(task, resource) || selection.ImageMetadata != resource.ImageMetadata || selection.Target != *resource.ManagedTarget || selection.NodeName != resource.Node || !validNodeLocator(NodeExecutorLocator{Pod: selection.SourcePod, PodUID: selection.SourceUID}) {
		return denied, cleanup.ErrInvalid
	}
	request, err := NewNodeRequest(selection.Target, generation, "disk-cleanup-"+task, dispatchID(task, resource.ID), resourceHash(resource))
	if err != nil {
		return denied, err
	}
	record := DispatchRecord{Protocol: 1, TaskID: task, ResourceID: resource.ID, Cluster: resource.Cluster, ResourceHash: resourceHash(resource), StorageID: selection.Target.StorageID, Request: request, Selection: selection}
	lock, err := os.OpenFile(s.path(task, resource.ID)+".lock", os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0600)
	if err != nil {
		return denied, err
	}
	defer lock.Close()
	info, err := lock.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return denied, cleanup.ErrConflict
	}
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return denied, cleanup.ErrConflict
	}
	defer syscall.Flock(int(lock.Fd()), syscall.LOCK_UN)
	original, err := s.Load(task, resource)
	if err == nil {
		if original != record {
			return denied, cleanup.ErrConflict
		}
		return original, nil
	}
	if !errors.Is(err, os.ErrNotExist) {
		return denied, err
	}
	raw, err := json.Marshal(record)
	if err != nil {
		return denied, err
	}
	if err := statefile.Write(s.path(task, resource.ID), raw); err != nil {
		return denied, err
	}
	return record, nil
}

// Load checks only persisted task data, not a new inventory or current config.
func (s *DispatchStore) Load(task string, resource cleanup.Resource) (DispatchRecord, error) {
	var record DispatchRecord
	if !dispatchResource(task, resource) {
		return record, cleanup.ErrInvalid
	}
	file, err := os.OpenFile(s.path(task, resource.ID), os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return record, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return record, cleanup.ErrConflict
	}
	raw, err := io.ReadAll(io.LimitReader(file, 65537))
	if err != nil || len(raw) > 65536 || json.Unmarshal(raw, &record) != nil {
		return DispatchRecord{}, cleanup.ErrConflict
	}
	record.Request.StorageID = record.StorageID
	expected, err := NewNodeRequest(*resource.ManagedTarget, record.Request.Generation, "disk-cleanup-"+task, dispatchID(task, resource.ID), resourceHash(resource))
	if err != nil || record.Protocol != 1 || record.TaskID != task || record.ResourceID != resource.ID || record.Cluster != resource.Cluster || record.ResourceHash != resourceHash(resource) || record.Request != expected || record.Selection.ImageMetadata != resource.ImageMetadata || record.Selection.Target != *resource.ManagedTarget || record.Selection.NodeName != resource.Node || !validNodeLocator(NodeExecutorLocator{Pod: record.Selection.SourcePod, PodUID: record.Selection.SourceUID}) {
		return DispatchRecord{}, cleanup.ErrConflict
	}
	return record, nil
}

// ReconcileResource implements original-task recovery using saved Core identity.
// Missing records stay unknown; this path never prepares, admits or submits work.
func (s *DispatchStore) ReconcileResource(ctx context.Context, cluster, task string, resource cleanup.Resource) cleanup.ItemResult {
	result := cleanup.ItemResult{ResourceID: resource.ID, State: "unknown"}
	if s.client == nil || resource.Cluster != cluster {
		return result
	}
	original, err := s.Load(task, resource)
	if err != nil {
		return result
	}
	progress, done, err := s.client.Advance(ctx, original.Request, original.Selection.Target)
	if ctx.Err() == nil && (errors.Is(err, ErrNodeNotPrepared) || errors.Is(err, ErrNodeStateChanged) || errors.Is(err, ErrNodeUncertain)) {
		if cancelErr := s.client.CancelBeforeGrant(ctx, original.Request, original.Selection); cancelErr == nil {
			progress, err = s.client.Progress(ctx, original.Request, original.Selection.Target)
			done = err == nil && progress.State == "finished"
		}
	}

	if err != nil || !done {
		return result
	}
	if progress.Outcome == "canceled" {
		result.State = "failed"
		return result
	}
	if progress.Outcome == "deleted" || progress.Outcome == "failed" {
		result.State = progress.Outcome
		attachStorageChange(&result, progress)
	}
	return result
}

// CanReconcileResource exposes recovery only for an existing validated dispatch.
func (s *DispatchStore) CanReconcileResource(cluster, task string, resource cleanup.Resource) bool {
	if s.client == nil || resource.Cluster != cluster {
		return false
	}
	_, err := s.Load(task, resource)
	return err == nil
}

// VerifyResource reads only the original persisted dispatch and Core status.
// It never advances, cancels, resubmits or infers success from today's path.
func (s *DispatchStore) VerifyResource(ctx context.Context, cluster, task string, resource cleanup.Resource) cleanup.ResourceVerification {
	result := cleanup.ResourceVerification{ResourceID: resource.ID, State: "unknown"}
	if s.client == nil || resource.Cluster != cluster {
		return result
	}
	original, err := s.Load(task, resource)
	if err != nil {
		return result
	}
	progress, err := s.client.Progress(ctx, original.Request, original.Selection.Target)
	if err != nil || progress.State != "finished" {
		return result
	}
	if progress.Outcome == "deleted" && progress.Execution.Result != nil && progress.Execution.Result.State == "deleted" {
		result.State = "absent"
		return result
	}
	if progress.Outcome == "canceled" && progress.Execution.CanceledBeforeGrantAt != nil {
		result.State = "present"
	}
	return result
}

func attachStorageChange(result *cleanup.ItemResult, progress NodeProgress) {
	result.StorageChange = nil
	native := progress.Execution.Result
	if progress.State != "finished" || progress.Outcome != "deleted" || native == nil || native.Before == nil || native.After == nil ||
		!validManagedReport(ManagedExecution{ResourceType: native.ResourceType, State: native.State, Before: native.Before, After: native.After}) || native.State != "deleted" {
		return
	}
	result.StorageChange = &cleanup.TargetStorageChange{StorageID: progress.StorageID, NodeUID: progress.Execution.NodeUID, Before: *native.Before, After: *native.After}
}
