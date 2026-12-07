package nodeprobe

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"syscall"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

// ManagedTarget is collected at the trusted node, never constructed from an HTTP path.
type ManagedTarget = cleanup.ManagedTarget

// ManagedLease must prevent all writers, renames and new references to this entry
// until Finish. Implementations must durably retain uncertain operations. A local
// mutex alone is not sufficient and no production adapter is registered here.
type ManagedLease struct {
	Finish       func(state string) error
	BeforeDelete func(*os.Root) error
}
type ManagedAdmission func(context.Context, ManagedTarget) (ManagedLease, error)

func openManagedRoot(path, entry string) (*os.Root, error) {
	if !filepath.IsAbs(path) || filepath.Clean(path) == "/" || !validManagedEntry(entry) {
		return nil, cleanup.ErrInvalid
	}
	info, err := os.Lstat(path)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return nil, cleanup.ErrInvalid
	}
	root, err := os.OpenRoot(path)
	if err != nil {
		return nil, err
	}
	anchored, err := root.Stat(".")
	if err != nil || !os.SameFile(info, anchored) {
		root.Close()
		return nil, cleanup.ErrConflict
	}
	return root, nil
}

func managedFingerprint(ctx context.Context, root *os.Root, entry string) (string, error) {
	base, err := root.Stat(".")
	if err != nil {
		return "", err
	}
	baseStat, ok := base.Sys().(*syscall.Stat_t)
	if !ok {
		return "", cleanup.ErrUnsupported
	}
	hash := sha256.New()
	fmt.Fprintf(hash, "root:%d:%d\n", baseStat.Dev, baseStat.Ino)
	count := 0
	err = fs.WalkDir(root.FS(), entry, func(path string, walkEntry fs.DirEntry, walkErr error) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		if walkErr != nil {
			return walkErr
		}
		count++
		if count > 10000 || walkEntry.Type()&os.ModeSymlink != 0 {
			return cleanup.ErrConflict
		}
		info, err := walkEntry.Info()
		if err != nil {
			return err
		}
		stat, ok := info.Sys().(*syscall.Stat_t)
		if !ok || stat.Dev != baseStat.Dev || (!info.IsDir() && (!info.Mode().IsRegular() || stat.Nlink != 1)) {
			return cleanup.ErrConflict
		}
		fmt.Fprintf(hash, "%q:%d:%d:%d:%d:%d:%d\n", path, stat.Dev, stat.Ino, info.Mode(), info.Size(), info.ModTime().UnixNano(), fileChangeTime(stat))
		return nil
	})
	if err != nil {
		return "", err
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}

// InspectManagedEntry captures root identity and the complete bounded tree's metadata.
func InspectManagedEntry(ctx context.Context, node, storage, path, entry string) (ManagedTarget, error) {
	target := ManagedTarget{NodeUID: node, StorageID: storage, Entry: entry}
	if node == "" || storage == "" {
		return target, cleanup.ErrInvalid
	}
	root, err := openManagedRoot(path, entry)
	if err != nil {
		return target, err
	}
	defer root.Close()
	target.Fingerprint, err = managedFingerprint(ctx, root, entry)
	return target, err
}

// DeleteManagedEntry removes only the confirmed immediate child of a configured
// root while a real writer/reference admission is held. No path sweep or retry.
func DeleteManagedEntry(ctx context.Context, path string, target ManagedTarget, admit ManagedAdmission) (state string, err error) {
	state = "failed"
	if admit == nil {
		return state, cleanup.ErrUnsupported
	}
	decoded, decodeErr := hex.DecodeString(target.Fingerprint)
	if target.NodeUID == "" || target.StorageID == "" || decodeErr != nil || len(decoded) != sha256.Size {
		return state, cleanup.ErrInvalid
	}
	root, err := openManagedRoot(path, target.Entry)
	if err != nil {
		return state, err
	}
	defer root.Close()
	lease, err := admit(ctx, target)
	if err != nil {
		return state, err
	}
	if lease.Finish == nil {
		return state, cleanup.ErrUnsupported
	}
	defer func() {
		if finishErr := lease.Finish(state); finishErr != nil {
			state = "unknown"
			err = finishErr
		}
	}()
	observed, err := managedFingerprint(ctx, root, target.Entry)
	if err != nil {
		return state, err
	}
	if observed != target.Fingerprint {
		return state, cleanup.ErrConflict
	}
	if err := ctx.Err(); err != nil {
		return state, err
	}
	if lease.BeforeDelete != nil {
		if err := lease.BeforeDelete(root); err != nil {
			return state, err
		}
	}
	state = "unknown"
	if err := root.RemoveAll(target.Entry); err != nil {
		return state, err
	}
	if _, err := root.Lstat(target.Entry); !errors.Is(err, fs.ErrNotExist) {
		return state, cleanup.ErrConflict
	}
	directory, err := root.Open(filepath.Dir(target.Entry))
	if err != nil {
		return state, err
	}
	syncErr := directory.Sync()
	closeErr := directory.Close()
	if syncErr != nil {
		return state, syncErr
	}
	if closeErr != nil {
		return state, closeErr
	}
	return "deleted", nil
}
