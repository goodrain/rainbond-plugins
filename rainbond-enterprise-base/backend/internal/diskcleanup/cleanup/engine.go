package cleanup

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sort"
	"sync"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/statefile"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/access"
)

var ErrConflict = errors.New("state changed; scan again")
var ErrNeedsVerification = fmt.Errorf("previous operation needs source verification: %w", ErrConflict)
var ErrSelectionConflict = errors.New("shared version must be selected together")
var ErrUnsupported = errors.New("source does not support this operation")
var ErrPolicyPending = errors.New("policy is written but has not taken effect")
var ErrNotFound = errors.New("resource not found")
var ErrInvalid = errors.New("invalid request")

type conflictStageError struct{ stage string }

func (e conflictStageError) Error() string { return "state changed at " + e.stage }
func (e conflictStageError) Unwrap() error { return ErrConflict }

func conflictAt(stage string) error { return conflictStageError{stage: stage} }

// ConflictStage returns a fixed diagnostic label and never request data.
func ConflictStage(err error) string {
	var staged conflictStageError
	if errors.As(err, &staged) {
		return staged.stage
	}
	return ""
}

type Rule struct {
	IdleDays           int `json:"idleDays"`
	KeepCount          int `json:"keepCount,omitempty"`
	RetentionDays      int `json:"retentionDays,omitempty"`
	ImageIdleDays      int `json:"imageIdleDays"`
	CacheIdleDays      int `json:"cacheIdleDays,omitempty"`
	DependencyIdleDays int `json:"dependencyIdleDays,omitempty"`
}
type Rules map[string]Rule

func DefaultRules() Rules {
	return Rules{
		"nodeResources": {ImageIdleDays: 30, CacheIdleDays: 14, DependencyIdleDays: 30, RetentionDays: 30},
		"templates":     {KeepCount: 3, IdleDays: 90}, "rollbacks": {KeepCount: 5, IdleDays: 14},
		"registry_unreferenced": {IdleDays: 7}, "uploads": {IdleDays: 7}, "logs": {RetentionDays: 30},
	}
}
func ValidateRule(category string, r Rule) error {
	day := func(n int) bool { return n >= 1 && n <= 365 }
	valid := false
	switch category {
	case "nodeResources":
		valid = r.ImageIdleDays >= 0 && r.ImageIdleDays <= 365 && day(r.CacheIdleDays) && day(r.DependencyIdleDays) && day(r.RetentionDays) && r.KeepCount == 0 && r.IdleDays == 0
	case "templates", "rollbacks":
		valid = r.KeepCount >= 1 && r.KeepCount <= 50 && day(r.IdleDays) && r.RetentionDays == 0 && r.ImageIdleDays == 0 && r.CacheIdleDays == 0 && r.DependencyIdleDays == 0
	case "registry_unreferenced":
		valid = r.IdleDays >= 0 && r.IdleDays <= 365 && r.KeepCount == 0 && r.RetentionDays == 0 && r.ImageIdleDays == 0 && r.CacheIdleDays == 0 && r.DependencyIdleDays == 0
	case "uploads":
		valid = day(r.IdleDays) && r.KeepCount == 0 && r.RetentionDays == 0 && r.ImageIdleDays == 0 && r.CacheIdleDays == 0 && r.DependencyIdleDays == 0
	case "logs":
		valid = day(r.RetentionDays) && r.KeepCount == 0 && r.IdleDays == 0 && r.ImageIdleDays == 0 && r.CacheIdleDays == 0 && r.DependencyIdleDays == 0
	}
	if !valid {
		return ErrInvalid
	}
	return nil
}

type Reference struct {
	Key         string     `json:"key"`
	Kind        string     `json:"kind"`
	Name        string     `json:"name"`
	Rank        int        `json:"rank"`
	UnusedSince *time.Time `json:"unusedSince"`
}
type RecordRetirement struct {
	Protocol int             `json:"protocol"`
	Kind     string          `json:"kind"`
	Rank     int             `json:"rank"`
	Expected json.RawMessage `json:"expected"`
}
type ManifestTarget struct {
	ResourceID string          `json:"resourceId"`
	ArtifactID string          `json:"artifactId"`
	Locator    ResourceLocator `json:"locator"`
	Tags       []string        `json:"tags,omitempty"`
	SizeBytes  uint64          `json:"sizeBytes"`
}
type Resource struct {
	ImageMetadata            string            `json:"imageMetadata,omitempty"`
	ManagedTarget            *ManagedTarget    `json:"managedTarget,omitempty"`
	ManifestTargets          []ManifestTarget  `json:"manifestTargets,omitempty"`
	RetirementSelfReferences []string          `json:"-"`
	Related                  []Reference       `json:"related,omitempty"`
	Retirement               *RecordRetirement `json:"retirement,omitempty"`

	Path          string     `json:"path,omitempty"`
	RetentionDays *int       `json:"retentionDays,omitempty"`
	NodeUID       string     `json:"nodeUid,omitempty"`
	Runtime       string     `json:"runtime,omitempty"`
	Source        string     `json:"source,omitempty"`
	SizeKnown     *bool      `json:"sizeKnown,omitempty"`
	UsageStatus   string     `json:"usageStatus,omitempty"`
	ObservedAt    *time.Time `json:"observedAt,omitempty"`
	LastModified  *time.Time `json:"lastModified,omitempty"`
	Images        []string   `json:"images,omitempty"`
	// SizeImages distinguishes installed artifacts from conservative reference evidence.
	// Absent keeps compatibility with older Console; an explicit empty list is unknown.
	SizeImages   *[]string        `json:"sizeImages,omitempty"`
	ArtifactID   string           `json:"artifactId,omitempty"`
	Locator      *ResourceLocator `json:"locator,omitempty"`
	Tags         []string         `json:"tags,omitempty"`
	ID           string           `json:"id"`
	Cluster      string           `json:"cluster"`
	Category     string           `json:"category"`
	ResourceType string           `json:"resourceType,omitempty"`
	Node         string           `json:"node,omitempty"`
	Name         string           `json:"name"`
	Owner        string           `json:"owner"`
	SizeBytes    uint64           `json:"sizeBytes"`
	Observed     bool             `json:"observed"`
	UnusedSince  *time.Time       `json:"unusedSince"`
	Protection   string           `json:"protection,omitempty"`
	PolicyOnly   bool             `json:"policyOnly,omitempty"`
	References   []Reference      `json:"references,omitempty"`
	Decision     string           `json:"decision"`
	Reason       string           `json:"reason"`
	Actions      []Reference      `json:"actions"`
}

func (r Resource) Selectable() bool { return r.Decision == "direct" || r.Decision == "conditional" }
func oldEnough(now time.Time, since *time.Time, days int) bool {
	return since != nil && !since.IsZero() && !since.After(now) && now.Sub(*since) >= time.Duration(days)*24*time.Hour
}
func Eligible(r Resource, rules Rules, now time.Time) Resource {
	r.Decision = "protected"
	r.Reason = "retention"
	r.Actions = []Reference{}
	if !r.Observed {
		r.Reason = "unavailable"
		return r
	}
	if r.Protection != "" {
		r.Reason = r.Protection
		return r
	}
	rule, ok := rules[r.Category]
	if !ok || ValidateRule(r.Category, rule) != nil {
		return r
	}
	if len(r.References) > 0 {
		for _, ref := range r.References {
			p, ok := rules[ref.Kind]
			if !ok || ref.Rank <= p.KeepCount || ref.Rank < 1 || !oldEnough(now, ref.UnusedSince, p.IdleDays) {
				return r
			}
		}
		r.Decision = "conditional"
		r.Reason = "releaseReferences"
		r.Actions = clone(r.References)
		return r
	}
	days := rule.IdleDays
	if r.Category == "logs" {
		days = rule.RetentionDays
	}
	if r.Category == "nodeResources" {
		switch r.ResourceType {
		case "images":
			days = rule.ImageIdleDays
		case "cache":
			days = rule.CacheIdleDays
		case "dependencies":
			days = rule.DependencyIdleDays
		case "logs":
			days = rule.RetentionDays
		default:
			return r
		}
	}
	since := r.UnusedSince
	if r.Category == "nodeResources" && r.ResourceType == "cache" && r.ManagedTarget != nil {
		since = r.LastModified
	}
	if !oldEnough(now, since, days) {
		return r
	}
	r.Decision = "direct"
	r.Reason = "unreferenced"
	if r.PolicyOnly {
		r.Decision = "policy"
		r.Reason = "pluginExpiry"
	}
	return r
}

type Cluster struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Nodes int    `json:"nodes"`
}
type Capability struct {
	CanConfigureScan bool   `json:"canConfigureScan"`
	DiscoveredCount  *int   `json:"discoveredCount,omitempty"`
	Category         string `json:"category"`
	Status           string `json:"status"`
	CanConfigure     bool   `json:"canConfigure"`
	CanDelete        bool   `json:"canDelete"`
	Reason           string `json:"reason,omitempty"`
}
type SourceReport struct {
	FailedScopes []string  `json:"failedScopes,omitempty"`
	Source       string    `json:"source"`
	Category     string    `json:"category"`
	Status       string    `json:"status"`
	Count        *int      `json:"count"`
	Reason       string    `json:"reason,omitempty"`
	ObservedAt   time.Time `json:"observedAt"`
}

// StorageObservation measures a configured storage mount, not candidate sizes
// or the node root disk. Missing counters are unknown, never zero by default.
type StorageObservation struct {
	Status         string    `json:"status"`
	Reason         string    `json:"reason,omitempty"`
	ObservedAt     time.Time `json:"observedAt"`
	CapacityBytes  *uint64   `json:"capacityBytes"`
	UsedBytes      *uint64   `json:"usedBytes"`
	AvailableBytes *uint64   `json:"availableBytes"`
	TotalInodes    *uint64   `json:"totalInodes"`
	FreeInodes     *uint64   `json:"freeInodes"`
}

type Overview struct {
	RegistryStorage *StorageObservation `json:"registryStorage,omitempty"`
	ReadOnly        bool                `json:"readOnly"`
	Sources         []SourceReport      `json:"sources,omitempty"`
	Cluster         string              `json:"cluster"`
	Nodes           int                 `json:"nodes"`
	CapacityBytes   *uint64             `json:"capacityBytes"`
	UsedBytes       uint64              `json:"usedBytes"`
	AvailableBytes  *uint64             `json:"availableBytes"`
	Status          string              `json:"status"`
	ObservedAt      time.Time           `json:"observedAt"`
	Capabilities    []Capability        `json:"capabilities"`
}
type Provider interface {
	Clusters(context.Context) ([]Cluster, error)
	Overview(context.Context, string) (Overview, error)
	Inventory(context.Context, string) ([]Resource, error)
	CheckOperation(context.Context, string, string, string) error
	ApplyPolicy(context.Context, string, string, Rule) error
	Delete(context.Context, string, []Resource) (DeleteResult, error)
}

// RetirementReferenceInventory refreshes only the ownership graph needed to
// preview record retirement. Execution still performs its source-specific
// admission and reference checks immediately before mutation.
type RetirementReferenceInventory interface {
	RetirementReferenceInventory(context.Context, string, []Resource) ([]Resource, error)
}
type Policy struct {
	ScanOnly        bool             `json:"scanOnly,omitempty"`
	DesiredRules    Rules            `json:"desiredRules,omitempty"`
	ApplyStatus     string           `json:"applyStatus"`
	PendingCategory string           `json:"pendingCategory,omitempty"`
	ModifiedBy      access.Principal `json:"modifiedBy"`
	Revision        int              `json:"revision"`
	Rules           Rules            `json:"rules"`
	UpdatedAt       time.Time        `json:"updatedAt"`
}
type Scan struct {
	Inventory      []Resource     `json:"inventory"`
	Sources        []SourceReport `json:"sources,omitempty"`
	ID             string         `json:"id"`
	Cluster        string         `json:"cluster"`
	PolicyRevision int            `json:"policyRevision"`
	State          string         `json:"state"`
	CreatedAt      time.Time      `json:"createdAt"`
	ExpiresAt      time.Time      `json:"expiresAt"`
	Items          []Resource     `json:"items"`
	Capabilities   []Capability   `json:"capabilities"`
}
type Plan struct {
	GCTarget       *GCTarget        `json:"gcTarget,omitempty"`
	MetadataOnly   bool             `json:"metadataOnly,omitempty"`
	Principal      access.Principal `json:"principal"`
	ID             string           `json:"id"`
	Cluster        string           `json:"cluster"`
	ScanID         string           `json:"scanId"`
	PolicyRevision int              `json:"policyRevision"`
	Hash           string           `json:"hash"`
	ExpiresAt      time.Time        `json:"expiresAt"`
	Items          []Resource       `json:"items"`
	Actions        []Reference      `json:"actions"`
	SizeBytes      uint64           `json:"sizeBytes"`
}
type Task struct {
	CleanupState   string            `json:"cleanupState,omitempty"`
	CleanupError   string            `json:"cleanupError,omitempty"`
	GC             *GCProgress       `json:"gc,omitempty"`
	CanResume      bool              `json:"canResume"`
	Verification   *TaskVerification `json:"verification,omitempty"`
	MetadataOnly   bool              `json:"metadataOnly,omitempty"`
	Items          []ItemResult      `json:"items,omitempty"`
	LogicalBytes   uint64            `json:"logicalBytes"`
	ReclaimedBytes *uint64           `json:"reclaimedBytes"`
	Principal      access.Principal  `json:"principal"`
	ID             string            `json:"id"`
	Cluster        string            `json:"cluster"`
	PlanID         string            `json:"planId"`
	PlanHash       string            `json:"planHash"`
	State          string            `json:"state"`
	Count          int               `json:"count"`
	SizeBytes      uint64            `json:"sizeBytes"`
	Error          string            `json:"error,omitempty"`
	CreatedAt      time.Time         `json:"createdAt"`
}
type State struct {
	GCPlans       map[string]GCPlan     `json:"gcPlans"`
	TaskTargets   map[string][]Resource `json:"taskTargets"`
	SchemaVersion int                   `json:"schemaVersion"`
	Policies      map[string]Policy     `json:"policies"`
	Scans         map[string]Scan       `json:"scans"`
	Plans         map[string]Plan       `json:"plans"`
	Tasks         map[string]Task       `json:"tasks"`
	Requests      map[string]string     `json:"requests"`
	Removed       map[string][]string   `json:"removed"`
	Released      map[string][]string   `json:"released"`
}
type Engine struct {
	mu       sync.Mutex
	provider Provider
	path     string
	state    State
	clusters map[string]Cluster
}

func NewEngine(p Provider, path string) (*Engine, error) {
	e := &Engine{provider: p, path: path, clusters: map[string]Cluster{}, state: State{Policies: map[string]Policy{}, Scans: map[string]Scan{}, Plans: map[string]Plan{}, Tasks: map[string]Task{}, Requests: map[string]string{}, Removed: map[string][]string{}, Released: map[string][]string{}}}
	clusters, err := p.Clusters(context.Background())
	if err != nil {
		return nil, err
	}
	for _, c := range clusters {
		e.clusters[c.ID] = c
		e.state.Policies[c.ID] = Policy{Revision: 1, Rules: DefaultRules()}
	}
	if path != "" {
		b, err := os.ReadFile(path)
		if err == nil {
			if err = json.Unmarshal(b, &e.state); err != nil {
				return nil, fmt.Errorf("invalid saved state: %w", err)
			}
		} else if !os.IsNotExist(err) {
			return nil, err
		}
	}
	if e.state.Policies == nil || e.state.Scans == nil || e.state.Plans == nil || e.state.Tasks == nil || e.state.Requests == nil || e.state.Removed == nil || e.state.Released == nil {
		return nil, errors.New("incomplete saved state")
	}
	if e.state.SchemaVersion > 2 {
		return nil, errors.New("unsupported state schema")
	}
	e.state.SchemaVersion = 2
	if e.state.GCPlans == nil {
		e.state.GCPlans = map[string]GCPlan{}
	}
	if e.state.TaskTargets == nil {
		e.state.TaskTargets = map[string][]Resource{}
	}
	// A process restart never turns an uncertain operation into success.
	for id, t := range e.state.Tasks {
		if t.LogicalBytes == 0 && t.SizeBytes > 0 {
			t.LogicalBytes = t.SizeBytes
		}
		if t.State == "running" || (t.State == "failed" && t.Error == "interrupted; verify source before retry") {
			t.State = "needs_verification"
			t.ReclaimedBytes = nil
			t.Error = "interrupted; verify source before retry"
		}
		e.state.Tasks[id] = t
	}
	for _, c := range clusters {
		if _, ok := e.state.Policies[c.ID]; !ok {
			e.state.Policies[c.ID] = Policy{Revision: 1, Rules: DefaultRules()}
		}
	}
	return e, nil
}
func clone[T any](v T) T { b, _ := json.Marshal(v); var out T; _ = json.Unmarshal(b, &out); return out }
func newID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b[:])
}
func (e *Engine) save(next State) error {
	if e.path != "" {
		raw, err := json.Marshal(next)
		if err != nil {
			return err
		}
		if err := statefile.Write(e.path, raw); err != nil {
			return err
		}
	}
	e.state = next
	return nil
}
func (e *Engine) Clusters(ctx context.Context) ([]Cluster, error) { return e.provider.Clusters(ctx) }
func (e *Engine) known(id string) bool                            { _, ok := e.clusters[id]; return ok }

type EffectiveRulesReader interface {
	ReadEffectiveRules(context.Context, string) (Rules, error)
}

func (e *Engine) refreshRules(ctx context.Context, cluster string) error {
	reader, ok := e.provider.(EffectiveRulesReader)
	if !ok {
		return nil
	}
	rules, err := reader.ReadEffectiveRules(ctx, cluster)
	if err != nil {
		return err
	}
	policy := clone(e.state.Policies[cluster])
	changed := false
	for category, rule := range rules {
		if ValidateRule(category, rule) != nil {
			continue
		}
		if policy.Rules[category] != rule {
			policy.Rules[category] = rule
			changed = true
		}
	}
	if policy.DesiredRules != nil && policy.PendingCategory != "" {
		effective, known := rules[policy.PendingCategory]
		if known && effective == policy.DesiredRules[policy.PendingCategory] {
			policy.ApplyStatus = "effective"
			policy.DesiredRules = nil
			policy.PendingCategory = ""
			changed = true
		} else if time.Since(policy.UpdatedAt) > 5*time.Minute {
			policy.ApplyStatus = "failed"
			changed = true
		}
	} else if changed {
		policy.Revision++
		policy.ModifiedBy = access.Principal{}
	}
	if changed {
		next := clone(e.state)
		next.Policies[cluster] = policy
		return e.save(next)
	}
	return nil
}
func (e *Engine) Policy(cluster string) (Policy, error) {
	return e.PolicyContext(context.Background(), cluster)
}
func (e *Engine) PolicyContext(ctx context.Context, cluster string) (Policy, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if !e.known(cluster) {
		return Policy{}, ErrNotFound
	}
	if err := e.refreshRules(ctx, cluster); err != nil {
		return Policy{}, err
	}
	return clone(e.state.Policies[cluster]), nil
}
func (e *Engine) SavePolicy(ctx context.Context, cluster, category string, revision int, r Rule, ack bool) (Policy, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if !e.known(cluster) {
		return Policy{}, ErrNotFound
	}
	if err := ValidateRule(category, r); err != nil {
		return Policy{}, err
	}
	if err := e.provider.CheckOperation(ctx, cluster, category, OperationConfigure); err != nil {
		return Policy{}, err
	}
	if err := e.refreshRules(ctx, cluster); err != nil {
		return Policy{}, err
	}
	old := e.state.Policies[cluster]
	if old.Revision != revision || old.ApplyStatus == "applying" {
		return Policy{}, ErrConflict
	}
	if category == "logs" && r.RetentionDays < old.Rules[category].RetentionDays && !ack {
		return Policy{}, ErrInvalid
	}
	next := clone(e.state)
	policy := next.Policies[cluster]
	policy.Revision++
	policy.ModifiedBy = access.FromContext(ctx)
	policy.DesiredRules = clone(policy.Rules)
	policy.DesiredRules[category] = r
	policy.ApplyStatus = "applying"
	policy.PendingCategory = category
	policy.UpdatedAt = time.Now().UTC()
	next.Policies[cluster] = policy
	for id, v := range next.Plans {
		if v.Cluster == cluster {
			delete(next.Plans, id)
		}
	}
	if err := e.save(next); err != nil {
		return Policy{}, err
	}
	applyErr := e.provider.ApplyPolicy(ctx, cluster, category, r)
	next = clone(e.state)
	policy = next.Policies[cluster]
	if applyErr == nil {
		policy.Rules = policy.DesiredRules
		policy.DesiredRules = nil
		policy.PendingCategory = ""
		policy.ApplyStatus = "effective"
	} else if !errors.Is(applyErr, ErrPolicyPending) {
		policy.ApplyStatus = "failed"
	}
	next.Policies[cluster] = policy
	if err := e.save(next); err != nil {
		return Policy{}, err
	}
	if applyErr != nil && !errors.Is(applyErr, ErrPolicyPending) {
		return Policy{}, applyErr
	}
	return clone(policy), nil
}

func (e *Engine) Overview(ctx context.Context, cluster string) (Overview, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if !e.known(cluster) {
		return Overview{}, ErrNotFound
	}
	o, err := e.provider.Overview(ctx, cluster)
	if err != nil {
		return o, err
	}
	// Only the fixture provider simulates reclaimed bytes; production metrics always come from the source.
	if usesFixtureState(e.provider) {
		rs, _ := e.provider.Inventory(ctx, cluster)
		removed := set(e.state.Removed[cluster])
		for _, r := range rs {
			if removed[r.ID] && o.UsedBytes >= r.SizeBytes {
				o.UsedBytes -= r.SizeBytes
			}
		}
		if o.CapacityBytes != nil {
			v := *o.CapacityBytes - o.UsedBytes
			o.AvailableBytes = &v
		}
	}
	return o, nil
}
func set(ids []string) map[string]bool {
	m := map[string]bool{}
	for _, id := range ids {
		m[id] = true
	}
	return m
}
func (e *Engine) inventory(ctx context.Context, cluster string) ([]Resource, error) {
	return e.collectInventory(ctx, cluster, false)
}
func (e *Engine) collectInventory(ctx context.Context, cluster string, all bool) ([]Resource, error) {
	rows, err := e.provider.Inventory(ctx, cluster)
	if err != nil {
		return nil, err
	}
	removed := set(e.state.Removed[cluster])
	released := set(e.state.Released[cluster])
	if !usesFixtureState(e.provider) {
		removed = map[string]bool{}
		released = map[string]bool{}
	}
	out := []Resource{}
	for _, r := range rows {
		if r.Cluster != cluster || removed[r.ID] {
			continue
		}
		refs := []Reference{}
		for _, v := range r.References {
			if !released[v.Key] {
				refs = append(refs, v)
			}
		}
		r.References = refs
		r = Eligible(r, e.state.Policies[cluster].Rules, time.Now().UTC())
		if all || r.Selectable() {
			out = append(out, r)
		}
	}
	return out, nil
}

// ManualInventoryRefresher observes configured sources only for an explicit scan.
// It must not delete resources or change policy/cleanup permissions.
type ManualInventoryRefresher interface {
	RefreshInventory(context.Context, string, string) error
}

func (e *Engine) Scan(ctx context.Context, cluster string) (Scan, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if !e.known(cluster) {
		return Scan{}, ErrNotFound
	}
	if err := e.refreshRules(ctx, cluster); err != nil {
		return Scan{}, err
	}
	if e.state.Policies[cluster].ApplyStatus == "applying" {
		return Scan{}, ErrConflict
	}
	scanID := newID()
	if refresher, ok := e.provider.(ManualInventoryRefresher); ok {
		if err := refresher.RefreshInventory(ctx, cluster, scanID); err != nil {
			return Scan{}, err
		}
	}
	inventory, err := e.collectInventory(ctx, cluster, true)
	if err != nil {
		return Scan{}, err
	}
	items := []Resource{}
	for _, r := range inventory {
		if r.Selectable() {
			items = append(items, r)
		}
	}
	o, err := e.provider.Overview(ctx, cluster)
	if err != nil {
		return Scan{}, err
	}
	state := "succeeded"
	if len(o.Sources) > 0 {
		for _, source := range o.Sources {
			if source.Status != "ready" && source.Status != "not_installed" {
				state = "partial"
			}
		}
	} else {
		for _, c := range o.Capabilities {
			if c.Category != "logs" && c.Status != "ready" {
				state = "partial"
			}
		}
	}
	s := Scan{ID: scanID, Cluster: cluster, PolicyRevision: e.state.Policies[cluster].Revision, State: state, CreatedAt: time.Now().UTC(), ExpiresAt: time.Now().Add(15 * time.Minute).UTC(), Items: items, Inventory: inventory, Sources: o.Sources, Capabilities: o.Capabilities}
	next := clone(e.state)
	for id, v := range next.Scans {
		if v.Cluster == cluster {
			delete(next.Scans, id)
		}
	}
	for id, v := range next.Plans {
		if v.Cluster == cluster {
			delete(next.Plans, id)
		}
	}
	next.Scans[s.ID] = s
	if err := e.save(next); err != nil {
		return Scan{}, err
	}
	return clone(s), nil
}
func (e *Engine) LatestScan(cluster string) (*Scan, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if !e.known(cluster) {
		return nil, ErrNotFound
	}
	for _, s := range e.state.Scans {
		if s.Cluster == cluster && s.PolicyRevision == e.state.Policies[cluster].Revision && time.Now().Before(s.ExpiresAt) {
			v := clone(s)
			return &v, nil
		}
	}
	return nil, nil
}
func fingerprint(items []Resource) string {
	stable := clone(items)
	for n := range stable {
		stable[n].ObservedAt = nil
	}
	b, _ := json.Marshal(stable)
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}
func (e *Engine) Plan(ctx context.Context, cluster, scanID string, ids []string) (Plan, error) {
	return e.PlanCleanup(ctx, cluster, scanID, ids, false)
}
func (e *Engine) PlanCleanup(ctx context.Context, cluster, scanID string, ids []string, automaticGC bool) (Plan, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if !e.known(cluster) {
		return Plan{}, ErrNotFound
	}
	if err := e.refreshRules(ctx, cluster); err != nil {
		return Plan{}, err
	}
	s, ok := e.state.Scans[scanID]
	if !ok || s.Cluster != cluster || s.PolicyRevision != e.state.Policies[cluster].Revision || time.Now().After(s.ExpiresAt) {
		return Plan{}, ErrConflict
	}
	if len(ids) == 0 || len(ids) > 10000 || len(set(ids)) != len(ids) {
		return Plan{}, ErrInvalid
	}
	wanted := set(ids)
	items := []Resource{}
	actions := map[string]Reference{}
	var size uint64
	for _, r := range s.Items {
		if wanted[r.ID] {
			items = append(items, r)
			if ^uint64(0)-size < r.SizeBytes {
				return Plan{}, ErrInvalid
			}
			size += r.SizeBytes
			delete(wanted, r.ID)
			for _, a := range r.Actions {
				actions[a.Key] = a
			}
		}
	}
	if len(wanted) > 0 {
		return Plan{}, ErrInvalid
	}
	if err := e.checkDeletion(ctx, cluster, items); err != nil {
		return Plan{}, err
	}
	// A retained owner must never be retired by selecting only one of its artifacts.
	if len(actions) > 0 {
		var all []Resource
		var err error
		if inventory, ok := e.provider.(RetirementReferenceInventory); ok {
			all, err = inventory.RetirementReferenceInventory(ctx, cluster, items)
		} else {
			all, err = e.provider.Inventory(ctx, cluster)
		}
		if err != nil {
			return Plan{}, err
		}
		selected, removed, ownedManifests := set(ids), set(e.state.Removed[cluster]), map[string]bool{}
		for _, item := range items {
			for _, target := range item.ManifestTargets {
				ownedManifests[target.ResourceID] = true
			}
		}
		for _, resource := range all {
			if selected[resource.ID] || removed[resource.ID] || ownedManifests[resource.ID] {
				continue
			}
			for _, owner := range resource.References {
				if _, releasing := actions[owner.Key]; releasing {
					return Plan{}, ErrSelectionConflict
				}
			}
		}
	}

	sort.Slice(items, func(i, j int) bool { return items[i].ID < items[j].ID })
	refs := []Reference{}
	for _, a := range actions {
		refs = append(refs, a)
	}
	sort.Slice(refs, func(i, j int) bool { return refs[i].Key < refs[j].Key })
	metadataOnly := len(items) > 0
	for _, item := range items {
		metadataOnly = metadataOnly && item.Retirement != nil && item.Retirement.Kind != "upload_chunks" && len(item.ManifestTargets) == 0
	}
	p := Plan{MetadataOnly: metadataOnly, Principal: access.FromContext(ctx), ID: newID(), Cluster: cluster, ScanID: scanID, PolicyRevision: s.PolicyRevision, Hash: fingerprint(items), ExpiresAt: time.Now().Add(5 * time.Minute).UTC(), Items: items, Actions: refs, SizeBytes: size}

	if automaticGC {
		for _, item := range items {
			if item.Category == "registry_unreferenced" || len(item.ManifestTargets) > 0 {
				provider, ok := e.provider.(GCProvider)
				if !ok {
					return Plan{}, ErrUnsupported
				}
				target, err := provider.GCTarget(ctx, cluster)
				if err != nil {
					return Plan{}, err
				}
				if target.StorageID == "" || target.Generation == "" || target.RegistryURL == "" {
					return Plan{}, ErrUnsupported
				}
				p.GCTarget = &target
				// Bind the disclosed reclamation target to the same user confirmation.
				raw, _ := json.Marshal(p)
				sum := sha256.Sum256(raw)
				p.Hash = hex.EncodeToString(sum[:])
				break
			}
		}
	}

	next := clone(e.state)
	for id, v := range next.Plans {
		if v.Cluster == cluster {
			delete(next.Plans, id)
		}
	}
	next.Plans[p.ID] = p
	if err := e.save(next); err != nil {
		return Plan{}, err
	}
	return clone(p), nil
}
func (e *Engine) Execute(ctx context.Context, cluster, planID, hash, key string) (Task, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if !e.known(cluster) {
		return Task{}, ErrNotFound
	}
	if key == "" || len(key) > 128 {
		return Task{}, ErrInvalid
	}
	principal := access.FromContext(ctx)
	requestKey := principal.Enterprise + ":" + principal.Actor + ":" + cluster + ":" + key
	if id, ok := e.state.Requests[requestKey]; ok {
		t := e.state.Tasks[id]
		if t.PlanID != planID || t.PlanHash != hash {
			return Task{}, ErrConflict
		}
		return e.publicTask(t), nil
	}
	if err := e.refreshRules(ctx, cluster); err != nil {
		return Task{}, err
	}
	p, err := e.executionPlan(ctx, cluster, planID, hash)
	if err != nil {
		return Task{}, err
	}
	for _, t := range e.state.Tasks {
		if t.PlanID == planID {
			return Task{}, ErrConflict
		}
	}
	for _, item := range p.Items {
		if item.ManagedTarget != nil {
			if observer, ok := e.provider.(ManualInventoryRefresher); ok {
				if err := observer.RefreshInventory(ctx, cluster, newID()); err != nil {
					return Task{}, err
				}
			}
			break
		}
	}
	current, err := e.inventory(ctx, cluster)
	if err != nil {
		return Task{}, err
	}
	byID := map[string]Resource{}
	for _, r := range current {
		byID[r.ID] = r
	}
	fresh := []Resource{}
	for _, r := range p.Items {
		v, ok := byID[r.ID]
		if !ok {
			return Task{}, ErrConflict
		}
		fresh = append(fresh, v)
	}
	if fingerprint(fresh) != fingerprint(p.Items) {
		return Task{}, ErrConflict
	}
	if err := e.checkDeletion(ctx, cluster, fresh); err != nil {
		return Task{}, err
	}
	task := Task{MetadataOnly: p.MetadataOnly, Principal: principal, ID: newID(), Cluster: cluster, PlanID: planID, PlanHash: hash, State: "running", CreatedAt: time.Now().UTC()}
	for _, item := range fresh {
		task.Items = append(task.Items, ItemResult{ResourceID: item.ID, Name: item.Name, State: "unknown"})
	}
	next := clone(e.state)
	next.Tasks[task.ID] = task
	next.TaskTargets[task.ID] = clone(fresh)
	next.Requests[requestKey] = task.ID
	if err = e.save(next); err != nil {
		return Task{}, err
	}
	result, sourceErr := e.provider.Delete(context.WithValue(ctx, executionIDKey{}, task.ID), cluster, fresh)
	removed, released := task.applyResult(p, result, sourceErr)
	next.Removed[cluster] = append(next.Removed[cluster], removed...)
	next.Released[cluster] = append(next.Released[cluster], released...)
	next.Tasks[task.ID] = task
	for id, s := range next.Scans {
		if s.Cluster == cluster {
			delete(next.Scans, id)
		}
	}
	if saveErr := e.save(next); saveErr != nil {
		return Task{}, saveErr
	}
	return e.publicTask(task), nil
}
func (e *Engine) Task(cluster, id string) (Task, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	t, ok := e.state.Tasks[id]
	if !ok || t.Cluster != cluster {
		return Task{}, ErrNotFound
	}
	return e.publicTask(t), nil
}

func (e *Engine) LatestTask(cluster string) (*Task, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if !e.known(cluster) {
		return nil, ErrNotFound
	}
	var latest *Task
	for _, task := range e.state.Tasks {
		if task.Cluster == cluster && (latest == nil || task.CreatedAt.After(latest.CreatedAt)) {
			copy := e.publicTask(task)
			latest = &copy
		}
	}
	return latest, nil
}
