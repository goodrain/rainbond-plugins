package cleanup

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"
)

type manualInventoryFixture struct {
	*FixtureProvider
	scanIDs []string
	events  []string
}

type executionInventoryFixture struct {
	*FixtureProvider
	fresh, changed     bool
	refreshes, deletes int
}

func (p *executionInventoryFixture) RefreshInventory(context.Context, string, string) error {
	p.refreshes++
	p.fresh = true
	if p.changed {
		p.resources[0].SizeBytes++
	}
	return nil
}
func (p *executionInventoryFixture) Inventory(ctx context.Context, cluster string) ([]Resource, error) {
	rows, err := p.FixtureProvider.Inventory(ctx, cluster)
	if !p.fresh {
		for index := range rows {
			rows[index].Protection = "reference_unknown"
		}
	}
	return rows, err
}
func (p *executionInventoryFixture) Delete(ctx context.Context, cluster string, rows []Resource) (DeleteResult, error) {
	p.deletes++
	return p.FixtureProvider.Delete(ctx, cluster, rows)
}

func TestExecutionRefreshesManagedEvidenceAndStillRejectsChangedTargets(t *testing.T) {
	for _, changed := range []bool{false, true} {
		t.Run(map[bool]string{false: "stable_target", true: "changed_target"}[changed], func(t *testing.T) {
			old := time.Now().Add(-100 * 24 * time.Hour)
			provider := &executionInventoryFixture{FixtureProvider: &FixtureProvider{resources: []Resource{{ID: "managed-cache", Cluster: "prod", Category: "nodeResources", ResourceType: "cache", Observed: true, SizeBytes: 100, LastModified: &old, ManagedTarget: &ManagedTarget{NodeUID: "node", StorageID: "cache", Entry: "sample", Fingerprint: "content"}}}}}
			engine, err := NewEngine(provider, filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			scan, err := engine.Scan(context.Background(), "prod")
			if err != nil {
				t.Fatal(err)
			}
			plan, err := engine.Plan(context.Background(), "prod", scan.ID, []string{"managed-cache"})
			if err != nil {
				t.Fatal(err)
			}
			provider.fresh = false // The scan report aged while the user reviewed it.
			provider.changed = changed
			task, err := engine.Execute(context.Background(), "prod", plan.ID, plan.Hash, "managed-execution")
			if changed {
				if !errors.Is(err, ErrConflict) || provider.deletes != 0 {
					t.Fatal("changed target was executed", err, provider.deletes)
				}
				return
			}
			if err != nil || task.State != "succeeded" || provider.refreshes != 2 || provider.deletes != 1 {
				t.Fatal("stable managed target failed after report expiry", task.State, err, provider.refreshes, provider.deletes)
			}
			again, err := engine.Execute(context.Background(), "prod", plan.ID, plan.Hash, "managed-execution")
			if err != nil || again.ID != task.ID || provider.refreshes != 2 || provider.deletes != 1 {
				t.Fatal("duplicate execution was replayed", err)
			}
		})
	}
}

func (p *manualInventoryFixture) RefreshInventory(_ context.Context, cluster, scanID string) error {
	p.scanIDs = append(p.scanIDs, scanID)
	p.events = append(p.events, "refresh")
	return nil
}
func (p *manualInventoryFixture) Inventory(ctx context.Context, cluster string) ([]Resource, error) {
	p.events = append(p.events, "inventory")
	return p.FixtureProvider.Inventory(ctx, cluster)
}

func TestManualScanRefreshesOnceAndReadOnlyAllowsObservation(t *testing.T) {
	p := &manualInventoryFixture{FixtureProvider: NewFixtureProvider()}
	e, err := NewEngine(ReadOnlyProvider{Provider: p}, filepath.Join(t.TempDir(), "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	p.events = nil
	scan, err := e.Scan(context.Background(), "prod")
	if err != nil {
		t.Fatal(err)
	}
	if len(p.scanIDs) != 1 || p.scanIDs[0] != scan.ID || len(p.events) < 2 || p.events[0] != "refresh" || p.events[1] != "inventory" {
		t.Fatal("scan did not refresh before reading inventory", p.scanIDs, p.events)
	}
	if _, err := e.Overview(context.Background(), "prod"); err != nil {
		t.Fatal(err)
	}
	if len(p.scanIDs) != 1 {
		t.Fatal("overview launched a collector")
	}
}
