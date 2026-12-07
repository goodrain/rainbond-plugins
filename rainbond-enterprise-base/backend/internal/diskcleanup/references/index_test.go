package references

import (
	"errors"
	"path/filepath"
	"testing"
	"time"
)

func openIndex(t *testing.T, path string) *Index {
	t.Helper()
	i, err := Open(path, Scope{Enterprise: "e", Storage: "registry"}, []string{"console", "region"}, 5*time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	return i
}
func snapshot(source string, at time.Time) Snapshot {
	return Snapshot{Source: source, Generation: "g1", Revision: 1, CapturedAt: at, Complete: true}
}
func TestMissingOrIncompleteSourceNeverProvesNoReferences(t *testing.T) {
	i := openIndex(t, "")
	now := time.Now().UTC()
	if err := i.ApplySnapshot(snapshot("console", now)); err != nil {
		t.Fatal(err)
	}
	e, err := i.Observe("artifact", now)
	if err != nil || e.Complete || e.UnreferencedSince != nil {
		t.Fatal(e, err)
	}
	s := snapshot("region", now)
	s.Complete = false
	if !errors.Is(i.ApplySnapshot(s), ErrIncomplete) {
		t.Fatal("incomplete source accepted")
	}
	e, _ = i.Observe("artifact", now)
	if e.Complete {
		t.Fatal("incomplete source treated as empty")
	}
}
func TestDistinctCompleteObservationsAndIdleClockPersist(t *testing.T) {
	path := filepath.Join(t.TempDir(), "references.json")
	i := openIndex(t, path)
	now := time.Now().UTC()
	for _, source := range []string{"console", "region"} {
		if err := i.ApplySnapshot(snapshot(source, now)); err != nil {
			t.Fatal(err)
		}
	}
	first, err := i.Observe("artifact", now)
	if err != nil {
		t.Fatal(err)
	}
	if !first.Complete || first.CompleteObservations != 1 || first.UnreferencedSince == nil {
		t.Fatal(first)
	}
	same, _ := i.Observe("artifact", now.Add(time.Minute))
	if same.CompleteObservations != 1 {
		t.Fatal("repeated client reads manufactured complete scans")
	}
	for _, source := range []string{"console", "region"} {
		if err := i.ApplySnapshot(snapshot(source, now.Add(time.Minute))); err != nil {
			t.Fatal(err)
		}
	}
	second, _ := i.Observe("artifact", now.Add(time.Minute))
	if second.CompleteObservations != 2 || !second.UnreferencedSince.Equal(*first.UnreferencedSince) {
		t.Fatal(second)
	}
	i = openIndex(t, path)
	if unverified, _ := i.Observe("artifact", now.Add(2*time.Minute)); unverified.Complete {
		t.Fatal("restart trusted cached source without revalidation")
	}
	for _, source := range []string{"console", "region"} {
		if err := i.ApplySnapshot(snapshot(source, now.Add(time.Minute))); err != nil {
			t.Fatal(err)
		}
	}
	restored, _ := i.Observe("artifact", now.Add(2*time.Minute))
	if restored.CompleteObservations != 2 || !restored.UnreferencedSince.Equal(*first.UnreferencedSince) {
		t.Fatal("lost observation persistence")
	}
	stale, _ := i.Observe("artifact", now.Add(7*time.Minute))
	if stale.Complete || stale.UnreferencedSince != nil {
		t.Fatal("stale coverage remained eligible")
	}
}
func TestPendingReferenceAndReleaseResetObservation(t *testing.T) {
	i := openIndex(t, "")
	now := time.Now().UTC()
	for _, source := range []string{"console", "region"} {
		if err := i.ApplySnapshot(snapshot(source, now)); err != nil {
			t.Fatal(err)
		}
	}
	i.Observe("artifact", now)
	fact := Fact{ID: "installation", Artifact: "artifact", OwnerKind: "install_task", OwnerID: "task1", State: "pending"}
	event := Event{Source: "console", Generation: "g1", Revision: 2, CapturedAt: now.Add(time.Minute), Operation: "upsert", Fact: fact}
	if err := i.ApplyEvent(event); err != nil {
		t.Fatal(err)
	}
	if err := i.ApplyEvent(event); err != nil {
		t.Fatal("retry not idempotent", err)
	}
	e, _ := i.Observe("artifact", now.Add(time.Minute))
	if !e.Complete || !e.Referenced || e.UnreferencedSince != nil {
		t.Fatal("pending reference not protected", e)
	}
	event.Revision = 3
	event.Operation = "remove"
	event.CapturedAt = now.Add(2 * time.Minute)
	if err := i.ApplyEvent(event); err != nil {
		t.Fatal(err)
	}
	e, _ = i.Observe("artifact", now.Add(2*time.Minute))
	if e.Referenced || e.UnreferencedSince == nil || !e.UnreferencedSince.Equal(now.Add(2*time.Minute)) {
		t.Fatal("release reused old idle time", e)
	}
}
func TestRevisionGapInvalidatesPersistedCoverage(t *testing.T) {
	path := filepath.Join(t.TempDir(), "references.json")
	i := openIndex(t, path)
	now := time.Now().UTC()
	for _, source := range []string{"console", "region"} {
		i.ApplySnapshot(snapshot(source, now))
	}
	i.Observe("artifact", now)
	err := i.ApplyEvent(Event{Source: "console", Generation: "g1", Revision: 3, CapturedAt: now, Operation: "remove", Fact: Fact{ID: "owner", Artifact: "artifact"}})
	if !errors.Is(err, ErrIncomplete) {
		t.Fatal("revision gap accepted", err)
	}
	i = openIndex(t, path)
	e, _ := i.Observe("artifact", now)
	if e.Complete || e.UnreferencedSince != nil {
		t.Fatal("gap disappeared after restart", e)
	}
}
func TestConfigurationCannotSilentlyDropRequiredSources(t *testing.T) {
	path := filepath.Join(t.TempDir(), "references.json")
	openIndex(t, path)
	if _, err := Open(path, Scope{Enterprise: "e", Storage: "registry"}, []string{"console"}, 5*time.Minute); err == nil {
		t.Fatal("source scope silently narrowed")
	}
}

func TestEverySourceMustRefreshBeforeCountingAnotherObservation(t *testing.T) {
	i := openIndex(t, "")
	now := time.Now().UTC()
	for _, source := range []string{"console", "region"} {
		if err := i.ApplySnapshot(snapshot(source, now)); err != nil {
			t.Fatal(err)
		}
	}
	i.Observe("artifact", now)
	if err := i.ApplySnapshot(snapshot("console", now.Add(time.Minute))); err != nil {
		t.Fatal(err)
	}
	e, _ := i.Observe("artifact", now.Add(time.Minute))
	if e.CompleteObservations != 1 {
		t.Fatal("reused old region evidence as a second full observation")
	}
	if err := i.ApplySnapshot(snapshot("region", now.Add(time.Minute))); err != nil {
		t.Fatal(err)
	}
	e, _ = i.Observe("artifact", now.Add(time.Minute))
	if e.CompleteObservations != 2 {
		t.Fatal(e)
	}
}
