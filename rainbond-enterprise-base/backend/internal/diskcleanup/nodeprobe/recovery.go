package nodeprobe

import (
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"syscall"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/statefile"
)

func validManagedReport(receipt ManagedExecution) bool {
	if receipt.State != "deleted" && receipt.State != "failed" && receipt.State != "unknown" {
		return false
	}
	if receipt.ResourceType == "images" {
		return receipt.Before == nil && receipt.After == nil
	}
	if receipt.ResourceType != "" {
		return false
	}
	valid := func(m *ManagedMeasurement) bool {
		return m != nil && m.RootInode != 0 && m.TotalBytes > 0 && m.FreeBytes <= m.TotalBytes && m.AvailableBytes <= m.FreeBytes && m.FreeInodes <= m.TotalInodes && !m.ObservedAt.IsZero()
	}
	if receipt.Before != nil && !valid(receipt.Before) {
		return false
	}
	if receipt.After != nil && (!valid(receipt.After) || receipt.Before == nil || receipt.Before.RootDevice != receipt.After.RootDevice || receipt.Before.RootInode != receipt.After.RootInode || receipt.After.ObservedAt.Before(receipt.Before.ObservedAt)) {
		return false
	}
	if receipt.State == "deleted" {
		return receipt.Before != nil && receipt.After != nil
	}
	if receipt.State == "failed" {
		return (receipt.Before == nil) == (receipt.After == nil)
	}
	return true
}
func validManagedCompletion(receipt ManagedExecution) bool {
	return receipt.State != "unknown" && validManagedReport(receipt)
}

// RecoverManagedExecution reconciles only a durable native outcome. The callback
// must finish the original distributed admission using this exact task/target;
// it must not acquire new work. This function never examines/removes a live path
// or interprets an absent target as proof of a successful deletion.
func RecoverManagedExecution(ctx context.Context, stateDir, operation string, target ManagedTarget, finishOriginal func(context.Context, ManagedExecution) error) (ManagedExecution, error) {
	var receipt ManagedExecution
	if !managedOperation.MatchString(operation) || finishOriginal == nil {
		return receipt, cleanup.ErrInvalid
	}
	statePath, err := filepath.EvalSymlinks(stateDir)
	if err != nil {
		return receipt, err
	}
	// Do not create a missing lock or journal: only an existing execution can recover.
	lock, err := os.OpenFile(filepath.Join(statePath, operation+".lock"), os.O_RDWR|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return receipt, err
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return receipt, cleanup.ErrConflict
	}
	defer syscall.Flock(int(lock.Fd()), syscall.LOCK_UN)
	journal := filepath.Join(statePath, operation+".json")
	file, err := os.OpenFile(journal, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return receipt, err
	}
	data, err := io.ReadAll(io.LimitReader(file, 65537))
	file.Close()
	if err != nil || len(data) > 65536 || json.Unmarshal(data, &receipt) != nil || receipt.Operation != operation || receipt.Target != target || !validManagedCompletion(receipt) {
		return receipt, cleanup.ErrConflict
	}
	if receipt.Released {
		return receipt, nil
	}
	if err := ctx.Err(); err != nil {
		return receipt, err
	}
	if err := finishOriginal(ctx, receipt); err != nil {
		return receipt, err
	}
	receipt.Released = true
	data, err = json.Marshal(receipt)
	if err != nil {
		return receipt, err
	}
	if err := statefile.Write(journal, data); err != nil {
		receipt.Released = false
		return receipt, err
	}

	return receipt, nil
}
