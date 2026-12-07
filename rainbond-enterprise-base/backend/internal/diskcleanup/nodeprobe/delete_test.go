package nodeprobe

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestManagedDeletionOnlyRemovesSelectedUnchangedEntry(t *testing.T) {
	root := t.TempDir()
	for _, name := range []string{"selected", "retained"} {
		if err := os.Mkdir(filepath.Join(root, name), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, name, "data"), []byte(name), 0600); err != nil {
			t.Fatal(err)
		}
	}
	target, err := InspectManagedEntry(context.Background(), "node-uid", "store", root, "selected")
	if err != nil {
		t.Fatal(err)
	}
	acquire := func(context.Context, ManagedTarget) (ManagedLease, error) {
		return ManagedLease{Finish: func(string) error { return nil }}, nil
	}
	if _, err := DeleteManagedEntry(context.Background(), root, target, nil); err == nil {
		t.Fatal("unguarded deletion permitted")
	}
	if _, err := os.Stat(filepath.Join(root, "selected")); err != nil {
		t.Fatal("unguarded call changed disk")
	}
	receipt, err := DeleteManagedEntry(context.Background(), root, target, acquire)
	if err != nil || receipt != "deleted" {
		t.Fatal(receipt, err)
	}
	if _, err := os.Stat(filepath.Join(root, "retained", "data")); err != nil {
		t.Fatal("unselected entry lost")
	}
}

func TestManagedDeletionRejectsChangedTreeAndSymlinks(t *testing.T) {
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "entry"), 0700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(root, "entry", "file")
	if err := os.WriteFile(file, []byte("old"), 0600); err != nil {
		t.Fatal(err)
	}
	target, err := InspectManagedEntry(context.Background(), "node", "store", root, "entry")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte("changed"), 0600); err != nil {
		t.Fatal(err)
	}
	acquire := func(context.Context, ManagedTarget) (ManagedLease, error) {
		return ManagedLease{Finish: func(string) error { return nil }}, nil
	}
	if _, err := DeleteManagedEntry(context.Background(), root, target, acquire); err == nil {
		t.Fatal("changed tree deleted")
	}
	outside := t.TempDir()
	if err := os.Symlink(outside, filepath.Join(root, "link")); err != nil {
		t.Fatal(err)
	}
	if _, err := InspectManagedEntry(context.Background(), "node", "store", root, "link"); err == nil {
		t.Fatal("symlink accepted")
	}
	if _, err := InspectManagedEntry(context.Background(), "node", "store", root, "../escape"); err == nil {
		t.Fatal("escaping entry accepted")
	}
}

func TestManagedDeletionKeepsUncertainReceiptWhenLeaseFinishFails(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "selected"), []byte("owned test file"), 0600); err != nil {
		t.Fatal(err)
	}
	target, err := InspectManagedEntry(context.Background(), "node", "store", root, "selected")
	if err != nil {
		t.Fatal(err)
	}
	acquire := func(context.Context, ManagedTarget) (ManagedLease, error) {
		return ManagedLease{Finish: func(state string) error {
			if state != "deleted" {
				t.Fatal("missing native deletion outcome", state)
			}
			return os.ErrPermission
		}}, nil
	}
	state, err := DeleteManagedEntry(context.Background(), root, target, acquire)
	if err == nil || state != "unknown" {
		t.Fatal("lost release acknowledgment reported success", state, err)
	}
	if _, err := os.Stat(filepath.Join(root, "selected")); !os.IsNotExist(err) {
		t.Fatal("test target was not removed", err)
	}
}
