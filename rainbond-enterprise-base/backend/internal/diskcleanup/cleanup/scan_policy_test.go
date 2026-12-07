package cleanup

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
)

func TestReadOnlyScanRulesPersistWithoutEnablingDeletion(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	provider := ReadOnlyProvider{Provider: NewFixtureProvider()}
	e, err := NewEngine(provider, path)
	if err != nil {
		t.Fatal(err)
	}
	policy, err := e.SaveScanPolicy(context.Background(), "prod", "templates", 1, Rule{KeepCount: 2, IdleDays: 30})
	if err != nil || policy.Revision != 2 || !policy.ScanOnly {
		t.Fatal("scan policy not saved", err)
	}
	if _, err = e.SaveScanPolicy(context.Background(), "prod", "templates", 1, Rule{KeepCount: 2, IdleDays: 30}); !errors.Is(err, ErrConflict) {
		t.Fatal("stale revision accepted")
	}
	if _, err = e.SaveScanPolicy(context.Background(), "prod", "logs", 2, Rule{RetentionDays: 1}); !errors.Is(err, ErrUnsupported) {
		t.Fatal("native retention allowed")
	}
	restored, err := NewEngine(provider, path)
	if err != nil {
		t.Fatal(err)
	}
	saved, err := restored.PolicyContext(context.Background(), "prod")
	if err != nil || saved.Rules["templates"].KeepCount != 2 {
		t.Fatal("rules not durable")
	}
	if err = provider.CheckOperation(context.Background(), "prod", "templates", OperationDelete); !errors.Is(err, ErrUnsupported) {
		t.Fatal("writes enabled")
	}
}
