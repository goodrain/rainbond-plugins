// Package references tracks evidence from trusted, complete business sources.
// It does not authorize deletion or expose a browser-writable ingestion endpoint.
package references

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/statefile"
	"os"
	"reflect"
	"sort"
	"sync"
	"time"
)

var ErrIncomplete = errors.New("reference coverage incomplete")
var ErrInvalid = errors.New("invalid reference evidence")
var ErrStale = errors.New("stale reference evidence")

type Scope struct {
	Enterprise string `json:"enterprise"`
	Storage    string `json:"storage"`
}
type Fact struct {
	ID        string `json:"id"`
	Artifact  string `json:"artifact"`
	OwnerKind string `json:"ownerKind"`
	OwnerID   string `json:"ownerId"`
	State     string `json:"state"` // active and pending both protect the artifact.
}
type Snapshot struct {
	Source     string    `json:"source"`
	Generation string    `json:"generation"`
	Revision   uint64    `json:"revision"`
	CapturedAt time.Time `json:"capturedAt"`
	Complete   bool      `json:"complete"`
	References []Fact    `json:"references"`
}
type Event struct {
	Source     string    `json:"source"`
	Generation string    `json:"generation"`
	Revision   uint64    `json:"revision"`
	CapturedAt time.Time `json:"capturedAt"`
	Operation  string    `json:"operation"`
	Fact       Fact      `json:"fact"`
}
type Evidence struct {
	Complete             bool       `json:"complete"`
	Referenced           bool       `json:"referenced"`
	UnreferencedSince    *time.Time `json:"unreferencedSince"`
	CompleteObservations int        `json:"completeObservations"`
}
type sourceState struct {
	Generation    string          `json:"generation"`
	Revision      uint64          `json:"revision"`
	CapturedAt    time.Time       `json:"capturedAt"`
	Complete      bool            `json:"complete"`
	Facts         map[string]Fact `json:"facts"`
	LastEventHash string          `json:"lastEventHash"`
}
type observation struct {
	Since        time.Time            `json:"since"`
	LastObserved time.Time            `json:"lastObserved"`
	Checkpoints  map[string]time.Time `json:"checkpoints"`
	Count        int                  `json:"count"`
}
type state struct {
	Version      int                    `json:"version"`
	Scope        Scope                  `json:"scope"`
	Required     []string               `json:"required"`
	Sources      map[string]sourceState `json:"sources"`
	Observations map[string]observation `json:"observations"`
}
type Index struct {
	mu       sync.Mutex
	path     string
	maxAge   time.Duration
	state    state
	verified map[string]bool
}

func Open(path string, scope Scope, required []string, maxAge time.Duration) (*Index, error) {
	if scope.Enterprise == "" || scope.Storage == "" || len(required) == 0 || maxAge <= 0 {
		return nil, ErrInvalid
	}
	required = append([]string{}, required...)
	sort.Strings(required)
	for n, name := range required {
		if name == "" || (n > 0 && name == required[n-1]) {
			return nil, ErrInvalid
		}
	}
	i := &Index{path: path, maxAge: maxAge, verified: map[string]bool{}, state: state{Version: 1, Scope: scope, Required: required, Sources: map[string]sourceState{}, Observations: map[string]observation{}}}
	if path != "" {
		data, err := os.ReadFile(path)
		if err == nil {
			if json.Unmarshal(data, &i.state) != nil || i.state.Version != 1 || i.state.Scope != scope || !reflect.DeepEqual(i.state.Required, required) || i.state.Sources == nil || i.state.Observations == nil {
				return nil, ErrInvalid
			}
			for source, s := range i.state.Sources {
				if !i.required(source) || (s.Complete && (s.Generation == "" || s.Revision == 0 || s.CapturedAt.IsZero() || s.Facts == nil)) {
					return nil, ErrInvalid
				}
				for key, fact := range s.Facts {
					if key != fact.ID || !validFact(fact) {
						return nil, ErrInvalid
					}
				}
			}
		} else if !os.IsNotExist(err) {
			return nil, err
		}
	}
	if err := i.save(i.state); err != nil {
		return nil, err
	}
	return i, nil
}
func (i *Index) required(source string) bool {
	n := sort.SearchStrings(i.state.Required, source)
	return n < len(i.state.Required) && i.state.Required[n] == source
}
func copyState(s state) state {
	b, _ := json.Marshal(s)
	var out state
	_ = json.Unmarshal(b, &out)
	return out
}
func hash(v any) string {
	b, _ := json.Marshal(v)
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}
func validFact(f Fact) bool {
	return f.ID != "" && f.Artifact != "" && f.OwnerID != "" && f.OwnerKind != "" && (f.State == "active" || f.State == "pending")
}
func (i *Index) save(next state) (err error) {
	defer func() {
		if err != nil {
			i.verified = map[string]bool{}
		}
	}()
	if i.path != "" {
		raw, err := json.Marshal(next)
		if err != nil {
			return err
		}
		if err := statefile.Write(i.path, raw); err != nil {
			return err
		}
	}
	i.state = next
	return nil
}
func (i *Index) invalidate(source string) error {
	delete(i.verified, source)
	next := copyState(i.state)
	s := next.Sources[source]
	s.Complete = false
	next.Sources[source] = s
	next.Observations = map[string]observation{}
	if err := i.save(next); err != nil {
		return err
	}
	return ErrIncomplete
}

// ApplySnapshot must receive an assembled snapshot from a trusted importer only.
// Complete means all pages and the producer's stable revision were verified.
func (i *Index) ApplySnapshot(snapshot Snapshot) error {
	i.mu.Lock()
	defer i.mu.Unlock()
	if !i.required(snapshot.Source) {
		return ErrInvalid
	}
	if !snapshot.Complete || snapshot.Generation == "" || snapshot.Revision == 0 || snapshot.CapturedAt.IsZero() {
		return i.invalidate(snapshot.Source)
	}
	facts := map[string]Fact{}
	for _, f := range snapshot.References {
		if _, duplicate := facts[f.ID]; duplicate || !validFact(f) {
			return i.invalidate(snapshot.Source)
		}
		facts[f.ID] = f
	}
	old := i.state.Sources[snapshot.Source]
	if snapshot.CapturedAt.Before(old.CapturedAt) || (old.Generation == snapshot.Generation && snapshot.Revision < old.Revision) {
		return ErrStale
	}
	if old.Complete && old.Generation == snapshot.Generation && old.Revision == snapshot.Revision && !reflect.DeepEqual(facts, old.Facts) {
		return i.invalidate(snapshot.Source)
	}
	next := copyState(i.state)
	if !old.Complete || old.Generation != snapshot.Generation || old.Revision != snapshot.Revision || snapshot.CapturedAt.Sub(old.CapturedAt) > i.maxAge {
		next.Observations = map[string]observation{}
	}
	next.Sources[snapshot.Source] = sourceState{Generation: snapshot.Generation, Revision: snapshot.Revision, CapturedAt: snapshot.CapturedAt, Complete: true, Facts: facts}
	if err := i.save(next); err != nil {
		return err
	}
	i.verified[snapshot.Source] = true
	return nil
}

func (i *Index) ApplyEvent(event Event) error {
	i.mu.Lock()
	defer i.mu.Unlock()
	if !i.required(event.Source) {
		return ErrInvalid
	}
	if !i.verified[event.Source] {
		return ErrIncomplete
	}
	old := i.state.Sources[event.Source]
	if !old.Complete || event.Generation != old.Generation || event.CapturedAt.IsZero() {
		return i.invalidate(event.Source)
	}
	digest := hash(event)
	if event.Revision == old.Revision && old.LastEventHash == digest {
		return nil
	}
	if event.Revision < old.Revision {
		return ErrStale
	}
	if event.Revision != old.Revision+1 || event.CapturedAt.Before(old.CapturedAt) {
		return i.invalidate(event.Source)
	}
	if event.Operation != "upsert" && event.Operation != "remove" {
		return i.invalidate(event.Source)
	}
	if event.Fact.ID == "" || event.Fact.Artifact == "" || (event.Operation == "upsert" && !validFact(event.Fact)) {
		return i.invalidate(event.Source)
	}
	next := copyState(i.state)
	s := next.Sources[event.Source]
	if event.CapturedAt.Sub(old.CapturedAt) > i.maxAge {
		next.Observations = map[string]observation{}
	}
	if prior, ok := s.Facts[event.Fact.ID]; ok {
		delete(next.Observations, prior.Artifact)
		if prior.Artifact != event.Fact.Artifact {
			return i.invalidate(event.Source)
		}
	}
	delete(next.Observations, event.Fact.Artifact)
	if event.Operation == "upsert" {
		s.Facts[event.Fact.ID] = event.Fact
	} else {
		delete(s.Facts, event.Fact.ID)
	}
	s.Revision = event.Revision
	s.CapturedAt = event.CapturedAt
	s.LastEventHash = digest
	next.Sources[event.Source] = s
	return i.save(next)
}

// Observe returns evidence only. Two observations do not replace idle-day rules,
// operation authorization, a deletion fence or an execution-time source recheck.
func (i *Index) Observe(artifact string, now time.Time) (Evidence, error) {
	i.mu.Lock()
	defer i.mu.Unlock()
	if artifact == "" || now.IsZero() {
		return Evidence{}, ErrInvalid
	}
	complete, referenced := true, false
	for _, name := range i.state.Required {
		if !i.verified[name] {
			return Evidence{}, nil
		}
		s, ok := i.state.Sources[name]
		if !ok || !s.Complete || now.Before(s.CapturedAt) || now.Sub(s.CapturedAt) > i.maxAge {
			complete = false
		}
		for _, fact := range s.Facts {
			if fact.Artifact == artifact {
				referenced = true
			}
		}
	}
	next := copyState(i.state)
	if !complete || referenced {
		delete(next.Observations, artifact)
		return Evidence{Complete: complete, Referenced: referenced}, i.save(next)
	}
	checkpoints := map[string]time.Time{}
	for _, source := range i.state.Required {
		checkpoints[source] = i.state.Sources[source].CapturedAt
	}
	o, ok := next.Observations[artifact]
	if !ok || now.Before(o.LastObserved) || now.Sub(o.LastObserved) > i.maxAge {
		o = observation{Since: now, Count: 1, Checkpoints: checkpoints}
	}
	allRefreshed := true
	for _, source := range i.state.Required {
		if !checkpoints[source].After(o.Checkpoints[source]) {
			allRefreshed = false
		}
	}
	if allRefreshed {
		o.Count++
		o.Checkpoints = checkpoints
	}
	o.LastObserved = now
	next.Observations[artifact] = o
	if err := i.save(next); err != nil {
		return Evidence{}, err
	}
	return Evidence{Complete: true, UnreferencedSince: &o.Since, CompleteObservations: o.Count}, nil
}
