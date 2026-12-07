package nodeprobe

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestManagedRecoveryFinishesOriginalAdmissionWithoutDeletingReplacement(t *testing.T) {
	root, state := t.TempDir(), t.TempDir()
	path := filepath.Join(root, "entry")
	if err := os.WriteFile(path, []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	target, err := InspectManagedEntry(context.Background(), "node", "store", root, "entry")
	if err != nil {
		t.Fatal(err)
	}
	admit := func(context.Context, ManagedTarget) (ManagedLease, error) {
		return ManagedLease{Finish: func(string) error { return errors.New("lost reply") }}, nil
	}
	if _, err := ExecuteManagedDeletion(context.Background(), state, "original-task", root, target, admit); err == nil {
		t.Fatal("expected lost finish reply")
	}
	if err := os.WriteFile(path, []byte("replacement"), 0600); err != nil {
		t.Fatal(err)
	}
	calls := 0
	finish := func(_ context.Context, receipt ManagedExecution) error {
		calls++
		if receipt.Operation != "original-task" || receipt.Target != target || receipt.State != "deleted" || receipt.Released {
			t.Fatal("wrong original receipt")
		}
		return nil
	}
	receipt, err := RecoverManagedExecution(context.Background(), state, "original-task", target, finish)
	if err != nil || !receipt.Released || calls != 1 {
		t.Fatal(receipt, err)
	}
	if _, err := RecoverManagedExecution(context.Background(), state, "original-task", target, finish); err != nil || calls != 1 {
		t.Fatal("finished task repeated release", err, calls)
	}
	data, err := os.ReadFile(path)
	if err != nil || string(data) != "replacement" {
		t.Fatal("recovery changed replacement")
	}
	wrong := target
	wrong.NodeUID = "different"
	if _, err := RecoverManagedExecution(context.Background(), state, "original-task", wrong, finish); err == nil {
		t.Fatal("different target released")
	}
}

func TestManagedRecoveryRejectsUnknownOutcomeAndInvalidMeasurements(t *testing.T) {
	for _, stateName := range []string{"prepared", "running", "unknown", "deleted"} {
		state := t.TempDir()
		target := ManagedTarget{NodeUID: "node", StorageID: "store", Entry: "entry", Fingerprint: "test-identity"}
		receipt := ManagedExecution{Operation: "original", Target: target, State: stateName}
		data, err := json.Marshal(receipt)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(state, "original.lock"), nil, 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(state, "original.json"), data, 0600); err != nil {
			t.Fatal(err)
		}
		finish := func(context.Context, ManagedExecution) error {
			t.Fatal("unproven outcome released", stateName)
			return nil
		}
		if _, err := RecoverManagedExecution(context.Background(), state, "original", target, finish); err == nil {
			t.Fatal("unproven outcome accepted", stateName)
		}
	}
}

func TestManagedRecoveryCannotRaceLiveExecutor(t *testing.T) {
	root, state := t.TempDir(), t.TempDir()
	os.WriteFile(filepath.Join(root, "entry"), []byte("owned"), 0600)
	target, err := InspectManagedEntry(context.Background(), "node", "store", root, "entry")
	if err != nil {
		t.Fatal(err)
	}
	entered, release := make(chan struct{}), make(chan struct{})
	finished := make(chan error, 1)
	admit := func(context.Context, ManagedTarget) (ManagedLease, error) {
		close(entered)
		<-release
		return ManagedLease{Finish: func(string) error { return nil }}, nil
	}
	go func() {
		_, err := ExecuteManagedDeletion(context.Background(), state, "live", root, target, admit)
		finished <- err
	}()
	<-entered
	finish := func(context.Context, ManagedExecution) error {
		t.Error("live operation released by recovery")
		return nil
	}
	_, recoverErr := RecoverManagedExecution(context.Background(), state, "live", target, finish)
	close(release)
	if err := <-finished; err != nil {
		t.Fatal(err)
	}
	if recoverErr == nil {
		t.Fatal("live execution journal lock bypassed")
	}
}
