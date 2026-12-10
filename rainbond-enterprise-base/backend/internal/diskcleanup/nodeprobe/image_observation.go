package nodeprobe

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"syscall"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/statefile"
)

type imageObservation struct {
	Fingerprint string     `json:"fingerprint"`
	UnusedSince *time.Time `json:"unusedSince"`
}

func (s *DispatchStore) ImageReferences(ctx context.Context, source CacheSource) ([]string, error) {
	if s.client == nil || source.NodeImageProtocol != 1 {
		return nil, cleanup.ErrUnsupported
	}
	return s.client.ImageReferences(ctx, source)
}

// ObserveImage records only the first verified unused observation. Missing
// references, activity or changed image metadata reset the timer instead of
// borrowing file modification times or inventing a pre-install idle interval.
func (s *DispatchStore) ObserveImage(r cleanup.Resource, now time.Time, unused bool) (*time.Time, error) {
	if !validManagedImage(r) || now.IsZero() {
		return nil, cleanup.ErrInvalid
	}
	dir := filepath.Join(s.directory, "image-observations")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	lock, err := os.OpenFile(filepath.Join(dir, r.ID+".lock"), os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return nil, err
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return nil, cleanup.ErrConflict
	}
	defer syscall.Flock(int(lock.Fd()), syscall.LOCK_UN)
	path := filepath.Join(dir, r.ID+".json")
	var previous imageObservation
	raw, err := os.ReadFile(path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	if err == nil && (len(raw) > 1024 || json.Unmarshal(raw, &previous) != nil) {
		return nil, cleanup.ErrConflict
	}
	next := imageObservation{Fingerprint: r.ManagedTarget.Fingerprint}
	if unused {
		at := now
		if previous.Fingerprint == next.Fingerprint && previous.UnusedSince != nil && !previous.UnusedSince.IsZero() && !previous.UnusedSince.After(now) {
			at = *previous.UnusedSince
		}
		next.UnusedSince = &at
	}
	raw, err = json.Marshal(next)
	if err != nil {
		return nil, err
	}
	if err := statefile.Write(path, raw); err != nil {
		return nil, err
	}
	return next.UnusedSince, nil
}
