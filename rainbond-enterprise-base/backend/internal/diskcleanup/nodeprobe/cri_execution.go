package nodeprobe

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"syscall"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/statefile"
)

type CRIImageExecution struct {
	Operation string         `json:"operation"`
	Target    CRIImageTarget `json:"target"`
	State     string         `json:"state"`
	Released  bool           `json:"released"`
}

func validCRIImageExecution(receipt CRIImageExecution, operation string, target CRIImageTarget) bool {
	if receipt.Operation != operation || receipt.Target != target || !validCRIImageTarget(target) {
		return false
	}
	switch receipt.State {
	case "prepared":
		return !receipt.Released
	case "failed", "unknown", "deleted":
		return true
	default:
		return false
	}
}

func criStateDirectory(path string) (string, error) {
	if path == "" {
		return "", cleanup.ErrInvalid
	}
	info, err := os.Lstat(path)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return "", cleanup.ErrInvalid
	}
	absolute, err := filepath.Abs(path)
	if err != nil || filepath.Clean(absolute) == string(os.PathSeparator) {
		return "", cleanup.ErrInvalid
	}
	return absolute, nil
}

func decodeCRIImageExecution(data []byte, operation string, target CRIImageTarget) (CRIImageExecution, error) {
	var receipt CRIImageExecution
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&receipt) != nil || decoder.Decode(&struct{}{}) != io.EOF || !validCRIImageExecution(receipt, operation, target) {
		return receipt, cleanup.ErrConflict
	}
	return receipt, nil
}

func ReadCRIImageExecution(stateDir, operation string, target CRIImageTarget) (CRIImageExecution, error) {
	var receipt CRIImageExecution
	stateDir, err := criStateDirectory(stateDir)
	if err != nil || !managedOperation.MatchString(operation) || !validCRIImageTarget(target) {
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
	if err != nil || len(data) > 65536 {
		return receipt, cleanup.ErrConflict
	}
	return decodeCRIImageExecution(data, operation, target)
}

// ExecuteCRIImageDeletion writes a prepared journal before admission and never
// invokes CRI for an operation that already has a journal. Completed receipts
// are returned verbatim; uncertain or interrupted operations require read-only
// reconciliation by the higher-level coordinator.
func ExecuteCRIImageDeletion(ctx context.Context, stateDir, operation string, target CRIImageTarget, client criImageClient, admit CRIImageAdmission) (CRIImageExecution, error) {
	receipt := CRIImageExecution{Operation: operation, Target: target, State: "prepared"}
	stateDir, err := criStateDirectory(stateDir)
	if err != nil || !managedOperation.MatchString(operation) || !validCRIImageTarget(target) || client == nil || admit == nil {
		return receipt, cleanup.ErrInvalid
	}
	lock, err := os.OpenFile(filepath.Join(stateDir, operation+".lock"), os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return receipt, err
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return receipt, cleanup.ErrConflict
	}
	defer syscall.Flock(int(lock.Fd()), syscall.LOCK_UN)

	journal := filepath.Join(stateDir, operation+".json")
	if saved, err := ReadCRIImageExecution(stateDir, operation, target); err == nil {
		if !saved.Released {
			return saved, cleanup.ErrConflict
		}
		if saved.State == "unknown" {
			return saved, ErrCRIImageUncertain
		}
		return saved, nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return receipt, cleanup.ErrConflict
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

	wrapped := func(ctx context.Context, selected CRIImageTarget) (CRIImageLease, error) {
		if selected != target {
			return CRIImageLease{}, cleanup.ErrConflict
		}
		lease, err := admit(ctx, selected)
		if err != nil {
			return CRIImageLease{}, err
		}
		if lease.Finish == nil {
			return CRIImageLease{}, cleanup.ErrUnsupported
		}
		return CRIImageLease{Finish: func(state string) error {
			receipt.State = state
			if err := persist(); err != nil {
				return err
			}
			if err := lease.Finish(state); err != nil {
				return err
			}
			receipt.Released = true
			return persist()
		}}, nil
	}
	state, executionErr := DeleteCRIImage(ctx, target, client, wrapped)
	if receipt.State != state {
		receipt.State = state
		if persistErr := persist(); persistErr != nil && executionErr == nil {
			executionErr = persistErr
		}
	}
	return receipt, executionErr
}
