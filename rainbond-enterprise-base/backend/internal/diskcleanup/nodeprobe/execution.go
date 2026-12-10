package nodeprobe

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/statefile"
)

type ManagedMeasurement = cleanup.TargetStorageMeasurement

type ManagedExecution struct {
	ResourceType string              `json:"resourceType,omitempty"`
	Operation    string              `json:"operation"`
	Target       ManagedTarget       `json:"target"`
	State        string              `json:"state"`
	Released     bool                `json:"released"`
	Before       *ManagedMeasurement `json:"before,omitempty"`
	After        *ManagedMeasurement `json:"after,omitempty"`
}

var managedOperation = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)

func measureManagedRoot(root *os.Root) (*ManagedMeasurement, error) {
	file, err := root.Open(".")
	if err != nil {
		return nil, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return nil, err
	}
	native, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return nil, cleanup.ErrUnsupported
	}
	var stat syscall.Statfs_t
	if err := syscall.Fstatfs(int(file.Fd()), &stat); err != nil {
		return nil, err
	}
	if stat.Bsize <= 0 || uint64(stat.Blocks) > ^uint64(0)/uint64(stat.Bsize) || stat.Bfree > stat.Blocks || stat.Bavail > stat.Bfree || stat.Ffree > stat.Files {
		return nil, cleanup.ErrConflict
	}
	block := uint64(stat.Bsize)
	return &ManagedMeasurement{RootDevice: uint64(native.Dev), RootInode: native.Ino, TotalBytes: uint64(stat.Blocks) * block, FreeBytes: uint64(stat.Bfree) * block, AvailableBytes: uint64(stat.Bavail) * block, TotalInodes: uint64(stat.Files), FreeInodes: uint64(stat.Ffree), ObservedAt: time.Now().UTC()}, nil
}

// ExecuteManagedDeletion journals before native deletion and never replays an
// existing operation. Recovery reports its saved outcome; pending release must
// be reconciled with the original distributed admission by the caller.
func ExecuteManagedDeletion(ctx context.Context, stateDir, operation, path string, target ManagedTarget, admit ManagedAdmission) (ManagedExecution, error) {
	receipt := ManagedExecution{Operation: operation, Target: target, State: "prepared"}
	if !managedOperation.MatchString(operation) || admit == nil {
		return receipt, cleanup.ErrInvalid
	}
	rootPath, err := filepath.EvalSymlinks(path)
	if err != nil {
		return receipt, err
	}
	statePath, err := filepath.EvalSymlinks(stateDir)
	if err != nil {
		return receipt, err
	}
	rootPath, _ = filepath.Abs(rootPath)
	statePath, _ = filepath.Abs(statePath)
	if statePath == rootPath || strings.HasPrefix(statePath, rootPath+string(os.PathSeparator)) {
		return receipt, cleanup.ErrInvalid
	}
	// This process lock protects the journal only, never substitutes for the
	// required distributed producer/reference admission.
	lock, err := os.OpenFile(filepath.Join(statePath, operation+".lock"), os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW, 0600)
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
	if err == nil {
		data, readErr := io.ReadAll(io.LimitReader(file, 65537))
		file.Close()
		if readErr != nil || len(data) > 65536 || json.Unmarshal(data, &receipt) != nil || receipt.Operation != operation || receipt.Target != target {
			return receipt, cleanup.ErrConflict
		}
		if (receipt.State == "deleted" || receipt.State == "failed") && !validManagedCompletion(receipt) {
			return receipt, cleanup.ErrConflict
		}

		if receipt.Released && (receipt.State == "deleted" || receipt.State == "failed") {
			return receipt, nil
		}
		return receipt, cleanup.ErrConflict
	}
	if !errors.Is(err, os.ErrNotExist) {
		return receipt, err
	}
	persist := func() error {
		data, err := json.Marshal(receipt)
		if err != nil {
			return err
		}
		return statefile.Write(journal, data)
	}
	if err := persist(); err != nil {
		return receipt, err
	}
	wrapped := func(ctx context.Context, selected ManagedTarget) (ManagedLease, error) {
		lease, err := admit(ctx, selected)
		if err != nil {
			return ManagedLease{}, err
		}
		if lease.Finish == nil {
			return ManagedLease{}, cleanup.ErrUnsupported
		}
		var bound *os.Root
		return ManagedLease{
			BeforeDelete: func(root *os.Root) error {
				if lease.BeforeDelete != nil {
					if err := lease.BeforeDelete(root); err != nil {
						return err
					}
				}
				before, err := measureManagedRoot(root)
				if err != nil {
					return err
				}
				bound = root
				receipt.Before = before
				receipt.State = "running"
				return persist()
			},
			Finish: func(state string) error {
				receipt.State = state
				if bound != nil {
					after, err := measureManagedRoot(bound)
					if err != nil {
						receipt.State = "unknown"
						return err
					}
					receipt.After = after
				}
				// Never release the distributed protection without a durable native receipt.
				if err := persist(); err != nil {
					return err
				}
				if err := lease.Finish(receipt.State); err != nil {
					return err
				}
				receipt.Released = true
				return persist()
			},
		}, nil
	}
	_, err = DeleteManagedEntry(ctx, path, target, wrapped)
	return receipt, err
}
