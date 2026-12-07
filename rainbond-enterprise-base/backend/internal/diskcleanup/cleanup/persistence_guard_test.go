package cleanup

import (
	"context"
	"path/filepath"
	"testing"
)

type countedDeletionProvider struct {
	*FixtureProvider
	calls int
}

func (p *countedDeletionProvider) Delete(ctx context.Context, cluster string, rows []Resource) (DeleteResult, error) {
	p.calls++
	return p.FixtureProvider.Delete(ctx, cluster, rows)
}
func TestUnpersistedTaskNeverReachesDeletionProvider(t *testing.T) {
	provider := &countedDeletionProvider{FixtureProvider: NewFixtureProvider()}
	engine, err := NewEngine(provider, filepath.Join(t.TempDir(), "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	scan, err := engine.Scan(context.Background(), "prod")
	if err != nil {
		t.Fatal(err)
	}
	selected := ""
	for _, row := range scan.Items {
		if row.Decision == "direct" {
			selected = row.ID
			break
		}
	}
	if selected == "" {
		t.Fatal("missing direct fixture candidate")
	}
	plan, err := engine.Plan(context.Background(), "prod", scan.ID, []string{selected})
	if err != nil {
		t.Fatal(err)
	}
	// A directory cannot be replaced by an atomic state file. This models an
	// unrecoverable persistence failure without filling the developer's disk.
	engine.path = t.TempDir()
	if _, err := engine.Execute(context.Background(), "prod", plan.ID, plan.Hash, "failed-state-write"); err == nil {
		t.Fatal("unpersisted execution accepted")
	}
	if provider.calls != 0 {
		t.Fatal("deletion ran before durable task creation")
	}
	if len(engine.state.Tasks) != 0 {
		t.Fatal("failed persistence changed in-memory task state")
	}
}
