package cleanup

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
)

type restrictedProvider struct {
	*FixtureProvider
	deleteEnabled   atomic.Bool
	deletes         atomic.Int32
	blockedCategory string
}

func (p *restrictedProvider) CheckOperation(_ context.Context, cluster, category, operation string) error {
	if cluster != "prod" {
		return ErrNotFound
	}
	if operation == "configure" && category == "logs" {
		return nil
	}
	if operation == "delete" && p.deleteEnabled.Load() && category != p.blockedCategory {
		return nil
	}
	return ErrUnsupported
}
func (p *restrictedProvider) Delete(ctx context.Context, cluster string, items []Resource) (DeleteResult, error) {
	p.deletes.Add(1)
	return p.FixtureProvider.Delete(ctx, cluster, items)
}
func restrictedEngine(t *testing.T, enabled bool) (*Engine, *restrictedProvider) {
	t.Helper()
	p := &restrictedProvider{FixtureProvider: NewFixtureProvider()}
	p.deleteEnabled.Store(enabled)
	e, err := NewEngine(p, "")
	if err != nil {
		t.Fatal(err)
	}
	return e, p
}
func imagePlan(t *testing.T, e *Engine) Plan {
	t.Helper()
	s, err := e.Scan(context.Background(), "prod")
	if err != nil {
		t.Fatal(err)
	}
	p, err := e.Plan(context.Background(), "prod", s.ID, []string{"image-a"})
	if err != nil {
		t.Fatal(err)
	}
	return p
}
func TestLogConfigurationDoesNotAuthorizeDeletion(t *testing.T) {
	e, provider := restrictedEngine(t, false)
	if _, err := e.SavePolicy(context.Background(), "prod", "logs", 1, Rule{RetentionDays: 31}, false); err != nil {
		t.Fatal(err)
	}
	s, err := e.Scan(context.Background(), "prod")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = e.Plan(context.Background(), "prod", s.ID, []string{"image-a"}); !errors.Is(err, ErrUnsupported) {
		t.Fatalf("log-only provider authorized plan: %v", err)
	}
	if provider.deletes.Load() != 0 {
		t.Fatal("plan called delete")
	}
	if _, err = e.SavePolicy(context.Background(), "prod", "rollbacks", 2, Rule{KeepCount: 3, IdleDays: 14}, false); !errors.Is(err, ErrUnsupported) {
		t.Fatalf("log-only provider configured rollbacks: %v", err)
	}
}
func TestMixedPlanRequiresEveryCategory(t *testing.T) {
	e, provider := restrictedEngine(t, true)
	provider.blockedCategory = "uploads"
	s, err := e.Scan(context.Background(), "prod")
	if err != nil {
		t.Fatal(err)
	}
	ids := []string{"image-a"}
	for _, r := range s.Items {
		if r.Category == "uploads" {
			ids = append(ids, r.ID)
			break
		}
	}
	if len(ids) != 2 {
		t.Fatal("missing upload fixture")
	}
	if _, err = e.Plan(context.Background(), "prod", s.ID, ids); !errors.Is(err, ErrUnsupported) {
		t.Fatalf("mixed plan accepted: %v", err)
	}
	if len(e.state.Plans) != 0 {
		t.Fatal("rejected plan persisted")
	}
}
func TestDeletionRevokedBeforeSubmitAndExecution(t *testing.T) {
	for _, stage := range []string{"submit", "execute", "worker"} {
		t.Run(stage, func(t *testing.T) {
			e, provider := restrictedEngine(t, true)
			p := imagePlan(t, e)
			q, err := NewQueue(e, "")
			if err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			var job Job
			if stage == "worker" {
				job, err = q.Submit(ctx, "prod", "execute", p.ID, p.Hash, "revoked")
				if err != nil {
					t.Fatal(err)
				}
			}
			provider.deleteEnabled.Store(false)
			switch stage {
			case "submit":
				_, err = q.Submit(ctx, "prod", "execute", p.ID, p.Hash, "revoked")
			case "execute":
				_, err = e.Execute(ctx, "prod", p.ID, p.Hash, "revoked")
			case "worker":
				go q.Run(ctx)
				done := awaitJob(t, q, job.ID)
				if done.State != "failed" || done.ErrorCode != "UNSUPPORTED_OPERATION" {
					t.Fatalf("revoked job ran: %+v", done)
				}
			}
			if stage != "worker" && !errors.Is(err, ErrUnsupported) {
				t.Fatalf("revocation ignored: %v", err)
			}
			if provider.deletes.Load() != 0 {
				t.Fatal("revoked operation called delete")
			}
		})
	}
}

func TestDeletionChecksOwnerEffectsAndRejectsUnknownOperations(t *testing.T) {
	e, provider := restrictedEngine(t, true)
	provider.blockedCategory = "rollbacks"
	for _, item := range []Resource{
		{Cluster: "prod", Category: "templates", Actions: []Reference{{Kind: "rollbacks"}}},
		{Cluster: "prod", Category: "templates", Actions: []Reference{{Kind: "unknown"}}},
		{Cluster: "prod", Category: "logs"},
		{Cluster: "prod", Category: "unknown"},
	} {
		if err := e.checkDeletion(context.Background(), "prod", []Resource{item}); !errors.Is(err, ErrUnsupported) {
			t.Fatalf("unsupported effect accepted: %+v, %v", item, err)
		}
	}
	if err := e.checkDeletion(context.Background(), "prod", nil); !errors.Is(err, ErrInvalid) {
		t.Fatal(err)
	}
	if err := e.checkDeletion(context.Background(), "prod", []Resource{{Cluster: "test", Category: "uploads"}}); !errors.Is(err, ErrConflict) {
		t.Fatal(err)
	}
	if err := e.CheckExecution(context.Background(), "unknown", "", ""); !errors.Is(err, ErrNotFound) {
		t.Fatal(err)
	}
}

func TestFixtureCapabilitiesMatchAdvertisedSupport(t *testing.T) {
	p := NewFixtureProvider()
	for _, cluster := range []string{"prod", "test", "edge"} {
		o, err := p.Overview(context.Background(), cluster)
		if err != nil {
			t.Fatal(err)
		}
		for _, capability := range o.Capabilities {
			if got := p.CheckOperation(context.Background(), cluster, capability.Category, OperationConfigure) == nil; got != capability.CanConfigure {
				t.Fatal(cluster, capability, got)
			}
			if got := p.CheckOperation(context.Background(), cluster, capability.Category, OperationDelete) == nil; got != capability.CanDelete {
				t.Fatal(cluster, capability, got)
			}
		}
	}
	for _, args := range [][3]string{{"unknown", "logs", OperationConfigure}, {"prod", "unknown", OperationDelete}, {"prod", "templates", "unknown"}, {"prod", "logs", OperationDelete}} {
		if p.CheckOperation(context.Background(), args[0], args[1], args[2]) == nil {
			t.Fatal("invalid operation permitted", args)
		}
	}
}
