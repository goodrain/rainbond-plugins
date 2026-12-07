package statefile

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"syscall"
	"testing"
)

func TestDiskFullReleasesOnlyOwnedReserveAndRetriesOnce(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "state.json")
	reserve := filepath.Join(dir, reserveName)
	if err := os.WriteFile(reserve, append([]byte(reserveMagic), make([]byte, 4096)...), 0600); err != nil {
		t.Fatal(err)
	}
	calls := 0
	w := writer{atomic: func(name string, data []byte) error {
		calls++
		if calls == 1 {
			return &os.PathError{Op: "write", Path: name, Err: syscall.ENOSPC}
		}
		if _, err := os.Stat(reserve); !os.IsNotExist(err) {
			t.Fatal("reserve was not released")
		}
		return os.WriteFile(name, data, 0600)
	}, prepare: func(string) {}}
	data := []byte(`{"task":"persisted-before-delete"}`)
	if err := w.write(path, data); err != nil {
		t.Fatal(err)
	}
	if calls != 2 {
		t.Fatal("unexpected retry count", calls)
	}
	actual, _ := os.ReadFile(path)
	if !bytes.Equal(data, actual) {
		t.Fatal("state payload changed")
	}
}

func TestPermissionFailureDoesNotConsumeReserveOrRetry(t *testing.T) {
	dir := t.TempDir()
	reserve := filepath.Join(dir, reserveName)
	_ = os.WriteFile(reserve, []byte(reserveMagic), 0600)
	calls := 0
	w := writer{atomic: func(string, []byte) error { calls++; return syscall.EACCES }, prepare: func(string) {}}
	if err := w.write(filepath.Join(dir, "state.json"), nil); !errors.Is(err, syscall.EACCES) {
		t.Fatal(err)
	}
	if calls != 1 {
		t.Fatal("permission failure retried")
	}
	if _, err := os.Stat(reserve); err != nil {
		t.Fatal("reserve removed for non-capacity failure")
	}
}

func TestForeignFileAndSymlinkAreNeverReleased(t *testing.T) {
	for _, symlink := range []bool{false, true} {
		dir := t.TempDir()
		reserve := filepath.Join(dir, reserveName)
		other := filepath.Join(dir, "unrelated")
		_ = os.WriteFile(other, []byte(reserveMagic), 0600)
		if symlink {
			if err := os.Symlink(other, reserve); err != nil {
				t.Fatal(err)
			}
		} else {
			_ = os.WriteFile(reserve, []byte("unrelated user data"), 0600)
		}
		calls := 0
		w := writer{atomic: func(string, []byte) error { calls++; return syscall.ENOSPC }, prepare: func(string) {}}
		if err := w.write(filepath.Join(dir, "state.json"), nil); !errors.Is(err, syscall.ENOSPC) {
			t.Fatal(err)
		}
		if calls != 1 {
			t.Fatal("unowned reserve triggered retry")
		}
		if _, err := os.Lstat(reserve); err != nil {
			t.Fatal("unowned reserve deleted")
		}
		if _, err := os.Stat(other); err != nil {
			t.Fatal("unrelated file deleted")
		}
	}
}

func TestPersistentDiskFullStopsAfterOneRetry(t *testing.T) {
	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, reserveName), []byte(reserveMagic), 0600)
	calls := 0
	w := writer{atomic: func(string, []byte) error { calls++; return syscall.ENOSPC }, prepare: func(string) {}}
	if err := w.write(filepath.Join(dir, "state.json"), nil); !errors.Is(err, syscall.ENOSPC) {
		t.Fatal(err)
	}
	if calls != 2 {
		t.Fatal("unbounded disk-full retry", calls)
	}
}

func TestAtomicFilesShareOneReserveWithoutLeavingTemporaryFiles(t *testing.T) {
	dir := t.TempDir()
	if available, ok := availableBytes(dir); !ok || available < 3*reserveBytes {
		t.Skip("needs space to verify actual reserve allocation")
	}
	for _, name := range []string{"engine.json", "jobs.json"} {
		path := filepath.Join(dir, name)
		for _, data := range [][]byte{[]byte(`{"revision":1}`), []byte(`{"revision":2}`)} {
			if err := Write(path, data); err != nil {
				t.Fatal(err)
			}
			actual, err := os.ReadFile(path)
			if err != nil || !bytes.Equal(actual, data) {
				t.Fatal("atomic state not persisted", err)
			}
			info, err := os.Stat(path)
			if err != nil || info.Mode().Perm() != 0600 {
				t.Fatal("state permissions", info, err)
			}
		}
	}
	reserve, err := os.Stat(filepath.Join(dir, reserveName))
	if err != nil || reserve.Size() != reserveBytes {
		t.Fatal("reserve size", reserve, err)
	}
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 3 {
		t.Fatal("temporary file leaked or multiple reserves allocated", entries, err)
	}
	if err := Write(filepath.Join(dir, reserveName), nil); !errors.Is(err, os.ErrInvalid) {
		t.Fatal("reserved path accepted as application state")
	}
}

func TestWriteDoesNotOverwriteForeignReserveName(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, reserveName)
	original := []byte("not an application reserve")
	if err := os.WriteFile(path, original, 0600); err != nil {
		t.Fatal(err)
	}
	if err := Write(filepath.Join(dir, "state.json"), []byte(`{}`)); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(original, data) {
		t.Fatal("existing foreign file changed")
	}
}

func TestAtomicWriteRequiresDirectoryDurabilityAfterRename(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "intent.json")
	payload := []byte(`{"state":"prepared"}`)
	called := false
	err := atomicWriteWithDirectorySync(target, payload, func(path string) error {
		called = true
		if path != dir {
			t.Fatal("wrong directory synced")
		}
		actual, err := os.ReadFile(target)
		if err != nil || !bytes.Equal(actual, payload) {
			t.Fatal("directory synced before final rename", err)
		}
		return syscall.EIO
	})
	if !called || !errors.Is(err, syscall.EIO) {
		t.Fatal("directory durability failure reported success", err)
	}
}
