package cleanup

import (
	"context"
	"errors"
	"testing"
)

func TestScanRetainsProtectedAndUnknownResources(t *testing.T) {
	e := setup(t)
	s, err := e.Scan(context.Background(), "prod")
	if err != nil {
		t.Fatal(err)
	}
	if len(s.Inventory) <= len(s.Items) {
		t.Fatal("scan discarded protected resources")
	}
	found := false
	for _, r := range s.Inventory {
		if r.ID == "image-system" {
			found = true
			if r.Selectable() {
				t.Fatal("system resource became selectable")
			}
		}
	}
	if !found {
		t.Fatal("real inventory cannot hide protected resources")
	}
	for _, r := range s.Items {
		if !r.Selectable() {
			t.Fatal("candidate list contains protected item")
		}
	}
}

func TestScanOnlyProviderRejectsAllWritesIncludingLogs(t *testing.T) {
	p := ReadOnlyProvider{Provider: NewFixtureProvider()}
	e, err := NewEngine(p, "")
	if err != nil {
		t.Fatal(err)
	}
	o, err := e.Overview(context.Background(), "prod")
	if err != nil {
		t.Fatal(err)
	}
	if !o.ReadOnly {
		t.Fatal("read-only mode not advertised")
	}
	for _, c := range o.Capabilities {
		if c.CanConfigure || c.CanDelete {
			t.Fatal("write capability advertised")
		}
	}
	s, err := e.Scan(context.Background(), "prod")
	if err != nil || len(s.Inventory) == 0 {
		t.Fatal("read-only scan failed", err)
	}
	if _, err = e.SavePolicy(context.Background(), "prod", "logs", 1, Rule{RetentionDays: 7}, true); !errors.Is(err, ErrUnsupported) {
		t.Fatal("log retention mutation permitted", err)
	}
	if _, err = e.Plan(context.Background(), "prod", s.ID, []string{"image-a"}); !errors.Is(err, ErrUnsupported) {
		t.Fatal("delete plan permitted", err)
	}
	if err = p.ApplyPolicy(context.Background(), "prod", "templates", Rule{KeepCount: 1, IdleDays: 1}); !errors.Is(err, ErrUnsupported) {
		t.Fatal(err)
	}
	if _, err = p.Delete(context.Background(), "prod", s.Items); !errors.Is(err, ErrUnsupported) {
		t.Fatal(err)
	}
}

type observedInventory struct{ *FixtureProvider }

type readableSources struct{ *FixtureProvider }

func (p readableSources) Overview(ctx context.Context, cluster string) (Overview, error) {
	o, err := p.FixtureProvider.Overview(ctx, cluster)
	for n := range o.Capabilities {
		o.Capabilities[n].Status = "read_only"
		o.Capabilities[n].CanDelete = false
		o.Sources = append(o.Sources, SourceReport{Source: o.Capabilities[n].Category, Category: o.Capabilities[n].Category, Status: "ready"})
	}
	return o, err
}
func TestScanCoverageDoesNotRequireDeleteCapability(t *testing.T) {
	e, err := NewEngine(readableSources{NewFixtureProvider()}, "")
	if err != nil {
		t.Fatal(err)
	}
	s, err := e.Scan(context.Background(), "prod")
	if err != nil || s.State != "succeeded" {
		t.Fatal("readable source marked incomplete only because deletion is disabled", s.State, err)
	}
}

func TestCurrentSourceInventoryIsNotHiddenByOldTaskReceipts(t *testing.T) {
	e, err := NewEngine(observedInventory{NewFixtureProvider()}, "")
	if err != nil {
		t.Fatal(err)
	}
	e.state.Removed["prod"] = []string{"image-a"}
	s, err := e.Scan(context.Background(), "prod")
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range s.Inventory {
		if r.ID == "image-a" {
			return
		}
	}
	t.Fatal("an object observed at the source was hidden by a historical deletion receipt")
}
