package nodeprobe

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestManagedExecutionPersistsOutcomeAndNeverReplays(t *testing.T) {
	root, state := t.TempDir(), t.TempDir()
	path := filepath.Join(root, "selected")
	if err := os.WriteFile(path, []byte("selected"), 0600); err != nil {
		t.Fatal(err)
	}
	target, err := InspectManagedEntry(context.Background(), "node", "storage", root, "selected")
	if err != nil {
		t.Fatal(err)
	}
	calls := 0
	admit := func(context.Context, ManagedTarget) (ManagedLease, error) {
		calls++
		return ManagedLease{Finish: func(string) error { return nil }}, nil
	}
	receipt, err := ExecuteManagedDeletion(context.Background(), state, "test-operation", root, target, admit)
	if err != nil || receipt.State != "deleted" || !receipt.Released || receipt.Before == nil || receipt.After == nil {
		t.Fatal(receipt, err)
	}
	if receipt.Before.RootInode != receipt.After.RootInode || receipt.Before.TotalBytes == 0 {
		t.Fatal("measurement lost original filesystem")
	}
	if err := os.WriteFile(path, []byte("new replacement"), 0600); err != nil {
		t.Fatal(err)
	}
	receipt, err = ExecuteManagedDeletion(context.Background(), state, "test-operation", root, target, admit)
	if err != nil || receipt.State != "deleted" || calls != 1 {
		t.Fatal("original task replayed", receipt, err, calls)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatal("replacement removed")
	}
}

func TestManagedExecutionRetainsNativeReceiptAfterReleaseFailure(t *testing.T) {
	root, state := t.TempDir(), t.TempDir()
	os.WriteFile(filepath.Join(root, "entry"), []byte("test"), 0600)
	target, err := InspectManagedEntry(context.Background(), "node", "store", root, "entry")
	if err != nil {
		t.Fatal(err)
	}
	calls := 0
	admit := func(context.Context, ManagedTarget) (ManagedLease, error) {
		calls++
		return ManagedLease{Finish: func(string) error { return errors.New("lost acknowledgment") }}, nil
	}
	receipt, err := ExecuteManagedDeletion(context.Background(), state, "lost-release", root, target, admit)
	if err == nil || receipt.State != "deleted" || receipt.Released {
		t.Fatal(receipt, err)
	}
	receipt, err = ExecuteManagedDeletion(context.Background(), state, "lost-release", root, target, admit)
	if err == nil || receipt.Released || calls != 1 {
		t.Fatal("uncertain task replayed", receipt, err, calls)
	}
}

func TestInterruptedManagedExecutionNeverRepeatsNativeAction(t *testing.T) {
	root, state := t.TempDir(), t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "entry"), []byte("still here"), 0600); err != nil {
		t.Fatal(err)
	}
	target, err := InspectManagedEntry(context.Background(), "node", "store", root, "entry")
	if err != nil {
		t.Fatal(err)
	}
	interrupted := ManagedExecution{Operation: "interrupted", Target: target, State: "running"}
	data, err := json.Marshal(interrupted)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(state, "interrupted.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	admit := func(context.Context, ManagedTarget) (ManagedLease, error) {
		t.Fatal("reacquired an interrupted native operation")
		return ManagedLease{}, nil
	}
	receipt, err := ExecuteManagedDeletion(context.Background(), state, "interrupted", root, target, admit)
	if err == nil || receipt.State != "running" {
		t.Fatal(receipt, err)
	}
	if _, err := os.Stat(filepath.Join(root, "entry")); err != nil {
		t.Fatal("interrupted operation deleted target")
	}
}
