package cleanup

import (
	"context"
	"errors"
	"testing"
)

type planInventoryProbe struct {
	*FixtureProvider
	unavailable bool
	deletes     int
}

type retirementReferenceProbe struct {
	*planInventoryProbe
	rows []Resource
}

func (p *retirementReferenceProbe) RetirementReferenceInventory(context.Context, string, []Resource) ([]Resource, error) {
	return p.rows, nil
}

func (p *planInventoryProbe) Inventory(ctx context.Context, cluster string) ([]Resource, error) {
	if p.unavailable {
		return nil, errors.New("unrelated inventory unavailable")
	}
	return p.FixtureProvider.Inventory(ctx, cluster)
}
func (p *planInventoryProbe) Delete(ctx context.Context, cluster string, resources []Resource) (DeleteResult, error) {
	p.deletes++
	return p.FixtureProvider.Delete(ctx, cluster, resources)
}
func TestDirectPreviewUsesSavedScanButExecutionStillRechecks(t *testing.T) {
	p := &planInventoryProbe{FixtureProvider: NewFixtureProvider()}
	e, err := NewEngine(p, "")
	if err != nil {
		t.Fatal(err)
	}
	scan, err := e.Scan(context.Background(), "prod")
	if err != nil {
		t.Fatal(err)
	}
	p.unavailable = true
	plan, err := e.Plan(context.Background(), "prod", scan.ID, []string{"cache-a"})
	if err != nil {
		t.Fatal("direct preview depended on unrelated inventory", err)
	}
	if _, err := e.Execute(context.Background(), "prod", plan.ID, plan.Hash, "execute"); err == nil || p.deletes != 0 {
		t.Fatal("execution skipped fresh inventory", err, p.deletes)
	}
}
func TestOwnerRetirementPreviewStillRequiresFreshInventory(t *testing.T) {
	p := &planInventoryProbe{FixtureProvider: NewFixtureProvider()}
	e, err := NewEngine(p, "")
	if err != nil {
		t.Fatal(err)
	}
	scan, err := e.Scan(context.Background(), "prod")
	if err != nil {
		t.Fatal(err)
	}
	p.unavailable = true
	if _, err := e.Plan(context.Background(), "prod", scan.ID, []string{"template-shared"}); err == nil {
		t.Fatal("retirement bypassed owner inventory")
	}
}

func TestOwnerRetirementPreviewUsesTargetedEvidenceAndOwnManifest(t *testing.T) {
	base := &planInventoryProbe{FixtureProvider: NewFixtureProvider()}
	p := &retirementReferenceProbe{planInventoryProbe: base}
	e, err := NewEngine(p, "")
	if err != nil {
		t.Fatal(err)
	}
	scan, err := e.Scan(context.Background(), "prod")
	if err != nil {
		t.Fatal(err)
	}
	saved := e.state.Scans[scan.ID]
	for index := range saved.Items {
		if saved.Items[index].ID == "template-a" {
			saved.Items[index].ManifestTargets = []ManifestTarget{{ResourceID: "owned-manifest"}}
		}
	}
	e.state.Scans[scan.ID] = saved
	p.rows = []Resource{{ID: "owned-manifest", References: []Reference{{Key: "template:order-1.0"}}}}
	p.unavailable = true
	if _, err := e.Plan(context.Background(), "prod", scan.ID, []string{"template-a"}); err != nil {
		t.Fatal("targeted ownership evidence blocked its selected manifest", err)
	}
}
