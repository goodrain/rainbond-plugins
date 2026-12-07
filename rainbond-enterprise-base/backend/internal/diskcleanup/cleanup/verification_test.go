package cleanup

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/access"
)

type verificationProvider struct {
	*FixtureProvider
	deletes, probes int
}

func (p *verificationProvider) Delete(context.Context, string, []Resource) (DeleteResult, error) {
	p.deletes++
	return DeleteResult{}, errors.New("ambiguous response")
}
func (p *verificationProvider) VerifyResource(_ context.Context, cluster string, r Resource) ResourceVerification {
	p.probes++
	if cluster != "prod" || r.ID != "image-a" {
		panic("verification target changed")
	}
	return ResourceVerification{ResourceID: r.ID, State: "absent", ErrorCode: "private upstream details"}
}
func TestVerificationSurvivesPlanExpiryAndNeverReplaysDeletion(t *testing.T) {
	p := &verificationProvider{FixtureProvider: NewFixtureProvider()}
	path := filepath.Join(t.TempDir(), "state.json")
	e, err := NewEngine(p, path)
	if err != nil {
		t.Fatal(err)
	}
	ctx := access.WithPrincipal(context.Background(), access.Principal{Actor: "admin", Enterprise: "e", Region: "prod"})
	s, err := e.Scan(ctx, "prod")
	if err != nil {
		t.Fatal(err)
	}
	plan, err := e.Plan(ctx, "prod", s.ID, []string{"image-a"})
	if err != nil {
		t.Fatal(err)
	}
	task, err := e.Execute(ctx, "prod", plan.ID, plan.Hash, "once")
	if err != nil || task.State != "needs_verification" {
		t.Fatal(task, err)
	}
	// A new scan removes old plans. The original execution targets must survive.
	if _, err = e.Scan(ctx, "prod"); err != nil {
		t.Fatal(err)
	}
	e, err = NewEngine(ReadOnlyProvider{Provider: p}, path)
	if err != nil {
		t.Fatal(err)
	}
	result, err := e.VerifyTask(ctx, "prod", task.ID)
	if err != nil || result.Verification == nil || len(result.Verification.Items) != 1 || result.Verification.Items[0].State != "absent" {
		t.Fatal(result, err)
	}
	if result.Count != 0 || result.ReclaimedBytes != nil || result.State != "needs_verification" || result.Items[0].State != "unknown" {
		t.Fatal("read observation fabricated execution or reclaimed space", result)
	}
	if result.Verification.Items[0].ErrorCode != "" || result.Verification.Items[0].Name == "" {
		t.Fatal("unsafe diagnostic or missing original name")
	}
	e, err = NewEngine(ReadOnlyProvider{Provider: p}, path)
	if err != nil {
		t.Fatal(err)
	}
	saved, _ := e.Task("prod", task.ID)
	if saved.Verification == nil {
		t.Fatal("verification not persisted")
	}
	if _, err = e.VerifyTask(ctx, "prod", task.ID); err != nil {
		t.Fatal(err)
	}
	if p.deletes != 1 || p.probes != 2 {
		t.Fatal("verification replayed deletion", p.deletes, p.probes)
	}
	foreign := access.WithPrincipal(context.Background(), access.Principal{Actor: "admin", Enterprise: "other", Region: "prod"})
	if _, err = e.VerifyTask(foreign, "prod", task.ID); !errors.Is(err, ErrVerificationDenied) || p.probes != 2 {
		t.Fatal("scope boundary lost", err)
	}
}

// A verifier failure must not alter execution receipts or invent observations.
type scriptedVerifier struct {
	*FixtureProvider
	calls int
	probe func(Resource) ResourceVerification
}

type taskAwareVerifier struct {
	*FixtureProvider
	taskID string
}

func (p *taskAwareVerifier) VerifyResource(context.Context, string, Resource) ResourceVerification {
	panic("task-unaware verification used")
}
func (p *taskAwareVerifier) VerifyTaskResource(_ context.Context, cluster, taskID string, r Resource) ResourceVerification {
	p.taskID = taskID
	if cluster != "prod" || r.ID != "upload" {
		panic("saved verification identity changed")
	}
	return ResourceVerification{ResourceID: r.ID, State: "absent"}
}

func TestVerificationPassesSavedTaskIdentityToReadOnlyInspector(t *testing.T) {
	p := &taskAwareVerifier{FixtureProvider: NewFixtureProvider()}
	e, err := NewEngine(p, "")
	if err != nil {
		t.Fatal(err)
	}
	principal := access.Principal{Actor: "7", Enterprise: "e", Region: "prod"}
	e.state.Tasks["task"] = Task{ID: "task", Cluster: "prod", Principal: principal, State: "succeeded", Items: []ItemResult{{ResourceID: "upload", State: "deleted"}}}
	e.state.TaskTargets["task"] = []Resource{{ID: "upload", Cluster: "prod", Retirement: &RecordRetirement{Kind: "upload_chunks"}}}
	ctx := access.WithPrincipal(context.Background(), principal)
	result, err := e.VerifyTask(ctx, "prod", "task")
	if err != nil || p.taskID != "task" || result.Verification == nil || result.Verification.Items[0].State != "absent" {
		t.Fatal(result, err, p.taskID)
	}
}

func (p *scriptedVerifier) VerifyResource(_ context.Context, _ string, r Resource) ResourceVerification {
	p.calls++
	return p.probe(r)
}
func TestVerificationBoundaries(t *testing.T) {
	for _, scenario := range []string{"legacy", "running", "foreign", "canceled", "auth-stop", "save-failure", "expired-response"} {
		t.Run(scenario, func(t *testing.T) {
			now := time.Now()
			p := &scriptedVerifier{FixtureProvider: NewFixtureProvider()}
			p.probe = func(r Resource) ResourceVerification {
				return ResourceVerification{ResourceID: r.ID, State: "unknown", ErrorCode: "VERIFICATION_AUTHORIZATION_DENIED", ObservedAt: &now}
			}
			e, err := NewEngine(p, "")
			if err != nil {
				t.Fatal(err)
			}
			principal := access.Principal{Actor: "admin", Enterprise: "e", Region: "prod"}
			ctx, cancel := context.WithCancel(access.WithPrincipal(context.Background(), principal))
			defer cancel()
			e.state.Tasks["t"] = Task{ID: "t", Cluster: "prod", Principal: principal, State: "needs_verification", Items: []ItemResult{{ResourceID: "a", State: "unknown"}, {ResourceID: "b", State: "unknown"}}}
			e.state.TaskTargets["t"] = []Resource{{ID: "a", Cluster: "prod"}, {ID: "b", Cluster: "prod"}}
			var expected error
			switch scenario {
			case "legacy":
				delete(e.state.TaskTargets, "t")
				expected = ErrUnsupported
			case "running":
				task := e.state.Tasks["t"]
				task.State = "running"
				e.state.Tasks["t"] = task
				expected = ErrConflict
			case "foreign":
				principal.Enterprise = "other"
				ctx = access.WithPrincipal(ctx, principal)
				expected = ErrVerificationDenied
			case "canceled":
				cancel()
				expected = context.Canceled
			case "save-failure":
				root := filepath.Join(t.TempDir(), "file")
				if err := os.WriteFile(root, []byte("owned"), 0600); err != nil {
					t.Fatal(err)
				}
				e.path = filepath.Join(root, "state.json")
			case "expired-response":
				p.probe = func(r Resource) ResourceVerification {
					cancel()
					return ResourceVerification{ResourceID: r.ID, State: "absent", ObservedAt: &now}
				}
			}
			result, err := e.VerifyTask(ctx, "prod", "t")
			if expected != nil {
				if !errors.Is(err, expected) || p.calls != 0 {
					t.Fatalf("unexpected verification: %v, calls=%d", err, p.calls)
				}
				return
			}
			if scenario == "save-failure" {
				if err == nil || e.state.Tasks["t"].Verification != nil {
					t.Fatal("failed persistence committed report")
				}
				return
			}
			if err != nil || p.calls != 1 {
				t.Fatalf("unexpected probe count/error: %d %v", p.calls, err)
			}
			for _, item := range result.Verification.Items {
				if item.State != "unknown" || item.ObservedAt != nil {
					t.Fatal("invented verified observation", item)
				}
			}
			if result.State != "needs_verification" || result.Count != 0 || result.ReclaimedBytes != nil {
				t.Fatal("rewrote receipt", result)
			}
		})
	}
}
