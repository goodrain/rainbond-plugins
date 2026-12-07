package cleanup

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/access"
)

func setup(t *testing.T) *Engine {
	t.Helper()
	p := NewFixtureProvider()
	e, err := NewEngine(p, filepath.Join(t.TempDir(), "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	return e
}
func TestCandidateRules(t *testing.T) {
	now := time.Now()
	old := now.Add(-100 * 24 * time.Hour)
	r := Resource{ID: "x", Cluster: "prod", Category: "rollbacks", SizeBytes: 100, Observed: true, UnusedSince: &old, References: []Reference{{Key: "v", Kind: "rollbacks", Rank: 6, UnusedSince: &old}}}
	rules := DefaultRules()
	if !Eligible(r, rules, now).Selectable() {
		t.Fatal("old version must be eligible")
	}
	r.References[0].Rank = 5
	if Eligible(r, rules, now).Selectable() {
		t.Fatal("count boundary protected")
	}
	r.References[0].Rank = 6
	recent := now.Add(-24 * time.Hour)
	r.References[0].UnusedSince = &recent
	if Eligible(r, rules, now).Selectable() {
		t.Fatal("conditions must be AND")
	}
	r.References[0].UnusedSince = &old
	r.Protection = "system"
	if Eligible(r, rules, now).Selectable() {
		t.Fatal("system protected")
	}
	r.Protection = ""
	r.Observed = false
	if Eligible(r, rules, now).Selectable() {
		t.Fatal("unknown evidence protected")
	}
}
func TestRulesValidateFieldsAndBounds(t *testing.T) {
	if ValidateRule("nodeResources", Rule{ImageIdleDays: 30, CacheIdleDays: 14, DependencyIdleDays: 30, RetentionDays: 30}) != nil {
		t.Fatal("valid defaults")
	}
	for _, r := range []Rule{{KeepCount: 0, IdleDays: 14}, {KeepCount: 3, IdleDays: 0}, {KeepCount: 51, IdleDays: 14}, {KeepCount: 3, IdleDays: 14, RetentionDays: 30}} {
		if ValidateRule("rollbacks", r) == nil {
			t.Fatal("invalid rule accepted")
		}
	}
	if ValidateRule("missing", Rule{}) == nil {
		t.Fatal("unknown category")
	}
}

func TestRegistryZeroIdleRequiresCompleteReferenceEvidence(t *testing.T) {
	if err := ValidateRule("registry_unreferenced", Rule{IdleDays: 0}); err != nil {
		t.Fatal("zero-day registry policy must be accepted", err)
	}
	wire, err := json.Marshal(Rule{IdleDays: 0})
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]interface{}
	if json.Unmarshal(wire, &fields) != nil || fields["idleDays"] != float64(0) {
		t.Fatal("zero-day policy was omitted from the API response")
	}
	now := time.Now().UTC()
	rules := DefaultRules()
	rules["registry_unreferenced"] = Rule{IdleDays: 0}
	r := Resource{ID: "owned", Cluster: "prod", Category: "registry_unreferenced", Observed: true, UnusedSince: &now}
	if !Eligible(r, rules, now).Selectable() {
		t.Fatal("fresh confirmed unreferenced image was excluded")
	}
	for _, protection := range []string{"referenced", "reference_unknown", "registry_graph_unverified"} {
		r.Protection = protection
		if Eligible(r, rules, now).Selectable() {
			t.Fatal("zero idle bypassed reference protection", protection)
		}
	}
	r.Protection = ""
	r.UnusedSince = nil
	if Eligible(r, rules, now).Selectable() {
		t.Fatal("unknown reference observation was accepted")
	}
	future := now.Add(time.Second)
	r.UnusedSince = &future
	if Eligible(r, rules, now).Selectable() {
		t.Fatal("future reference observation was accepted")
	}
	for _, days := range []int{-1, 366} {
		if ValidateRule("registry_unreferenced", Rule{IdleDays: days}) == nil {
			t.Fatal("invalid registry idle age accepted", days)
		}
	}
	if ValidateRule("uploads", Rule{IdleDays: 0}) == nil {
		t.Fatal("upload retention boundary changed")
	}
}
func TestPlanIsReadOnlyAndTaskIsIdempotent(t *testing.T) {
	e := setup(t)
	s, err := e.Scan(context.Background(), "prod")
	if err != nil {
		t.Fatal(err)
	}
	ids := []string{}
	for _, r := range s.Items {
		ids = append(ids, r.ID)
	}
	if len(ids) == 0 {
		t.Fatal("fixture missing candidates")
	}
	p, err := e.Plan(context.Background(), "prod", s.ID, ids)
	if err != nil {
		t.Fatal(err)
	}
	before, _ := e.Overview(context.Background(), "prod")
	if before.UsedBytes == 0 {
		t.Fatal("missing metric")
	}
	task, err := e.Execute(context.Background(), "prod", p.ID, p.Hash, "request-one")
	if err != nil {
		t.Fatal(err)
	}
	again, err := e.Execute(context.Background(), "prod", p.ID, p.Hash, "request-one")
	if err != nil || again.ID != task.ID {
		t.Fatal("idempotency failed", err)
	}
	if task.State != "succeeded" {
		t.Fatal(task.State)
	}
	after, _ := e.Overview(context.Background(), "prod")
	if after.UsedBytes >= before.UsedBytes {
		t.Fatal("fixture execution didn't update state")
	}
}
func TestClusterIsolationAndStalePlan(t *testing.T) {
	e := setup(t)
	s, _ := e.Scan(context.Background(), "prod")
	if _, err := e.Plan(context.Background(), "test", s.ID, []string{s.Items[0].ID}); err == nil {
		t.Fatal("cross cluster plan")
	}
	p, _ := e.Plan(context.Background(), "prod", s.ID, []string{s.Items[0].ID})
	policy, _ := e.Policy("prod")
	if _, err := e.SavePolicy(context.Background(), "prod", "rollbacks", policy.Revision, Rule{KeepCount: 3, IdleDays: 14}, false); err != nil {
		t.Fatal(err)
	}
	if _, err := e.Execute(context.Background(), "prod", p.ID, p.Hash, "stale"); !errors.Is(err, ErrConflict) {
		t.Fatal("stale plan allowed", err)
	}
	other, _ := e.Policy("test")
	if other.Rules["rollbacks"].KeepCount != 5 {
		t.Fatal("policy leaked")
	}
}
func TestPolicyPersistence(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	e, _ := NewEngine(NewFixtureProvider(), path)
	p, _ := e.Policy("prod")
	if _, err := e.SavePolicy(context.Background(), "prod", "templates", p.Revision, Rule{KeepCount: 4, IdleDays: 90}, false); err != nil {
		t.Fatal(err)
	}
	restored, err := NewEngine(NewFixtureProvider(), path)
	if err != nil {
		t.Fatal(err)
	}
	got, _ := restored.Policy("prod")
	if got.Rules["templates"].KeepCount != 4 {
		t.Fatal("policy not persisted")
	}
}

type readOnlyFixture struct{ *FixtureProvider }

func (p readOnlyFixture) CheckOperation(context.Context, string, string, string) error {
	return ErrUnsupported
}
func TestReadOnlyProviderCannotMutate(t *testing.T) {
	e, err := NewEngine(readOnlyFixture{NewFixtureProvider()}, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = e.SavePolicy(context.Background(), "prod", "rollbacks", 1, Rule{KeepCount: 3, IdleDays: 14}, false); !errors.Is(err, ErrUnsupported) {
		t.Fatal(err)
	}
	s, err := e.Scan(context.Background(), "prod")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = e.Plan(context.Background(), "prod", s.ID, []string{s.Items[0].ID}); !errors.Is(err, ErrUnsupported) {
		t.Fatal(err)
	}
	if _, err = e.Execute(context.Background(), "prod", "x", "x", "x"); !errors.Is(err, ErrConflict) {
		t.Fatal(err)
	}
}
func TestPlanExpiryAndDuplicateSelection(t *testing.T) {
	e := setup(t)
	s, _ := e.Scan(context.Background(), "prod")
	id := s.Items[0].ID
	if _, err := e.Plan(context.Background(), "prod", s.ID, []string{id, id}); !errors.Is(err, ErrInvalid) {
		t.Fatal(err)
	}
	p, _ := e.Plan(context.Background(), "prod", s.ID, []string{id})
	p.ExpiresAt = time.Now().Add(-time.Minute)
	e.state.Plans[p.ID] = p
	if _, err := e.Execute(context.Background(), "prod", p.ID, p.Hash, "expired"); !errors.Is(err, ErrConflict) {
		t.Fatal(err)
	}
}

func TestExecutionPlanConflictReportsSafeStage(t *testing.T) {
	ctx := access.WithPrincipal(context.Background(), access.Principal{Actor: "one", Enterprise: "e", Region: "prod"})
	e := setup(t)
	s, _ := e.Scan(ctx, "prod")
	p, _ := e.Plan(ctx, "prod", s.ID, []string{s.Items[0].ID})

	other := access.WithPrincipal(context.Background(), access.Principal{Actor: "two", Enterprise: "e", Region: "prod"})
	if _, err := e.executionPlan(other, "prod", p.ID, p.Hash); !errors.Is(err, ErrConflict) || ConflictStage(err) != "principal" {
		t.Fatal("principal conflict stage lost", err)
	}
	if _, err := e.executionPlan(ctx, "prod", p.ID, "changed"); !errors.Is(err, ErrConflict) || ConflictStage(err) != "hash" {
		t.Fatal("hash conflict stage lost", err)
	}
	p.ExpiresAt = time.Now().Add(-time.Minute)
	e.state.Plans[p.ID] = p
	if _, err := e.executionPlan(ctx, "prod", p.ID, p.Hash); !errors.Is(err, ErrConflict) || ConflictStage(err) != "expired" {
		t.Fatal("expiry conflict stage lost", err)
	}
}
func TestSavingReducedLogRetentionRequiresAcknowledgement(t *testing.T) {
	e := setup(t)
	if _, err := e.SavePolicy(context.Background(), "prod", "logs", 1, Rule{RetentionDays: 7}, false); !errors.Is(err, ErrInvalid) {
		t.Fatal(err)
	}
}

func TestCannotRetireUnselectedSharedVersion(t *testing.T) {
	e := setup(t)
	s, _ := e.Scan(context.Background(), "prod")
	if _, err := e.Plan(context.Background(), "prod", s.ID, []string{"template-shared"}); !errors.Is(err, ErrSelectionConflict) {
		t.Fatal("unselected shared owner would be retired", err)
	}
}
func TestIdempotencyRejectsDifferentHash(t *testing.T) {
	e := setup(t)
	s, _ := e.Scan(context.Background(), "prod")
	p, _ := e.Plan(context.Background(), "prod", s.ID, []string{"image-a"})
	if _, err := e.Execute(context.Background(), "prod", p.ID, p.Hash, "same-key"); err != nil {
		t.Fatal(err)
	}
	if _, err := e.Execute(context.Background(), "prod", p.ID, "different-plan-hash", "same-key"); !errors.Is(err, ErrConflict) {
		t.Fatal("changed request accepted", err)
	}
}

type pendingPolicyProvider struct {
	*FixtureProvider
	effective int
}

func (p *pendingPolicyProvider) ReadEffectiveRules(context.Context, string) (Rules, error) {
	return Rules{"logs": {RetentionDays: p.effective}}, nil
}
func (p *pendingPolicyProvider) ApplyPolicy(context.Context, string, string, Rule) error {
	return ErrPolicyPending
}
func TestPolicyDesiredIsNotReportedEffectiveBeforeReadback(t *testing.T) {
	provider := &pendingPolicyProvider{FixtureProvider: NewFixtureProvider(), effective: 30}
	e, err := NewEngine(provider, "")
	if err != nil {
		t.Fatal(err)
	}
	p, err := e.SavePolicy(context.Background(), "prod", "logs", 1, Rule{RetentionDays: 3}, true)
	if err != nil {
		t.Fatal(err)
	}
	if p.Rules["logs"].RetentionDays != 30 || p.DesiredRules["logs"].RetentionDays != 3 || p.ApplyStatus != "applying" {
		t.Fatal(p)
	}
	if _, err = e.Scan(context.Background(), "prod"); !errors.Is(err, ErrConflict) {
		t.Fatal("scan used pending policy", err)
	}
	provider.effective = 3
	p, err = e.Policy("prod")
	if err != nil || p.Rules["logs"].RetentionDays != 3 || p.ApplyStatus != "effective" {
		t.Fatal(p, err)
	}
}

func TestManagedCacheRuleUsesModificationAgeWithoutInventingIdleTime(t *testing.T) {
	now := time.Now().UTC()
	old := now.Add(-30 * 24 * time.Hour)
	recent := now.Add(-time.Hour)
	r := Resource{ID: "cache", Category: "nodeResources", ResourceType: "cache", Observed: true, ManagedTarget: &ManagedTarget{}, LastModified: &old}
	if !Eligible(r, DefaultRules(), now).Selectable() {
		t.Fatal("old verified cache excluded")
	}
	r.LastModified = &recent
	r.UnusedSince = &old
	if Eligible(r, DefaultRules(), now).Selectable() {
		t.Fatal("old idle clock overrode recent cache modification")
	}
	r.LastModified = nil
	if Eligible(r, DefaultRules(), now).Selectable() {
		t.Fatal("missing modification age accepted")
	}
}
