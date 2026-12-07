package cleanup

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
)

type receiptProvider struct {
	*FixtureProvider
	result DeleteResult
	err    error
	calls  int
}

func (p *receiptProvider) Delete(context.Context, string, []Resource) (DeleteResult, error) {
	p.calls++
	return p.result, p.err
}
func TestExecutionReceiptsSeparatePartialAndUnknownOutcomes(t *testing.T) {
	for _, tc := range []struct {
		name        string
		items       []ItemResult
		sourceError error
		state       string
		removed     int
	}{
		{"success", []ItemResult{{ResourceID: "image-a", State: "deleted"}, {ResourceID: "cache-a", State: "deleted"}}, nil, "succeeded", 2},
		{"partial", []ItemResult{{ResourceID: "image-a", State: "deleted"}, {ResourceID: "cache-a", State: "failed", ErrorCode: "SOURCE_ERROR"}}, nil, "partial", 1},
		{"gc", []ItemResult{{ResourceID: "image-a", State: "pending_gc"}, {ResourceID: "cache-a", State: "deleted"}}, nil, "awaiting_gc", 2},
		{"failed", []ItemResult{{ResourceID: "image-a", State: "failed"}, {ResourceID: "cache-a", State: "failed"}}, nil, "failed", 0},
		{"missing", []ItemResult{{ResourceID: "image-a", State: "deleted"}}, nil, "needs_verification", 1},
		{"timeout", nil, errors.New("source unavailable"), "needs_verification", 0},
		{"duplicate", []ItemResult{{ResourceID: "image-a", State: "deleted"}, {ResourceID: "image-a", State: "deleted"}}, nil, "needs_verification", 0},
		{"extra", []ItemResult{{ResourceID: "unselected", State: "deleted"}}, nil, "needs_verification", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := &receiptProvider{FixtureProvider: NewFixtureProvider(), result: DeleteResult{Items: tc.items}, err: tc.sourceError}
			path := filepath.Join(t.TempDir(), "state.json")
			e, err := NewEngine(p, path)
			if err != nil {
				t.Fatal(err)
			}
			s, err := e.Scan(context.Background(), "prod")
			if err != nil {
				t.Fatal(err)
			}
			plan, err := e.Plan(context.Background(), "prod", s.ID, []string{"image-a", "cache-a"})
			if err != nil {
				t.Fatal(err)
			}
			task, err := e.Execute(context.Background(), "prod", plan.ID, plan.Hash, "receipt")
			if err != nil {
				t.Fatal(err)
			}
			if task.State != tc.state || len(e.state.Removed["prod"]) != tc.removed {
				t.Fatalf("state=%s removed=%d", task.State, len(e.state.Removed["prod"]))
			}
			if task.ReclaimedBytes != nil {
				t.Fatal("estimated bytes reported as physical reclaim")
			}
			if len(task.Items) != 2 {
				t.Fatal("lost per-item results")
			}
			restored, err := NewEngine(p, path)
			if err != nil {
				t.Fatal(err)
			}
			again, err := restored.Execute(context.Background(), "prod", plan.ID, plan.Hash, "receipt")
			if err != nil || again.ID != task.ID || again.State != tc.state || p.calls != 1 {
				t.Fatal("replayed partial/uncertain execution", err)
			}
		})
	}
}

func TestLegacyTaskDoesNotAcquireInventedReclaimedBytes(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	e, err := NewEngine(NewFixtureProvider(), path)
	if err != nil {
		t.Fatal(err)
	}
	e.state.Tasks["old"] = Task{ID: "old", Cluster: "prod", State: "succeeded", SizeBytes: 100}
	if err = e.save(e.state); err != nil {
		t.Fatal(err)
	}
	e, err = NewEngine(NewFixtureProvider(), path)
	if err != nil {
		t.Fatal(err)
	}
	got, err := e.Task("prod", "old")
	if err != nil || got.ReclaimedBytes != nil || got.SizeBytes != 100 || got.LogicalBytes != 100 {
		t.Fatal(got, err)
	}
}

func TestUncertainDeletionCannotBeRetriedUnderANewPlan(t *testing.T) {
	p := &receiptProvider{FixtureProvider: NewFixtureProvider(), err: errors.New("timeout")}
	e, err := NewEngine(p, "")
	if err != nil {
		t.Fatal(err)
	}
	plan := imagePlan(t, e)
	task, err := e.Execute(context.Background(), "prod", plan.ID, plan.Hash, "uncertain")
	if err != nil || task.State != "needs_verification" {
		t.Fatal(task, err)
	}
	s, err := e.Scan(context.Background(), "prod")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = e.Plan(context.Background(), "prod", s.ID, []string{"image-a"}); !errors.Is(err, ErrConflict) {
		t.Fatal("new plan bypassed uncertain deletion protection", err)
	}
	if p.calls != 1 {
		t.Fatal("uncertain source operation replayed")
	}
}

func TestKnownRetirementRejectionDoesNotBlockSuccessfulIndependentRecords(t *testing.T) {
	plan := Plan{Items: []Resource{
		{ID: "a", Actions: []Reference{{Key: "owner-a"}}},
		{ID: "b", Actions: []Reference{{Key: "owner-b"}}},
	}, Actions: []Reference{{Key: "owner-a"}, {Key: "owner-b"}}}
	task := Task{}
	task.applyResult(plan, DeleteResult{Items: []ItemResult{{ResourceID: "a", State: "deleted"}, {ResourceID: "b", State: "failed"}}, ReleasedReferences: []string{"owner-a"}}, nil)
	if task.State != "partial" {
		t.Fatal("known rejection was misclassified as an unknown effect", task.State)
	}
}
