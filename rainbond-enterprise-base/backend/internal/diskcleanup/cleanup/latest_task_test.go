package cleanup

import (
	"context"
	"errors"
	"testing"
)

func TestLatestTaskSurvivesSubsequentScan(t *testing.T) {
	e := setup(t)
	if task, err := e.LatestTask("prod"); err != nil || task != nil {
		t.Fatal(task, err)
	}
	plan := imagePlan(t, e)
	task, err := e.Execute(context.Background(), "prod", plan.ID, plan.Hash, "latest")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = e.Scan(context.Background(), "prod"); err != nil {
		t.Fatal(err)
	}
	latest, err := e.LatestTask("prod")
	if err != nil || latest == nil || latest.ID != task.ID {
		t.Fatal(latest, err)
	}
	if other, err := e.LatestTask("test"); err != nil || other != nil {
		t.Fatal("cross-cluster result", err)
	}
	if _, err := e.LatestTask("unknown"); !errors.Is(err, ErrNotFound) {
		t.Fatal(err)
	}
}

func TestPlanRejectsOverflowingLogicalSize(t *testing.T) {
	e := setup(t)
	s, err := e.Scan(context.Background(), "prod")
	if err != nil {
		t.Fatal(err)
	}
	s.Items[0].SizeBytes = ^uint64(0)
	s.Items[1].SizeBytes = 1
	e.state.Scans[s.ID] = s
	if _, err := e.Plan(context.Background(), "prod", s.ID, []string{s.Items[0].ID, s.Items[1].ID}); !errors.Is(err, ErrInvalid) {
		t.Fatal("logical size overflow accepted", err)
	}
}
