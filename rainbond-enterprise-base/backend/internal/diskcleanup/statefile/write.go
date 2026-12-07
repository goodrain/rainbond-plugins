// Package statefile persists cleanup state before destructive operations. Its
// small, application-owned reserve can fund one retry when the filesystem fills.
package statefile

import (
	"bytes"
	"crypto/rand"
	"errors"
	"io"
	"os"
	"path/filepath"
	"sync"
	"syscall"
)

const reserveName = ".rainbond-cleanup-state-reserve"
const reserveMagic = "rainbond-cleanup-state-reserve-v1\n"
const reserveBytes = 8 << 20

var directoryLocks sync.Map

type writer struct {
	atomic  func(string, []byte) error
	prepare func(string)
}

// Write never removes business data. Only the fixed-name, marked reserve in the
// state directory may be released. A failed retry is returned to the caller;
// callers must not start deletion unless state persistence succeeds.
func Write(path string, data []byte) error {
	if path == "" || filepath.Base(path) == reserveName {
		return os.ErrInvalid
	}
	absolute, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	lock, _ := directoryLocks.LoadOrStore(filepath.Dir(absolute), &sync.Mutex{})
	mutex := lock.(*sync.Mutex)
	mutex.Lock()
	defer mutex.Unlock()
	return (writer{atomic: atomicWrite, prepare: prepareReserve}).write(absolute, data)
}
func (w writer) write(path string, data []byte) error {
	err := w.atomic(path, data)
	if errors.Is(err, syscall.ENOSPC) && releaseReserve(filepath.Dir(path)) {
		// Exactly one retry, using the same serialized payload. Never retry an
		// application mutation here; this layer handles state files only.
		err = w.atomic(path, data)
	}
	if err == nil {
		w.prepare(filepath.Dir(path))
	}
	return err
}
func syncDirectory(path string) error {
	directory, err := os.Open(path)
	if err != nil {
		return err
	}
	defer directory.Close()
	return directory.Sync()
}
func atomicWrite(path string, data []byte) error {
	return atomicWriteWithDirectorySync(path, data, syncDirectory)
}
func atomicWriteWithDirectorySync(path string, data []byte, syncDir func(string) error) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".cleanup-state-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if err = f.Chmod(0600); err == nil {
		_, err = f.Write(data)
	}
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if err := os.Rename(f.Name(), path); err != nil {
		return err
	}
	// A synced temporary file alone does not make its renamed directory entry
	// durable. Callers must not enter native deletion if this final sync fails.
	return syncDir(dir)
}
func releaseReserve(dir string) bool {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return false
	}
	defer root.Close()
	before, err := root.Lstat(reserveName)
	if err != nil || !before.Mode().IsRegular() {
		return false
	}
	f, err := root.Open(reserveName)
	if err != nil {
		return false
	}
	actual, statErr := f.Stat()
	marker := make([]byte, len(reserveMagic))
	_, readErr := io.ReadFull(f, marker)
	_ = f.Close()
	if statErr != nil || readErr != nil || !os.SameFile(before, actual) || !bytes.Equal(marker, []byte(reserveMagic)) {
		return false
	}
	current, err := root.Lstat(reserveName)
	if err != nil || !current.Mode().IsRegular() || !os.SameFile(actual, current) {
		return false
	}
	return root.Remove(reserveName) == nil
}
func prepareReserve(dir string) {
	target := filepath.Join(dir, reserveName)
	if _, err := os.Lstat(target); !os.IsNotExist(err) {
		return
	}
	// Do not consume the last few megabytes while trying to prepare for a future
	// full disk. Unsupported filesystem statistics simply disable this aid.
	available, ok := availableBytes(dir)
	if !ok || available < 2*reserveBytes {
		return
	}
	f, err := os.CreateTemp(dir, ".cleanup-reserve-*")
	if err != nil {
		return
	}
	defer os.Remove(f.Name())
	_, err = f.WriteString(reserveMagic)
	padding := make([]byte, 64<<10)
	remaining := reserveBytes - len(reserveMagic)
	for err == nil && remaining > 0 {
		amount := min(remaining, len(padding))
		// Incompressible padding reserves real blocks on compressed stores.
		// These bytes are not credentials and are never exposed or reused.
		if _, err = rand.Read(padding[:amount]); err != nil {
			break
		}
		var written int
		written, err = f.Write(padding[:amount])
		remaining -= written
		if err == nil && written != amount {
			err = io.ErrShortWrite
		}
	}
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil || closeErr != nil {
		return
	}
	// Link publishes a complete reserve without replacing an existing file.
	_ = os.Link(f.Name(), target)
}
